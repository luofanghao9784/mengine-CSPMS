/**
 * F-20a 角色 × 权限点测试路由矩阵（仅本文件注册 `_perm-test/*` 路由）。
 */

import type { FastifyInstance } from 'fastify';
import { defineRoleMatrix } from '@mengine/shared';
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
import type { ApiEnv } from '../env.ts';
import { setTenantMemberActive } from '../data/tenant-members.ts';
import { loginToken, seedAccessFixture } from '../routes/access-test-seed.ts';
import { TENANT_ID_HEADER } from './guard.ts';

const BASE_ENV: ApiEnv = {
  APP_ENV: 'test',
  PORT: 3100,
  HOST: '127.0.0.1',
  LOG_LEVEL: 'error',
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
  'company_special',
  'chief',
  'prof_supervisor',
  'safety_supervisor',
  'inspector',
  'ext_authority',
  'ext_owner',
  'ext_contractor',
  'anonymous',
  'other_tenant_admin',
] as const;

type MatrixRole = (typeof ROLES)[number];

const RESOURCES = [
  'tenant:company.member.manage',
  'tenant:project.approve',
  'project:record.create:member',
  'project:record.create:admin_non_member',
  'project:approval.decide:member',
  'project:archive.view:member',
  'project:home.view:admin_non_member',
  'project:home.view:special_not_on_project_a',
] as const;

