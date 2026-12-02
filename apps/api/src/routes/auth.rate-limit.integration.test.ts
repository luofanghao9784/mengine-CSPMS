/**
 * F-19 登录失败限流与停用竞态集成用例。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  DATABASE_INTEGRATION_TIMEOUT_MS,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import { createDb } from '../data/db.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import * as usersData from '../data/users.ts';
import { createUser } from '../data/users.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
import {
  hashPhoneForRateLimit,
  setLoginRateLimitNowForTests,
} from '../session/rate-limit.ts';

const TEST_PASSWORD = '测试-口令-仅用例';
const TEST_PASSWORD_NEW = '测试-新口令-仅用例';

const STRICT_RATE_ENV: ApiEnv = {
  APP_ENV: 'test',
  PORT: 3100,
  HOST: '127.0.0.1',
  LOG_LEVEL: 'trace',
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

const FAST_RATE_ENV: ApiEnv = {
  ...STRICT_RATE_ENV,
  LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES: 3,
  LOGIN_RATE_LIMIT_PHONE_LOCK_SECONDS: 120,
  LOGIN_RATE_LIMIT_IP_MAX_FAILURES: 4,
  LOGIN_RATE_LIMIT_IP_LOCK_SECONDS: 120,
};

/**
 * 改密 IP 维度用例：账号上限保持 5，IP 上限压到 2。
 * 这样两次不同账号的错旧密码就能证明「锁的是来源 IP，而不是某个账号」。
 */
const CHANGE_IP_RATE_ENV: ApiEnv = {
  ...STRICT_RATE_ENV,
  LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES: 5,
  LOGIN_RATE_LIMIT_IP_MAX_FAILURES: 2,
  LOGIN_RATE_LIMIT_IP_LOCK_SECONDS: 120,
};

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  return url;
}

function stripRequestId(body: Record<string, unknown>): Record<string, unknown> {
  const { requestId: _ignored, ...rest } = body;
  return rest;
}

afterEach(() => {
  setLoginRateLimitNowForTests(null, 'test');
  vi.restoreAllMocks();
});

