/**
 * 测试库隔离（F-13）。
 *
 * 方案：**每次测试运行一个独立 schema**，schema 名以随机后缀结尾，
 * 跑完即删。相比「独立库」，schema 方案不需要为每次运行建库、删库，
 * 也不会撞上 `pg_database` 的并发限制，同时两组测试并发跑时互不可见。
 *
 * 三条安全约束：
 *   1. 只在库名以 `_test` 结尾时才启用；指向开发库或生产库一律拒绝，
 *      避免测试把真实数据清掉。
 *   2. schema 名由本模块生成，只允许 `[a-z0-9_]`，且以 `test_` 开头，
 *      避免把外部输入拼进 DDL。
 *   3. 删除 schema 用 `DROP SCHEMA … CASCADE` 限定在本次运行的 schema 上，
 *      不碰 `public`。
 */

import { randomBytes } from 'node:crypto';

import pg from 'pg';

import { isTestDatabaseName, type DatabaseTarget, parseDatabaseUrl } from './target.ts';

/** 每次运行使用的 schema 前缀；与正式 schema（`public`）区分开。 */
export const RUN_SCHEMA_PREFIX = 'test_';

export interface TestDatabaseConfig {
  /** 迁移用连接串（migrator 角色）：建 schema、跑 Prisma 迁移、清理。 */
  readonly migrationUrl: string;
  /** 应用用连接串（app 角色），只用于验证权限边界；未配置时为 null。 */
  readonly appUrl: string | null;
  readonly target: DatabaseTarget;
  /** 本次运行的独立 schema 名。 */
  readonly schema: string;
}

export interface TestDatabaseDecision {
  readonly config: TestDatabaseConfig | null;
  /** 未启用时的原因，会原样打印出来；为空表示已启用。 */
  readonly reason: string;
}

/**
 * 从环境变量里读出测试库配置。
 *
 * 连接串优先级：`TEST_DATABASE_URL` > `MIGRATION_DATABASE_URL` > `DATABASE_URL`。
 * 前两个都存在时，迁移用迁移角色（建 schema、跑迁移），应用角色走 `APP_DATABASE_URL`。
 * 之所以要单独的 `TEST_DATABASE_URL`：`.env` 里的 `DATABASE_URL` 指向开发库，
 * 测试不该去碰它——即便碰了也会被下面的「库名必须以 _test 结尾」挡下。
 */
export function resolveTestDatabase(
  env: Readonly<Record<string, string | undefined>>,
  schema: string = createRunSchemaName(),
): TestDatabaseDecision {
  const rawMigration =
    env['TEST_DATABASE_URL']?.trim() ||
    env['MIGRATION_DATABASE_URL']?.trim() ||
    env['DATABASE_URL']?.trim() ||
    '';
  if (rawMigration === '') {
    return {
      config: null,
      reason:
        '未设置 TEST_DATABASE_URL / MIGRATION_DATABASE_URL / DATABASE_URL，按要求跳过需要真实数据库的用例（F-14 接入数据库 job 后会在 CI 里真实执行）。',
    };
  }

  let target: DatabaseTarget;
  try {
    target = parseDatabaseUrl(rawMigration);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { config: null, reason: `测试库连接串不合法，跳过需要真实数据库的用例：${message}` };
  }

  if (!isTestDatabaseName(target.database)) {
    return {
      config: null,
      reason: `库名「${target.database}」不以 _test 结尾，拒绝在非测试库上运行数据库用例`,
    };
  }

  return {
    config: {
      migrationUrl: target.url,
      appUrl: env['APP_DATABASE_URL']?.trim() || null,
      target,
      schema,
    },
    reason: '',
  };
}

/** 生成形如 `test_1a2b3c4d5e6f` 的 schema 名；只含小写字母、数字和下划线。 */
export function createRunSchemaName(): string {
  return `${RUN_SCHEMA_PREFIX}${randomBytes(6).toString('hex')}`;
}

/**
 * 把 schema 写进连接串的 `?schema=` 查询参数，供 Prisma Migrate 使用。
 * 已有 `schema` 参数时覆盖它，避免两次运行共用同一个 schema。
 * node-pg 不会据此设置 search_path，直连查询前见 test-support 的 `connectPg`。
 */
export function withSchema(url: string, schema: string): string {
  if (!/^[a-z0-9_]+$/u.test(schema)) {
    throw new Error(`schema 名只允许小写字母、数字与下划线：${schema}`);
  }
  const parsed = new URL(url);
  parsed.searchParams.set('schema', schema);
  return parsed.toString();
}

/** 连接测试库并设置 search_path，与 `withSchema` 配对使用。 */
export async function connectPgClient(url: string): Promise<pg.Client> {
  const schema = new URL(url).searchParams.get('schema');
  if (schema === null || schema === '') {
    throw new Error('测试连接串缺少 schema 查询参数');
  }
  if (!/^test_[a-z0-9_]+$/u.test(schema)) {
    throw new Error(`测试 schema 名不合法：${schema}`);
  }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query(`SET search_path TO "${schema}"`);
  return client;
}

/** 建一个空 schema；`IF NOT EXISTS` 让重复调用也安全。 */
export async function createSchema(migrationUrl: string, schema: string): Promise<void> {
  const client = new pg.Client({ connectionString: migrationUrl });
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${assertSchemaName(schema)}"`);
  } finally {
    await client.end();
  }
}

/** 删掉本次运行的 schema；只影响 `test_*`，不会碰 `public`。 */
export async function dropSchema(migrationUrl: string, schema: string): Promise<void> {
  const client = new pg.Client({ connectionString: migrationUrl });
  await client.connect();
  try {
    await client.query(`DROP SCHEMA IF EXISTS "${assertSchemaName(schema)}" CASCADE`);
  } finally {
    await client.end();
  }
}

/** 可重复重置：先删再建，回到「空 schema」状态。 */
export async function resetSchema(migrationUrl: string, schema: string): Promise<void> {
  await dropSchema(migrationUrl, schema);
  await createSchema(migrationUrl, schema);
}

/**
 * 拼 DDL 前最后一道检查：schema 名必须是我们自己生成的那种格式。
 * 即便调用方传了别处来的字符串，也不会被拼成注入语句。
 */
function assertSchemaName(schema: string): string {
  if (!new RegExp(`^${RUN_SCHEMA_PREFIX}[a-z0-9_]+$`, 'u').test(schema)) {
    throw new Error(`拒绝使用不安全的 schema 名：${schema}`);
  }
  return schema;
}

/** 查 schema 是否存在，供用例断言「清理干净了」。 */
export async function schemaExists(migrationUrl: string, schema: string): Promise<boolean> {
  const client = new pg.Client({ connectionString: migrationUrl });
  await client.connect();
  try {
    const result = await client.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM information_schema.schemata WHERE schema_name = $1',
      [schema],
    );
    return result.rows[0]?.count === '1';
  } finally {
    await client.end();
  }
}
