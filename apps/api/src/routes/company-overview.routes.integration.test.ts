/**
 * F-34 公司首页项目总览接口集成用例（只读聚合，不写业务数据）。
 */

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { createDb, type Db } from '../data/db.ts';
import { createParty, linkPartyToProject } from '../data/parties.ts';
import { addProjectMember } from '../data/project-members.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import {
  findProjectById,
  OVERVIEW_PENDING_METRIC_KEYS,
  createProject,
} from '../data/projects.ts';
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
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
import { ACCESS_TEST_PASSWORD, loginToken } from './access-test-seed.ts';

const ALL_TENANT_PERMISSIONS: readonly string[] = [...TENANT_PERMISSION_CODES];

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

interface OverviewProjectBody {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: ProjectStatus;
  readonly startDate: string;
  readonly endDate: string | null;
  readonly daysSinceStart: number;
  readonly memberCount: number;
  readonly chiefSupervisor: { readonly memberId: string; readonly displayName: string } | null;
  readonly positions: ReadonlyArray<{ readonly position: string; readonly displayName: string }>;
  readonly partyCount: number;
  readonly pendingMetrics: readonly string[];
  readonly siteLocation: null;
  readonly supervisionLog: null;
  readonly safetyLog: null;
  readonly hazardousWorks: null;
  readonly eventHandling: null;
  readonly investmentProgress: null;
  readonly contractAmount: null;
  readonly constructionProgress: null;
  readonly feeProgress: null;
  readonly workerCount: null;
}

