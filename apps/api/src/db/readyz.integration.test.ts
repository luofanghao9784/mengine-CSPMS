/**
 * `/readyz` 与真实 PostgreSQL 的端到端用例（F-13）。
 *
 * 覆盖验收表第 4 条的两种真实情况：
 *   - 库可连：200，`checks.database` 为 up；
 *   - 库不可连：503，统一错误格式 `{ code, message, requestId }`，响应里不含连接串。
 *
 * 没有可用测试库时不注册这一组，改为注册一条说明原因的用例。
 */

import { afterEach, describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
import { registerDatabaseSuite } from './test-support.ts';
import { withSchema } from './test-database.ts';

const TEST_ENV: ApiEnv = {
  APP_ENV: 'test',
  PORT: 3100,
  HOST: '127.0.0.1',
  LOG_LEVEL: 'trace',
  // F-17 引入的必填项；这里只需要能通过校验的假值，与令牌/口令哈希无关。
  TOKEN_SECRET: '测试-假签名密钥-0123456789abcdefghijklmnopqrstuvwxyz',
  TOKEN_TTL_SECONDS: 3600,
  TOKEN_REMEMBER_TTL_SECONDS: 604_800,
  TOKEN_CLOCK_TOLERANCE_SECONDS: 0,
  PASSWORD_HASH_MEMORY_COST_KIB: 19_456,
  PASSWORD_HASH_TIME_COST: 2,
  PASSWORD_HASH_PARALLELISM: 1,
  LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES: 5,
  LOGIN_RATE_LIMIT_PHONE_WINDOW_SECONDS: 900,
  LOGIN_RATE_LIMIT_PHONE_LOCK_SECONDS: 900,
  LOGIN_RATE_LIMIT_IP_MAX_FAILURES: 20,
  LOGIN_RATE_LIMIT_IP_WINDOW_SECONDS: 900,
  LOGIN_RATE_LIMIT_IP_LOCK_SECONDS: 900,
  TRUST_PROXY: '127.0.0.1',
  FILE_STORAGE_DIR: DEFAULT_FILE_STORAGE_DIR,
  FILE_MAX_BYTES: DEFAULT_FILE_MAX_BYTES,
  FILE_BATCH_MAX_BYTES: DEFAULT_FILE_BATCH_MAX_BYTES,
};

let current: AppHandle | null = null;

afterEach(async () => {
  if (current !== null) {
    await current.app.close();
    await current.database.close();
    await current.appDb?.close();
    current = null;
  }
});

/** 起一个只用于 `/readyz` 的应用实例；日志写到内存，避免污染测试输出。 */
function makeApp(databaseUrl: string): { handle: AppHandle; logText: () => string } {
  let text = '';
  const handle = buildApp({
    env: { ...TEST_ENV, DATABASE_URL: databaseUrl },
    sink: {
      write: (chunk) => {
        text += chunk;
      },
    },
  });
  current = handle;
  return { handle, logText: () => text };
}

describe('需要真实数据库：GET /readyz', () => {
  registerDatabaseSuite('readyz 的数据库连通检查', (database) => {
    const schema = `${database.schema}_readyz`;

    it('库可连时返回 200，checks.database 为 up', async () => {
      const { handle } = makeApp(withSchema(database.config.migrationUrl, schema));

      const response = await handle.app.inject({ method: 'GET', url: '/readyz' });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ status: string; checks: Record<string, string> }>();
      expect(body.status).toBe('ready');
      expect(body.checks['database']).toBe('up');
    });

    it('库不可连时返回 503 统一错误格式，且不泄漏连接串', async () => {
      // 指向一个没有监听的端口：连接必然失败，但主机与库名保持真实格式。
      const target = new URL(database.config.migrationUrl);
      target.port = '1';
      const { handle, logText } = makeApp(target.toString());

      const response = await handle.app.inject({
        method: 'GET',
        url: '/readyz',
        headers: { 'x-request-id': 'readyz-real-down' },
      });

      expect(response.statusCode).toBe(503);
      const body = response.json<{ code: string; message: string; requestId: string }>();
      expect(body.code).toBe('DATABASE_UNAVAILABLE');
      expect(body.requestId).toBe('readyz-real-down');

      // 响应与日志都不能出现连接串里的密码或库名。
      const password = target.password;
      expect(password).not.toBe('');
      expect(response.body).not.toContain(password);
      expect(response.body).not.toContain(database.config.target.database);
      expect(logText()).not.toContain(password);
    });
  });
});
