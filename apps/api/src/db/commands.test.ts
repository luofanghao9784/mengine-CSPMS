import { describe, expect, it } from 'vitest';

import {
  type CommandDependencies,
  type CommandIo,
  type MigrateQueueLockConnection,
  MIGRATE_QUEUE_LOCK_KEY,
  MIGRATE_QUEUE_LOCK_TIMEOUT_MS,
  createDatabaseCommands,
  runCommand,
  schemaOf,
  withMigrateQueueLock,
} from './commands.ts';
import { TEST_DATABASE_SUFFIX, parseDatabaseUrl } from './target.ts';

// 编造的连接串：主机 127.0.0.1、端口 55432、口令与角色名带「测试-」/「测试_」标记。
const FAKE_PASSWORD = '测试-假数据库口令';
const TEST_URL = `postgresql://测试_migrator:${FAKE_PASSWORD}@127.0.0.1:55432/mengine_test`;
const NON_TEST_URL = `postgresql://测试_migrator:${FAKE_PASSWORD}@127.0.0.1:55432/mengine`;

interface Recorder {
  readonly io: CommandIo;
  readonly out: string[];
  readonly err: string[];
  readonly sql: string[];
  readonly prismaArgs: string[][];
  readonly prismaUrls: string[];
}

function makeDeps(prismaExitCode = 0, sqlError: Error | null = null): {
  readonly deps: CommandDependencies;
  readonly recorder: Recorder;
} {
  const out: string[] = [];
  const err: string[] = [];
  const sql: string[] = [];
  const prismaArgs: string[][] = [];
  const prismaUrls: string[] = [];

  const deps: CommandDependencies = {
    io: {
      out: (line) => out.push(line),
      err: (line) => err.push(line),
    },
    runPrisma: async (options) => {
      prismaArgs.push([...options.args]);
      prismaUrls.push(options.databaseUrl);
      return prismaExitCode;
    },
    query: async (_url, statement) => {
      sql.push(statement);
      if (sqlError !== null) throw sqlError;
    },
  };

  return {
    deps,
    recorder: {
      io: deps.io,
      out,
      err,
      sql,
      prismaArgs,
      prismaUrls,
    },
  };
}

function makeLockConnection(
  events: string[],
  queries: string[],
): MigrateQueueLockConnection {
  return {
    on: () => undefined,
    connect: async () => {
      events.push('connect');
    },
    query: async (text: string) => {
      queries.push(text);
      if (text.includes('pg_advisory_lock')) events.push('lock');
      if (text.includes('pg_advisory_unlock')) events.push('unlock');
      return { rows: [] };
    },
    end: async () => {
      events.push('end');
    },
  } as unknown as MigrateQueueLockConnection;
}

describe('migrate 排队锁', () => {
  it('先取排队锁再执行迁移，结束后解锁并关闭连接', async () => {
    const events: string[] = [];
    const queries: string[] = [];
    let connectionStringSeen = '';
    const connection = makeLockConnection(events, queries);

    const result = await withMigrateQueueLock(
      `${TEST_URL}?schema=test_queue`,
      async () => {
        events.push('migrate');
        return 0;
      },
      {
        createConnection: (url) => {
          connectionStringSeen = url;
          return connection;
        },
      },
    );

    expect(result).toBe(0);
    expect(events).toEqual(['connect', 'lock', 'migrate', 'unlock', 'end']);
    expect(queries[0]).toContain('lock_timeout');
    expect(queries[1]).toContain('pg_advisory_lock');
    expect(queries[2]).toContain('pg_advisory_unlock');
    // 排队锁是库级的：连接串里的 schema 参数必须去掉。
    expect(connectionStringSeen).not.toContain('schema=');
  });

  it('排队锁的键与 Prisma 自己的 72707369 不同，等待上限至少 120s', () => {
    expect(MIGRATE_QUEUE_LOCK_KEY).not.toBe(72_707_369);
    expect(MIGRATE_QUEUE_LOCK_TIMEOUT_MS).toBeGreaterThanOrEqual(120_000);
  });

  it('动作抛错时仍然解锁并关闭连接', async () => {
    const events: string[] = [];
    const queries: string[] = [];
    const connection = makeLockConnection(events, queries);

    await expect(
      withMigrateQueueLock(
        TEST_URL,
        async () => {
          events.push('migrate');
          throw new Error('测试-迁移失败');
        },
        { createConnection: () => connection },
      ),
    ).rejects.toThrow('测试-迁移失败');

    expect(events).toEqual(['connect', 'lock', 'migrate', 'unlock', 'end']);
  });
});

