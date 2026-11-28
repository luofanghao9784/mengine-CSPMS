import pg from 'pg';

import { splitSchemaFromDatabaseUrl } from '../db/target.ts';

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

function poolOptionsForUrl(url: string): pg.PoolConfig {
  const { connectionString, searchPath } = splitSchemaFromDatabaseUrl(url);
  const config: pg.PoolConfig = { connectionString };
  if (searchPath !== null) {
    config.options = `-c search_path=${searchPath}`;
  }
  return config;
}

export function createDb(databaseUrl: string): Db {
  const pool = new pg.Pool(poolOptionsForUrl(databaseUrl));

  async function query<Row extends pg.QueryResultRow>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<DbQueryResult<Row>> {
    const result = await pool.query<Row>(sql, params as unknown[] | undefined);
    return { rows: result.rows, rowCount: result.rowCount };
  }

  async function transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const tx: Db = {
        query: async <Row extends pg.QueryResultRow>(sql: string, params?: readonly unknown[]) => {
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
        await client.query('COMMIT');
        return value;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    } finally {
      client.release();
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