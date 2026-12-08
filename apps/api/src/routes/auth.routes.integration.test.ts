/**
 * F-18a 登录、改密与请求认证集成用例。
 */

import { SignJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../app.ts';
import {
  CURRENT_TOKEN_PAYLOAD_VERSION,
  createTokenService,
  type TokenService,
} from '../auth/token.ts';
import { passwordHashPolicyFrom, tokenServiceConfigFrom } from '../auth/config.ts';
import { hashPassword } from '../auth/password.ts';
import * as passwords from '../auth/password.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  DATABASE_INTEGRATION_TIMEOUT_MS,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import { createDb } from '../data/db.ts';
import { createUser, deactivateUser, findCredentialByPhone } from '../data/users.ts';
import * as usersData from '../data/users.ts';
import { setLoginRateLimitNowForTests } from '../session/rate-limit.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';

const TEST_PASSWORD = '测试-口令-仅用例';
const TEST_PASSWORD_NEW = '测试-新口令-仅用例';
const LOW_COST_POLICY = {
  memoryCost: 8_192,
  timeCost: 1,
  parallelism: 1,
  outputLen: 32,
} as const;

const BASE_ENV: ApiEnv = {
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

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  return url;
}

function stripRequestId(body: Record<string, unknown>): Record<string, unknown> {
  const { requestId: _ignored, ...rest } = body;
  return rest;
}

/** PC-3：给指定测试账号补一条公司成员关系，避免被「无任何公司/项目关系」门闸拦截。 */
async function grantCompanyMembership(
  db: ReturnType<typeof createDb>,
  userId: string,
): Promise<void> {
  const role = await db.query<{ id: string }>(
    `SELECT id FROM roles WHERE code = 'company_user' LIMIT 1`,
  );
  const roleId = role.rows[0]?.id;
  if (roleId === undefined) {
    throw new Error('测试-登录成员关系准备失败：缺少 company_user 角色');
  }
  const tenant = await db.query<{ id: string }>(
    `INSERT INTO tenants (name) VALUES ('测试-登录成员关系（演示）') RETURNING id`,
  );
  const tenantId = tenant.rows[0]?.id;
  if (tenantId === undefined) {
    throw new Error('测试-登录成员关系准备失败：公司未创建');
  }
  await db.query(
    `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id)
     VALUES ($1, $2, 'staff', $3)`,
    [tenantId, userId, roleId],
  );
}

/** PC-3：本文件既有用例代表普通业务账号，统一补公司成员关系；平台管理员保持无成员记录。 */
async function grantDefaultCompanyMemberships(db: ReturnType<typeof createDb>): Promise<void> {
  const role = await db.query<{ id: string }>(
    `SELECT id FROM roles WHERE code = 'company_user' LIMIT 1`,
  );
  const roleId = role.rows[0]?.id;
  if (roleId === undefined) {
    throw new Error('测试-登录默认归属准备失败：缺少 company_user 角色');
  }
  const tenant = await db.query<{ id: string }>(
    `INSERT INTO tenants (name) VALUES ('测试-登录默认归属（演示）') RETURNING id`,
  );
  const tenantId = tenant.rows[0]?.id;
  if (tenantId === undefined) {
    throw new Error('测试-登录默认归属准备失败：公司未创建');
  }
  await db.query(
    `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id)
     SELECT $1, u.id, 'staff', $2
     FROM users u
     WHERE u.is_platform_admin = FALSE
       AND NOT EXISTS (SELECT 1 FROM tenant_members tm WHERE tm.user_id = u.id)`,
    [tenantId, roleId],
  );
}

afterEach(() => {
  setLoginRateLimitNowForTests(null, 'test');
});

describe('F-18a 鉴权路由', () => {
  registerDatabaseSuite('登录与改密', (database: DatabaseSuite) => {
    const { config } = database;

    async function withUserHarness(
      schemaSuffix: string,
      setup: (dbUrl: string, phone: string) => Promise<void>,
      run: (ctx: {
        app: ReturnType<typeof buildApp>['app'];
        db: ReturnType<typeof createDb>;
        dbUrl: string;
        phone: string;
        tokenService: TokenService;
        logs: () => string;
      }) => Promise<void>,
      testPhone?: string,
    ): Promise<void> {
      const schema = `${config.schema}_${schemaSuffix}`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const db = createDb(url);
      const phone = testPhone ?? `1000000${Math.floor(10000 + Math.random() * 89999)}`;
      let logBuffer = '';
      const handle = buildApp({
        env: BASE_ENV,
        db,
        sink: { write: (chunk) => { logBuffer += chunk; } },
      });
      await handle.app.ready();
      try {
        await setup(url, phone);
        await grantDefaultCompanyMemberships(db);
        await run({
          app: handle.app,
          db,
          dbUrl: url,
          phone,
          tokenService: createTokenService(tokenServiceConfigFrom(BASE_ENV)),
          logs: () => logBuffer,
        });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    }

    it(
      '正确凭据 → 200，token 含 tv 且等于用户版本',
      async () => {
        await withUserHarness('login_ok', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            await createUser(db, { phone, displayName: '测试-登录（演示）', passwordHash: hash });
          } finally {
            await db.close();
          }
        }, async ({ app, phone, tokenService }) => {
          const response = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          expect(response.statusCode).toBe(200);
          const body = response.json<{
            token: string;
            expiresAt: string;
            user: { id: string; displayName: string };
          }>();
          expect(body.user.displayName).toBe('测试-登录（演示）');
          expect(body.token.length).toBeGreaterThan(20);
          expect(JSON.stringify(body)).not.toMatch(/password_hash|argon2/u);
          const payload = await tokenService.verify(body.token);
          expect(payload.tv).toBe(0);
          expect(payload.ver).toBe(CURRENT_TOKEN_PAYLOAD_VERSION);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '登录与改密的请求体不合法 → 400 通用校验文案',
      async () => {
        await withUserHarness('invalid_body', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            await createUser(db, { phone, displayName: '测试-校验文案（演示）', passwordHash: hash });
          } finally {
            await db.close();
          }
        }, async ({ app, phone }) => {
          const badLogin = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone },
          });
          expect(badLogin.statusCode).toBe(400);
          expect(badLogin.json<{ code: string; message: string }>().code).toBe('INVALID_REQUEST');
          expect(badLogin.json<{ message: string }>().message).toBe('有字段未填写或格式错误！');

          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          const token = login.json<{ token: string }>().token;
          const badChange = await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: { authorization: `Bearer ${token}` },
            payload: {},
          });
          expect(badChange.statusCode).toBe(400);
          expect(badChange.json<{ code: string; message: string }>().code).toBe('INVALID_REQUEST');
          expect(badChange.json<{ message: string }>().message).toBe('有字段未填写或格式错误！');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'remember=true 使用记住登录有效期；缺省或 false 使用普通有效期',
      async () => {
        await withUserHarness('login_remember', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            await createUser(db, { phone, displayName: '测试-记住登录（演示）', passwordHash: hash });
          } finally {
            await db.close();
          }
        }, async ({ app, phone, db, tokenService }) => {
          const cases = [
            { remember: true, ttl: BASE_ENV.TOKEN_REMEMBER_TTL_SECONDS },
            { remember: false, ttl: BASE_ENV.TOKEN_TTL_SECONDS },
            { remember: undefined, ttl: BASE_ENV.TOKEN_TTL_SECONDS },
          ] as const;

          for (const entry of cases) {
            const payload =
              entry.remember === undefined
                ? { phone, password: TEST_PASSWORD }
                : { phone, password: TEST_PASSWORD, remember: entry.remember };
            const response = await app.inject({ method: 'POST', url: '/auth/login', payload });
            expect(response.statusCode).toBe(200);
            const body = response.json<{ token: string; expiresAt: string }>();
            const token = await tokenService.verify(body.token);
            expect(token.exp - token.iat).toBe(entry.ttl);
            expect(new Date(body.expiresAt).getTime()).toBe(token.exp * 1000);

            const session = await db.query<{ expires_at: Date }>(
              `SELECT expires_at FROM auth_sessions WHERE id = $1`,
              [token.sid],
            );
            expect(session.rows[0]?.expires_at.getTime()).toBe(token.exp * 1000);
          }
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '登录建会话；登出只吊销当前令牌，同用户另一令牌与其他用户不受影响',
      async () => {
        await withUserHarness('logout_scope', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            await createUser(db, { phone, displayName: '测试-登出范围（演示）', passwordHash: hash });
          } finally {
            await db.close();
          }
        }, async ({ app, phone, db, tokenService }) => {
          const otherPhone = `2000000${Math.floor(10000 + Math.random() * 89999)}`;
          const otherHash = await hashPassword(TEST_PASSWORD);
          const otherUser = await createUser(db, {
            phone: otherPhone,
            displayName: '测试-另一用户（演示）',
            passwordHash: otherHash,
          });
          await grantCompanyMembership(db, otherUser.id);

          const loginA1 = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          const loginA2 = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          const loginB = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone: otherPhone, password: TEST_PASSWORD },
          });
          expect(loginA1.statusCode).toBe(200);
          expect(loginA2.statusCode).toBe(200);
          expect(loginB.statusCode).toBe(200);

          const tokenA1 = loginA1.json<{ token: string }>().token;
          const tokenA2 = loginA2.json<{ token: string }>().token;
          const tokenB = loginB.json<{ token: string }>().token;
          expect(tokenA1).not.toBe(tokenA2);

          const sidA1 = (await tokenService.verify(tokenA1)).sid;
          const stored = await db.query<{ user_id: string; revoked_at: Date | null }>(
            `SELECT user_id, revoked_at FROM auth_sessions WHERE id = $1`,
            [sidA1],
          );
          expect(stored.rows[0]?.revoked_at).toBeNull();
          expect(stored.rows[0]?.user_id).not.toBe(otherUser.id);

          const meBefore = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${tokenA1}` },
          });
          expect(meBefore.statusCode).toBe(200);

          const logoutA1 = await app.inject({
            method: 'POST',
            url: '/auth/logout',
            headers: { authorization: `Bearer ${tokenA1}` },
          });
          expect(logoutA1.statusCode).toBe(204);

          const revoked = await db.query<{ revoked_at: Date | null }>(
            `SELECT revoked_at FROM auth_sessions WHERE id = $1`,
            [sidA1],
          );
          expect(revoked.rows[0]?.revoked_at).not.toBeNull();

          const meA1 = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${tokenA1}` },
          });
          expect(meA1.statusCode).toBe(401);
          expect(meA1.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

          const meA2 = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${tokenA2}` },
          });
          expect(meA2.statusCode).toBe(200);

          const meB = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${tokenB}` },
          });
          expect(meB.statusCode).toBe(200);

          const logoutAgain = await app.inject({
            method: 'POST',
            url: '/auth/logout',
            headers: { authorization: `Bearer ${tokenA1}` },
          });
          expect(logoutAgain.statusCode).toBe(401);
          expect(logoutAgain.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '旧版本令牌与缺 sid 的令牌 → 401 UNAUTHENTICATED',
      async () => {
        let userId = '';
        await withUserHarness('token_version_3', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            const user = await createUser(db, { phone, displayName: '测试-旧版本（演示）', passwordHash: hash });
            userId = user.id;
          } finally {
            await db.close();
          }
        }, async ({ app }) => {
          const now = Math.floor(Date.now() / 1000);
          const secret = new TextEncoder().encode(BASE_ENV.TOKEN_SECRET);

          const oldVer2 = await new SignJWT({ ver: 2, tv: 0 })
            .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
            .setSubject(userId)
            .setIssuedAt(now)
            .setExpirationTime(now + 3600)
            .sign(secret);
          const missingSid = await new SignJWT({ ver: CURRENT_TOKEN_PAYLOAD_VERSION, tv: 0 })
            .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
            .setSubject(userId)
            .setIssuedAt(now)
            .setExpirationTime(now + 3600)
            .sign(secret);
          const oldVer2WithSid = await new SignJWT({
            ver: 2,
            tv: 0,
            sid: '00000000-0000-4000-8000-0000000000b1',
          })
            .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
            .setSubject(userId)
            .setIssuedAt(now)
            .setExpirationTime(now + 3600)
            .sign(secret);

          for (const token of [oldVer2, missingSid, oldVer2WithSid]) {
            const res = await app.inject({
              method: 'GET',
              url: '/auth/me',
              headers: { authorization: `Bearer ${token}` },
            });
            expect(res.statusCode).toBe(401);
            expect(res.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
          }
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '会话过期 → 401，日志 authFailureCode 为 SESSION_EXPIRED 且不含令牌',
      async () => {
        await withUserHarness('session_expired', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            await createUser(db, { phone, displayName: '测试-会话过期（演示）', passwordHash: hash });
          } finally {
            await db.close();
          }
        }, async ({ app, phone, db, tokenService, logs }) => {
          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          const token = login.json<{ token: string }>().token;
          const sid = (await tokenService.verify(token)).sid;
          await db.query(
            `UPDATE auth_sessions SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1`,
            [sid],
          );

          const me = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(me.statusCode).toBe(401);
          expect(me.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
          const text = logs();
          expect(text).toContain('"authFailureCode":"SESSION_EXPIRED"');
          expect(text).not.toContain(token);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '登出后旧令牌失败日志 authFailureCode 为 SESSION_REVOKED 且不含令牌',
      async () => {
        await withUserHarness('session_revoked_log', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            await createUser(db, { phone, displayName: '测试-登出日志（演示）', passwordHash: hash });
          } finally {
            await db.close();
          }
        }, async ({ app, phone, logs }) => {
          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          const token = login.json<{ token: string }>().token;
          const logout = await app.inject({
            method: 'POST',
            url: '/auth/logout',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(logout.statusCode).toBe(204);

          const me = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(me.statusCode).toBe(401);
          const text = logs();
          expect(text).toContain('"authFailureCode":"SESSION_REVOKED"');
          expect(text).not.toContain(token);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '错误密码与不存在账号 → 401，响应体除 requestId 外相同',
      async () => {
        let knownPhone = '';
        await withUserHarness('login_401', async (dbUrl, phone) => {
          knownPhone = phone;
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            await createUser(db, { phone, displayName: '测试-对比', passwordHash: hash });
          } finally {
            await db.close();
          }
        }, async ({ app, phone }) => {
          const wrongPassword = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: '测试-错误口令' },
          });
          const unknownUser = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone: '10000009999', password: '测试-错误口令' },
          });
          expect(wrongPassword.statusCode).toBe(401);
          expect(unknownUser.statusCode).toBe(401);
          expect(wrongPassword.json<{ code: string; message: string }>().code).toBe('INVALID_CREDENTIALS');
          expect(unknownUser.json<{ code: string; message: string }>().code).toBe('INVALID_CREDENTIALS');
          expect(wrongPassword.json<{ message: string }>().message).toBe(
            '未能获取您的权限信息，请确认用户名或密码是否正确',
          );
          expect(unknownUser.json<{ message: string }>().message).toBe(
            '未能获取您的权限信息，请确认用户名或密码是否正确',
          );
          expect(stripRequestId(wrongPassword.json())).toEqual(stripRequestId(unknownUser.json()));
          expect(knownPhone).toBe(phone);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '停用账号：正确密码 403，错误密码 401',
      async () => {
        await withUserHarness('disabled', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            const user = await createUser(db, { phone, displayName: '测试-停用', passwordHash: hash });
            await deactivateUser(db, user.id);
          } finally {
            await db.close();
          }
        }, async ({ app, phone }) => {
          const disabledOk = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          const disabledBad = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: '测试-错误' },
          });
          expect(disabledOk.statusCode).toBe(403);
          expect(disabledOk.json<{ code: string }>().code).toBe('ACCOUNT_DISABLED');
          expect(disabledBad.statusCode).toBe(401);
          expect(disabledBad.json<{ code: string }>().code).toBe('INVALID_CREDENTIALS');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '无令牌 / Bearer 格式错 / 过期 / 篡改 / 错密钥 / alg none / ver=1 → 401 UNAUTHENTICATED',
      async () => {
        await withUserHarness('auth_401', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            await createUser(db, { phone, displayName: '测试-认证', passwordHash: hash });
          } finally {
            await db.close();
          }
        }, async ({ app, phone }) => {
          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          const goodToken = login.json<{ token: string }>().token;

          const noAuth = await app.inject({ method: 'POST', url: '/auth/logout' });
          expect(noAuth.statusCode).toBe(401);
          expect(noAuth.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

          const badBearer = await app.inject({
            method: 'POST',
            url: '/auth/logout',
            headers: { authorization: '测试-非Bearer' },
          });
          expect(badBearer.statusCode).toBe(401);
          expect(badBearer.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

          const expiredService = createTokenService({
            ...tokenServiceConfigFrom(BASE_ENV),
            ttlSeconds: 1,
            now: () => Date.now() - 10_000,
          });
          const expiredSigned = await expiredService.sign('00000000-0000-4000-8000-000000000001', {
            tokenVersion: 0,
            sessionId: '00000000-0000-4000-8000-0000000000a1',
          });
          const expired = await app.inject({
            method: 'POST',
            url: '/auth/logout',
            headers: { authorization: `Bearer ${expiredSigned.token}` },
          });
          expect(expired.statusCode).toBe(401);

          const parts = goodToken.split('.');
          const tampered = `${parts[0]}.${Buffer.from('{"sub":"x","ver":2,"tv":0,"iat":1,"exp":9999999999}', 'utf8').toString('base64url')}.${parts[2]}`;
          const tamperedRes = await app.inject({
            method: 'POST',
            url: '/auth/logout',
            headers: { authorization: `Bearer ${tampered}` },
          });
          expect(tamperedRes.statusCode).toBe(401);
          expect(tamperedRes.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

          const wrongSecret = createTokenService({
            secret: '测试-另一个假密钥-zyxwvutsrqponmlkjihgfedcba9876543210',
            ttlSeconds: 3600,
          });
          const wrongKeyToken = (
            await wrongSecret.sign('00000000-0000-4000-8000-000000000001', {
              tokenVersion: 0,
              sessionId: '00000000-0000-4000-8000-0000000000a2',
            })
          ).token;
          const wrongKey = await app.inject({
            method: 'POST',
            url: '/auth/logout',
            headers: { authorization: `Bearer ${wrongKeyToken}` },
          });
          expect(wrongKey.statusCode).toBe(401);

          const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' }), 'utf8').toString('base64url');
          const payload = Buffer.from(
            JSON.stringify({ sub: 'x', ver: 2, tv: 0, iat: 1, exp: 9_999_999_999 }),
            'utf8',
          ).toString('base64url');
          const noneToken = `${header}.${payload}.`;
          const noneRes = await app.inject({
            method: 'POST',
            url: '/auth/logout',
            headers: { authorization: `Bearer ${noneToken}` },
          });
          expect(noneRes.statusCode).toBe(401);

          const oldVer = await new SignJWT({ ver: 1, tv: 0 })
            .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
            .setSubject('00000000-0000-4000-8000-000000000001')
            .setIssuedAt(Math.floor(Date.now() / 1000))
            .setExpirationTime(Math.floor(Date.now() / 1000) + 3600)
            .sign(new TextEncoder().encode(BASE_ENV.TOKEN_SECRET));
          const ver1 = await app.inject({
            method: 'POST',
            url: '/auth/logout',
            headers: { authorization: `Bearer ${oldVer}` },
          });
          expect(ver1.statusCode).toBe(401);
          expect(ver1.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it.each([
      {
        name: '普通会话在重读凭据前版本递增',
        suffix: 'pw_version_before_read',
        mutation: 'version',
        readBeforeMutation: false,
      },
      {
        name: '首登强制改密在重读凭据前被重置口令',
        suffix: 'pw_reset_before_read',
        mutation: 'reset',
        readBeforeMutation: false,
      },
      {
        name: '普通会话在重读凭据后版本递增',
        suffix: 'pw_version_after_read',
        mutation: 'version',
        readBeforeMutation: true,
      },
      {
        name: '普通会话在重读凭据后只有哈希改变',
        suffix: 'pw_hash_after_read',
        mutation: 'hash',
        readBeforeMutation: true,
      },
    ] as const)(
      'F-90-HD-6c $name → 409，保留并发变更且不签发会话',
      async ({ suffix, mutation, readBeforeMutation }) => {
        const mustChangePassword = mutation === 'reset';
        const passwordPolicy = passwordHashPolicyFrom(BASE_ENV);
        const initialHash = await hashPassword(TEST_PASSWORD, passwordPolicy);
        await withUserHarness(suffix, async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            await createUser(db, {
              phone,
              displayName: '改密并发账号（测试）',
              passwordHash: initialHash,
              mustChangePassword,
            });
          } finally {
            await db.close();
          }
        }, async ({ app, db, dbUrl, phone, tokenService }) => {
          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          expect(login.statusCode).toBe(200);
          const loginBody = login.json<{ token: string; mustChangePassword: boolean }>();
          expect(loginBody.mustChangePassword).toBe(mustChangePassword);
          const { sub: userId, sid, tv } = await tokenService.verify(loginBody.token);

          const writer = createDb(dbUrl);
          const findCredential = usersData.findCredentialById;
          const verifyOldPassword = vi.spyOn(passwords, 'verifyPassword');
          let concurrentHash: string | undefined;
          // 请求通过鉴权后才重读凭据。另一连接提交后，按用例返回变更前或变更后的真实查询结果。
          const read = vi.spyOn(usersData, 'findCredentialById').mockImplementationOnce(async (routeDb, id) => {
            const previous = readBeforeMutation ? await findCredential(routeDb, id) : null;
            if (mutation === 'reset') {
              await usersData.resetUserPassword(writer, {
                targetUserId: id,
                actorUserId: null,
                passwordPolicy,
                ipAddress: null,
              });
            } else if (mutation === 'hash') {
              const newHash = await hashPassword(TEST_PASSWORD, passwordPolicy);
              await usersData.updatePasswordHash(writer, id, initialHash, newHash);
            } else {
              await usersData.bumpTokenVersion(writer, id);
            }
            const current = await findCredential(writer, id);
            concurrentHash = current?.passwordHash;
            return readBeforeMutation ? previous : current;
          });

          try {
            const change = await app.inject({
              method: 'POST',
              url: '/auth/change_password',
              headers: { authorization: `Bearer ${loginBody.token}` },
              payload: {
                oldPassword: TEST_PASSWORD,
                newPassword: TEST_PASSWORD_NEW,
                confirmPassword: TEST_PASSWORD_NEW,
              },
            });
            expect(read).toHaveBeenCalledExactlyOnceWith(db, userId);
            expect(verifyOldPassword).toHaveBeenCalledTimes(readBeforeMutation ? 1 : 0);
            expect(change.statusCode).toBe(409);
            expect(stripRequestId(change.json())).toEqual({
              code: 'PASSWORD_CHANGE_CONFLICT',
              message: '密码已变更，请重新登录后再试',
            });

            if (mutation === 'version') {
              expect(concurrentHash).toBe(initialHash);
            } else {
              expect(concurrentHash).toEqual(expect.any(String));
              expect(concurrentHash).not.toBe(initialHash);
            }
            const stored = await findCredential(db, userId);
            expect(stored?.passwordHash).toBe(concurrentHash);
            expect(stored?.tokenVersion).toBe(tv + (mutation === 'hash' ? 0 : 1));
            expect((await usersData.findUserById(db, userId))?.mustChangePassword).toBe(mustChangePassword);

            const sessions = await db.query<{ id: string; revoked_at: Date | null }>(
              'SELECT id, revoked_at FROM auth_sessions WHERE user_id = $1',
              [userId],
            );
            expect(sessions.rows).toEqual([
              { id: sid, revoked_at: mustChangePassword ? expect.any(Date) : null },
            ]);
            const failures = await db.query(
              `SELECT key_type, fail_count FROM login_attempts
               WHERE key_type IN ('password_change_user', 'password_change_ip')`,
            );
            expect(failures.rows).toEqual([]);
            const audit = await db.query<{ event_type: string }>(
              'SELECT event_type FROM auth_events WHERE target_user_id = $1',
              [userId],
            );
            expect(audit.rows.map((row) => row.event_type)).toEqual(mustChangePassword ? ['password_reset'] : []);
          } finally {
            read.mockRestore();
            verifyOldPassword.mockRestore();
            await writer.close();
          }
        }, '19900000382');
      },
    );

    it(
      '改密成功：本人全部令牌 401 且会话吊销，另一用户会话不受影响；旧密码 401、新密码可登录',
      async () => {
        await withUserHarness('change_ok', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            await createUser(db, { phone, displayName: '测试-改密', passwordHash: hash });
          } finally {
            await db.close();
          }
        }, async ({ app, phone, db, tokenService }) => {
          const otherPhone = `3000000${Math.floor(10000 + Math.random() * 89999)}`;
          const otherUser = await createUser(db, {
            phone: otherPhone,
            displayName: '测试-另一用户（演示）',
            passwordHash: await hashPassword(TEST_PASSWORD),
          });
          await grantCompanyMembership(db, otherUser.id);

          const loginA1 = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          const loginA2 = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          const loginB = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone: otherPhone, password: TEST_PASSWORD },
          });
          expect(loginA1.statusCode).toBe(200);
          expect(loginA2.statusCode).toBe(200);
          expect(loginB.statusCode).toBe(200);

          const tokenA1 = loginA1.json<{ token: string }>().token;
          const tokenA2 = loginA2.json<{ token: string }>().token;
          const tokenB = loginB.json<{ token: string }>().token;
          const sidA1 = (await tokenService.verify(tokenA1)).sid;
          const sidA2 = (await tokenService.verify(tokenA2)).sid;
          const sidB = (await tokenService.verify(tokenB)).sid;

          const change = await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: { authorization: `Bearer ${tokenA1}` },
            payload: {
              oldPassword: TEST_PASSWORD,
              newPassword: TEST_PASSWORD_NEW,
              confirmPassword: TEST_PASSWORD_NEW,
            },
          });
          expect(change.statusCode).toBe(204);

          for (const token of [tokenA1, tokenA2]) {
            const me = await app.inject({
              method: 'GET',
              url: '/auth/me',
              headers: { authorization: `Bearer ${token}` },
            });
            expect(me.statusCode).toBe(401);
            expect(me.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
          }

          const sessions = await db.query<{ id: string; user_id: string; revoked_at: Date | null }>(
            `SELECT id, user_id, revoked_at FROM auth_sessions WHERE id = ANY($1::uuid[])`,
            [[sidA1, sidA2, sidB]],
          );
          const byId = new Map(sessions.rows.map((row) => [row.id, row]));
          expect(byId.get(sidA1)?.revoked_at).not.toBeNull();
          expect(byId.get(sidA2)?.revoked_at).not.toBeNull();
          expect(byId.get(sidB)?.revoked_at).toBeNull();
          expect(byId.get(sidB)?.user_id).toBe(otherUser.id);

          const meB = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${tokenB}` },
          });
          expect(meB.statusCode).toBe(200);

          const oldLogin = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          expect(oldLogin.statusCode).toBe(401);
          const newLogin = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD_NEW },
          });
          expect(newLogin.statusCode).toBe(200);
          const newToken = newLogin.json<{ token: string }>().token;
          const newMe = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${newToken}` },
          });
          expect(newMe.statusCode).toBe(200);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'F-94 强制改密：登录/me 带 mustChangePassword；守卫只放行改密、登出、me；改密后标志清除并写审计',
      async () => {
        await withUserHarness('must_change', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            const user = await createUser(db, { phone, displayName: '测试-强制改密', passwordHash: hash });
            await db.query(`UPDATE users SET must_change_password = TRUE WHERE id = $1`, [user.id]);
            await db.query(`UPDATE users SET is_platform_admin = FALSE WHERE id = $1`, [user.id]);
          } finally {
            await db.close();
          }
        }, async ({ app, phone, db }) => {
          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          expect(login.statusCode).toBe(200);
          const loginBody = login.json<{ token: string; mustChangePassword: boolean }>();
          expect(loginBody.mustChangePassword).toBe(true);
          const auth = { authorization: `Bearer ${loginBody.token}` };

          const me = await app.inject({ method: 'GET', url: '/auth/me', headers: auth });
          expect(me.statusCode).toBe(200);
          const meBody = me.json<{ user: { mustChangePassword: boolean } }>();
          expect(meBody.user.mustChangePassword).toBe(true);

          // 除改密/登出/me 外的接口一律 403 PASSWORD_CHANGE_REQUIRED。
          const blocked = await app.inject({
            method: 'GET',
            url: '/projects/00000000-0000-4000-8000-0000000000b2/access',
            headers: auth,
          });
          expect(blocked.statusCode).toBe(403);
          expect(blocked.json<{ code: string }>().code).toBe('PASSWORD_CHANGE_REQUIRED');

          const change = await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: auth,
            payload: {
              oldPassword: TEST_PASSWORD,
              newPassword: TEST_PASSWORD_NEW,
              confirmPassword: TEST_PASSWORD_NEW,
            },
          });
          expect(change.statusCode).toBe(200);
          expect(change.json<{ mustChangePassword: boolean }>().mustChangePassword).toBe(false);

          const stored = await db.query<{ must_change_password: boolean }>(
            `SELECT must_change_password FROM users WHERE phone = $1`,
            [phone],
          );
          expect(stored.rows[0]?.must_change_password).toBe(false);

          const audit = await db.query<{ event_type: string }>(
            `SELECT e.event_type FROM auth_events e
             INNER JOIN users u ON u.id = e.target_user_id
             WHERE u.phone = $1`,
            [phone],
          );
          expect(audit.rows.map((row) => row.event_type)).toEqual(['password_change']);

          const relogin = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD_NEW },
          });
          expect(relogin.statusCode).toBe(200);
          expect(relogin.json<{ mustChangePassword: boolean }>().mustChangePassword).toBe(false);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'F-94 强制改密后重新签发会话：返回 200 与可用新令牌，旧令牌 401，会话行符合预期',
      async () => {
        await withUserHarness('must_change_reissue', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            const user = await createUser(db, {
              phone,
              displayName: '测试-强制改密-重签',
              passwordHash: hash,
            });
            await db.query(`UPDATE users SET must_change_password = TRUE WHERE id = $1`, [user.id]);
          } finally {
            await db.close();
          }
        }, async ({ app, phone, db, tokenService, logs }) => {
          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          expect(login.statusCode).toBe(200);
          const loginBody = login.json<{
            token: string;
            mustChangePassword: boolean;
            user: { id: string; displayName: string };
          }>();
          expect(loginBody.mustChangePassword).toBe(true);
          const oldPayload = await tokenService.verify(loginBody.token);

          const change = await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: { authorization: `Bearer ${loginBody.token}` },
            payload: {
              oldPassword: TEST_PASSWORD,
              newPassword: TEST_PASSWORD_NEW,
              confirmPassword: TEST_PASSWORD_NEW,
            },
          });
          expect(change.statusCode).toBe(200);
          const changeBody = change.json<{
            token: string;
            expiresAt: string;
            mustChangePassword: boolean;
            user: { id: string; displayName: string };
          }>();
          expect(changeBody.mustChangePassword).toBe(false);
          expect(changeBody.user).toEqual({
            id: loginBody.user.id,
            displayName: loginBody.user.displayName,
          });
          expect(changeBody.token).not.toBe(loginBody.token);
          expect(Number.isNaN(Date.parse(changeBody.expiresAt))).toBe(false);
          expect(JSON.stringify(changeBody)).not.toMatch(/password_hash|argon2/u);

          const newPayload = await tokenService.verify(changeBody.token);
          expect(newPayload.sub).toBe(oldPayload.sub);
          expect(newPayload.sid).not.toBe(oldPayload.sid);
          expect(newPayload.tv).toBe(oldPayload.tv + 1);
          const expectedExpSeconds = Math.floor(Date.parse(changeBody.expiresAt) / 1000);
          expect(Math.abs(newPayload.exp - expectedExpSeconds)).toBeLessThanOrEqual(1);

          const oldMe = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${loginBody.token}` },
          });
          expect(oldMe.statusCode).toBe(401);
          expect(oldMe.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

          const newMe = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${changeBody.token}` },
          });
          expect(newMe.statusCode).toBe(200);
          expect(newMe.json<{ user: { mustChangePassword: boolean } }>().user.mustChangePassword).toBe(
            false,
          );

          const stored = await db.query<{ must_change_password: boolean }>(
            `SELECT must_change_password FROM users WHERE phone = $1`,
            [phone],
          );
          expect(stored.rows[0]?.must_change_password).toBe(false);

          const sessions = await db.query<{ id: string; revoked_at: Date | null }>(
            `SELECT id, revoked_at FROM auth_sessions WHERE user_id = $1 ORDER BY created_at`,
            [oldPayload.sub],
          );
          expect(sessions.rows).toHaveLength(2);
          const byId = new Map(sessions.rows.map((row) => [row.id, row]));
          expect(byId.get(oldPayload.sid)?.revoked_at).not.toBeNull();
          expect(byId.get(newPayload.sid)?.revoked_at).toBeNull();

          const text = logs();
          expect(text).not.toContain(TEST_PASSWORD);
          expect(text).not.toContain(TEST_PASSWORD_NEW);
          expect(text).not.toContain(changeBody.token);
          expect(text).not.toContain(newPayload.sid);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    /** F-94a：强制改密重签时长的公共准备；各用例只传入本分支期望的时长。 */
    async function assertMustChangeReissueTtl(
      schemaSuffix: string,
      remember: boolean,
      expectedTtlSeconds: number,
    ): Promise<void> {
      await withUserHarness(schemaSuffix, async (dbUrl, phone) => {
        const db = createDb(dbUrl);
        try {
          const hash = await hashPassword(TEST_PASSWORD);
          const user = await createUser(db, {
            phone,
            displayName: '测试-强制改密-重签时长',
            passwordHash: hash,
          });
          await db.query(`UPDATE users SET must_change_password = TRUE WHERE id = $1`, [user.id]);
        } finally {
          await db.close();
        }
      }, async ({ app, phone, tokenService }) => {
        const login = await app.inject({
          method: 'POST',
          url: '/auth/login',
          payload: { phone, password: TEST_PASSWORD, remember },
        });
        expect(login.statusCode).toBe(200);
        const loginBody = login.json<{ token: string; mustChangePassword: boolean }>();
        expect(loginBody.mustChangePassword).toBe(true);
        const oldPayload = await tokenService.verify(loginBody.token);
        expect(oldPayload.exp - oldPayload.iat).toBe(
          remember ? BASE_ENV.TOKEN_REMEMBER_TTL_SECONDS : BASE_ENV.TOKEN_TTL_SECONDS,
        );

        const change = await app.inject({
          method: 'POST',
          url: '/auth/change_password',
          headers: { authorization: `Bearer ${loginBody.token}` },
          payload: {
            oldPassword: TEST_PASSWORD,
            newPassword: TEST_PASSWORD_NEW,
            confirmPassword: TEST_PASSWORD_NEW,
          },
        });
        expect(change.statusCode).toBe(200);
        const changeBody = change.json<{
          token: string;
          expiresAt: string;
          mustChangePassword: boolean;
        }>();
        expect(changeBody.mustChangePassword).toBe(false);
        expect(changeBody.token).not.toBe(loginBody.token);

        const newPayload = await tokenService.verify(changeBody.token);
        expect(newPayload.exp - newPayload.iat).toBe(expectedTtlSeconds);
        const expectedExpSeconds = Math.floor(Date.parse(changeBody.expiresAt) / 1000);
        expect(Math.abs(newPayload.exp - expectedExpSeconds)).toBeLessThanOrEqual(1);

        const oldMe = await app.inject({
          method: 'GET',
          url: '/auth/me',
          headers: { authorization: `Bearer ${loginBody.token}` },
        });
        expect(oldMe.statusCode).toBe(401);
        expect(oldMe.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

        const newMe = await app.inject({
          method: 'GET',
          url: '/auth/me',
          headers: { authorization: `Bearer ${changeBody.token}` },
        });
        expect(newMe.statusCode).toBe(200);
        expect(newMe.json<{ user: { mustChangePassword: boolean } }>().user.mustChangePassword).toBe(
          false,
        );
      });
    }

    it(
      'F-94a 强制改密重签（remember=true）：沿用记住登录有效期，旧令牌 401，新令牌可用',
      async () => {
        await assertMustChangeReissueTtl(
          'must_change_reissue_remember',
          true,
          BASE_ENV.TOKEN_REMEMBER_TTL_SECONDS,
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'F-94a 强制改密重签（remember=false）：沿用普通有效期，旧令牌 401，新令牌可用',
      async () => {
        await assertMustChangeReissueTtl(
          'must_change_reissue_default',
          false,
          BASE_ENV.TOKEN_TTL_SECONDS,
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'F-94 强制改密：旧密码错误仍被拒、会话不受影响；连续错误后限流与主动改密一致',
      async () => {
        let startMs = Date.now();
        setLoginRateLimitNowForTests(() => new Date(startMs), 'test');
        await withUserHarness('must_change_rate_limit', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            const user = await createUser(db, {
              phone,
              displayName: '测试-强制改密-限流',
              passwordHash: hash,
            });
            await db.query(`UPDATE users SET must_change_password = TRUE WHERE id = $1`, [user.id]);
          } finally {
            await db.close();
          }
        }, async ({ app, phone, db }) => {
          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          const token = login.json<{ token: string }>().token;
          const auth = { authorization: `Bearer ${token}` };

          const firstWrong = await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: auth,
            payload: {
              oldPassword: '测试-强制改密-错误旧口令',
              newPassword: TEST_PASSWORD_NEW,
              confirmPassword: TEST_PASSWORD_NEW,
            },
          });
          expect(firstWrong.statusCode).toBe(400);
          expect(firstWrong.json<{ code: string }>().code).toBe('OLD_PASSWORD_INCORRECT');

          // 旧密码错误不改密也不吊销，强制改密会话仍可访问 /auth/me。
          const me = await app.inject({ method: 'GET', url: '/auth/me', headers: auth });
          expect(me.statusCode).toBe(200);
          expect(me.json<{ user: { mustChangePassword: boolean } }>().user.mustChangePassword).toBe(
            true,
          );

          for (let attempt = 1; attempt < 5; attempt += 1) {
            const wrong = await app.inject({
              method: 'POST',
              url: '/auth/change_password',
              headers: auth,
              payload: {
                oldPassword: '测试-强制改密-错误旧口令',
                newPassword: TEST_PASSWORD_NEW,
                confirmPassword: TEST_PASSWORD_NEW,
              },
            });
            expect(wrong.statusCode).toBe(400);
            expect(wrong.json<{ code: string }>().code).toBe('OLD_PASSWORD_INCORRECT');
          }

          const locked = await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: auth,
            payload: {
              oldPassword: TEST_PASSWORD,
              newPassword: TEST_PASSWORD_NEW,
              confirmPassword: TEST_PASSWORD_NEW,
            },
          });
          expect(locked.statusCode).toBe(429);
          expect(locked.json<{ code: string }>().code).toBe('PASSWORD_CHANGE_RATE_LIMITED');
          expect(Number(locked.headers['retry-after'])).toBeGreaterThanOrEqual(1);

          const lockedRows = await db.query<{ key_type: string; fail_count: number }>(
            `SELECT key_type, fail_count FROM login_attempts
             WHERE key_type IN ('password_change_user', 'password_change_ip')
             ORDER BY key_type`,
          );
          expect(lockedRows.rows.map((row) => row.key_type)).toEqual([
            'password_change_ip',
            'password_change_user',
          ]);
          expect(lockedRows.rows[0]?.fail_count).toBe(5);
          expect(lockedRows.rows[1]?.fail_count).toBe(5);

          const storedLocked = await db.query<{ must_change_password: boolean }>(
            `SELECT must_change_password FROM users WHERE phone = $1`,
            [phone],
          );
          expect(storedLocked.rows[0]?.must_change_password).toBe(true);

          startMs += 15 * 60 * 1000 + 1_000;
          const unlocked = await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: auth,
            payload: {
              oldPassword: TEST_PASSWORD,
              newPassword: TEST_PASSWORD_NEW,
              confirmPassword: TEST_PASSWORD_NEW,
            },
          });
          expect(unlocked.statusCode).toBe(200);
          const unlockedBody = unlocked.json<{
            token: string;
            mustChangePassword: boolean;
          }>();
          expect(unlockedBody.mustChangePassword).toBe(false);
          expect(unlockedBody.token.length).toBeGreaterThan(20);

          const meNew = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${unlockedBody.token}` },
          });
          expect(meNew.statusCode).toBe(200);
          expect(meNew.json<{ user: { mustChangePassword: boolean } }>().user.mustChangePassword).toBe(
            false,
          );
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'F-94 改密限流：同一账号连续 5 次错旧密码锁 15 分钟，锁定期内正确旧密码也 429；到期后恢复',
      async () => {
        let startMs = Date.now();
        setLoginRateLimitNowForTests(() => new Date(startMs), 'test');
        await withUserHarness('change_rate_limit', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            await createUser(db, { phone, displayName: '测试-改密限流', passwordHash: hash });
          } finally {
            await db.close();
          }
        }, async ({ app, phone, db }) => {
          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          const token = login.json<{ token: string }>().token;
          const auth = { authorization: `Bearer ${token}` };

          for (let attempt = 0; attempt < 5; attempt += 1) {
            const wrong = await app.inject({
              method: 'POST',
              url: '/auth/change_password',
              headers: auth,
              payload: {
                oldPassword: '测试-错误旧口令',
                newPassword: TEST_PASSWORD_NEW,
                confirmPassword: TEST_PASSWORD_NEW,
              },
            });
            expect(wrong.statusCode).toBe(400);
            expect(wrong.json<{ code: string }>().code).toBe('OLD_PASSWORD_INCORRECT');
          }

          const locked = await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: auth,
            payload: {
              oldPassword: TEST_PASSWORD,
              newPassword: TEST_PASSWORD_NEW,
              confirmPassword: TEST_PASSWORD_NEW,
            },
          });
          expect(locked.statusCode).toBe(429);
          expect(locked.json<{ code: string }>().code).toBe('PASSWORD_CHANGE_RATE_LIMITED');
          expect(Number(locked.headers['retry-after'])).toBeGreaterThanOrEqual(1);

          const lockedRows = await db.query<{ key_type: string; fail_count: number }>(
            `SELECT key_type, fail_count FROM login_attempts
             WHERE key_type IN ('password_change_user', 'password_change_ip')
             ORDER BY key_type`,
          );
          expect(lockedRows.rows.map((row) => row.key_type)).toEqual([
            'password_change_ip',
            'password_change_user',
          ]);
          expect(lockedRows.rows[0]?.fail_count).toBe(5);
          expect(lockedRows.rows[1]?.fail_count).toBe(5);

          startMs += 15 * 60 * 1000 + 1_000;
          const unlocked = await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: auth,
            payload: {
              oldPassword: TEST_PASSWORD,
              newPassword: TEST_PASSWORD_NEW,
              confirmPassword: TEST_PASSWORD_NEW,
            },
          });
          expect(unlocked.statusCode).toBe(204);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '改密四种 400 与新旧相同',
      async () => {
        await withUserHarness('change_400', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            await createUser(db, { phone, displayName: '测试-改密校验', passwordHash: hash });
          } finally {
            await db.close();
          }
        }, async ({ app, phone, db, tokenService }) => {
          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          const token = login.json<{ token: string }>().token;
          const sid = (await tokenService.verify(token)).sid;
          const auth = { authorization: `Bearer ${token}` };
          const before = await db.query<{ password_hash: string; token_version: number }>(
            `SELECT password_hash, token_version FROM users WHERE phone = $1`,
            [phone],
          );
          const sessionBefore = await db.query<{ revoked_at: Date | null }>(
            `SELECT revoked_at FROM auth_sessions WHERE id = $1`,
            [sid],
          );
          const wrongOld = await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: auth,
            payload: { oldPassword: '测试-错', newPassword: TEST_PASSWORD_NEW, confirmPassword: TEST_PASSWORD_NEW },
          });
          expect(wrongOld.statusCode).toBe(400);
          expect(wrongOld.json<{ code: string }>().code).toBe('OLD_PASSWORD_INCORRECT');
          const mismatch = await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: auth,
            payload: { oldPassword: TEST_PASSWORD, newPassword: TEST_PASSWORD_NEW, confirmPassword: '测试-不一致' },
          });
          expect(mismatch.json<{ code: string; message: string }>().code).toBe('PASSWORD_CONFIRM_MISMATCH');
          expect(mismatch.json<{ message: string }>().message).toBe('两次输入的密码不一致');
          const unchanged = await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: auth,
            payload: { oldPassword: TEST_PASSWORD, newPassword: TEST_PASSWORD, confirmPassword: TEST_PASSWORD },
          });
          expect(unchanged.json<{ code: string }>().code).toBe('PASSWORD_UNCHANGED');
          const short = await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: auth,
            payload: { oldPassword: TEST_PASSWORD, newPassword: '测试-短', confirmPassword: '测试-短' },
          });
          expect(short.json<{ code: string }>().code).toBe('PASSWORD_POLICY');

          // 原密码错误等反向用例都不应影响现有会话：旧令牌仍可访问 /auth/me。
          const me = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: auth,
          });
          expect(me.statusCode).toBe(200);

          const after = await db.query<{ password_hash: string; token_version: number }>(
            `SELECT password_hash, token_version FROM users WHERE phone = $1`,
            [phone],
          );
          expect(after.rows[0]?.password_hash).toBe(before.rows[0]?.password_hash);
          expect(after.rows[0]?.token_version).toBe(before.rows[0]?.token_version);
          const sessionAfter = await db.query<{ revoked_at: Date | null }>(
            `SELECT revoked_at FROM auth_sessions WHERE id = $1`,
            [sid],
          );
          expect(sessionBefore.rows[0]?.revoked_at).toBeNull();
          expect(sessionAfter.rows[0]?.revoked_at).toBeNull();
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '改密事务回滚：吊销会话那一步失败时，密码与版本不变、旧密码可登录、旧会话仍有效',
      async () => {
        await withUserHarness('change_rollback', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            await createUser(db, { phone, displayName: '测试-改密回滚', passwordHash: hash });
          } finally {
            await db.close();
          }
        }, async ({ app, phone, db, tokenService }) => {
          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          const token = login.json<{ token: string }>().token;
          const sid = (await tokenService.verify(token)).sid;
          const before = await db.query<{ password_hash: string; token_version: number }>(
            `SELECT password_hash, token_version FROM users WHERE phone = $1`,
            [phone],
          );

          await db.query(
            `CREATE FUNCTION test_fail_session_revoke() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN
               RAISE EXCEPTION '测试-注入吊销失败';
             END
             $$`,
          );
          await db.query(
            `CREATE TRIGGER test_fail_session_revoke BEFORE UPDATE ON auth_sessions
             FOR EACH ROW EXECUTE FUNCTION test_fail_session_revoke()`,
          );
          try {
            const change = await app.inject({
              method: 'POST',
              url: '/auth/change_password',
              headers: { authorization: `Bearer ${token}` },
              payload: {
                oldPassword: TEST_PASSWORD,
                newPassword: TEST_PASSWORD_NEW,
                confirmPassword: TEST_PASSWORD_NEW,
              },
            });
            expect(change.statusCode).toBe(500);
            expect(change.json<{ code: string }>().code).toBe('INTERNAL_ERROR');
          } finally {
            await db.query('DROP TRIGGER IF EXISTS test_fail_session_revoke ON auth_sessions');
            await db.query('DROP FUNCTION IF EXISTS test_fail_session_revoke()');
          }

          const after = await db.query<{ password_hash: string; token_version: number }>(
            `SELECT password_hash, token_version FROM users WHERE phone = $1`,
            [phone],
          );
          expect(after.rows[0]?.password_hash).toBe(before.rows[0]?.password_hash);
          expect(after.rows[0]?.token_version).toBe(before.rows[0]?.token_version);

          const session = await db.query<{ revoked_at: Date | null }>(
            `SELECT revoked_at FROM auth_sessions WHERE id = $1`,
            [sid],
          );
          expect(session.rows[0]?.revoked_at).toBeNull();

          const me = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(me.statusCode).toBe(200);

          const oldLogin = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          expect(oldLogin.statusCode).toBe(200);

          const newLogin = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD_NEW },
          });
          expect(newLogin.statusCode).toBe(401);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'deactivateUser 后既有令牌 401',
      async () => {
        let userId = '';
        await withUserHarness('deact_token', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            const user = await createUser(db, { phone, displayName: '测试-停用令牌', passwordHash: hash });
            userId = user.id;
          } finally {
            await db.close();
          }
        }, async ({ app, phone, db }) => {
          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          const token = login.json<{ token: string }>().token;
          await deactivateUser(db, userId);
          const res = await app.inject({
            method: 'POST',
            url: '/auth/logout',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(res.statusCode).toBe(401);
          expect(res.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '查询参数 token 不被识别 → 401',
      async () => {
        await withUserHarness('query_token', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            await createUser(db, { phone, displayName: '测试-查询', passwordHash: hash });
          } finally {
            await db.close();
          }
        }, async ({ app, phone }) => {
          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          const token = login.json<{ token: string }>().token;
          const res = await app.inject({
            method: 'POST',
            url: `/auth/logout?token=${encodeURIComponent(token)}`,
          });
          expect(res.statusCode).toBe(401);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '登录与改密日志不含口令与令牌原文',
      async () => {
        await withUserHarness('log_redact', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            await createUser(db, { phone, displayName: '测试-日志', passwordHash: hash });
          } finally {
            await db.close();
          }
        }, async ({ app, phone, logs, tokenService }) => {
          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          const token = login.json<{ token: string }>().token;
          const sid = (await tokenService.verify(token)).sid;
          await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: { authorization: `Bearer ${token}` },
            payload: {
              oldPassword: TEST_PASSWORD,
              newPassword: TEST_PASSWORD_NEW,
              confirmPassword: TEST_PASSWORD_NEW,
            },
          });
          const text = logs();
          expect(text).not.toContain(TEST_PASSWORD);
          expect(text).not.toContain(TEST_PASSWORD_NEW);
          expect(text).not.toContain(token);
          expect(text).not.toContain(sid);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'needsRehash：低参数哈希登录后升级为当前口径',
      async () => {
        await withUserHarness('rehash', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const lowHash = await hashPassword(TEST_PASSWORD, LOW_COST_POLICY);
            await createUser(db, { phone, displayName: '测试-重哈希', passwordHash: lowHash });
          } finally {
            await db.close();
          }
        }, async ({ app, phone, db }) => {
          const before = await findCredentialByPhone(db, phone);
          expect(before?.passwordHash).toContain('m=8192');
          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          expect(login.statusCode).toBe(200);
          const after = await findCredentialByPhone(db, phone);
          expect(after?.passwordHash).toContain('m=19456');
          expect(after?.passwordHash).not.toBe(before?.passwordHash);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '改密后登录重哈希不得覆盖新密码',
      async () => {
        await withUserHarness('rehash_after_change', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const lowHash = await hashPassword(TEST_PASSWORD, LOW_COST_POLICY);
            await createUser(db, { phone, displayName: '测试-改密重哈希', passwordHash: lowHash });
          } finally {
            await db.close();
          }
        }, async ({ app, phone, db }) => {
          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          const token = login.json<{ token: string }>().token;
          const changed = await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: { authorization: `Bearer ${token}` },
            payload: {
              oldPassword: TEST_PASSWORD,
              newPassword: TEST_PASSWORD_NEW,
              confirmPassword: TEST_PASSWORD_NEW,
            },
          });
          expect(changed.statusCode).toBe(204);
          const credAfterChange = await findCredentialByPhone(db, phone);
          expect(credAfterChange?.passwordHash).toContain('m=19456');
          await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD_NEW },
          });
          const credAfterLogin = await findCredentialByPhone(db, phone);
          expect(credAfterLogin?.passwordHash).toBe(credAfterChange?.passwordHash);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '双向权限：有效令牌可调 change_password / 无效令牌 401',
      async () => {
        await withUserHarness('bidir', async (dbUrl, phone) => {
          const db = createDb(dbUrl);
          try {
            const hash = await hashPassword(TEST_PASSWORD);
            await createUser(db, { phone, displayName: '测试-双向', passwordHash: hash });
          } finally {
            await db.close();
          }
        }, async ({ app, phone }) => {
          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: TEST_PASSWORD },
          });
          const token = login.json<{ token: string }>().token;
          const allowed = await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: { authorization: `Bearer ${token}` },
            payload: {
              oldPassword: TEST_PASSWORD,
              newPassword: '测试-另一新口令-仅用例',
              confirmPassword: '测试-另一新口令-仅用例',
            },
          });
          expect(allowed.statusCode).toBe(204);
          const denied = await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            payload: { oldPassword: 'x', newPassword: '测试-另一新口令-2', confirmPassword: '测试-另一新口令-2' },
          });
          expect(denied.statusCode).toBe(401);
          expect(denied.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});

describe('未配置数据库时鉴权接口', () => {
  it('POST /auth/login 返回 503', async () => {
    const handle = buildApp({ env: BASE_ENV, db: null, sink: { write: () => {} } });
    await handle.app.ready();
    try {
      const response = await handle.app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { phone: '10000001111', password: '测试-x' },
      });
      expect(response.statusCode).toBe(503);
      expect(response.json<{ code: string }>().code).toBe('DATABASE_UNAVAILABLE');
    } finally {
      await handle.app.close();
      await handle.database.close();
    }
  });
});