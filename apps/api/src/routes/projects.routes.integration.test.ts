/**
 * F-33 公司项目管理接口集成用例。
 */

import { randomUUID } from 'node:crypto';

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import type { Db } from '../data/db.ts';
import { createDb } from '../data/db.ts';
import { addProjectMember } from '../data/project-members.ts';
import { listProjectStatusEvents, transitionProjectStatus } from '../data/project-status.ts';
import { createProject, findProjectById } from '../data/projects.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import {
  addTenantMember,
  findRoleIdByCode,
  provisionTenantOwnerMember,
  setTenantMemberActive,
} from '../data/tenant-members.ts';
import { createTenant } from '../data/tenants.ts';
import { createUser } from '../data/users.ts';
import type { ProjectStatus } from '../data/types.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  DATABASE_INTEGRATION_TIMEOUT_MS,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import type { ApiEnv } from '../env.ts';
import { ACCESS_TEST_PASSWORD, loginToken } from './access-test-seed.ts';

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

const ALL_TENANT_PERMISSIONS: readonly string[] = [...TENANT_PERMISSION_CODES];

interface Fixture {
  readonly tenantAId: string;
  readonly adminAToken: string;
  readonly plainToken: string;
  readonly readonlyToken: string;
  readonly tenantBId: string;
  readonly adminBToken: string;
  readonly adminBMemberId: string;
  readonly staffMemberId: string;
  readonly staff2MemberId: string;
  readonly inactiveMemberId: string;
  readonly projectPendingId: string;
  readonly projectInProgressId: string;
  readonly projectClosedId: string;
  readonly tenantBProjectId: string;
}

interface TestContext {
  readonly schema: string;
  readonly db: Db;
  readonly app: Awaited<ReturnType<typeof buildApp>>['app'];
  readonly fixture: Fixture;
  close(): Promise<void>;
}

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  return url;
}

async function advanceTo(
  db: Db,
  tenantId: string,
  projectId: string,
  actorMemberId: string,
  target: ProjectStatus,
): Promise<void> {
  const chain: ReadonlyArray<{ readonly from: ProjectStatus; readonly to: ProjectStatus }> = [
    { from: 'pending_approval', to: 'negotiating' },
    { from: 'negotiating', to: 'in_progress' },
    { from: 'in_progress', to: 'closing' },
    { from: 'closing', to: 'closed' },
  ];
  for (const step of chain) {
    const loaded = await findProjectById(db, tScope(tenantId), projectId);
    if (loaded === null) throw new Error('项目不存在');
    if (loaded.status === target) return;
    if (loaded.status === step.from) {
      await transitionProjectStatus(db, tScope(tenantId), {
        projectId,
        toStatus: step.to,
        actorMemberId,
        actorPermissions: ALL_TENANT_PERMISSIONS,
        expectedFromStatus: step.from,
      });
    }
  }
  const final = await findProjectById(db, tScope(tenantId), projectId);
  if (final?.status !== target) {
    throw new Error(`无法推进到目标状态 ${target}，当前 ${final?.status ?? 'missing'}`);
  }
}