describe('db:reset 的库名闸门', () => {
  it('非测试库：拒绝执行，不建连接、不跑 prisma', async () => {
    const { deps, recorder } = makeDeps();
    const commands = createDatabaseCommands(deps);

    const result = await commands.reset(parseDatabaseUrl(NON_TEST_URL));

    expect(result.exitCode).not.toBe(0);
    expect(recorder.err.join('\n')).toContain(TEST_DATABASE_SUFFIX);
    expect(recorder.err.join('\n')).toContain('mengine');
    // 双向用例的另一半：确实没有建立连接、也没有调用迁移。
    expect(recorder.sql).toHaveLength(0);
    expect(recorder.prismaArgs).toHaveLength(0);
  });

  it('非测试库：报错信息不含连接串与口令', async () => {
    const { deps, recorder } = makeDeps();

    await createDatabaseCommands(deps).reset(parseDatabaseUrl(NON_TEST_URL));

    const text = `${recorder.out.join('\n')}${recorder.err.join('\n')}`;
    expect(text).not.toContain(FAKE_PASSWORD);
    expect(text).not.toContain('测试_migrator');
  });

  it('测试库：先清空 schema 再重放迁移', async () => {
    const { deps, recorder } = makeDeps();
    const commands = createDatabaseCommands(deps);

    const result = await commands.reset(parseDatabaseUrl(TEST_URL));

    expect(result.exitCode).toBe(0);
    expect(recorder.sql).toEqual([
      'DROP SCHEMA IF EXISTS "public" CASCADE',
      'CREATE SCHEMA "public"',
    ]);
    expect(recorder.prismaArgs).toEqual([['migrate', 'deploy']]);
    expect(recorder.prismaUrls).toEqual([TEST_URL]);
  });

  it('测试库指定自定义 schema 时只动那个 schema', async () => {
    const { deps, recorder } = makeDeps();

    await createDatabaseCommands(deps).reset(
      parseDatabaseUrl(`${TEST_URL}?schema=test_abc123`),
    );

    expect(recorder.sql).toEqual([
      'DROP SCHEMA IF EXISTS "test_abc123" CASCADE',
      'CREATE SCHEMA "test_abc123"',
    ]);
  });

  it('清空 schema 失败时以非 0 退出，且不继续跑迁移', async () => {
    const { deps, recorder } = makeDeps(0, new Error('测试-连接中断'));

    const result = await createDatabaseCommands(deps).reset(parseDatabaseUrl(TEST_URL));

    expect(result.exitCode).not.toBe(0);
    expect(recorder.prismaArgs).toHaveLength(0);
    expect(recorder.err.join('\n')).toContain('清空 schema 失败');
    // 驱动错误原文可能含连接信息，不能打出来。
    expect(recorder.err.join('\n')).not.toContain('测试-连接中断');
  });

  it('迁移失败时把非 0 退出码透传出去', async () => {
    const { deps, recorder } = makeDeps(3);

    const result = await createDatabaseCommands(deps).reset(parseDatabaseUrl(TEST_URL));

    expect(result.exitCode).toBe(3);
    expect(recorder.err.join('\n')).toContain('重置失败');
  });
});