const matrix = defineRoleMatrix({
  table: 'F-20a 权限守卫 × 测试路由',
  roles: ROLES,
  resources: RESOURCES,
  cases: [
    { name: '公司管理员可管成员', role: 'company_admin', resource: 'tenant:company.member.manage', effect: 'allow' },
    { name: '公司普通不能管成员', role: 'company_user', resource: 'tenant:company.member.manage', effect: 'deny' },
    { name: '公司管理员可立项审批', role: 'company_admin', resource: 'tenant:project.approve', effect: 'allow' },
    { name: '公司普通不能立项审批', role: 'company_user', resource: 'tenant:project.approve', effect: 'deny' },
    { name: '总监可创建记录', role: 'chief', resource: 'project:record.create:member', effect: 'allow' },
    { name: '建设单位不能创建记录', role: 'ext_owner', resource: 'project:record.create:member', effect: 'deny' },
    { name: '管理员在非成员项目不能创建记录', role: 'company_admin', resource: 'project:record.create:admin_non_member', effect: 'deny' },
    { name: '特殊用户可在项目乙创建记录', role: 'company_special', resource: 'project:record.create:admin_non_member', effect: 'allow' },
    { name: '监理员在成员项目可创建记录', role: 'inspector', resource: 'project:record.create:member', effect: 'allow' },
    { name: '总监可审批决策', role: 'chief', resource: 'project:approval.decide:member', effect: 'allow' },
    { name: '监理员不能审批决策', role: 'inspector', resource: 'project:approval.decide:member', effect: 'deny' },
    { name: '监理员可看归档', role: 'inspector', resource: 'project:archive.view:member', effect: 'allow' },
    { name: '施工单位不能看归档', role: 'ext_contractor', resource: 'project:archive.view:member', effect: 'deny' },
    { name: '管理员非成员可读首页', role: 'company_admin', resource: 'project:home.view:admin_non_member', effect: 'allow' },
    { name: '公司普通非成员不能读首页', role: 'company_user', resource: 'project:home.view:admin_non_member', effect: 'deny' },
    { name: '公司只读不能管成员', role: 'company_readonly', resource: 'tenant:company.member.manage', effect: 'deny' },
    { name: '特殊用户不能管成员', role: 'company_special', resource: 'tenant:company.member.manage', effect: 'deny' },
    { name: '专监不能立项审批', role: 'prof_supervisor', resource: 'tenant:project.approve', effect: 'deny' },
    { name: '安监不能立项审批', role: 'safety_supervisor', resource: 'tenant:project.approve', effect: 'deny' },
    { name: '安监可创建记录', role: 'safety_supervisor', resource: 'project:record.create:member', effect: 'allow' },
    { name: '主管部门不能创建记录', role: 'ext_authority', resource: 'project:record.create:member', effect: 'deny' },
    { name: '他租户管理员不能管本租户成员', role: 'other_tenant_admin', resource: 'tenant:company.member.manage', effect: 'deny' },
    { name: '匿名不能管成员', role: 'anonymous', resource: 'tenant:company.member.manage', effect: 'deny' },
    { name: '公司只读在成员项目不能创建记录', role: 'company_readonly', resource: 'project:record.create:member', effect: 'deny' },
    { name: '专监不能审批决策', role: 'prof_supervisor', resource: 'project:approval.decide:member', effect: 'deny' },
    { name: '安监不能审批决策', role: 'safety_supervisor', resource: 'project:approval.decide:member', effect: 'deny' },
    { name: '主管部门不能审批决策', role: 'ext_authority', resource: 'project:approval.decide:member', effect: 'deny' },
    { name: '建设单位可看归档', role: 'ext_owner', resource: 'project:archive.view:member', effect: 'allow' },
    { name: '专监可看归档', role: 'prof_supervisor', resource: 'project:archive.view:member', effect: 'allow' },
    { name: '特殊用户不能立项审批', role: 'company_special', resource: 'tenant:project.approve', effect: 'deny' },
    { name: '他租户管理员不能非成员读首页', role: 'other_tenant_admin', resource: 'project:home.view:admin_non_member', effect: 'deny' },
    { name: '匿名不能读非成员首页', role: 'anonymous', resource: 'project:home.view:admin_non_member', effect: 'deny' },
    { name: '施工单位不能非成员读首页', role: 'ext_contractor', resource: 'project:home.view:admin_non_member', effect: 'deny' },
    { name: '主管部门不能非成员读首页', role: 'ext_authority', resource: 'project:home.view:admin_non_member', effect: 'deny' },
    { name: '公司只读不能立项审批', role: 'company_readonly', resource: 'tenant:project.approve', effect: 'deny' },
    { name: '施工单位不能审批', role: 'ext_contractor', resource: 'project:approval.decide:member', effect: 'deny' },
    { name: '他租户管理员不能审批', role: 'other_tenant_admin', resource: 'project:approval.decide:member', effect: 'deny' },
    { name: '公司只读不能审批', role: 'company_readonly', resource: 'project:approval.decide:member', effect: 'deny' },
    { name: '专监可创建记录', role: 'prof_supervisor', resource: 'project:record.create:member', effect: 'allow' },
    { name: '特殊用户不能创建记录', role: 'company_special', resource: 'project:record.create:member', effect: 'deny' },
    {
      name: '特殊用户是项目乙成员可读首页（第11条项目角色）',
      role: 'company_special',
      resource: 'project:home.view:admin_non_member',
      effect: 'allow',
    },
    {
      name: '特殊用户未加入项目甲不能读首页',
      role: 'company_special',
      resource: 'project:home.view:special_not_on_project_a',
      effect: 'deny',
    },
    {
      name: '总监已加入项目甲可读首页',
      role: 'chief',
      resource: 'project:home.view:special_not_on_project_a',
      effect: 'allow',
    },
    { name: '安监不能读非成员首页', role: 'safety_supervisor', resource: 'project:home.view:admin_non_member', effect: 'deny' },
    { name: '安监可读成员归档', role: 'safety_supervisor', resource: 'project:archive.view:member', effect: 'allow' },
    { name: '总监不能读非成员首页', role: 'chief', resource: 'project:home.view:admin_non_member', effect: 'deny' },
    {
      name: '公司普通非项目成员不能看归档',
      role: 'company_user',
      resource: 'project:archive.view:member',
      effect: 'deny',
    },
    { name: '公司管理员不能审批决策', role: 'company_admin', resource: 'project:approval.decide:member', effect: 'deny' },
    { name: '公司管理员可管成员（复核）', role: 'company_admin', resource: 'tenant:company.member.manage', effect: 'allow' },
  ],
});

function registerPermissionTestRoutes(app: FastifyInstance): void {
  const ok = async () => ({ ok: true as const });
  app.get('/_perm-test/tenant/members', {
    config: { access: { permission: 'company.member.manage', scope: 'tenant' } },
  }, ok);
  app.post('/_perm-test/tenant/project-approve', {
    config: { access: { permission: 'project.approve', scope: 'tenant' } },
  }, ok);
  app.post('/_perm-test/project/:pid/records', {
    config: { access: { permission: 'project.record.create', scope: 'project', projectParam: 'pid' } },
  }, ok);
  app.post('/_perm-test/project/:pid/approval-decide', {
    config: { access: { permission: 'project.approval.decide', scope: 'project', projectParam: 'pid' } },
  }, ok);
  app.get('/_perm-test/project/:pid/archive', {
    config: { access: { permission: 'project.archive.view', scope: 'project', projectParam: 'pid' } },
  }, ok);
  app.get('/_perm-test/project/:pid/home', {
    config: { access: { permission: 'project.home.view', scope: 'project', projectParam: 'pid' } },
  }, ok);
}

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  return url;
}

