import pg from 'pg';

/**
 * `/readyz` 用的数据库连通探针（F-13）。
 *
 * 约定：
 *   - `ping()` **不抛异常**：连不上是「未就绪」这一正常结果，不是程序错误；
 *     具体原因以受限枚举返回，调用方据此回 503 并记日志。
 *   - 任何返回值和日志都不含连接串。`pg` 的错误对象里可能带 host，但不含密码；
 *     这里仍然只对外暴露 `reason` 枚举，不把错误原文拼进响应。
 */

export type DatabaseCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'not-configured' | 'unreachable' };

export interface DatabaseProbe {
  /** 是否配置了数据库；未配置时 `/readyz` 直接判未就绪，不尝试连接。 */
  readonly configured: boolean;
  ping(): Promise<DatabaseCheckResult>;
  close(): Promise<void>;
}

/** 未配置 DATABASE_URL 时的探针：始终报告 not-configured，且不需要关闭任何资源。 */
export function createUnconfiguredProbe(): DatabaseProbe {
  return {
    configured: false,
    ping: () => Promise.resolve({ ok: false, reason: 'not-configured' }),
    close: () => Promise.resolve(),
  };
}

export interface PgProbeOptions {
  readonly url: string;
  /** 单次探活的连接超时，避免库不可达时 `/readyz` 长时间挂住。 */
  readonly connectionTimeoutMs?: number;
  readonly statementTimeoutMs?: number;
}

const DEFAULT_CONNECTION_TIMEOUT_MS = 2_000;
const DEFAULT_STATEMENT_TIMEOUT_MS = 2_000;

export function createPgProbe(options: PgProbeOptions): DatabaseProbe {
  const pool = new pg.Pool({
    connectionString: options.url,
    // 探活只要一条连接：不让健康检查占用连接池配额。
    max: 1,
    connectionTimeoutMillis: options.connectionTimeoutMs ?? DEFAULT_CONNECTION_TIMEOUT_MS,
    statement_timeout: options.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS,
    // 探活失败时 pg 默认会重试一次；这里不允许重试，一次连不上就如实报未就绪。
    allowExitOnIdle: true,
  });

  return {
    configured: true,
    async ping() {
      try {
        await pool.query('SELECT 1');
        return { ok: true };
      } catch {
        // 连不上属于预期结果：对外只报 unreachable，不把驱动错误原文带进响应。
        return { ok: false, reason: 'unreachable' };
      }
    },
    async close() {
      await pool.end();
    },
  };
}

/** 按环境里的 DATABASE_URL 决定用真探针还是空探针；`buildApp` 与入口共用这一处判断。 */
export function createDatabaseProbe(databaseUrl: string | undefined): DatabaseProbe {
  const url = databaseUrl?.trim() ?? '';
  return url === '' ? createUnconfiguredProbe() : createPgProbe({ url });
}