async function setup(
  config: DatabaseSuite['config'],
  suffix: string,
): Promise<TestContext> {
  const schema = `${config.schema}_${suffix}`;
  const url = await migrateFreshSchema(config.migrationUrl, schema);
  const db = createDb(url);
  const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
  await handle.app.ready();

  const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
  const adminRoleId = await findRoleIdByCode(db, 'company_admin');
  const userRoleId = await findRoleIdByCode(db, 'company_user');
  const readonlyRoleId = await findRoleIdByCode(db, 'company_readonly');

  const adminAUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-租户甲管理（演示）',
    passwordHash,
  });
  const plainUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-普通用户（演示）',
    passwordHash,
  });
  const readonlyUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-只读用户（演示）',
    passwordHash,
  });
  const staffUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-总监甲（演示）',
    passwordHash,
  });
  const staff2User = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-总监乙（演示）',
    passwordHash,
  });
  const inactiveUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-停用总监（演示）',
    passwordHash,
  });
  const adminBUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-租户乙管理（演示）',
    passwordHash,
  });

  const tenantA = await createTenant(db, `测试-租户甲F33（演示）-${Date.now()}`);
  const adminA = await provisionTenantOwnerMember(db, {
    tenantId: tenantA.id,
    userId: adminAUser.id,
    adminRoleId,
  });
  const plainMember = await addTenantMember(db, tScope(tenantA.id), {
    userId: plainUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const readonlyMember = await addTenantMember(db, tScope(tenantA.id), {
    userId: readonlyUser.id,
    kind: 'staff',
    roleId: readonlyRoleId,
  });
  const staffMember = await addTenantMember(db, tScope(tenantA.id), {
    userId: staffUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const staff2Member = await addTenantMember(db, tScope(tenantA.id), {
    userId: staff2User.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const inactiveMember = await addTenantMember(db, tScope(tenantA.id), {
    userId: inactiveUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  await setTenantMemberActive(db, tScope(tenantA.id), inactiveMember.id, false);

  const projectPending = await createProject(db, tScope(tenantA.id), {
    code: `测试-A-甲-${suffix}`,
    name: '演示项目-甲（测试）',
    startDate: '2026-01-01',
  });
  const projectInProgress = await createProject(db, tScope(tenantA.id), {
    code: `测试-A-乙-${suffix}`,
    name: '演示项目-乙（测试）',
    startDate: '2026-02-01',
  });
  const projectClosed = await createProject(db, tScope(tenantA.id), {
    code: `测试-A-丙-${suffix}`,
    name: '演示项目-丙（测试）',
    startDate: '2026-03-01',
  });

  await addProjectMember(db, pScope(tenantA.id, projectPending.id), {
    tenantMemberId: staffMember.id,
    position: 'chief_supervisor',
  });
  await addProjectMember(db, pScope(tenantA.id, projectPending.id), {
    tenantMemberId: plainMember.id,
    position: 'prof_supervisor',
  });
  await addProjectMember(db, pScope(tenantA.id, projectPending.id), {
    tenantMemberId: readonlyMember.id,
    position: 'inspector',
  });

  await advanceTo(db, tenantA.id, projectInProgress.id, adminA.id, 'in_progress');
  await advanceTo(db, tenantA.id, projectClosed.id, adminA.id, 'closed');

  const tenantB = await createTenant(db, `测试-租户乙F33（演示）-${Date.now() + 1}`);
  const adminB = await provisionTenantOwnerMember(db, {
    tenantId: tenantB.id,
    userId: adminBUser.id,
    adminRoleId,
  });
  const tenantBProject = await createProject(db, tScope(tenantB.id), {
    code: `测试-B-甲-${suffix}`,
    name: '演示项目-乙公司（测试）',
    startDate: '2026-04-01',
  });

  const adminAToken = await loginToken(handle.app, adminAUser.phone);
  const plainToken = await loginToken(handle.app, plainUser.phone);
  const readonlyToken = await loginToken(handle.app, readonlyUser.phone);
  const adminBToken = await loginToken(handle.app, adminBUser.phone);

  return {
    schema,
    db,
    app: handle.app,
    fixture: {
      tenantAId: tenantA.id,
      adminAToken,
      plainToken,
      readonlyToken,
      tenantBId: tenantB.id,
      adminBToken,
      adminBMemberId: adminB.id,
      staffMemberId: staffMember.id,
      staff2MemberId: staff2Member.id,
      inactiveMemberId: inactiveMember.id,
      projectPendingId: projectPending.id,
      projectInProgressId: projectInProgress.id,
      projectClosedId: projectClosed.id,
      tenantBProjectId: tenantBProject.id,
    },
    async close() {
      await handle.app.close();
      await handle.database.close();
      await db.close();
      await dropSchema(config.migrationUrl, schema);
    },
  };
}

function auth(token: string, tenantId: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId };
}

function projectPath(projectId: string): string {
  return `/company/projects/${projectId}`;
}

async function listBody(
  app: TestContext['app'],
  token: string,
  tenantId: string,
  query: string,
): Promise<{ items: Record<string, unknown>[]; total: number }> {
  const response = await app.inject({
    method: 'GET',
    url: `/company/projects${query}`,
    headers: auth(token, tenantId),
  });
  expect(response.statusCode).toBe(200);
  return response.json();
}

describe('F-33 公司项目管理接口', () => {
  registerDatabaseSuite('公司项目列表与新增', (database: DatabaseSuite) => {
    const { config } = database;

    it('验收1：管理员看到全部项目，分页与名称筛选正确', async () => {
      const ctx = await setup(config, 'list');
      try {
        const firstPage = await listBody(ctx.app, ctx.fixture.adminAToken, ctx.fixture.tenantAId, '?page=1&pageSize=2');
        expect(firstPage.total).toBe(3);
        expect(firstPage.items).toHaveLength(2);

        const secondPage = await listBody(ctx.app, ctx.fixture.adminAToken, ctx.fixture.tenantAId, '?page=2&pageSize=2');
        expect(secondPage.total).toBe(3);
        expect(secondPage.items).toHaveLength(1);

        const filtered = await listBody(
          ctx.app,
          ctx.fixture.adminAToken,
          ctx.fixture.tenantAId,
          '?page=1&pageSize=10&name=%E7%94%B2',
        );
        expect(filtered.total).toBe(1);
        expect(filtered.items[0]).toMatchObject({
          id: ctx.fixture.projectPendingId,
          code: `测试-A-甲-list`,
          name: '演示项目-甲（测试）',
          status: 'pending_approval',
          startDate: '2026-01-01',
          endDate: null,
          memberCount: 3,
          workerCount: 0,
          chiefSupervisor: {
            memberId: ctx.fixture.staffMemberId,
            displayName: '测试-总监甲（演示）',
          },
        });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收2：普通用户只看参与项目；只读用户可看但写接口全部 403', async () => {
      const ctx = await setup(config, 'visibility');
      try {
        const admin = await listBody(ctx.app, ctx.fixture.adminAToken, ctx.fixture.tenantAId, '?pageSize=50');
        expect(admin.total).toBe(3);

        const plain = await listBody(ctx.app, ctx.fixture.plainToken, ctx.fixture.tenantAId, '?pageSize=50');
        expect(plain.total).toBe(1);
        expect(plain.items[0]?.id).toBe(ctx.fixture.projectPendingId);

        const readonly = await listBody(ctx.app, ctx.fixture.readonlyToken, ctx.fixture.tenantAId, '?pageSize=50');
        expect(readonly.total).toBe(1);
        expect(readonly.items[0]?.id).toBe(ctx.fixture.projectPendingId);

        const headers = auth(ctx.fixture.readonlyToken, ctx.fixture.tenantAId);
        const create = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects',
          headers,
          payload: { name: '演示项目-只读创建（测试）', startDate: '2026-05-01' },
        });
        expect(create.statusCode).toBe(403);
        expect(create.json()).toMatchObject({ code: 'FORBIDDEN' });

        const patch = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(ctx.fixture.projectPendingId),
          headers,
          payload: { name: '演示项目-只读改名（测试）' },
        });
        expect(patch.statusCode).toBe(403);

        const transition = await ctx.app.inject({
          method: 'POST',
          url: `${projectPath(ctx.fixture.projectPendingId)}/transitions`,
          headers,
          payload: { to: 'negotiating' },
        });
        expect(transition.statusCode).toBe(403);

        const remove = await ctx.app.inject({
          method: 'DELETE',
          url: projectPath(ctx.fixture.projectClosedId),
          headers,
        });
        expect(remove.statusCode).toBe(403);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收3：新建项目 201、待审批、编号唯一；别家/停用成员做总监被拒', async () => {
      const ctx = await setup(config, 'create');
      try {
        const headers = auth(ctx.fixture.adminAToken, ctx.fixture.tenantAId);
        const first = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects',
          headers,
          payload: {
            name: '演示项目-新建一（测试）',
            startDate: '2026-05-01',
            endDate: '2026-08-01',
            chiefMemberId: ctx.fixture.staffMemberId,
          },
        });
        expect(first.statusCode).toBe(201);
        const firstBody = first.json<{ id: string; code: string; status: string }>();
        expect(firstBody.status).toBe('pending_approval');
        expect(firstBody.code).toMatch(/^PRJ-\d{8}-[0-9A-F]{6}$/u);

        const second = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects',
          headers,
          payload: { name: '演示项目-新建二（测试）', startDate: '2026-05-02' },
        });
        expect(second.statusCode).toBe(201);
        expect(second.json<{ code: string }>().code).not.toBe(firstBody.code);

        const created = await listBody(
          ctx.app,
          ctx.fixture.adminAToken,
          ctx.fixture.tenantAId,
          '?pageSize=50&name=%E6%BC%94%E7%A4%BA%E9%A1%B9%E7%9B%AE-%E6%96%B0%E5%BB%BA%E4%B8%80',
        );
        expect(created.total).toBe(1);
        expect(created.items[0]).toMatchObject({
          id: firstBody.id,
          chiefSupervisor: { memberId: ctx.fixture.staffMemberId, displayName: '测试-总监甲（演示）' },
          memberCount: 1,
        });

        const crossTenantChief = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects',
          headers,
          payload: {
            name: '演示项目-别家总监（测试）',
            startDate: '2026-05-03',
            chiefMemberId: ctx.fixture.adminBMemberId,
          },
        });
        expect(crossTenantChief.statusCode).toBe(422);
        expect(crossTenantChief.json()).toMatchObject({ code: 'PROJECT_CHIEF_INVALID' });

        const inactiveChief = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects',
          headers,
          payload: {
            name: '演示项目-停用总监（测试）',
            startDate: '2026-05-04',
            chiefMemberId: ctx.fixture.inactiveMemberId,
          },
        });
        expect(inactiveChief.statusCode).toBe(422);
        expect(inactiveChief.json()).toMatchObject({ code: 'PROJECT_CHIEF_INVALID' });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收4：编辑名称/日期/总监成功；日期倒置 400；已结束 409', async () => {
      const ctx = await setup(config, 'edit');
      try {
        const headers = auth(ctx.fixture.adminAToken, ctx.fixture.tenantAId);
        const updated = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(ctx.fixture.projectPendingId),
          headers,
          payload: {
            name: '演示项目-甲改名（测试）',
            startDate: '2026-01-15',
            endDate: '2026-09-30',
            chiefMemberId: ctx.fixture.staff2MemberId,
          },
        });
        expect(updated.statusCode).toBe(200);
        expect(updated.json()).toMatchObject({
          id: ctx.fixture.projectPendingId,
          name: '演示项目-甲改名（测试）',
          startDate: '2026-01-15',
          endDate: '2026-09-30',
        });

        const listed = await listBody(
          ctx.app,
          ctx.fixture.adminAToken,
          ctx.fixture.tenantAId,
          '?pageSize=50&name=%E7%94%B2%E6%94%B9%E5%90%8D',
        );
        expect(listed.total).toBe(1);
        expect(listed.items[0]?.chiefSupervisor).toMatchObject({
          memberId: ctx.fixture.staff2MemberId,
          displayName: '测试-总监乙（演示）',
        });

        const badRange = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(ctx.fixture.projectPendingId),
          headers,
          payload: { startDate: '2026-10-01' },
        });
        expect(badRange.statusCode).toBe(400);
        expect(badRange.json()).toMatchObject({ code: 'PROJECT_DATE_RANGE_INVALID' });

        const closedEdit = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(ctx.fixture.projectClosedId),
          headers,
          payload: { name: '演示项目-已结束改名（测试）' },
        });
        expect(closedEdit.statusCode).toBe(409);
        expect(closedEdit.json()).toMatchObject({ code: 'PROJECT_NOT_EDITABLE' });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收5：合法流转写事件；非法转换 409；重新启动按转换表执行', async () => {
      const ctx = await setup(config, 'transition');
      try {
        const headers = auth(ctx.fixture.adminAToken, ctx.fixture.tenantAId);

        const illegal = await ctx.app.inject({
          method: 'POST',
          url: `${projectPath(ctx.fixture.projectPendingId)}/transitions`,
          headers,
          payload: { to: 'closed' },
        });
        expect(illegal.statusCode).toBe(409);
        expect(illegal.json()).toMatchObject({ code: 'TRANSITION_NOT_ALLOWED' });

        const legal = await ctx.app.inject({
          method: 'POST',
          url: `${projectPath(ctx.fixture.projectPendingId)}/transitions`,
          headers,
          payload: { to: 'negotiating', reason: '测试-通过立项（演示）' },
        });
        expect(legal.statusCode).toBe(200);
        expect(legal.json()).toMatchObject({
          project: { status: 'negotiating' },
          event: {
            fromStatus: 'pending_approval',
            toStatus: 'negotiating',
            reason: '测试-通过立项（演示）',
          },
        });

        const events = await listProjectStatusEvents(ctx.db, pScope(ctx.fixture.tenantAId, ctx.fixture.projectPendingId));
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ fromStatus: 'pending_approval', toStatus: 'negotiating' });

        const restart = await ctx.app.inject({
          method: 'POST',
          url: `${projectPath(ctx.fixture.projectClosedId)}/transitions`,
          headers,
          payload: { to: 'pending_approval', reason: '测试-重新启动（演示）' },
        });
        expect(restart.statusCode).toBe(200);
        expect(restart.json()).toMatchObject({ project: { status: 'pending_approval' } });
        const reset = await findProjectById(ctx.db, tScope(ctx.fixture.tenantAId), ctx.fixture.projectClosedId);
        expect(reset?.status).toBe('pending_approval');
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收6：批量结束逐个返回结果；超过 50 个 400', async () => {
      const ctx = await setup(config, 'batch');
      try {
        const headers = auth(ctx.fixture.adminAToken, ctx.fixture.tenantAId);
        const response = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects/batch-close',
          headers,
          payload: { ids: [ctx.fixture.projectInProgressId, ctx.fixture.projectPendingId] },
        });
        expect(response.statusCode).toBe(200);
        const body = response.json<{
          results: { id: string; ok: boolean; status?: string; code?: string }[];
        }>();
        expect(body.results).toHaveLength(2);
        const ok = body.results.find((item) => item.id === ctx.fixture.projectInProgressId);
        const failed = body.results.find((item) => item.id === ctx.fixture.projectPendingId);
        expect(ok).toMatchObject({ ok: true, status: 'closing' });
        expect(failed).toMatchObject({ ok: false, code: 'TRANSITION_NOT_ALLOWED' });

        const tooMany = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects/batch-close',
          headers,
          payload: { ids: Array.from({ length: 51 }, () => randomUUID()) },
        });
        expect(tooMany.statusCode).toBe(400);
        expect(tooMany.json()).toMatchObject({ code: 'INVALID_REQUEST' });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收7：已结束项目 204；非已结束 409', async () => {
      const ctx = await setup(config, 'delete');
      try {
        const headers = auth(ctx.fixture.adminAToken, ctx.fixture.tenantAId);
        const deleted = await ctx.app.inject({
          method: 'DELETE',
          url: projectPath(ctx.fixture.projectClosedId),
          headers,
        });
        expect(deleted.statusCode).toBe(204);
        expect(await findProjectById(ctx.db, tScope(ctx.fixture.tenantAId), ctx.fixture.projectClosedId)).toBeNull();

        const notClosed = await ctx.app.inject({
          method: 'DELETE',
          url: projectPath(ctx.fixture.projectPendingId),
          headers,
        });
        expect(notClosed.statusCode).toBe(409);
        expect(notClosed.json()).toMatchObject({ code: 'PROJECT_DELETE_NOT_ALLOWED' });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收8：跨公司访问 404 且乙公司数据未变；用乙租户头 403；乙管理员可操作', async () => {
      const ctx = await setup(config, 'cross');
      try {
        const tenantAHeaders = auth(ctx.fixture.adminAToken, ctx.fixture.tenantAId);
        const before = await findProjectById(ctx.db, tScope(ctx.fixture.tenantBId), ctx.fixture.tenantBProjectId);
        expect(before?.name).toBe('演示项目-乙公司（测试）');

        const crossPatch = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(ctx.fixture.tenantBProjectId),
          headers: tenantAHeaders,
          payload: { name: '演示项目-越权改名（测试）' },
        });
        expect(crossPatch.statusCode).toBe(404);
        expect(crossPatch.json()).toMatchObject({ code: 'PROJECT_NOT_FOUND' });

        const crossTransition = await ctx.app.inject({
          method: 'POST',
          url: `${projectPath(ctx.fixture.tenantBProjectId)}/transitions`,
          headers: tenantAHeaders,
          payload: { to: 'negotiating' },
        });
        expect(crossTransition.statusCode).toBe(404);

        const crossDelete = await ctx.app.inject({
          method: 'DELETE',
          url: projectPath(ctx.fixture.tenantBProjectId),
          headers: tenantAHeaders,
        });
        expect(crossDelete.statusCode).toBe(404);

        const unchanged = await findProjectById(ctx.db, tScope(ctx.fixture.tenantBId), ctx.fixture.tenantBProjectId);
        expect(unchanged?.name).toBe('演示项目-乙公司（测试）');
        expect(unchanged?.status).toBe('pending_approval');

        const wrongTenant = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(ctx.fixture.tenantBProjectId),
          headers: auth(ctx.fixture.adminAToken, ctx.fixture.tenantBId),
          payload: { name: '演示项目-错租户头（测试）' },
        });
        expect(wrongTenant.statusCode).toBe(403);

        const ownerB = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(ctx.fixture.tenantBProjectId),
          headers: auth(ctx.fixture.adminBToken, ctx.fixture.tenantBId),
          payload: { name: '演示项目-乙公司改名（测试）' },
        });
        expect(ownerB.statusCode).toBe(200);
        expect(ownerB.json()).toMatchObject({ name: '演示项目-乙公司改名（测试）' });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收9：未登录访问项目列表 401 UNAUTHENTICATED', async () => {
      const ctx = await setup(config, 'unauth');
      try {
        const response = await ctx.app.inject({
          method: 'GET',
          url: '/company/projects',
          headers: { 'x-tenant-id': ctx.fixture.tenantAId },
        });
        expect(response.statusCode).toBe(401);
        expect(response.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);
  });
});
