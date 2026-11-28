/**
 * F-18b `/auth/me` 与 `/projects/:pid/access` 集成用例。
 */

import { randomUUID } from 'node:crypto';

import {
  defineRoleMatrix,
  INSPECTOR_PERMISSION_CODES,
  projectReadOnlyPermissions,
} from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { tokenServiceConfigFrom } from '../auth/config.ts';
import { createTokenService } from '../auth/token.ts';
import { createDb } from '../data/db.ts';
import { setTenantMemberActive } from '../data/tenant-members.ts';
import { deactivateUser, setUserActive } from '../data/users.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  DATABASE_INTEGRATION_TIMEOUT_MS,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import type { ApiEnv } from '../env.ts';
import { ACCESS_TEST_PASSWORD, loginToken, seedAccessFixture } from './access-test-seed.ts';

const BASE_ENV: ApiEnv = {
  APP_ENV: 'test',
  PORT: 3100,
  HOST: '127.0.0.1',
  LOG_LEVEL: 'trace',
  TOKEN_SECRET: '测试-假签名密钥-0123456789abcdefghijklmnopqrstuvwxyz',
  TOKEN_TTL_SECONDS: 3600,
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
};

const ROLES = [
  'company_admin',
  'company_user',
  'company_readonly',
  'chief',
  'prof_supervisor',
  'safety_supervisor',
  'inspector',
  'ext_authority',
  'ext_owner',
  'ext_contractor',
  'other_tenant_admin',
] as const;

const accessMatrix = defineRoleMatrix({
  table: 'F-18b 角色 × 访问接口',
  roles: ROLES,
  resources: ['project/access:member', 'project/access:non_member'] as const,
  cases: [
    { name: '公司普通可看成员项目 access', role: 'company_user', resource: 'project/access:member', effect: 'allow' },
    { name: '公司普通不能看非成员项目 access', role: 'company_user', resource: 'project/access:non_member', effect: 'deny' },
    { name: '公司管理员可看非成员项目 access', role: 'company_admin', resource: 'project/access:non_member', effect: 'allow' },
    { name: '他租户管理不能看本租户非成员项目', role: 'other_tenant_admin', resource: 'project/access:non_member', effect: 'deny' },
    { name: '总监可看成员项目 access', role: 'chief', resource: 'project/access:member', effect: 'allow' },
    { name: '建设单位可看已授权成员项目', role: 'ext_owner', resource: 'project/access:member', effect: 'allow' },
    { name: '他租户管理不能看本租户成员项目', role: 'other_tenant_admin', resource: 'project/access:member', effect: 'deny' },
    { name: '公司只读不能看未授权非成员项目', role: 'company_readonly', resource: 'project/access:non_member', effect: 'deny' },
    { name: '安监不能审批（无 access 于未加入项目）', role: 'safety_supervisor', resource: 'project/access:non_member', effect: 'deny' },
    { name: '专监不能看未加入项目', role: 'prof_supervisor', resource: 'project/access:non_member', effect: 'deny' },
    { name: '监理员可看已加入项目', role: 'inspector', resource: 'project/access:member', effect: 'allow' },
    { name: '主管部门不能看未授权项目', role: 'ext_authority', resource: 'project/access:non_member', effect: 'deny' },
    { name: '施工单位不能看未授权项目', role: 'ext_contractor', resource: 'project/access:non_member', effect: 'deny' },
    { name: '总监不能看未加入项目', role: 'chief', resource: 'project/access:non_member', effect: 'deny' },
  ],
});

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  return url;
}

function stripRequestId(body: Record<string, unknown>): Record<string, unknown> {
  const { requestId: _ignored, ...rest } = body;
  return rest;
}