describe('F-19 登录限流', () => {
  registerDatabaseSuite('登录失败限流', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(
      schemaSuffix: string,
      env: ApiEnv,
      setup: (dbUrl: string, phone: string, phone2?: string) => Promise<void>,
      run: (ctx: {
        app: ReturnType<typeof buildApp>['app'];
        db: ReturnType<typeof createDb>;
        phone: string;
        phone2: string;
      }) => Promise<void>,
    ): Promise<void> {
      const schema = `${config.schema}_${schemaSuffix}`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const db = createDb(url);
      const phone = `1000000${Math.floor(10000 + Math.random() * 89999)}`;
      const phone2 = `1000000${Math.floor(10000 + Math.random() * 89999)}`;
      const handle = buildApp({ env, db, sink: { write: () => {} } });
      await handle.app.ready();
      try {
        await setup(url, phone, phone2);
        await run({ app: handle.app, db, phone, phone2 });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    }

    it(
      '同一电话号失败 5 次后第 6 次 429（即便口令正确）',
      async () => {
        await withHarness(
          'phone_lock',
          STRICT_RATE_ENV,
          async (dbUrl, phone) => {
            const db = createDb(dbUrl);
            try {
              const hash = await hashPassword(TEST_PASSWORD);
              await createUser(db, { phone, displayName: '测试-限流（演示）', passwordHash: hash });
            } finally {
              await db.close();
            }
          },
          async ({ app, phone }) => {
            for (let attempt = 0; attempt < 5; attempt += 1) {
              const res = await app.inject({
                method: 'POST',
                url: '/auth/login',
                payload: { phone, password: '测试-错误口令' },
              });
              expect(res.statusCode).toBe(401);
              expect(res.json<{ code: string }>().code).toBe('INVALID_CREDENTIALS');
            }
            const blocked = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone, password: TEST_PASSWORD },
            });
            expect(blocked.statusCode).toBe(429);
            expect(blocked.json<{ code: string }>().code).toBe('LOGIN_RATE_LIMITED');
            expect(blocked.json<{ message: string }>().message).toBe('尝试次数过多，请稍后再试');
            const retryAfter = Number(blocked.headers['retry-after']);
            expect(retryAfter).toBeGreaterThanOrEqual(1);
            expect(retryAfter).toBeLessThanOrEqual(STRICT_RATE_ENV.LOGIN_RATE_LIMIT_PHONE_LOCK_SECONDS);
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '假时钟推过锁定期后可正常登录',
      async () => {
        let startMs = Date.now();
        setLoginRateLimitNowForTests(() => new Date(startMs), 'test');

        await withHarness(
          'clock_unlock',
          FAST_RATE_ENV,
          async (dbUrl, phone) => {
            const db = createDb(dbUrl);
            try {
              const hash = await hashPassword(TEST_PASSWORD);
              await createUser(db, { phone, displayName: '测试-时钟（演示）', passwordHash: hash });
            } finally {
              await db.close();
            }
          },
          async ({ app, phone }) => {
            for (let attempt = 0; attempt < 3; attempt += 1) {
              await app.inject({
                method: 'POST',
                url: '/auth/login',
                payload: { phone, password: '测试-错' },
              });
            }
            const locked = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone, password: TEST_PASSWORD },
            });
            expect(locked.statusCode).toBe(429);

            startMs += 121_000;
            const ok = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone, password: TEST_PASSWORD },
            });
            expect(ok.statusCode).toBe(200);
            expect(ok.json<{ token: string }>().token.length).toBeGreaterThan(10);
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '成功登录后该电话号失败计数清零',
      async () => {
        await withHarness(
          'clear_phone',
          STRICT_RATE_ENV,
          async (dbUrl, phone) => {
            const db = createDb(dbUrl);
            try {
              const hash = await hashPassword(TEST_PASSWORD);
              await createUser(db, { phone, displayName: '测试-清零（演示）', passwordHash: hash });
            } finally {
              await db.close();
            }
          },
          async ({ app, db, phone }) => {
            await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone, password: '测试-错' },
            });
            const digest = hashPhoneForRateLimit(phone);
            const before = await db.query<{ fail_count: number }>(
              `SELECT fail_count FROM login_attempts WHERE key_type = 'phone' AND key_value = $1`,
              [digest],
            );
            expect(before.rows[0]?.fail_count).toBe(1);

            const login = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone, password: TEST_PASSWORD },
            });
            expect(login.statusCode).toBe(200);

            const after = await db.query(`SELECT 1 FROM login_attempts WHERE key_type = 'phone' AND key_value = $1`, [
              digest,
            ]);
            expect(after.rowCount).toBe(0);
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '一个电话号被锁不影响另一电话号登录',
      async () => {
        await withHarness(
          'phone_isolate',
          STRICT_RATE_ENV,
          async (dbUrl, phone, phone2) => {
            const db = createDb(dbUrl);
            try {
              const hash = await hashPassword(TEST_PASSWORD);
              await createUser(db, { phone, displayName: '测试-A（演示）', passwordHash: hash });
              await createUser(db, {
                phone: phone2 ?? '10000008888',
                displayName: '测试-B（演示）',
                passwordHash: hash,
              });
            } finally {
              await db.close();
            }
          },
          async ({ app, phone, phone2 }) => {
            for (let attempt = 0; attempt < 5; attempt += 1) {
              await app.inject({
                method: 'POST',
                url: '/auth/login',
                payload: { phone, password: '测试-错' },
              });
            }
            const blocked = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone, password: TEST_PASSWORD },
            });
            expect(blocked.statusCode).toBe(429);

            const other = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone: phone2, password: TEST_PASSWORD },
            });
            expect(other.statusCode).toBe(200);
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '同一来源 20 次失败后锁定，另一来源不受影响',
      async () => {
        const ipA = '10.11.12.13';
        const ipB = '10.11.12.14';

        await withHarness(
          'ip_lock',
          { ...FAST_RATE_ENV, LOGIN_RATE_LIMIT_IP_MAX_FAILURES: 4 },
          async () => {},
          async ({ app }) => {
            for (let attempt = 0; attempt < 4; attempt += 1) {
              const res = await app.inject({
                method: 'POST',
                url: '/auth/login',
                remoteAddress: ipA,
                payload: { phone: `10000009${100 + attempt}`, password: '测试-错' },
              });
              expect(res.statusCode).toBe(401);
            }
            const blocked = await app.inject({
              method: 'POST',
              url: '/auth/login',
              remoteAddress: ipA,
              payload: { phone: '10000009999', password: '任意' },
            });
            expect(blocked.statusCode).toBe(429);
            expect(blocked.json<{ code: string }>().code).toBe('LOGIN_RATE_LIMITED');

            const other = await app.inject({
              method: 'POST',
              url: '/auth/login',
              remoteAddress: ipB,
              payload: { phone: '10000008888', password: '测试-错' },
            });
            expect(other.statusCode).toBe(401);
            expect(other.json<{ code: string }>().code).toBe('INVALID_CREDENTIALS');
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '不存在与存在电话号：锁定前后状态码、错误码、文案一致',
      async () => {
        await withHarness(
          'unknown_same',
          FAST_RATE_ENV,
          async (dbUrl, phone) => {
            const db = createDb(dbUrl);
            try {
              const hash = await hashPassword(TEST_PASSWORD);
              await createUser(db, { phone, displayName: '测试-存在（演示）', passwordHash: hash });
            } finally {
              await db.close();
            }
          },
          async ({ app, phone }) => {
            const unknown = '10000007777';

            for (const target of [phone, unknown]) {
              for (let attempt = 0; attempt < 3; attempt += 1) {
                await app.inject({
                  method: 'POST',
                  url: '/auth/login',
                  payload: { phone: target, password: '测试-错' },
                });
              }
            }

            const knownLocked = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone, password: TEST_PASSWORD },
            });
            const unknownLocked = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone: unknown, password: '测试-任意' },
            });
            expect(knownLocked.statusCode).toBe(429);
            expect(unknownLocked.statusCode).toBe(429);
            expect(stripRequestId(knownLocked.json())).toEqual(stripRequestId(unknownLocked.json()));
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'login_attempts 中不含电话号明文',
      async () => {
        await withHarness(
          'no_plain_phone',
          STRICT_RATE_ENV,
          async (dbUrl, phone) => {
            const db = createDb(dbUrl);
            try {
              const hash = await hashPassword(TEST_PASSWORD);
              await createUser(db, { phone, displayName: '测试-摘要（演示）', passwordHash: hash });
            } finally {
              await db.close();
            }
          },
          async ({ app, db, phone }) => {
            await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone, password: '测试-错' },
            });
            const rows = await db.query<{ key_type: string; key_value: string }>(
              `SELECT key_type, key_value FROM login_attempts`,
            );
            expect(rows.rows.length).toBeGreaterThan(0);
            for (const row of rows.rows) {
              expect(row.key_value).not.toBe(phone);
              if (row.key_type === 'phone') {
                expect(row.key_value).toMatch(/^[a-f0-9]{64}$/u);
                expect(row.key_value).toBe(hashPhoneForRateLimit(phone));
              }
            }
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '登录中途被停用：403 ACCOUNT_DISABLED，不签发令牌',
      async () => {
        const realFind = usersData.findCredentialByPhone;
        let callIndex = 0;

        vi.spyOn(usersData, 'findCredentialByPhone').mockImplementation(async (db, p) => {
          callIndex += 1;
          const row = await realFind(db, p);
          if (callIndex === 2 && row !== null) {
            return { ...row, isActive: false };
          }
          return row;
        });

        await withHarness(
          'mid_disable',
          STRICT_RATE_ENV,
          async (dbUrl, phone) => {
            const db = createDb(dbUrl);
            try {
              const hash = await hashPassword(TEST_PASSWORD);
              await createUser(db, { phone, displayName: '测试-竞态（演示）', passwordHash: hash });
            } finally {
              await db.close();
            }
          },
          async ({ app, phone }) => {
            const res = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone, password: TEST_PASSWORD },
            });
            expect(res.statusCode).toBe(403);
            expect(res.json<{ code: string }>().code).toBe('ACCOUNT_DISABLED');
            expect(res.body).not.toMatch(/"token"\s*:/u);
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '双向：被限流即使口令正确也登录不了 / 未限流账号正常登录',
      async () => {
        await withHarness(
          'bidir_rate',
          STRICT_RATE_ENV,
          async (dbUrl, phone, phone2) => {
            const db = createDb(dbUrl);
            try {
              const hash = await hashPassword(TEST_PASSWORD);
              await createUser(db, { phone, displayName: '测试-限流A', passwordHash: hash });
              await createUser(db, {
                phone: phone2 ?? '10000006666',
                displayName: '测试-限流B',
                passwordHash: hash,
              });
            } finally {
              await db.close();
            }
          },
          async ({ app, phone, phone2 }) => {
            for (let attempt = 0; attempt < 5; attempt += 1) {
              await app.inject({
                method: 'POST',
                url: '/auth/login',
                payload: { phone, password: '测试-错' },
              });
            }
            const denied = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone, password: TEST_PASSWORD },
            });
            expect(denied.statusCode).toBe(429);
            expect(denied.json<{ code: string }>().code).toBe('LOGIN_RATE_LIMITED');

            const allowed = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone: phone2, password: TEST_PASSWORD },
            });
            expect(allowed.statusCode).toBe(200);
            expect(allowed.json<{ token: string }>().token.length).toBeGreaterThan(10);
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'trustProxy 127.0.0.1：经反代的两路 X-Forwarded-For 独立计数，一路锁不影响另一路',
      async () => {
        const clientIpA = '203.0.113.9';
        const clientIpB = '198.51.100.2';

        await withHarness(
          'trust_proxy_split',
          { ...FAST_RATE_ENV, LOGIN_RATE_LIMIT_IP_MAX_FAILURES: 4, TRUST_PROXY: '127.0.0.1' },
          async () => {},
          async ({ app }) => {
            for (let attempt = 0; attempt < 4; attempt += 1) {
              await app.inject({
                method: 'POST',
                url: '/auth/login',
                remoteAddress: '127.0.0.1',
                headers: { 'x-forwarded-for': clientIpA },
                payload: { phone: `10000005${attempt}`, password: '测试-错' },
              });
            }
            const blockedA = await app.inject({
              method: 'POST',
              url: '/auth/login',
              remoteAddress: '127.0.0.1',
              headers: { 'x-forwarded-for': clientIpA },
              payload: { phone: '10000005999', password: '测试-任意' },
            });
            expect(blockedA.statusCode).toBe(429);

            const stillB = await app.inject({
              method: 'POST',
              url: '/auth/login',
              remoteAddress: '127.0.0.1',
              headers: { 'x-forwarded-for': clientIpB },
              payload: { phone: '10000005888', password: '测试-错' },
            });
            expect(stillB.statusCode).toBe(401);
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '非信任反代套接字伪造 X-Forwarded-For 不改变 IP 计数键',
      async () => {
        const socketIp = '203.0.113.50';
        const forgedClient = '198.51.100.99';

        await withHarness(
          'trust_proxy_forge',
          { ...FAST_RATE_ENV, LOGIN_RATE_LIMIT_IP_MAX_FAILURES: 4, TRUST_PROXY: '127.0.0.1' },
          async () => {},
          async ({ app, db }) => {
            for (let attempt = 0; attempt < 4; attempt += 1) {
              const res = await app.inject({
                method: 'POST',
                url: '/auth/login',
                remoteAddress: socketIp,
                headers: { 'x-forwarded-for': forgedClient },
                payload: { phone: `10000004${attempt}`, password: '测试-错' },
              });
              expect(res.statusCode).toBe(401);
            }
            const ipRows = await db.query<{ key_value: string; fail_count: number }>(
              `SELECT key_value, fail_count FROM login_attempts WHERE key_type = 'ip'`,
            );
            expect(ipRows.rows).toHaveLength(1);
            expect(ipRows.rows[0]?.key_value).toBe(socketIp);
            expect(ipRows.rows[0]?.fail_count).toBe(4);
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '30 路并发首次失败：无 500，电话号计数恰为 30',
      async () => {
        // 阈值须大于并发数：达阈值后先闸门 429，不再 recordLoginFailure，此处专测 UPSERT 原子性。
        const concurrentEnv: ApiEnv = {
          ...STRICT_RATE_ENV,
          LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES: 50,
          LOGIN_RATE_LIMIT_IP_MAX_FAILURES: 50,
        };
        await withHarness(
          'concurrent_30',
          concurrentEnv,
          async (dbUrl, phone) => {
            const db = createDb(dbUrl);
            try {
              const hash = await hashPassword(TEST_PASSWORD);
              await createUser(db, { phone, displayName: '测试-并发（演示）', passwordHash: hash });
            } finally {
              await db.close();
            }
          },
          async ({ app, db, phone }) => {
            const results = await Promise.all(
              Array.from({ length: 30 }, () =>
                app.inject({
                  method: 'POST',
                  url: '/auth/login',
                  payload: { phone, password: '测试-并发错口令' },
                }),
              ),
            );
            let count401 = 0;
            let count429 = 0;
            let count500 = 0;
            for (const res of results) {
              if (res.statusCode === 500) {
                count500 += 1;
              } else if (res.statusCode === 401) {
                count401 += 1;
                expect(res.json<{ code: string }>().code).toBe('INVALID_CREDENTIALS');
              } else if (res.statusCode === 429) {
                count429 += 1;
              }
            }
            expect(count500).toBe(0);
            expect(count401 + count429).toBe(30);
            expect(count401).toBe(30);
            expect(count429).toBe(0);
            const digest = hashPhoneForRateLimit(phone);
            const row = await db.query<{ fail_count: number }>(
              `SELECT fail_count FROM login_attempts WHERE key_type = 'phone' AND key_value = $1`,
              [digest],
            );
            expect(row.rows[0]?.fail_count).toBe(30);
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  it(
      'F-94 改密限流 IP 维度：不同账号在同一 IP 连续错旧密码，会锁住该 IP（正确旧密码也拒）',
      async () => {
        await withHarness(
          'change_ip_lock',
          CHANGE_IP_RATE_ENV,
          async (dbUrl, phone, phone2) => {
            const db = createDb(dbUrl);
            try {
              const hash = await hashPassword(TEST_PASSWORD);
              await createUser(db, { phone, displayName: '测试-改密IP甲（演示）', passwordHash: hash });
              await createUser(db, { phone: phone2, displayName: '测试-改密IP乙（演示）', passwordHash: hash });
            } finally {
              await db.close();
            }
          },
          async ({ app, db, phone, phone2 }) => {
            const phone3 = nextUniqueTestPhone();
            await createUser(db, {
              phone: phone3,
              displayName: '测试-改密IP丙（演示）',
              passwordHash: await hashPassword(TEST_PASSWORD),
            });

            const tokens: string[] = [];
            for (const eachPhone of [phone, phone2, phone3]) {
              const login = await app.inject({
                method: 'POST',
                url: '/auth/login',
                payload: { phone: eachPhone, password: TEST_PASSWORD },
              });
              expect(login.statusCode).toBe(200);
              tokens.push(login.json<{ token: string }>().token);
            }

            for (const token of tokens.slice(0, 2)) {
              const wrong = await app.inject({
                method: 'POST',
                url: '/auth/change_password',
                headers: { authorization: `Bearer ${token}` },
                payload: {
                  oldPassword: '测试-错误旧口令',
                  newPassword: TEST_PASSWORD_NEW,
                  confirmPassword: TEST_PASSWORD_NEW,
                },
              });
              expect(wrong.statusCode).toBe(400);
              expect(wrong.json<{ code: string }>().code).toBe('OLD_PASSWORD_INCORRECT');
            }

            // 第三个账号自己的账号维度没有失败记录，但来源 IP 已触发 2 次上限。
            const thirdToken = tokens[2];
            if (thirdToken === undefined) {
              throw new Error('测试-缺少第三个账号令牌');
            }
            const ipLocked = await app.inject({
              method: 'POST',
              url: '/auth/change_password',
              headers: { authorization: `Bearer ${thirdToken}` },
              payload: {
                oldPassword: TEST_PASSWORD,
                newPassword: TEST_PASSWORD_NEW,
                confirmPassword: TEST_PASSWORD_NEW,
              },
            });
            expect(ipLocked.statusCode).toBe(429);
            expect(ipLocked.json<{ code: string }>().code).toBe('PASSWORD_CHANGE_RATE_LIMITED');

            const lockedIp = await db.query<{ fail_count: number; locked_until: Date | null }>(
              `SELECT fail_count, locked_until FROM login_attempts
               WHERE key_type = 'password_change_ip'`,
            );
            expect(lockedIp.rows[0]?.fail_count).toBe(2);
            expect(lockedIp.rows[0]?.locked_until).not.toBeNull();
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});