interface MatrixPhones {
  readonly company_admin: string;
  readonly company_user: string;
  readonly company_readonly: string;
  readonly company_special: string;
  readonly chief: string;
  readonly prof_supervisor: string;
  readonly safety_supervisor: string;
  readonly inspectorStaff: string;
  readonly multiTenantOnly: string;
  readonly ext_authority: string;
  readonly ext_owner: string;
  readonly ext_contractor: string;
  readonly other_tenant_admin: string;
}

function phoneForMatrixCase(
  role: MatrixRole,
  resource: (typeof RESOURCES)[number],
  phones: MatrixPhones,
): string | null {
  if (role === 'anonymous') {
    return null;
  }
  if (role === 'inspector') {
    return phones.inspectorStaff;
  }
  if (role === 'company_readonly') {
    return phones.company_readonly;
  }
  if (role === 'company_user' && resource === 'project:archive.view:member') {
    return phones.multiTenantOnly;
  }
  if (role === 'prof_supervisor') {
    return phones.prof_supervisor;
  }
  return phones[role];
}

function requestForResource(
  resource: (typeof RESOURCES)[number],
  fixture: Awaited<ReturnType<typeof seedAccessFixture>>,
): { method: string; url: string; tenantHeader?: string } {
  switch (resource) {
    case 'tenant:company.member.manage':
      return {
        method: 'GET',
        url: '/_perm-test/tenant/members',
        tenantHeader: fixture.tenantA.tenantId,
      };
    case 'tenant:project.approve':
      return {
        method: 'POST',
        url: '/_perm-test/tenant/project-approve',
        tenantHeader: fixture.tenantA.tenantId,
      };
    case 'project:record.create:member':
      return { method: 'POST', url: `/_perm-test/project/${fixture.tenantA.projectAId}/records` };
    case 'project:record.create:admin_non_member':
      return { method: 'POST', url: `/_perm-test/project/${fixture.tenantA.projectBId}/records` };
    case 'project:approval.decide:member':
      return { method: 'POST', url: `/_perm-test/project/${fixture.tenantA.projectAId}/approval-decide` };
    case 'project:archive.view:member':
      return { method: 'GET', url: `/_perm-test/project/${fixture.tenantA.projectAId}/archive` };
    case 'project:home.view:admin_non_member':
      return { method: 'GET', url: `/_perm-test/project/${fixture.tenantA.projectBId}/home` };
    case 'project:home.view:special_not_on_project_a':
      return { method: 'GET', url: `/_perm-test/project/${fixture.tenantA.projectAId}/home` };
    default: {
      const _exhaustive: never = resource;
      return _exhaustive;
    }
  }
}

