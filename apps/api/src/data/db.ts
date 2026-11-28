import pg from 'pg';

import { splitSchemaFromDatabaseUrl } from '../db/target.ts';

/** DATE 列按 `YYYY-MM-DD` 字符串返回，避免时区把日历日转成 Date 对象。 */
pg.types.setTypeParser(pg.types.builtins.DATE, (value: string) => value);

export interface DbQueryResult<Row> {
  readonly rows: readonly Row[];
  readonly rowCount: number | null;
}

/** 应用侧数据库访问：连接池 + 事务。连接串只应来自 `DATABASE_URL`。 */
export interface Db {
  query<Row extends pg.QueryResultRow = pg.QueryResultRow>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<DbQueryResult<Row>>;
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface PoolErrorDetail {
  readonly message: string;
  readonly code?: string;
}

export interface CreateDbOptions {
  /** 空闲连接被服务端断开等池级错误；日志不得含连接串或 Client 对象。 */
  readonly onPoolError?: (detail: PoolErrorDetail) => void;
}

function poolOptionsForUrl(url: string): pg.PoolConfig {
  const { connectionString, searchPath } = splitSchemaFromDatabaseUrl(url);
  const config: pg.PoolConfig = {
    connectionString,
    max: 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  };
  if (searchPath !== null) {
    config.options = `-c search_path=${searchPath}`;
  }
  return config;
}

export function createDb(databaseUrl: string, options: CreateDbOptions = {}): Db {
  const pool = new pg.Pool(poolOptionsForUrl(databaseUrl));

  pool.on('error', (error: Error) => {
    const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
    options.onPoolError?.({ message: error.message, code });
  });

  async function query<Row extends pg.QueryResultRow>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<DbQueryResult<Row>> {
    const result = await pool.query<Row>(sql, params as unknown[] | undefined);
    return { rows: result.rows, rowCount: result.rowCount };
  }

  async function transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    let releaseAsBroken = false;
    let txClosed = false;
    try {
      await client.query('BEGIN');
      const tx: Db = {
        query: async <Row extends pg.QueryResultRow>(sql: string, params?: readonly unknown[]) => {
          if (txClosed) {
            throw new Error('事务已结束，不能继续查询');
          }
          const result = await client.query<Row>(sql, params as unknown[] | undefined);
          return { rows: result.rows, rowCount: result.rowCount };
        },
        transaction: async () => {
          throw new Error('不支持嵌套事务');
        },
        close: async () => {
          throw new Error('不能在事务回调里关闭连接池');
        },
      };
      try {
        const value = await fn(tx);
        txClosed = true;
        await client.query('COMMIT');
        return value;
      } catch (error) {
        txClosed = true;
        try {
          await client.query('ROLLBACK');
        } catch {
          releaseAsBroken = true;
        }
        throw error;
      }
    } finally {
      client.release(releaseAsBroken);
    }
  }

  return {
    query,
    transaction,
    close: async () => {
      await pool.end();
    },
  };
}