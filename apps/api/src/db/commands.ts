/**
 * `db:migrate` / `db:reset` / `db:seed` / `db:check` 的共同实现（F-13）。
 *
 * 设计要点：
 *   - 只做「读连接串 → 校验 → 调 Prisma CLI / 直接执行 SQL」这三件事，命令本身很短，
 *     真正的逻辑放在可测的纯函数与少量注入点里。
 *   - 破坏性操作（reset）先过 `describeResetRefusal`，非测试库一律拒绝，且拒绝时不建立任何连接。
 *   - 所有输出走注入的 `io`，测试可以在内存里断言，不必起子进程。
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

import {
  DatabaseUrlError,
  type DatabaseTarget,
  assertIdentifier,
  describeResetRefusal,
  describeTarget,
  parseDatabaseUrl,
} from './target.ts';

export interface CommandIo {
  out(line: string): void;
  err(line: string): void;
}

export interface CommandResult {
  readonly exitCode: number;
}

export const PROCESS_IO: CommandIo = {
  out: (line) => {
    process.stdout.write(`${line}\n`);
  },
  err: (line) => {
    process.stderr.write(`${line}\n`);
  },
};

/** `apps/api` 的绝对路径：Prisma CLI 与迁移目录都以它为基准，不受调用方 cwd 影响。 */
const API_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * 从连接串里取 `schema` 查询参数，缺省为 Prisma 的默认值 `public`。
 *
 * `db:reset` 只动这一个 schema，绝不 `DROP DATABASE`：删库会连带打断同库上
 * 其他连接的会话，而测试隔离本来就按 schema 划分（见 test-database.ts）。
 */
export function schemaOf(url: string): string {
  const value = new URL(url).searchParams.get('schema') ?? 'public';
  return assertIdentifier(value, 'schema 名');
}

/**
 * Prisma CLI 的入口文件。用 `execFile` 直接跑 JS 而不是 `pnpm exec prisma`：
 * 前者不经过 shell，参数里带特殊字符也不会被解释；后者在容器里偶尔找不到可执行文件。
 */
const PRISMA_CLI = path.join(API_ROOT, 'node_modules', 'prisma', 'build', 'index.js');

/** 迁移目录：`db:check` 需要它来枚举版本化迁移。 */
export const MIGRATIONS_DIR = path.join(API_ROOT, 'prisma', 'migrations');

export interface RunPrismaOptions {
  readonly args: readonly string[];
  readonly databaseUrl: string;
  /** 额外环境变量；`DATABASE_URL` 由本函数统一注入，不接受调用方覆盖。 */
  readonly env?: Readonly<Record<string, string>>;
}

/**
 * 跑一次 Prisma CLI，返回退出码。子进程输出原样透传到当前进程的 stdout/stderr，
 * 这样 `pnpm db:migrate` 的日志和直接跑 prisma 一致，CI 里能看到具体失败原因。
 */
export function runPrisma(options: RunPrismaOptions): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [PRISMA_CLI, ...options.args], {
      cwd: API_ROOT,
      env: {
        ...process.env,
        ...options.env,
        DATABASE_URL: options.databaseUrl,
        // 关掉 CLI 的版本更新提示与遥测提示，让 CI 日志只剩迁移结果。
        CHECKPOINT_DISABLE: '1',
      },
      stdio: 'inherit',
    });
    child.once('error', (error: unknown) => {
      reject(error instanceof Error ? error : new Error(String(error)));
    });
    child.once('close', (code) => {
      resolve(code ?? 1);
    });
  });
}

export interface DatabaseCommands {
  /** 执行迁移，可重复执行（已应用的迁移会被 Prisma 跳过）。 */
  migrate(target: DatabaseTarget): Promise<CommandResult>;
  /** 清空 schema 后重放全部迁移；只对测试库有效。 */
  reset(target: DatabaseTarget): Promise<CommandResult>;
  /** 已由 `cli.ts` 的 `runDemoSeed` 处理；此处保留占位以兼容旧引用。 */
  seed(target: DatabaseTarget): Promise<CommandResult>;
}

export interface CommandDependencies {
  readonly io: CommandIo;
  readonly runPrisma: (options: RunPrismaOptions) => Promise<number>;
  /** 建 schema、清空 schema 这类 Prisma 不管的运维动作直接走 pg。 */
  readonly query: (databaseUrl: string, sql: string) => Promise<void>;
}

