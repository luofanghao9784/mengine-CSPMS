/**
 * 数据库连接串与库名解析（F-13）。
 *
 * 两条硬约定：
 *   1. 只有库名**以 `_test` 结尾**的连接串才被认作测试库；`db:reset` 只允许对测试库执行。
 *   2. 任何错误信息里都不回显连接串原文，只报库名、主机、端口这类可公开的定位信息。
 *
 * 判定看的是「库名」而不是 `APP_ENV`：环境变量可能配错，库名是唯一的硬边界。
 */

/** 测试库名的后缀。用后缀而不是前缀，是为了让测试库在排序上靠近业务库、且一眼能看出用途。 */
export const TEST_DATABASE_SUFFIX = '_test';

/** 连接串里出现这些协议时直接拒绝，本基座只支持 PostgreSQL。 */
const ALLOWED_PROTOCOLS = new Set(['postgres:', 'postgresql:']);

export class DatabaseUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseUrlError';
  }
}

export interface DatabaseTarget {
  /** 连接串原文。只用于建立连接，不写日志、不进错误信息、不回给客户端。 */
  readonly url: string;
  /** 库名，例如 `mengine_test`。 */
  readonly database: string;
  /** 主机，仅用于错误信息里的定位提示（本地为 127.0.0.1）。 */
  readonly host: string;
  readonly port: string;
  /** 是否满足测试库命名约定。 */
  readonly isTestDatabase: boolean;
}

/** 库名是否以 `_test` 结尾。纯函数，供脚本与测试共用，避免两处各写一份判断。 */
export function isTestDatabaseName(database: string): boolean {
  return database.endsWith(TEST_DATABASE_SUFFIX) && database.length > TEST_DATABASE_SUFFIX.length;
}

/** PostgreSQL 标识符：拼 DDL 之前用它校验，外部传入的值不会被拼成注入语句。 */
const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u;

export class IdentifierError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IdentifierError';
  }
}

/** 校验并返回可安全拼进 DDL 的 PostgreSQL 标识符。 */
export function assertIdentifier(value: string, what: string): string {
  if (!IDENTIFIER_PATTERN.test(value)) {
    throw new IdentifierError(`${what}不是合法的 SQL 标识符：只允许字母、数字与下划线，且不以数字开头`);
  }
  return value;
}

/**
 * 解析并校验 `DATABASE_URL`。
 *
 * 错误信息只描述「缺什么 / 哪里不合法」，**不包含连接串原文**，
 * 因为它可能带密码，而脚本的错误输出会进 CI 日志。
 */
export function parseDatabaseUrl(raw: string | undefined): DatabaseTarget {
  const value = raw?.trim() ?? '';
  if (value === '') {
    throw new DatabaseUrlError('未设置 DATABASE_URL：请在环境变量或 apps/api/.env 里提供连接串');
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    // 不把 value 带进错误信息：它可能含密码。
    throw new DatabaseUrlError('DATABASE_URL 不是合法的连接串（应为 postgresql://… 形式）');
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new DatabaseUrlError(
      `DATABASE_URL 的协议不受支持（${parsed.protocol}），本基座只支持 postgresql://`,
    );
  }

  const database = decodeURIComponent(parsed.pathname.replace(/^\//u, ''));
  if (database === '') {
    throw new DatabaseUrlError('DATABASE_URL 缺少库名：连接串应以 /<库名> 结尾');
  }

  return {
    url: value,
    database,
    host: parsed.hostname,
    port: parsed.port === '' ? '5432' : parsed.port,
    isTestDatabase: isTestDatabaseName(database),
  };
}

/**
 * 拒绝在非测试库上执行破坏性操作，返回可读的原因；允许执行时返回 null。
 *
 * 这是 `db:reset` 的唯一闸门，测试直接对准它，不依赖真实数据库。
 */
export function describeResetRefusal(target: DatabaseTarget): string | null {
  if (target.isTestDatabase) {
    return null;
  }
  return (
    `拒绝在库「${target.database}」上执行 db:reset：只有库名以 ${TEST_DATABASE_SUFFIX} 结尾的测试库才允许重置。` +
    '这是保护措施，不做任何覆盖；请改用测试库连接串（本地见 apps/api/.env.example）。'
  );
}

/**
 * 从连接串里取出一份可安全打印的「目标描述」，用于脚本成功日志：
 * 只有主机、端口、库名，没有任何凭据。
 */
export function describeTarget(target: DatabaseTarget): string {
  return `${target.host}:${target.port}/${target.database}`;
}

/** node-pg 不识别连接串里的 `?schema=`；由此函数取出 schema 并返回去掉该参数的 DSN。 */
export function splitSchemaFromDatabaseUrl(
  rawUrl: string,
): { readonly connectionString: string; readonly searchPath: string | null } {
  const parsed = new URL(rawUrl);
  const schema = parsed.searchParams.get('schema');
  if (schema !== null) {
    parsed.searchParams.delete('schema');
  }
  let searchPath: string | null = null;
  if (schema !== null && schema !== '') {
    assertIdentifier(schema, 'schema 名');
    searchPath = schema;
  }
  return { connectionString: parsed.toString(), searchPath };
}

/**
 * 生产环境连接串不允许带 `?schema=`（只允许通过库级 public schema 连接）。
 * 测试与迁移可继续使用 schema 参数，配合 `splitSchemaFromDatabaseUrl` 设置 search_path。
 */
export function assertProductionDatabaseUrlWithoutSchema(
  rawUrl: string,
  appEnv: string | undefined,
): void {
  if (appEnv !== 'production') {
    return;
  }
  const schema = new URL(rawUrl).searchParams.get('schema');
  if (schema !== null && schema !== '') {
    throw new DatabaseUrlError(
      '生产环境 DATABASE_URL 不允许带 schema 查询参数：请使用目标库的默认 schema',
    );
  }
}