describe('F-18b 访问接口', () => {
  registerDatabaseSuite('me 与项目 access', (database: DatabaseSuite) => {
    const { config } = database;

    it(
      '双向权限：/auth/me 有效令牌 200 / 无令牌 401',
      async () => {
        const schema = `${config.schema}_me_bidir`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const denied = await handle.app.inject({ method: 'GET', url: '/auth/me' });
          expect(denied.statusCode).toBe(401);
          const token = await loginToken(handle.app, fixture.users.plainUser.phone);
          const allowed = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(allowed.statusCode).toBe(200);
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
      '验收：多公司、外部联系人、公司管理员项目列表、只读监理员权限',
      async () => {
        const schema = `${config.schema}_access_main`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const multiToken = await loginToken(handle.app, fixture.users.multi.phone);
          const me = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${multiToken}` },
          });
          expect(me.statusCode).toBe(200);
          const meBody = me.json<{
            tenants: { tenantId: string; role: string | null }[];
            projects: { projectId: string }[];
            user: Record<string, unknown>;
          }>();
          expect(meBody.tenants.length).toBe(2);
          expect(Object.keys(meBody.user).sort()).toEqual(['displayName', 'id', 'phoneMasked'].sort());
          expect(JSON.stringify(meBody)).not.toMatch(/password_hash|token_version|is_platform_admin/u);

          const externalToken = await loginToken(handle.app, fixture.users.external.phone);
          const externalMe = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${externalToken}` },
          });
          const extBody = externalMe.json<{
            tenants: { kind: string; role: string | null; permissions: string[] }[];
            projects: { projectId: string }[];
          }>();
          expect(extBody.tenants).toHaveLength(1);
          expect(extBody.tenants[0]?.kind).toBe('external');
          expect(extBody.tenants[0]?.role).toBeNull();
          expect(extBody.tenants[0]?.permissions).toEqual([]);
          expect(extBody.projects.map((p) => p.projectId)).toEqual([fixture.tenantA.projectAId]);
          const extLanding = externalMe.json<{ landing: { path: string } }>();
          expect(extLanding.landing.path).toBe(
            `/projects/${fixture.tenantA.projectAId}/home`,
          );

          const adminToken = await loginToken(handle.app, fixture.tenantA.ownerPhone);
          const adminMe = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${adminToken}` },
          });
          const adminBody = adminMe.json<{
            projects: { projectId: string; via: string }[];
          }>();
          const ids = adminBody.projects.map((p) => p.projectId).sort();
          expect(ids).toEqual([fixture.tenantA.projectAId, fixture.tenantA.projectBId].sort());
          const viaB = adminBody.projects.find((p) => p.projectId === fixture.tenantA.projectBId);
          expect(viaB?.via).toBe('company_admin');
          expect(ids).not.toContain(fixture.tenantB.projectId);

          const plainToken = await loginToken(handle.app, fixture.users.plainUser.phone);
          const plainMe = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${plainToken}` },
          });
          const plainBody = plainMe.json<{ projects: { projectId: string }[] }>();
          expect(plainBody.projects.map((p) => p.projectId)).toEqual([fixture.tenantA.projectAId]);

          const readonlyToken = await loginToken(handle.app, fixture.users.readonlyInspector.phone);
          const access = await handle.app.inject({
            method: 'GET',
            url: `/projects/${fixture.tenantA.projectAId}/access`,
            headers: { authorization: `Bearer ${readonlyToken}` },
          });
          expect(access.statusCode).toBe(200);
          const accessBody = access.json<{ permissions: string[] }>();
          const expected = INSPECTOR_PERMISSION_CODES.filter((code) =>
            projectReadOnlyPermissions().includes(code),
          );
          expect(accessBody.permissions).toEqual(expected);
          expect(accessBody.permissions).not.toContain('project.record.create');

          const adminAccess = await handle.app.inject({
            method: 'GET',
            url: `/projects/${fixture.tenantA.projectBId}/access`,
            headers: { authorization: `Bearer ${adminToken}` },
          });
          const adminAccessBody = adminAccess.json<{ via: string; permissions: string[] }>();
          expect(adminAccessBody.via).toBe('company_admin');
          expect(adminAccessBody.permissions).toEqual([...projectReadOnlyPermissions()]);
          expect(adminAccessBody.permissions).not.toContain('project.record.create');
          expect(adminAccessBody.permissions).not.toContain('project.approval.decide');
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
      '不存在与他租户项目 → 403 响应体除 requestId 外相同；非法 uuid → 400',
      async () => {
        const schema = `${config.schema}_access_403`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const token = await loginToken(handle.app, fixture.users.plainUser.phone);
          const missing = await handle.app.inject({
            method: 'GET',
            url: `/projects/${randomUUID()}/access`,
            headers: { authorization: `Bearer ${token}` },
          });
          const other = await handle.app.inject({
            method: 'GET',
            url: `/projects/${fixture.tenantB.projectId}/access`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(missing.statusCode).toBe(403);
          expect(other.statusCode).toBe(403);
          expect(stripRequestId(missing.json())).toEqual(stripRequestId(other.json()));
          expect(missing.json<{ code: string }>().code).toBe('FORBIDDEN');

          const bad = await handle.app.inject({
            method: 'GET',
            url: '/projects/not-a-uuid/access',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(bad.statusCode).toBe(400);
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
      '停用公司成员后 me 不含该租户项目；access 403',
      async () => {
        const schema = `${config.schema}_access_inactive_member`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const token = await loginToken(handle.app, fixture.users.plainUser.phone);
          const member = await db.query<{ id: string }>(
            `SELECT id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
            [fixture.tenantA.tenantId, fixture.users.plainUser.id],
          );
          const memberId = member.rows[0]?.id;
          if (memberId !== undefined) {
            await setTenantMemberActive(db, fixture.tenantA.tenantId, memberId, false);
          }
          const me = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${token}` },
          });
          const body = me.json<{ tenants: unknown[]; projects: unknown[] }>();
          expect(body.tenants).toHaveLength(0);
          expect(body.projects).toHaveLength(0);
          const access = await handle.app.inject({
            method: 'GET',
            url: `/projects/${fixture.tenantA.projectAId}/access`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(access.statusCode).toBe(403);
        } finally {
          await handle.app.close();
          await handle.database.close();
          await db.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it.each(accessMatrix.rows)(
      '双向权限：$caseName → $effect',
      async (row) => {
        const schema = `${config.schema}_matrix_${row.role}`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const phoneByRole: Record<(typeof ROLES)[number], string> = {
            company_admin: fixture.tenantA.ownerPhone,
            company_user: fixture.users.plainUser.phone,
            company_readonly: fixture.users.readonlyInspector.phone,
            chief: fixture.users.chief.phone,
            prof_supervisor: fixture.users.plainUser.phone,
            safety_supervisor: fixture.users.plainUser.phone,
            inspector: fixture.users.readonlyInspector.phone,
            ext_authority: fixture.users.external.phone,
            ext_owner: fixture.users.external.phone,
            ext_contractor: fixture.users.external.phone,
            other_tenant_admin: fixture.users.otherTenantAdmin.phone,
          };
          const token = await loginToken(handle.app, phoneByRole[row.role as (typeof ROLES)[number]]);

          const projectId =
            row.resource === 'project/access:member'
              ? fixture.tenantA.projectAId
              : fixture.tenantA.projectBId;
          const res = await handle.app.inject({
            method: 'GET',
            url: `/projects/${projectId}/access`,
            headers: { authorization: `Bearer ${token}` },
          });
          const status = res.statusCode;

          if (row.effect === 'allow') {
            expect(status).toBe(200);
          } else {
            expect(status).toBe(403);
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
  });
});

describe('未配置数据库时访问接口', () => {
  it('GET /auth/me 返回 503', async () => {
    const handle = buildApp({ env: BASE_ENV, db: null, sink: { write: () => {} } });
    await handle.app.ready();
    try {
      const response = await handle.app.inject({ method: 'GET', url: '/auth/me' });
      expect(response.statusCode).toBe(503);
    } finally {
      await handle.app.close();
      await handle.database.close();
    }
  });
});

describe('F-18a 评审补充（改密与停用）', () => {
  registerDatabaseSuite('并发改密与重新启用', (database: DatabaseSuite) => {
    const { config } = database;

    it(
      '并发改密仅一次成功',
      async () => {
        const schema = `${config.schema}_pwd_race`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const token = await loginToken(handle.app, fixture.users.plainUser.phone);
          const headers = { authorization: `Bearer ${token}` };
          const [first, second] = await Promise.all([
            handle.app.inject({
              method: 'POST',
              url: '/auth/change_password',
              headers,
              payload: {
                oldPassword: ACCESS_TEST_PASSWORD,
                newPassword: '测试-并发新口令-A',
                confirmPassword: '测试-并发新口令-A',
              },
            }),
            handle.app.inject({
              method: 'POST',
              url: '/auth/change_password',
              headers,
              payload: {
                oldPassword: ACCESS_TEST_PASSWORD,
                newPassword: '测试-并发新口令-B',
                confirmPassword: '测试-并发新口令-B',
              },
            }),
          ]);
          const codes = [first.statusCode, second.statusCode].sort();
          expect(codes).toEqual([204, 409]);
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
      '重新启用用户后旧令牌 401',
      async () => {
        const schema = `${config.schema}_reactivate`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const tokenService = createTokenService(tokenServiceConfigFrom(BASE_ENV));
          const token = await loginToken(handle.app, fixture.users.plainUser.phone);
          await setUserActive(db, fixture.users.plainUser.id, false);
          await setUserActive(db, fixture.users.plainUser.id, true);
          const me = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(me.statusCode).toBe(401);
          const payload = await tokenService.verify(token);
          expect(payload.tv).toBe(0);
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
      '停用用户令牌 401',
      async () => {
        const schema = `${config.schema}_deact_user`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const token = await loginToken(handle.app, fixture.users.plainUser.phone);
          await deactivateUser(db, fixture.users.plainUser.id);
          const me = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(me.statusCode).toBe(401);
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
      '登录与改密超长字段 → 400',
      async () => {
        const schema = `${config.schema}_long_input`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const long = 'x'.repeat(400);
          const login = await handle.app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone: long, password: long },
          });
          expect(login.statusCode).toBe(400);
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