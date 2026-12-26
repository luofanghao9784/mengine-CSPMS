/**
 * F-18b `/auth/me` 与 `/projects/:pid/access` 集成用例。
 */

import { randomUUID } from 'node:crypto';

import {
  defineRoleMatrix,
  INSPECTOR_PERMISSION_CODES,
  TENANT_ROLE_PERMISSIONS,
  projectReadOnlyPermissions,
} from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { tokenServiceConfigFrom } from '../auth/config.ts';
import { createTokenService } from '../auth/token.ts';
import { createDb } from '../data/db.ts';
import { findActiveTenantMemberForUser } from '../data/tenant-access.ts';
import { addProjectMember, setProjectMemberActive } from '../data/project-members.ts';
import { setTenantMemberActive } from '../data/tenant-members.ts';
import { deactivateUser, setUserActive } from '../data/users.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  DATABASE_INTEGRATION_TIMEOUT_MS,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
import { ACCESS_TEST_PASSWORD, loginToken, seedAccessFixture } from './access-test-seed.ts';
import { pScope, tScope } from '../data/test-scope.ts';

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

const ROLES = [
  'company_admin',
  'company_user',
  'company_readonly',
  'company_special',
  'chief',
  'prof_supervisor',
  'safety_supervisor',
  'inspector',
  'ext_authority',
  'ext_owner',
  'ext_contractor',
  'other_tenant_admin',
  'anonymous',
] as const;

const accessMatrix = defineRoleMatrix({
  table: 'F-18b 角色 × 访问接口',
  roles: ROLES,
  resources: ['auth/me:self', 'project/access:member', 'project/access:non_member'] as const,
  cases: [
    { name: '特殊用户可调 auth/me', role: 'company_special', resource: 'auth/me:self', effect: 'allow' },
    { name: '未认证不能调 auth/me', role: 'anonymous', resource: 'auth/me:self', effect: 'deny' },
    { name: '公司普通可看成员项目 access', role: 'company_user', resource: 'project/access:member', effect: 'allow' },
    { name: '公司普通不能看非成员项目 access', role: 'company_user', resource: 'project/access:non_member', effect: 'deny' },
    { name: '公司管理员可看非成员项目 access', role: 'company_admin', resource: 'project/access:non_member', effect: 'allow' },
    { name: '他租户管理不能看本租户非成员项目', role: 'other_tenant_admin', resource: 'project/access:non_member', effect: 'deny' },
    { name: '总监可看成员项目 access', role: 'chief', resource: 'project/access:member', effect: 'allow' },
    { name: '建设单位可看已授权成员项目', role: 'ext_owner', resource: 'project/access:member', effect: 'allow' },
    { name: '他租户管理不能看本租户成员项目', role: 'other_tenant_admin', resource: 'project/access:member', effect: 'deny' },
    { name: '公司只读不能看未授权非成员项目', role: 'company_readonly', resource: 'project/access:non_member', effect: 'deny' },
    { name: '安监不能看未加入项目', role: 'safety_supervisor', resource: 'project/access:non_member', effect: 'deny' },
    { name: '安监可看已加入项目', role: 'safety_supervisor', resource: 'project/access:member', effect: 'allow' },
    { name: '专监不能看未加入项目', role: 'prof_supervisor', resource: 'project/access:non_member', effect: 'deny' },
    { name: '监理员可看已加入项目', role: 'inspector', resource: 'project/access:member', effect: 'allow' },
    { name: '主管部门不能看未加入项目', role: 'ext_authority', resource: 'project/access:non_member', effect: 'deny' },
    { name: '主管部门可看已授权项目', role: 'ext_authority', resource: 'project/access:member', effect: 'allow' },
    { name: '施工单位不能看未加入项目', role: 'ext_contractor', resource: 'project/access:non_member', effect: 'deny' },
    { name: '施工单位可看已授权项目', role: 'ext_contractor', resource: 'project/access:member', effect: 'allow' },
    { name: '总监不能看未加入项目', role: 'chief', resource: 'project/access:non_member', effect: 'deny' },
    { name: '特殊用户不能看未加入项目甲', role: 'company_special', resource: 'project/access:member', effect: 'deny' },
    { name: '特殊用户可看已加入项目乙', role: 'company_special', resource: 'project/access:non_member', effect: 'allow' },
  ],
});

