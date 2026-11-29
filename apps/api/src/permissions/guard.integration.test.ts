/**
 * F-20a 权限守卫：需数据库与守卫测试路由的集成用例。
 */

import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { createDb } from '../data/db.ts';
import { createGuardFailDb } from './guard-db-test-support.ts';
import { setTenantMemberActive } from '../data/tenant-members.ts';
import { changeUserPassword, findCredentialById } from '../data/users.ts';
import { setUserActive } from '../data/users.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  DATABASE_INTEGRATION_TIMEOUT_MS,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
import { loginToken, seedAccessFixture } from '../routes/access-test-seed.ts';
import { TENANT_ID_HEADER } from './guard.ts';
import { tScope } from '../data/test-scope.ts';

const BASE_ENV: ApiEnv = {
  APP_ENV: 'test',
  PORT: 3100,
  HOST: '127.0.0.1',
  LOG_LEVEL: 'error',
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

function registerGuardTestRoutes(app: FastifyInstance): void {
  app.get('/_perm-test/tenant/members', {
    config: { access: { permission: 'company.member.manage', scope: 'tenant' } },
  }, async () => ({ ok: true as const }));
  app.get('/_perm-test/project/:pid/home', {
    config: { access: { permission: 'project.home.view', scope: 'project', projectParam: 'pid' } },
  }, async () => ({ ok: true as const }));
}

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  return url;
}

