/**
 * F-86 平台级门闸集成用例：只有 `users.is_platform_admin` 能进 `/platform/*`。
 */

import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { createDb } from '../data/db.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  DATABASE_INTEGRATION_TIMEOUT_MS,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import {
  DEFAULT_FILE_BATCH_MAX_BYTES,
  DEFAULT_FILE_MAX_BYTES,
  DEFAULT_FILE_STORAGE_DIR,
  type ApiEnv,
} from '../env.ts';
import { loginToken, seedAccessFixture } from './access-test-seed.ts';
import { TENANT_ID_HEADER } from '../permissions/guard.ts';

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

describe('F-86 平台接口门闸', () => {
  registerDatabaseSuite('平台接口双向权限', (database: DatabaseSuite) => {
    const { config } = database;

    it(
      '平台管理员 200；公司管理员 / 普通 / 外部 / 只读 403；无令牌 401',
      async () => {
        const schema = `${config.schema}_platform_gate`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);

          const anonymous = await handle.app.inject({ method: 'GET', url: '/platform/home' });
          expect(anonymous.statusCode).toBe(401);
          expect(anonymous.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

          const platformToken = await loginToken(handle.app, fixture.users.platformAdmin.phone);
          const allowed = await handle.app.inject({
            method: 'GET',
            url: '/platform/home',
            headers: { authorization: `Bearer ${platformToken}` },
          });
          expect(allowed.statusCode).toBe(200);
          const allowedBody = allowed.json<{
            user: { id: string; displayName: string };
            platform: { section: string };
          }>();
          expect(allowedBody.user.id).toBe(fixture.users.platformAdmin.id);
          expect(allowedBody.platform.section).toBe('home');
          expect(JSON.stringify(allowedBody)).not.toMatch(
            /password_hash|token_version|is_platform_admin/u,
          );

          const deniedPhones = {
            companyAdmin: fixture.tenantA.ownerPhone,
            companyUser: fixture.users.plainUser.phone,
            external: fixture.users.extContractor.phone,
            readonly: fixture.users.readonlyInspector.phone,
          } as const;

          for (const [label, phone] of Object.entries(deniedPhones)) {
            const token = await loginToken(handle.app, phone);
            const denied = await handle.app.inject({
              method: 'GET',
              url: '/platform/home',
              headers: { authorization: `Bearer ${token}` },
            });
            expect(denied.statusCode, label).toBe(403);
            expect(denied.json<{ code: string }>().code, label).toBe('FORBIDDEN');
          }
        } finally {
          await handle.app.close();
          await handle.database.close();
          await db.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '/auth/me 暴露 isPlatformAdmin；平台号无租户、/platform/home/users',
      async () => {
        const schema = `${config.schema}_platform_me`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);

          const platformToken = await loginToken(handle.app, fixture.users.platformAdmin.phone);
          const platformMe = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${platformToken}` },
          });
          expect(platformMe.statusCode).toBe(200);
          const platformBody = platformMe.json<{
            user: { id: string; isPlatformAdmin: boolean; mustChangePassword: boolean };
            tenants: unknown[];
            projects: unknown[];
            landing: { path: string };
          }>();
          expect(Object.keys(platformBody.user).sort()).toEqual(
            ['displayName', 'id', 'isPlatformAdmin', 'mustChangePassword', 'phoneMasked'].sort(),
          );
          expect(platformBody.user.mustChangePassword).toBe(false);
          expect(platformBody.user.isPlatformAdmin).toBe(true);
          expect(platformBody.tenants).toEqual([]);
          expect(platformBody.projects).toEqual([]);
          expect(platformBody.landing.path).toBe('/platform/home/users');
          expect(JSON.stringify(platformBody)).not.toMatch(
            /password_hash|token_version|is_platform_admin/u,
          );

          const companyToken = await loginToken(handle.app, fixture.tenantA.ownerPhone);
          const companyMe = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${companyToken}` },
          });
          const companyBody = companyMe.json<{
            user: { isPlatformAdmin: boolean };
            landing: { path: string };
          }>();
          expect(companyBody.user.isPlatformAdmin).toBe(false);
          expect(companyBody.landing.path).toBe('/company/overview');
        } finally {
          await handle.app.close();
          await handle.database.close();
          await db.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it('同一会话可进入平台与本人管理的公司，不能跨公司，撤销平台权限后不能继续直调平台', async () => {
      const schema = `${config.schema}_dual_workspace`;
      const db = createDb(await migrateFreshSchema(config.migrationUrl, schema));
      const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
      await handle.app.ready();
      try {
        const { tenantA, tenantB } = await seedAccessFixture(db);
        await db.query('UPDATE users SET is_platform_admin = TRUE WHERE id = $1', [tenantA.ownerUserId]);
        const token = await loginToken(handle.app, tenantA.ownerPhone);
        const get = (url: string, tenantId?: string) => handle.app.inject({
          method: 'GET',
          url,
          headers: {
            authorization: `Bearer ${token}`,
            ...(tenantId ? { [TENANT_ID_HEADER]: tenantId } : {}),
          },
        });
        const me = await get('/auth/me');
        expect(me.statusCode).toBe(200);
        expect(me.json().user.isPlatformAdmin).toBe(true);
        expect(me.json().landing.path).toBe('/platform/home/users');
        expect(me.json().tenants).toEqual([
          expect.objectContaining({
            tenantId: tenantA.tenantId,
            role: 'company_admin',
            permissions: expect.arrayContaining(['company.overview.view']),
          }),
        ]);
        const platform = await get('/platform/home');
        expect(platform.statusCode).toBe(200);
        expect(platform.json().user.id).toBe(tenantA.ownerUserId);
        expect((await get('/company/overview', tenantA.tenantId)).statusCode).toBe(200);
        expect((await get('/company/overview', tenantB.tenantId)).statusCode).toBe(403);
        expect((await get('/company/overview')).statusCode).toBe(403);

        await db.query('UPDATE users SET is_platform_admin = FALSE WHERE id = $1', [tenantA.ownerUserId]);
        const denied = await get('/platform/home', tenantA.tenantId);
        expect(denied.statusCode).toBe(403);
        expect(denied.json().code).toBe('FORBIDDEN');
        expect((await get('/auth/me')).json().landing.path).toBe('/company/overview');
        expect((await get('/company/overview', tenantA.tenantId)).statusCode).toBe(200);
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it(
      '平台管理员不获得公司业务权限：无租户成员时公司读写接口仍 403',
      async () => {
        const schema = `${config.schema}_platform_no_company`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const platformToken = await loginToken(handle.app, fixture.users.platformAdmin.phone);
          const headers = {
            authorization: `Bearer ${platformToken}`,
            [TENANT_ID_HEADER]: fixture.tenantA.tenantId,
          };

          const read = await handle.app.inject({
            method: 'GET',
            url: '/company/members',
            headers,
          });
          expect(read.statusCode).toBe(403);
          expect(read.json<{ code: string }>().code).toBe('FORBIDDEN');

          const write = await handle.app.inject({
            method: 'POST',
            url: '/company/members',
            headers,
            payload: {
              phone: '19900009999',
              name: '测试-平台越权写入（演示）',
              password: '测试-平台越权口令',
              roleCode: 'company_user',
              isActive: true,
            },
          });
          expect(write.statusCode).toBe(403);
          expect(write.json<{ code: string }>().code).toBe('FORBIDDEN');
        } finally {
          await handle.app.close();
          await handle.database.close();
          await db.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});