describe(matrix.table, () => {
  it('矩阵包含全部 13 个角色', () => {
    const used = new Set(matrix.cases.map((item) => item.role));
    for (const role of ROLES) {
      expect(used.has(role)).toBe(true);
    }
  });

  registerDatabaseSuite('权限矩阵路由', (database: DatabaseSuite) => {
    const { config } = database;

    it.each(matrix.rows)('$label', async (row) => {
      const schema = `${config.schema}_f20a_${row.role}_${row.effect}`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const db = createDb(url);
      const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
      registerPermissionTestRoutes(handle.app);
      await handle.app.ready();
      try {
        const fixture = await seedAccessFixture(db);
        const phones = {
          company_admin: fixture.tenantA.ownerPhone,
          company_user: fixture.users.plainUser.phone,
          company_readonly: fixture.users.readonlyInspector.phone,
          company_special: fixture.users.specialUser.phone,
          chief: fixture.users.chief.phone,
          prof_supervisor: fixture.users.plainUser.phone,
          profSupervisor: fixture.users.plainUser.phone,
          safety_supervisor: fixture.users.safetySupervisor.phone,
          inspectorStaff: fixture.users.inspectorStaff.phone,
          multiTenantOnly: fixture.users.multi.phone,
          ext_authority: fixture.users.extAuthority.phone,
          ext_owner: fixture.users.extOwner.phone,
          ext_contractor: fixture.users.extContractor.phone,
          other_tenant_admin: fixture.users.otherTenantAdmin.phone,
        } as const;

        const resourceKey = row.resource as (typeof RESOURCES)[number];
        const target = requestForResource(resourceKey, fixture);
        const phone = phoneForMatrixCase(row.role as MatrixRole, resourceKey, phones);
        const headers: Record<string, string> = {};
        if (phone !== null) {
          const token = await loginToken(handle.app, phone);
          headers.authorization = `Bearer ${token}`;
        }
        if (target.tenantHeader !== undefined) {
          headers[TENANT_ID_HEADER] = target.tenantHeader;
        }

        const response = await handle.app.inject({
          method: target.method,
          url: target.url,
          headers,
        });

        const expectedStatus = row.effect === 'allow' ? 200 : row.role === 'anonymous' ? 401 : 403;
        expect(response.statusCode).toBe(expectedStatus);
        if (expectedStatus === 401) {
          expect(response.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
        }
        if (expectedStatus === 403) {
          expect(response.json<{ code: string }>().code).toBe('FORBIDDEN');
        }
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it(
      '公司级：缺少 X-Tenant-Id、他租户、停用成员关系 → 403',
      async () => {
        const schema = `${config.schema}_f20a_tenant_header`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        registerPermissionTestRoutes(handle.app);
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const token = await loginToken(handle.app, fixture.tenantA.ownerPhone);

          const missing = await handle.app.inject({
            method: 'GET',
            url: '/_perm-test/tenant/members',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(missing.statusCode).toBe(403);
          expect(missing.json<{ code: string }>().code).toBe('FORBIDDEN');

          const otherTenant = await handle.app.inject({
            method: 'GET',
            url: '/_perm-test/tenant/members',
            headers: {
              authorization: `Bearer ${token}`,
              [TENANT_ID_HEADER]: fixture.tenantB.tenantId,
            },
          });
          expect(otherTenant.statusCode).toBe(403);
          expect(otherTenant.json<{ code: string }>().code).toBe('FORBIDDEN');

          const otherAdminToken = await loginToken(handle.app, fixture.users.otherTenantAdmin.phone);
          const wrongTenant = await handle.app.inject({
            method: 'GET',
            url: '/_perm-test/tenant/members',
            headers: {
              authorization: `Bearer ${otherAdminToken}`,
              [TENANT_ID_HEADER]: fixture.tenantA.tenantId,
            },
          });
          expect(wrongTenant.statusCode).toBe(403);
          expect(wrongTenant.json<{ code: string }>().code).toBe('FORBIDDEN');

          const plainToken = await loginToken(handle.app, fixture.users.plainUser.phone);
          const plainMember = await db.query<{ id: string }>(
            `SELECT id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
            [fixture.tenantA.tenantId, fixture.users.plainUser.id],
          );
          const plainMemberId = plainMember.rows[0]?.id;
          expect(plainMemberId).toBeDefined();
          await setTenantMemberActive(db, fixture.tenantA.tenantId, plainMemberId!, false);
          const inactiveMember = await handle.app.inject({
            method: 'GET',
            url: '/_perm-test/tenant/members',
            headers: {
              authorization: `Bearer ${plainToken}`,
              [TENANT_ID_HEADER]: fixture.tenantA.tenantId,
            },
          });
          expect(inactiveMember.statusCode).toBe(403);
          expect(inactiveMember.json<{ code: string }>().code).toBe('FORBIDDEN');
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
      '双向权限：/projects/:pid/access 成员 200 / 非成员 403',
      async () => {
        const schema = `${config.schema}_f20a_access_bidir`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const memberToken = await loginToken(handle.app, fixture.users.plainUser.phone);
          const member = await handle.app.inject({
            method: 'GET',
            url: `/projects/${fixture.tenantA.projectAId}/access`,
            headers: { authorization: `Bearer ${memberToken}` },
          });
          expect(member.statusCode).toBe(200);

          const nonMemberToken = await loginToken(handle.app, fixture.users.plainUser.phone);
          const nonMember = await handle.app.inject({
            method: 'GET',
            url: `/projects/${fixture.tenantA.projectBId}/access`,
            headers: { authorization: `Bearer ${nonMemberToken}` },
          });
          expect(nonMember.statusCode).toBe(403);
          expect(nonMember.json<{ code: string }>().code).toBe('FORBIDDEN');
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

/** 表格名供 PR 说明引用 */
export const F20A_ROLE_MATRIX_TABLE_NAME = matrix.table;