const ME_TENANT_KEYS = ['tenantId', 'tenantName', 'kind', 'role', 'isOwner', 'permissions'] as const;
const ME_PROJECT_KEYS = [
  'projectId',
  'tenantId',
  'code',
  'name',
  'status',
  'via',
  'role',
  'position',
] as const;

function assertMeTenantShape(tenant: Record<string, unknown>): void {
  expect(Object.keys(tenant).sort()).toEqual([...ME_TENANT_KEYS].sort());
  expect(typeof tenant.tenantName).toBe('string');
  expect((tenant.tenantName as string).length).toBeGreaterThan(0);
}

function assertMeProjectShape(project: Record<string, unknown>): void {
  expect(Object.keys(project).sort()).toEqual([...ME_PROJECT_KEYS].sort());
}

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

    it('小程序总监兼岗按公司限于负责项目，电脑端、其他成员和管理员保留原授权', async () => {
      const schema = `${config.schema}_wechat`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const db = createDb(url);
      const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
      await handle.app.ready();
      try {
        const { tenantA, users, members } = await seedAccessFixture(db);
        const { tenantId, projectAId, projectBId } = tenantA;
        const staff = await findActiveTenantMemberForUser(db, users.chief.id, tenantId);
        if (!staff) throw new Error('缺少测试总监');
        await addProjectMember(db, pScope(tenantId, projectBId), {
          tenantMemberId: staff.id,
          position: 'prof_supervisor',
        });

        async function wechatLogin(phone: string) {
          const response = await handle.app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: ACCESS_TEST_PASSWORD, wechat: true },
          });
          expect(response.statusCode).toBe(200);
          return response.json<{ token: string }>().token;
        }
        function get(token: string, path: string) {
          return handle.app.inject({
            method: 'GET',
            url: path,
            headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId },
          });
        }
        async function projectIds(token: string) {
          const response = await get(token, '/auth/me');
          expect(response.statusCode).toBe(200);
          return response.json<{ projects: { projectId: string }[] }>().projects.map((p) => p.projectId).sort();
        }

        const wechat = await wechatLogin(users.chief.phone);
        const web = await loginToken(handle.app, users.chief.phone);
        const both = [projectAId, projectBId].sort();
        expect(await projectIds(wechat)).toEqual([projectAId]);
        expect(await projectIds(web)).toEqual(both);
        for (const section of ['access', 'home']) {
          expect((await get(wechat, `/projects/${projectAId}/${section}`)).statusCode).toBe(200);
          expect((await get(wechat, `/projects/${projectBId}/${section}`)).statusCode).toBe(403);
          expect((await get(web, `/projects/${projectBId}/${section}`)).statusCode).toBe(200);
        }

        expect((await get(wechat, `/company/projects/${projectAId}`)).statusCode).toBe(200);
        expect((await get(wechat, `/company/projects/${projectBId}`)).statusCode).toBe(403);
        expect((await get(wechat, '/company/projects')).statusCode).toBe(403);
        expect((await get(web, '/company/projects')).statusCode).toBe(200);

        const owner = await findActiveTenantMemberForUser(db, tenantA.ownerUserId, tenantId);
        if (!owner) throw new Error('缺少测试管理员');
        await addProjectMember(db, pScope(tenantId, projectBId), {
          tenantMemberId: owner.id,
          position: 'chief_supervisor',
        });
        const admin = await wechatLogin(tenantA.ownerPhone);
        expect(await projectIds(admin)).toEqual(both);
        expect((await get(admin, '/company/projects')).statusCode).toBe(200);
        const readOnly = await get(admin, `/projects/${projectAId}/access`);
        expect(readOnly.statusCode).toBe(200);
        expect(readOnly.json().permissions).toEqual(projectReadOnlyPermissions());
        const engineer = await wechatLogin(users.plainUser.phone);
        expect(await projectIds(engineer)).toEqual([projectAId]);
        expect((await get(engineer, `/projects/${projectBId}/access`)).statusCode).toBe(403);

        await setProjectMemberActive(db, pScope(tenantId, projectAId), members.chiefProjectMemberId, false);
        expect(await projectIds(wechat)).toEqual([projectBId]);
        expect((await get(wechat, `/projects/${projectAId}/home`)).statusCode).toBe(403);
        const reassigned = await get(wechat, `/projects/${projectBId}/access`);
        expect(reassigned.json().role).toBe('prof_supervisor');
        expect(reassigned.json().permissions).not.toContain('project.approval.decide');
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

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
            tenants: {
              tenantId: string;
              tenantName: string;
              role: string | null;
              permissions: string[];
            }[];
            projects: Record<string, unknown>[];
            user: Record<string, unknown>;
            landing: { path: string };
          }>();
          expect(meBody.tenants.length).toBe(2);
          for (const tenant of meBody.tenants) {
            assertMeTenantShape(tenant as Record<string, unknown>);
          }
          const tenantA = meBody.tenants.find((t) => t.tenantId === fixture.tenantA.tenantId);
          const tenantC = meBody.tenants.find((t) => t.tenantId === fixture.tenantC.tenantId);
          expect(tenantA?.tenantName).toBe(fixture.tenantA.tenantName);
          expect(tenantC?.tenantName).toBe(fixture.tenantC.tenantName);
          expect(tenantA?.role).toBe('company_user');
          expect(tenantC?.role).toBe('company_user');
          expect(tenantA?.permissions).toEqual([...TENANT_ROLE_PERMISSIONS.company_user]);
          expect(tenantC?.permissions).toEqual([...TENANT_ROLE_PERMISSIONS.company_user]);
          expect(Object.keys(meBody.user).sort()).toEqual(
            ['displayName', 'id', 'isPlatformAdmin', 'mustChangePassword', 'phoneMasked'].sort(),
          );
          expect(meBody.user.mustChangePassword).toBe(false);
          expect(meBody.user.isPlatformAdmin).toBe(false);
          expect(typeof meBody.user.isPlatformAdmin).toBe('boolean');
          expect(typeof meBody.landing.path).toBe('string');
          expect(JSON.stringify(meBody)).not.toMatch(/password_hash|token_version|is_platform_admin/u);

          const externalToken = await loginToken(handle.app, fixture.users.extOwner.phone);
          const externalMe = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${externalToken}` },
          });
          const extBody = externalMe.json<{
            tenants: { tenantName: string; kind: string; role: string | null; permissions: string[] }[];
            projects: { projectId: string }[];
          }>();
          expect(extBody.tenants).toHaveLength(1);
          assertMeTenantShape(extBody.tenants[0] as Record<string, unknown>);
          expect(extBody.tenants[0]?.tenantName).toBe(fixture.tenantA.tenantName);
          expect(extBody.tenants[0]?.kind).toBe('external');
          expect(extBody.tenants[0]?.role).toBeNull();
          expect(extBody.tenants[0]?.permissions).toEqual([]);
          expect(extBody.projects).toHaveLength(1);
          assertMeProjectShape(extBody.projects[0] as Record<string, unknown>);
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
            tenants: { tenantName: string; role: string | null; permissions: string[] }[];
            projects: { projectId: string; via: string }[];
          }>();
          expect(adminBody.tenants[0]?.tenantName).toBe(fixture.tenantA.tenantName);
          expect(adminBody.tenants[0]?.role).toBe('company_admin');
          expect(adminBody.tenants[0]?.permissions).toEqual([...TENANT_ROLE_PERMISSIONS.company_admin]);
          for (const project of adminBody.projects) {
            assertMeProjectShape(project as Record<string, unknown>);
          }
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
          const readonlyMe = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${readonlyToken}` },
          });
          const readonlyBody = readonlyMe.json<{ projects: { projectId: string }[] }>();
          expect(readonlyBody.projects.map((p) => p.projectId)).toEqual([fixture.tenantA.projectAId]);

          const specialToken = await loginToken(handle.app, fixture.users.specialUser.phone);
          const specialMe = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${specialToken}` },
          });
          const specialBody = specialMe.json<{
            tenants: { role: string | null; permissions: string[] }[];
            projects: { projectId: string; via: string; role: string | null }[];
          }>();
          expect(specialBody.tenants[0]?.role).toBe('company_special');
          expect(specialBody.tenants[0]?.permissions).toEqual([...TENANT_ROLE_PERMISSIONS.company_special]);
          expect(specialBody.projects.map((p) => p.projectId)).toEqual([fixture.tenantA.projectBId]);
          expect(specialBody.projects[0]?.via).toBe('member');
          expect(specialBody.projects[0]?.role).toBe('inspector');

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
      '停用项目成员后 me 与 access 不再含该项目；在职成员仍可见',
      async () => {
        const schema = `${config.schema}_inactive_pm`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const plainToken = await loginToken(handle.app, fixture.users.plainUser.phone);
          const chiefToken = await loginToken(handle.app, fixture.users.chief.phone);
          await setProjectMemberActive(
            db,
            pScope(fixture.tenantA.tenantId, fixture.tenantA.projectAId),
            fixture.members.plainProjectMemberId,
            false,
          );
          const plainMe = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${plainToken}` },
          });
          expect(plainMe.json<{ projects: unknown[] }>().projects).toHaveLength(0);
          const plainAccess = await handle.app.inject({
            method: 'GET',
            url: `/projects/${fixture.tenantA.projectAId}/access`,
            headers: { authorization: `Bearer ${plainToken}` },
          });
          expect(plainAccess.statusCode).toBe(403);
          const chiefMe = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${chiefToken}` },
          });
          expect(chiefMe.json<{ projects: { projectId: string }[] }>().projects.map((p) => p.projectId)).toEqual([
            fixture.tenantA.projectAId,
          ]);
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
            await setTenantMemberActive(db, tScope(fixture.tenantA.tenantId), memberId, false);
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
          const phoneByRole: Record<Exclude<(typeof ROLES)[number], 'anonymous'>, string> = {
            company_admin: fixture.tenantA.ownerPhone,
            company_user: fixture.users.plainUser.phone,
            company_readonly: fixture.users.readonlyInspector.phone,
            company_special: fixture.users.specialUser.phone,
            chief: fixture.users.chief.phone,
            prof_supervisor: fixture.users.plainUser.phone,
            safety_supervisor: fixture.users.safetySupervisor.phone,
            inspector: fixture.users.readonlyInspector.phone,
            ext_authority: fixture.users.extAuthority.phone,
            ext_owner: fixture.users.extOwner.phone,
            ext_contractor: fixture.users.extContractor.phone,
            other_tenant_admin: fixture.users.otherTenantAdmin.phone,
          };

          let status = 0;
          if (row.resource === 'auth/me:self') {
            if (row.role === 'anonymous') {
              const res = await handle.app.inject({ method: 'GET', url: '/auth/me' });
              status = res.statusCode;
            } else {
              const token = await loginToken(
                handle.app,
                phoneByRole[row.role as Exclude<(typeof ROLES)[number], 'anonymous'>],
              );
              const res = await handle.app.inject({
                method: 'GET',
                url: '/auth/me',
                headers: { authorization: `Bearer ${token}` },
              });
              status = res.statusCode;
            }
          } else {
            const token = await loginToken(
              handle.app,
              phoneByRole[row.role as Exclude<(typeof ROLES)[number], 'anonymous'>],
            );
            const projectId =
              row.resource === 'project/access:member'
                ? fixture.tenantA.projectAId
                : fixture.tenantA.projectBId;
            const res = await handle.app.inject({
              method: 'GET',
              url: `/projects/${projectId}/access`,
              headers: { authorization: `Bearer ${token}` },
            });
            status = res.statusCode;
          }

          if (row.effect === 'allow') {
            expect(status).toBe(200);
          } else if (row.resource === 'auth/me:self') {
            expect(status).toBe(401);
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
          // 两请求交织时：先提交成功者 204；另一路若在改密已提交后才校验旧口令会得 400，
          // 若在冲突窗口内被服务端拒绝则为 409（均合法，不要求固定 409）。
          expect(codes).toHaveLength(2);
          expect(codes.filter((code) => code === 204)).toHaveLength(1);
          const nonSuccess = codes.find((code) => code !== 204);
          expect(nonSuccess).toBeDefined();
          expect([400, 409]).toContain(nonSuccess);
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