describe('权限守卫集成', () => {
  registerDatabaseSuite('守卫边界与账号状态', (database: DatabaseSuite) => {
    const { config } = database;

    it(
      '租户头非法：非 UUID、重复头 → 403 FORBIDDEN',
      async () => {
        const schema = `${config.schema}_guard_tenant_header`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        registerGuardTestRoutes(handle.app);
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const token = await loginToken(handle.app, fixture.tenantA.ownerPhone);

          const badUuid = await handle.app.inject({
            method: 'GET',
            url: '/_perm-test/tenant/members',
            headers: {
              authorization: `Bearer ${token}`,
              [TENANT_ID_HEADER]: 'not-a-uuid',
            },
          });
          expect(badUuid.statusCode).toBe(403);
          expect(badUuid.json<{ code: string }>().code).toBe('FORBIDDEN');

          const duplicate = await handle.app.inject({
            method: 'GET',
            url: '/_perm-test/tenant/members',
            headers: {
              authorization: `Bearer ${token}`,
              [TENANT_ID_HEADER]: [fixture.tenantA.tenantId, fixture.tenantA.tenantId],
            },
          });
          expect(duplicate.statusCode).toBe(403);
          expect(duplicate.json<{ code: string }>().code).toBe('FORBIDDEN');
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
      '项目路径参数非 UUID → 403 FORBIDDEN',
      async () => {
        const schema = `${config.schema}_guard_bad_pid`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        registerGuardTestRoutes(handle.app);
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const token = await loginToken(handle.app, fixture.tenantA.ownerPhone);
          const res = await handle.app.inject({
            method: 'GET',
            url: '/_perm-test/project/not-a-uuid/home',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(res.statusCode).toBe(403);
          expect(res.json<{ code: string }>().code).toBe('FORBIDDEN');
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
      '停用租户成员：项目守卫先前 200，停用 tenant_members 后 403 FORBIDDEN',
      async () => {
        const schema = `${config.schema}_guard_inactive_member`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        registerGuardTestRoutes(handle.app);
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const token = await loginToken(handle.app, fixture.users.plainUser.phone);
          const headers = {
            authorization: `Bearer ${token}`,
            [TENANT_ID_HEADER]: fixture.tenantA.tenantId,
          };
          const projectUrl = `/_perm-test/project/${fixture.tenantA.projectAId}/home`;
          const before = await handle.app.inject({
            method: 'GET',
            url: projectUrl,
            headers,
          });
          expect(before.statusCode).toBe(200);

          const member = await db.query<{ id: string }>(
            `SELECT id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
            [fixture.tenantA.tenantId, fixture.users.plainUser.id],
          );
          const memberId = member.rows[0]?.id;
          expect(memberId).toBeDefined();
          await setTenantMemberActive(db, tScope(fixture.tenantA.tenantId), memberId!, false);

          const after = await handle.app.inject({
            method: 'GET',
            url: projectUrl,
            headers,
          });
          expect(after.statusCode).toBe(403);
          expect(after.json<{ code: string }>().code).toBe('FORBIDDEN');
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
      '他租户管理员带本租户 X-Tenant-Id → 403 FORBIDDEN',
      async () => {
        const schema = `${config.schema}_guard_wrong_tenant`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        registerGuardTestRoutes(handle.app);
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const token = await loginToken(handle.app, fixture.users.otherTenantAdmin.phone);
          const res = await handle.app.inject({
            method: 'GET',
            url: '/_perm-test/tenant/members',
            headers: {
              authorization: `Bearer ${token}`,
              [TENANT_ID_HEADER]: fixture.tenantA.tenantId,
            },
          });
          expect(res.statusCode).toBe(403);
          expect(res.json<{ code: string }>().code).toBe('FORBIDDEN');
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
      'token_version 失效与用户停用 → 守卫路由 401 UNAUTHENTICATED',
      async () => {
        const schema = `${config.schema}_guard_auth_refresh`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        registerGuardTestRoutes(handle.app);
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const phone = fixture.users.plainUser.phone;
          const token = await loginToken(handle.app, phone);
          const credential = await findCredentialById(db, fixture.users.plainUser.id);
          expect(credential).not.toBeNull();
          await changeUserPassword(db, {
            userId: fixture.users.plainUser.id,
            expectedTokenVersion: credential!.tokenVersion,
            expectedPasswordHash: credential!.passwordHash,
            passwordHash: credential!.passwordHash,
          });
          const stale = await handle.app.inject({
            method: 'GET',
            url: '/_perm-test/tenant/members',
            headers: {
              authorization: `Bearer ${token}`,
              [TENANT_ID_HEADER]: fixture.tenantA.tenantId,
            },
          });
          expect(stale.statusCode).toBe(401);
          expect(stale.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

          const freshToken = await loginToken(handle.app, phone);
          await setUserActive(db, fixture.users.plainUser.id, false);
          const inactive = await handle.app.inject({
            method: 'GET',
            url: '/_perm-test/tenant/members',
            headers: {
              authorization: `Bearer ${freshToken}`,
              [TENANT_ID_HEADER]: fixture.tenantA.tenantId,
            },
          });
          expect(inactive.statusCode).toBe(401);
          expect(inactive.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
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
      '认证后守卫成员查询失败（tenant_members）→ 503 DATABASE_UNAVAILABLE',
      async () => {
        const schema = `${config.schema}_guard_db_down_tenant`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const innerDb = createDb(url);
        const wrappedDb = createGuardFailDb(innerDb);
        const handle = buildApp({ env: BASE_ENV, db: wrappedDb, sink: { write: () => {} } });
        registerGuardTestRoutes(handle.app);
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(innerDb);
          const token = await loginToken(handle.app, fixture.tenantA.ownerPhone);
          wrappedDb.setGuardDbFailMode('unavailable');
          const res = await handle.app.inject({
            method: 'GET',
            url: '/_perm-test/tenant/members',
            headers: {
              authorization: `Bearer ${token}`,
              [TENANT_ID_HEADER]: fixture.tenantA.tenantId,
            },
          });
          expect(res.statusCode).toBe(503);
          expect(res.json<{ code: string }>().code).toBe('DATABASE_UNAVAILABLE');
        } finally {
          await handle.app.close();
          await handle.database.close();
          await innerDb.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '认证后守卫成员查询非连接错误 → 500 INTERNAL_ERROR（非 503）',
      async () => {
        const schema = `${config.schema}_guard_db_logic_tenant`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const innerDb = createDb(url);
        const wrappedDb = createGuardFailDb(innerDb);
        const handle = buildApp({ env: BASE_ENV, db: wrappedDb, sink: { write: () => {} } });
        registerGuardTestRoutes(handle.app);
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(innerDb);
          const token = await loginToken(handle.app, fixture.tenantA.ownerPhone);
          wrappedDb.setGuardDbFailMode('logic');
          const res = await handle.app.inject({
            method: 'GET',
            url: '/_perm-test/tenant/members',
            headers: {
              authorization: `Bearer ${token}`,
              [TENANT_ID_HEADER]: fixture.tenantA.tenantId,
            },
          });
          expect(res.statusCode).toBe(500);
          expect(res.json<{ code: string }>().code).toBe('INTERNAL_ERROR');
        } finally {
          await handle.app.close();
          await handle.database.close();
          await innerDb.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '认证后守卫成员查询失败（project_members）→ 503',
      async () => {
        const schema = `${config.schema}_guard_db_down_project`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const innerDb = createDb(url);
        const wrappedDb = createGuardFailDb(innerDb);
        const handle = buildApp({ env: BASE_ENV, db: wrappedDb, sink: { write: () => {} } });
        registerGuardTestRoutes(handle.app);
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(innerDb);
          const token = await loginToken(handle.app, fixture.tenantA.ownerPhone);
          wrappedDb.setGuardDbFailMode('unavailable');
          const res = await handle.app.inject({
            method: 'GET',
            url: `/_perm-test/project/${fixture.tenantA.projectAId}/home`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(res.statusCode).toBe(503);
          expect(res.json<{ code: string }>().code).toBe('DATABASE_UNAVAILABLE');
        } finally {
          await handle.app.close();
          await handle.database.close();
          await innerDb.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});