describe('db:migrate', () => {
  it('调用 prisma migrate deploy，并透传退出码', async () => {
    const { deps, recorder } = makeDeps(0);
    const result = await createDatabaseCommands(deps).migrate(parseDatabaseUrl(TEST_URL));

    expect(result.exitCode).toBe(0);
    expect(recorder.prismaArgs).toEqual([['migrate', 'deploy']]);
    expect(recorder.out.join('\n')).toContain('迁移完成');
  });

  it('迁移失败时退出码非 0，且输出说明失败', async () => {
    const { deps, recorder } = makeDeps(1);
    const result = await createDatabaseCommands(deps).migrate(parseDatabaseUrl(TEST_URL));

    expect(result.exitCode).toBe(1);
    expect(recorder.err.join('\n')).toContain('迁移失败');
  });

  it('migrate 不检查库名（它不破坏数据，只追加迁移）', async () => {
    const { deps, recorder } = makeDeps(0);
    const result = await createDatabaseCommands(deps).migrate(parseDatabaseUrl(NON_TEST_URL));

    expect(result.exitCode).toBe(0);
    expect(recorder.prismaArgs).toEqual([['migrate', 'deploy']]);
  });
});

describe('db:seed', () => {
  it('占位种子只做连通性查询，不写任何数据', async () => {
    const { deps, recorder } = makeDeps();
    const result = await createDatabaseCommands(deps).seed(parseDatabaseUrl(TEST_URL));

    expect(result.exitCode).toBe(0);
    expect(recorder.sql).toEqual(['SELECT 1']);
    expect(recorder.out.join('\n')).toContain('演示种子未启用');
  });

  it('连不上时以非 0 退出，错误信息不含连接串', async () => {
    const { deps, recorder } = makeDeps(0, new Error('测试-连接被拒绝'));

    const result = await createDatabaseCommands(deps).seed(parseDatabaseUrl(TEST_URL));

    expect(result.exitCode).not.toBe(0);
    expect(recorder.err.join('\n')).not.toContain('测试-连接被拒绝');
    expect(recorder.err.join('\n')).not.toContain(FAKE_PASSWORD);
  });

  it('可重复执行：连跑两次结果一致', async () => {
    const { deps, recorder } = makeDeps();
    const commands = createDatabaseCommands(deps);
    const target = parseDatabaseUrl(TEST_URL);

    const first = await commands.seed(target);
    const second = await commands.seed(target);

    expect(first.exitCode).toBe(0);
    expect(second.exitCode).toBe(0);
    expect(recorder.sql).toEqual(['SELECT 1', 'SELECT 1']);
  });
});

describe('runCommand', () => {
  it('未知命令返回退出码 2 并报出命令名', async () => {
    const { deps, recorder } = makeDeps();

    const result = await runCommand(['drop-everything'], createDatabaseCommands(deps), {
      DATABASE_URL: TEST_URL,
    }, recorder.io);

    expect(result.exitCode).toBe(2);
    expect(recorder.err.join('\n')).toContain('drop-everything');
  });

  it('未设置 DATABASE_URL 时以非 0 退出，并说明缺哪个变量', async () => {
    const { deps, recorder } = makeDeps();

    const result = await runCommand(['migrate'], createDatabaseCommands(deps), {}, recorder.io);

    expect(result.exitCode).not.toBe(0);
    expect(recorder.err.join('\n')).toContain('DATABASE_URL');
  });

  it('reset 走同一个闸门：非测试库被拒绝', async () => {
    const { deps, recorder } = makeDeps();

    const result = await runCommand(['reset'], createDatabaseCommands(deps), {
      DATABASE_URL: NON_TEST_URL,
    }, recorder.io);

    expect(result.exitCode).not.toBe(0);
    expect(recorder.prismaArgs).toHaveLength(0);
  });
});

describe('schemaOf', () => {
  it('缺省为 public', () => {
    expect(schemaOf(TEST_URL)).toBe('public');
  });

  it('读取 schema 查询参数', () => {
    expect(schemaOf(`${TEST_URL}?schema=test_abc`)).toBe('test_abc');
  });

  it('schema 值不是合法标识符时抛错，避免被拼进 DDL', () => {
    expect(() => schemaOf(`${TEST_URL}?schema=${encodeURIComponent('public"; DROP SCHEMA x; --')}`)).toThrow();
  });
});