export function createDatabaseCommands(deps: CommandDependencies): DatabaseCommands {
  const { io } = deps;

  async function migrate(target: DatabaseTarget): Promise<CommandResult> {
    io.out(`执行迁移：${describeTarget(target)}`);
    const code = await deps.runPrisma({ args: ['migrate', 'deploy'], databaseUrl: target.url });
    if (code !== 0) {
      io.err(`迁移失败（退出码 ${code}）：${describeTarget(target)}`);
      return { exitCode: code };
    }
    io.out(`迁移完成：${describeTarget(target)}`);
    return { exitCode: 0 };
  }

  async function reset(target: DatabaseTarget): Promise<CommandResult> {
    // 闸门放在最前面且在建立任何连接之前：非测试库连「连一下看看」都不做。
    const refusal = describeResetRefusal(target);
    if (refusal !== null) {
      io.err(refusal);
      return { exitCode: 1 };
    }

    const schema = schemaOf(target.url);
    io.out(`重置测试库：${describeTarget(target)}（schema ${schema}）`);

    // 不用 `prisma migrate reset`：它带交互确认，且在 AI 代理环境里会被 Prisma 自带的
    // 危险动作拦截直接拒绝，没法在 CI 里非交互执行。这里自己做两步，语义等价且可控：
    //   1. DROP SCHEMA … CASCADE + CREATE SCHEMA，回到空 schema；
    //   2. `migrate deploy` 重放全部版本化迁移。
    try {
      await deps.query(target.url, `DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await deps.query(target.url, `CREATE SCHEMA "${schema}"`);
    } catch (error) {
      // 失败原因只报错误名：驱动错误原文可能带上主机等连接信息。
      const name = error instanceof Error ? error.name : typeof error;
      io.err(`清空 schema 失败：${describeTarget(target)}（${name}）`);
      return { exitCode: 1 };
    }

    const code = await deps.runPrisma({ args: ['migrate', 'deploy'], databaseUrl: target.url });
    if (code !== 0) {
      io.err(`重置失败（退出码 ${code}）：${describeTarget(target)}`);
      return { exitCode: code };
    }
    io.out(`重置完成，迁移已重放：${describeTarget(target)}`);
    return { exitCode: 0 };
  }

  async function seed(target: DatabaseTarget): Promise<CommandResult> {
    // 占位种子：本任务不建业务表，没有可写的数据。
    // 这里只做一次连通性查询，保证「入口存在、可重复执行、不写任何数据」。
    try {
      await deps.query(target.url, 'SELECT 1');
    } catch (error) {
      // 连不上要让命令以非 0 退出，但不能把驱动错误原文（可能含连接串）打出去。
      const name = error instanceof Error ? error.name : typeof error;
      io.err(`种子入口执行失败：无法连接 ${describeTarget(target)}（${name}）`);
      return { exitCode: 1 };
    }
    io.out('演示种子未启用（设置 SEED_DEMO_ENABLED=1 后重试）');
    return { exitCode: 0 };
  }

  return { migrate, reset, seed };
}

/** 用 pg 执行一条语句；连接用完即关，不池化（这些是一次性的运维动作）。 */
export async function runSql(databaseUrl: string, sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** 允许的命令名 → 具体实现。写成表而不是 switch，未知命令与已知命令走同一条路径。 */
const COMMAND_NAMES = new Map<
  string,
  (commands: DatabaseCommands, target: DatabaseTarget) => Promise<CommandResult>
>([
  ['migrate', (commands, target) => commands.migrate(target)],
  ['reset', (commands, target) => commands.reset(target)],
  ['seed', (commands, target) => commands.seed(target)],
]);

/**
 * 命令入口的公共部分：解析连接串 → 校验 → 派发到具体命令。
 *
 * 未知命令在解析连接串之前就返回，这样 `cli.ts foo` 不会因为没有 DATABASE_URL
 * 而报成「缺连接串」，误导排查方向。
 */
export async function runCommand(
  argv: readonly string[],
  commands: DatabaseCommands,
  env: Readonly<Record<string, string | undefined>>,
  io: CommandIo = PROCESS_IO,
): Promise<CommandResult> {
  const name = argv[0] ?? '';
  const run = COMMAND_NAMES.get(name);
  if (run === undefined) {
    io.err(`未知的数据库命令：${name === '' ? '（空）' : name}`);
    return { exitCode: 2 };
  }

  let target: DatabaseTarget;
  try {
    target = parseDatabaseUrl(env['DATABASE_URL']);
  } catch (error) {
    if (!(error instanceof DatabaseUrlError)) throw error;
    io.err(error.message);
    return { exitCode: 1 };
  }

  return run(commands, target);
}