interface OverviewBody {
  readonly tenant: { readonly id: string; readonly name: string };
  readonly counts: {
    readonly negotiating: number;
    readonly inProgress: number;
    readonly closing: number;
    readonly total: number;
  };
  readonly projects: readonly OverviewProjectBody[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

interface Fixture {
  readonly tenantAId: string;
  readonly tenantAName: string;
  readonly tenantBId: string;
  readonly tenantBName: string;
  readonly adminAToken: string;
  readonly plainToken: string;
  readonly readonlyToken: string;
  readonly externalToken: string;
  readonly adminBToken: string;
  readonly chiefMemberId: string;
  readonly chiefDisplayName: string;
  readonly inactiveDisplayName: string;
  readonly projectNegotiatingId: string;
  readonly projectInProgressAId: string;
  readonly projectInProgressBId: string;
  readonly projectClosingId: string;
  readonly projectPendingId: string;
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

async function setup(config: DatabaseSuite['config'], suffix: string): Promise<TestContext> {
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
    displayName: '测试-总览管理员甲（演示）',
    passwordHash,
  });
  const plainUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-总览普通用户（演示）',
    passwordHash,
  });
  const readonlyUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-总览只读用户（演示）',
    passwordHash,
  });
  const chiefUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-总览总监（演示）',
    passwordHash,
  });
  const profUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-总览专监（演示）',
    passwordHash,
  });
  const inactiveUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-总览停用成员（演示）',
    passwordHash,
  });
  const externalUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-总览外部联系人（演示）',
    passwordHash,
  });
  const adminBUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-总览管理员乙（演示）',
    passwordHash,
  });

  const tenantAName = `测试-总览公司甲（演示）-${Date.now()}`;
  const tenantA = await createTenant(db, tenantAName);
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
  const chiefMember = await addTenantMember(db, tScope(tenantA.id), {
    userId: chiefUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const profMember = await addTenantMember(db, tScope(tenantA.id), {
    userId: profUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const inactiveMember = await addTenantMember(db, tScope(tenantA.id), {
    userId: inactiveUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const externalParty = await createParty(db, tScope(tenantA.id), {
    type: 'contractor',
    name: '测试-总览外部单位（演示）',
  });
  await addTenantMember(db, tScope(tenantA.id), {
    userId: externalUser.id,
    kind: 'external',
    partyId: externalParty.id,
  });

  const partyOne = await createParty(db, tScope(tenantA.id), {
    type: 'owner',
    name: '测试-总览建设单位一（演示）',
  });
  const partyTwo = await createParty(db, tScope(tenantA.id), {
    type: 'authority',
    name: '测试-总览主管部门二（演示）',
  });

  const projectNegotiating = await createProject(db, tScope(tenantA.id), {
    code: `测试-OV-商议-${suffix}`,
    name: '演示项目-商议中（测试）',
    startDate: '2026-01-10',
  });
  const projectInProgressA = await createProject(db, tScope(tenantA.id), {
    code: `测试-OV-进行甲-${suffix}`,
    name: '演示项目-进行中甲（测试）',
    startDate: '2026-01-01',
  });
  const projectInProgressB = await createProject(db, tScope(tenantA.id), {
    code: `测试-OV-进行乙-${suffix}`,
    name: '演示项目-进行中乙（测试）',
    startDate: '2099-01-01',
  });
  const projectClosing = await createProject(db, tScope(tenantA.id), {
    code: `测试-OV-结束-${suffix}`,
    name: '演示项目-结束申请（测试）',
    startDate: '2026-02-01',
  });
  const projectPending = await createProject(db, tScope(tenantA.id), {
    code: `测试-OV-待审-${suffix}`,
    name: '演示项目-待审批（测试）',
    startDate: '2026-03-01',
  });
  const projectClosed = await createProject(db, tScope(tenantA.id), {
    code: `测试-OV-已结-${suffix}`,
    name: '演示项目-已结束（测试）',
    startDate: '2026-04-01',
  });

  await addProjectMember(db, pScope(tenantA.id, projectInProgressA.id), {
    tenantMemberId: chiefMember.id,
    position: 'chief_supervisor',
  });
  await addProjectMember(db, pScope(tenantA.id, projectInProgressA.id), {
    tenantMemberId: profMember.id,
    position: 'prof_supervisor',
  });
  await addProjectMember(db, pScope(tenantA.id, projectInProgressA.id), {
    tenantMemberId: plainMember.id,
    position: 'inspector',
  });
  await addProjectMember(db, pScope(tenantA.id, projectInProgressA.id), {
    tenantMemberId: inactiveMember.id,
    position: 'safety_supervisor',
  });
  await addProjectMember(db, pScope(tenantA.id, projectInProgressB.id), {
    tenantMemberId: readonlyMember.id,
    position: 'inspector',
  });
  await addProjectMember(db, pScope(tenantA.id, projectNegotiating.id), {
    tenantMemberId: plainMember.id,
    position: 'prof_supervisor',
  });
  await linkPartyToProject(db, pScope(tenantA.id, projectInProgressA.id), partyOne.id);
  await linkPartyToProject(db, pScope(tenantA.id, projectInProgressA.id), partyTwo.id);

  await advanceTo(db, tenantA.id, projectNegotiating.id, adminA.id, 'negotiating');
  await advanceTo(db, tenantA.id, projectInProgressA.id, adminA.id, 'in_progress');
  await advanceTo(db, tenantA.id, projectInProgressB.id, adminA.id, 'in_progress');
  await advanceTo(db, tenantA.id, projectClosing.id, adminA.id, 'closing');
  await advanceTo(db, tenantA.id, projectClosed.id, adminA.id, 'closed');
  await setTenantMemberActive(db, tScope(tenantA.id), inactiveMember.id, false);

  const tenantBName = `测试-总览公司乙（演示）-${Date.now() + 1}`;
  const tenantB = await createTenant(db, tenantBName);
  const adminB = await provisionTenantOwnerMember(db, {
    tenantId: tenantB.id,
    userId: adminBUser.id,
    adminRoleId,
  });
  const tenantBProject = await createProject(db, tScope(tenantB.id), {
    code: `测试-OV-乙司-${suffix}`,
    name: '演示项目-乙公司（测试）',
    startDate: '2026-01-01',
  });
  await advanceTo(db, tenantB.id, tenantBProject.id, adminB.id, 'in_progress');

  const adminAToken = await loginToken(handle.app, adminAUser.phone);
  const plainToken = await loginToken(handle.app, plainUser.phone);
  const readonlyToken = await loginToken(handle.app, readonlyUser.phone);
  const externalToken = await loginToken(handle.app, externalUser.phone);
  const adminBToken = await loginToken(handle.app, adminBUser.phone);

  return {
    schema,
    db,
    app: handle.app,
    fixture: {
      tenantAId: tenantA.id,
      tenantAName,
      tenantBId: tenantB.id,
      tenantBName,
      adminAToken,
      plainToken,
      readonlyToken,
      externalToken,
      adminBToken,
      chiefMemberId: chiefMember.id,
      chiefDisplayName: '测试-总览总监（演示）',
      inactiveDisplayName: '测试-总览停用成员（演示）',
      projectNegotiatingId: projectNegotiating.id,
      projectInProgressAId: projectInProgressA.id,
      projectInProgressBId: projectInProgressB.id,
      projectClosingId: projectClosing.id,
      projectPendingId: projectPending.id,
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

async function overviewBody(
  app: TestContext['app'],
  token: string,
  tenantId: string,
  query = '?pageSize=50',
): Promise<OverviewBody> {
  const response = await app.inject({
    method: 'GET',
    url: `/company/overview${query}`,
    headers: auth(token, tenantId),
  });
  expect(response.statusCode).toBe(200);
  return response.json<OverviewBody>();
}

describe('F-34 公司首页项目总览接口', () => {
  registerDatabaseSuite('公司首页项目总览', (database: DatabaseSuite) => {
    const { config } = database;

    it('验收1：管理员看到本公司全部三态项目，计数与夹具精确相等', async () => {
      const ctx = await setup(config, 'admin');
      try {
        const body = await overviewBody(ctx.app, ctx.fixture.adminAToken, ctx.fixture.tenantAId);
        expect(body.tenant).toEqual({
          id: ctx.fixture.tenantAId,
          name: ctx.fixture.tenantAName,
        });
        expect(body.counts).toEqual({
          negotiating: 1,
          inProgress: 2,
          closing: 1,
          total: 4,
        });
        expect(body.total).toBe(4);
        expect(body.projects.map((project) => project.id).sort()).toEqual(
          [
            ctx.fixture.projectNegotiatingId,
            ctx.fixture.projectInProgressAId,
            ctx.fixture.projectInProgressBId,
            ctx.fixture.projectClosingId,
          ].sort(),
        );
        expect(body.projects.map((project) => project.id)).not.toContain(
          ctx.fixture.projectPendingId,
        );
        expect(body.projects.map((project) => project.id)).not.toContain(
          ctx.fixture.projectClosedId,
        );
        expect(body.projects.find((project) => project.id === ctx.fixture.projectClosingId)?.status).toBe(
          'closing',
        );
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收2：普通/只读用户只看自己在职参与的项目，计数按可见范围统计', async () => {
      const ctx = await setup(config, 'visibility');
      try {
        const admin = await overviewBody(ctx.app, ctx.fixture.adminAToken, ctx.fixture.tenantAId);
        const plain = await overviewBody(ctx.app, ctx.fixture.plainToken, ctx.fixture.tenantAId);
        const readonly = await overviewBody(
          ctx.app,
          ctx.fixture.readonlyToken,
          ctx.fixture.tenantAId,
        );

        expect(plain.counts).toEqual({
          negotiating: 1,
          inProgress: 1,
          closing: 0,
          total: 2,
        });
        expect(plain.projects.map((project) => project.id).sort()).toEqual(
          [ctx.fixture.projectNegotiatingId, ctx.fixture.projectInProgressAId].sort(),
        );

        expect(readonly.counts).toEqual({
          negotiating: 0,
          inProgress: 1,
          closing: 0,
          total: 1,
        });
        expect(readonly.projects.map((project) => project.id)).toEqual([
          ctx.fixture.projectInProgressBId,
        ]);

        expect(admin.projects.map((project) => project.id)).toEqual(
          expect.arrayContaining([
            ctx.fixture.projectInProgressBId,
            ctx.fixture.projectClosingId,
          ]),
        );
        expect(plain.projects.map((project) => project.id)).not.toContain(
          ctx.fixture.projectInProgressBId,
        );
        expect(plain.projects.map((project) => project.id)).not.toContain(
          ctx.fixture.projectClosingId,
        );
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收3：跨公司双向隔离，伪造租户头 403', async () => {
      const ctx = await setup(config, 'isolation');
      try {
        const tenantA = await overviewBody(ctx.app, ctx.fixture.adminAToken, ctx.fixture.tenantAId);
        const tenantB = await overviewBody(ctx.app, ctx.fixture.adminBToken, ctx.fixture.tenantBId);

        expect(tenantA.projects.map((project) => project.id)).not.toContain(
          ctx.fixture.tenantBProjectId,
        );
        expect(tenantB.projects.map((project) => project.id)).toEqual([
          ctx.fixture.tenantBProjectId,
        ]);
        expect(tenantB.tenant).toEqual({
          id: ctx.fixture.tenantBId,
          name: ctx.fixture.tenantBName,
        });

        const forged = await ctx.app.inject({
          method: 'GET',
          url: '/company/overview',
          headers: auth(ctx.fixture.adminAToken, ctx.fixture.tenantBId),
        });
        expect(forged.statusCode).toBe(403);
        expect(forged.json()).toMatchObject({ code: 'FORBIDDEN' });

        const forgedBack = await ctx.app.inject({
          method: 'GET',
          url: '/company/overview',
          headers: auth(ctx.fixture.adminBToken, ctx.fixture.tenantAId),
        });
        expect(forgedBack.statusCode).toBe(403);
        expect(forgedBack.json()).toMatchObject({ code: 'FORBIDDEN' });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收4：外部联系人 403，未登录 401 UNAUTHENTICATED', async () => {
      const ctx = await setup(config, 'access');
      try {
        const external = await ctx.app.inject({
          method: 'GET',
          url: '/company/overview',
          headers: auth(ctx.fixture.externalToken, ctx.fixture.tenantAId),
        });
        expect(external.statusCode).toBe(403);
        expect(external.json()).toMatchObject({ code: 'FORBIDDEN' });

        const anonymous = await ctx.app.inject({
          method: 'GET',
          url: '/company/overview',
        });
        expect(anonymous.statusCode).toBe(401);
        expect(anonymous.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收5：总监与岗位只取在职成员，memberCount 不计停用成员', async () => {
      const ctx = await setup(config, 'members');
      try {
        const body = await overviewBody(ctx.app, ctx.fixture.adminAToken, ctx.fixture.tenantAId);
        const project = body.projects.find(
          (item) => item.id === ctx.fixture.projectInProgressAId,
        );
        expect(project).toBeDefined();
        expect(project?.memberCount).toBe(3);
        expect(project?.chiefSupervisor).toEqual({
          memberId: ctx.fixture.chiefMemberId,
          displayName: ctx.fixture.chiefDisplayName,
        });
        expect(project?.positions).toEqual([
          { position: 'chief_supervisor', displayName: '测试-总览总监（演示）' },
          { position: 'prof_supervisor', displayName: '测试-总览专监（演示）' },
          { position: 'inspector', displayName: '测试-总览普通用户（演示）' },
        ]);
        expect(
          project?.positions.some(
            (position) => position.displayName === ctx.fixture.inactiveDisplayName,
          ),
        ).toBe(false);
        expect(project?.partyCount).toBe(2);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收6：名称筛选转义 %/_、正常关键词命中、状态筛选与分页正确', async () => {
      const ctx = await setup(config, 'filter');
      try {
        const percent = await overviewBody(
          ctx.app,
          ctx.fixture.adminAToken,
          ctx.fixture.tenantAId,
          '?pageSize=50&q=%25',
        );
        expect(percent.total).toBe(0);
        expect(percent.projects).toEqual([]);

        const underscore = await overviewBody(
          ctx.app,
          ctx.fixture.adminAToken,
          ctx.fixture.tenantAId,
          '?pageSize=50&q=%5F',
        );
        expect(underscore.total).toBe(0);

        const keyword = await overviewBody(
          ctx.app,
          ctx.fixture.adminAToken,
          ctx.fixture.tenantAId,
          '?pageSize=50&q=%E5%95%86%E8%AE%AE%E4%B8%AD',
        );
        expect(keyword.total).toBe(1);
        expect(keyword.projects[0]?.id).toBe(ctx.fixture.projectNegotiatingId);
        expect(keyword.projects[0]?.name).toBe('演示项目-商议中（测试）');

        const closing = await overviewBody(
          ctx.app,
          ctx.fixture.adminAToken,
          ctx.fixture.tenantAId,
          '?pageSize=50&status=closing',
        );
        expect(closing.total).toBe(1);
        expect(closing.projects.map((project) => project.id)).toEqual([
          ctx.fixture.projectClosingId,
        ]);
        expect(closing.counts).toEqual({
          negotiating: 1,
          inProgress: 2,
          closing: 1,
          total: 4,
        });

        const pageOne = await overviewBody(
          ctx.app,
          ctx.fixture.adminAToken,
          ctx.fixture.tenantAId,
          '?page=1&pageSize=2',
        );
        expect(pageOne.total).toBe(4);
        expect(pageOne.projects).toHaveLength(2);
        expect(pageOne.page).toBe(1);
        expect(pageOne.pageSize).toBe(2);

        const pageTwo = await overviewBody(
          ctx.app,
          ctx.fixture.adminAToken,
          ctx.fixture.tenantAId,
          '?page=2&pageSize=2',
        );
        expect(pageTwo.projects).toHaveLength(2);
        expect(pageTwo.projects.map((project) => project.id)).not.toEqual(
          pageOne.projects.map((project) => project.id),
        );

        const invalidStatus = await ctx.app.inject({
          method: 'GET',
          url: '/company/overview?status=pending_approval',
          headers: auth(ctx.fixture.adminAToken, ctx.fixture.tenantAId),
        });
        expect(invalidStatus.statusCode).toBe(400);
        expect(invalidStatus.json()).toMatchObject({ code: 'INVALID_REQUEST' });

        const invalidPageSize = await ctx.app.inject({
          method: 'GET',
          url: '/company/overview?pageSize=51',
          headers: auth(ctx.fixture.adminAToken, ctx.fixture.tenantAId),
        });
        expect(invalidPageSize.statusCode).toBe(400);
        expect(invalidPageSize.json()).toMatchObject({ code: 'INVALID_REQUEST' });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收7/8：待接入指标字段为 null，daysSinceStart 按 UTC+8 且未开始为 0', async () => {
      const ctx = await setup(config, 'metrics');
      try {
        const body = await overviewBody(ctx.app, ctx.fixture.adminAToken, ctx.fixture.tenantAId);
        for (const project of body.projects) {
          expect(project.pendingMetrics).toEqual([...OVERVIEW_PENDING_METRIC_KEYS]);
          expect(project.siteLocation).toBeNull();
          expect(project.supervisionLog).toBeNull();
          expect(project.safetyLog).toBeNull();
          expect(project.hazardousWorks).toBeNull();
          expect(project.eventHandling).toBeNull();
          expect(project.investmentProgress).toBeNull();
          expect(project.contractAmount).toBeNull();
          expect(project.constructionProgress).toBeNull();
          expect(project.feeProgress).toBeNull();
          expect(project.workerCount).toBeNull();
          expect(Number.isInteger(project.daysSinceStart)).toBe(true);
          expect(project.daysSinceStart).toBeGreaterThanOrEqual(0);
        }

        const future = body.projects.find(
          (project) => project.id === ctx.fixture.projectInProgressBId,
        );
        expect(future?.daysSinceStart).toBe(0);
        const started = body.projects.find(
          (project) => project.id === ctx.fixture.projectInProgressAId,
        );
        expect(started?.daysSinceStart).toBeGreaterThan(0);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);
  });
});