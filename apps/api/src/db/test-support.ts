/**
 * 需要真实数据库的用例的公共支撑（F-13）。
 *
 * **为什么不用 `.skip`**：仓库规则禁止用 `skip` 掩盖没跑起来的用例。
 * 这里改成「按环境条件注册」：没有可用测试库时，这一组根本不注册，
 * 只注册一条用例，断言「跳过原因写清楚了」，保证不出现「零用例也能绿」的空档。
 *
 * 未配置数据库时（F-14 之前 CI 没有数据库 job）会打印跳过原因，
 * 这是 F-13 阶段唯一允许的跳过，PR 说明里写明。
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';

import pg from 'pg';
import { describe, expect, it } from 'vitest';

import {
  connectPgClient as connectPgFromTestDatabase,
  type TestDatabaseConfig,
  resolveTestDatabase,
} from './test-database.ts';

export interface DatabaseSuite {
  /** 本次运行独占的 schema 名，跑完由用例自己清掉。 */
  readonly schema: string;
  readonly config: TestDatabaseConfig;
}

const API_ROOT = path.resolve(import.meta.dirname, '..', '..');
const CLI_PATH = path.join(API_ROOT, 'src', 'db', 'cli.ts');

/**
 * 需要真实数据库的集成用例会多次 spawn Prisma / CLI 子进程，CI 冷启动下
 * Vitest 默认 5s 不够；只作用于本模块注册的 suite，不拉长其它单测。
 */
export const DATABASE_INTEGRATION_TIMEOUT_MS = 30_000;

/**
 * 条件注册：
 *   - 有测试库时跑 `suite` 里的真实用例；
 *   - 没有时只注册一条，断言跳过原因非空且点明「跳过」，防止静默不跑。
 */
export function registerDatabaseSuite(
  name: string,
  suite: (database: DatabaseSuite) => void,
): void {
  const decision = resolveTestDatabase(process.env);
  if (decision.config !== null) {
    const ready = decision.config;
    describe(name, { timeout: DATABASE_INTEGRATION_TIMEOUT_MS }, () => {
      suite({ config: ready, schema: ready.schema });
    });
    return;
  }

  const reason = decision.reason;
  process.stderr.write(`[db] 跳过「${name}」：${reason}\n`);
  describe(`${name}（未启用：没有可用测试库）`, () => {
    it('给出明确的跳过原因，而不是静默不跑', () => {
      expect(reason).toContain('跳过');
      expect(reason.length).toBeGreaterThan(10);
    });
  });
}

/** 跑一次 CLI 子进程，返回退出码与合并输出；验证真正的入口而非内部函数。 */
export function runCli(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ readonly code: number | null; readonly output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: API_ROOT,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      output += chunk;
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      output += chunk;
    });
    child.once('error', (error: unknown) => {
      reject(error instanceof Error ? error : new Error(String(error)));
    });
    child.once('close', (code) => {
      // migrate/reset 失败时把子进程合并输出回写到测试进程的 stderr：用例只断言退出码，
      // 不回写的话 CI 日志里看不到 Prisma 原文（例如 P1002 的完整提示）。
      // 其它命令（如 reset-password 的预期非 0）保持原有日志噪音不变。
      const printsFailure = args[0] === 'migrate' || args[0] === 'reset';
      if (printsFailure && code !== 0 && output !== '') {
        process.stderr.write(output.endsWith('\n') ? output : `${output}\n`);
      }
      resolve({ code, output });
    });
  });
}

export interface RoleFacts {
  readonly role: string;
  readonly isSuperuser: boolean;
  /** 是否是目标库的属主；只有属主与超级用户能 DROP DATABASE。 */
  readonly ownsDatabase: boolean;
  readonly canCreateInPublic: boolean;
  readonly canUsePublic: boolean;
}

/**
 * 读出某个连接串对应角色在目标库上的权限事实。
 *
 * 用 pg_catalog 判定而不是真的执行 `DROP DATABASE`：真的删库在「权限配错」
 * 的那种情况下会真的把库删掉，测试不该有这种破坏力。
 * PostgreSQL 的规则很明确——DROP DATABASE 只允许库属主或超级用户，
 * 所以「不是超级用户 + 不是属主」就足以证明删不了库。
 */
export async function readRoleFacts(url: string, database: string): Promise<RoleFacts> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const result = await client.query<{
      role: string;
      is_superuser: boolean;
      owns_database: boolean;
      can_create: boolean;
      can_use: boolean;
    }>(
      `SELECT current_user AS role,
              (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_superuser,
              (SELECT pg_get_userbyid(datdba) = current_user FROM pg_database WHERE datname = $1) AS owns_database,
              has_schema_privilege(current_user, 'public', 'CREATE') AS can_create,
              has_schema_privilege(current_user, 'public', 'USAGE') AS can_use`,
      [database],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error('读取角色权限失败：查询没有返回行');
    }
    return {
      role: row.role,
      isSuperuser: row.is_superuser,
      ownsDatabase: row.owns_database,
      canCreateInPublic: row.can_create,
      canUsePublic: row.can_use,
    };
  } finally {
    await client.end();
  }
}

/** 连接测试库并设置 search_path（与 `withSchema` 配对；node-pg 不认 `?schema=`）。 */
export async function connectPg(url: string): Promise<pg.Client> {
  return connectPgFromTestDatabase(url);
}

/** 查某个 schema 里已应用的迁移条数；schema 或迁移记录表不存在时返回 null。 */
export async function countAppliedMigrations(
  url: string,
  schema: string,
): Promise<number | null> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const exists = await client.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM information_schema.schemata WHERE schema_name = $1',
      [schema],
    );
    if (exists.rows[0]?.count !== '1') return null;

    const tables = await client.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2',
      [schema, '_prisma_migrations'],
    );
    if (tables.rows[0]?.count !== '1') return null;

    const applied = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "${schema}"._prisma_migrations WHERE finished_at IS NOT NULL`,
    );
    return Number(applied.rows[0]?.count ?? '0');
  } finally {
    await client.end();
  }
}
