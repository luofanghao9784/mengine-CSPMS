/**
 * F-33 公司项目管理接口集成用例。
 */

import { randomUUID } from 'node:crypto';

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import type { QueryResultRow } from 'pg';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import type { Db } from '../data/db.ts';
import { createDb } from '../data/db.ts';
import { promoteMemberToCompanyAdmin } from '../data/member-rules.ts';
import { createParty, linkPartyToProject } from '../data/parties.ts';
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
import { createUser, setUserActive } from '../data/users.ts';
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

const ALL_TENANT_PERMISSIONS: readonly string[] = [...TENANT_PERMISSION_CODES];

interface Fixture {
  readonly tenantAId: string;
  readonly adminAToken: string;
  readonly plainToken: string;
  readonly readonlyToken: string;
  readonly tenantBId: string;
  readonly adminBToken: string;
  readonly adminBMemberId: string;
  readonly adminAMemberId: string;
  readonly plainMemberId: string;
  readonly readonlyMemberId: string;
  readonly staffMemberId: string;
  readonly staff2MemberId: string;
  readonly inactiveMemberId: string;
  readonly externalMemberId: string;
  readonly externalToken: string;
  readonly projectAlphaId: string;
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

interface SetupOptions {
  /** 仅包装交给应用的数据库，测试夹具仍用真实连接。 */
  readonly wrapAppDb?: (db: Db) => Db;
  /** 捕获应用日志，用于断言错误响应/日志不泄露 SQL 与堆栈。 */
  readonly logSink?: { readonly write: (chunk: string) => void };
}

async function setup(
  config: DatabaseSuite['config'],
  suffix: string,
  options: SetupOptions = {},
): Promise<TestContext> {
  const schema = `${config.schema}_${suffix}`;
  const url = await migrateFreshSchema(config.migrationUrl, schema);
  const db = createDb(url);
  const handle = buildApp({
    env: BASE_ENV,
    db: options.wrapAppDb === undefined ? db : options.wrapAppDb(db),
    sink: options.logSink ?? { write: () => {} },
  });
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
  const externalUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-外部联系人（演示）',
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

  const externalParty = await createParty(db, tScope(tenantA.id), {
    type: 'contractor',
    name: '测试-外部单位F33（演示）',
  });
  const externalMember = await addTenantMember(db, tScope(tenantA.id), {
    userId: externalUser.id,
    kind: 'external',
    partyId: externalParty.id,
  });

  const projectAlpha = await createProject(db, tScope(tenantA.id), {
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

  await linkPartyToProject(db, pScope(tenantA.id, projectInProgress.id), externalParty.id);
  await addProjectMember(db, pScope(tenantA.id, projectInProgress.id), {
    tenantMemberId: externalMember.id,
    position: 'external',
  });

  await addProjectMember(db, pScope(tenantA.id, projectAlpha.id), {
    tenantMemberId: staffMember.id,
    position: 'chief_supervisor',
  });
  await addProjectMember(db, pScope(tenantA.id, projectAlpha.id), {
    tenantMemberId: plainMember.id,
    position: 'prof_supervisor',
  });
  await addProjectMember(db, pScope(tenantA.id, projectAlpha.id), {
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
  const externalToken = await loginToken(handle.app, externalUser.phone);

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
      adminAMemberId: adminA.id,
      plainMemberId: plainMember.id,
      readonlyMemberId: readonlyMember.id,
      staffMemberId: staffMember.id,
      staff2MemberId: staff2Member.id,
      inactiveMemberId: inactiveMember.id,
      externalMemberId: externalMember.id,
      externalToken,
      projectAlphaId: projectAlpha.id,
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

/** 插入一名施工人员；本文件只校验施工人数行数，进场/出场时间留空。 */
async function insertWorker(
  db: Db,
  tenantId: string,
  projectId: string | null,
  name: string,
): Promise<void> {
  await db.query(
    `INSERT INTO construction_workers (tenant_id, name, project_id)
     VALUES ($1, $2, $3)`,
    [tenantId, name, projectId],
  );
}

/**
 * 仅包装交给应用的数据库：让前 `failures` 次插入 projects 模拟编号唯一冲突（23505）。
 * 测试夹具仍使用真实连接，避免影响准备数据。
 */
function projectInsertConflicts(base: Db, failures: number): Db {
  let remaining = failures;
  const wrap = (target: Db): Db => ({
    query: async (sql, params) => {
      if (remaining > 0 && sql.includes('INSERT INTO projects')) {
        remaining -= 1;
        throw Object.assign(
          new Error('duplicate key value violates unique constraint "projects_tenant_code_key"'),
          { code: '23505', constraint: 'projects_tenant_code_key' },
        );
      }
      return target.query(sql, params);
    },
    transaction: (fn) => target.transaction((tx) => fn(wrap(tx))),
    close: () => target.close(),
  });
  return wrap(base);
}

/**
 * 仅包装交给应用的数据库：事务外预读项目（findProjectById）返回旧状态后，
 * 真实库里把该项目按转换表走「closing → closed → in_progress」，
 * 模拟预读与事务内行锁之间项目被确认结束又重新开启。
 * 测试夹具仍使用真实连接，避免影响准备数据。
 */
function projectStatusChangesAfterPreRead(base: Db, racedStatus: ProjectStatus): Db {
  let raced = false;
  const wrap = (target: Db, inTransaction: boolean): Db => ({
    query: async <Row extends QueryResultRow = QueryResultRow>(
      sql: string,
      params?: readonly unknown[],
    ) => {
      const result = await target.query<Row>(sql, params);
      if (
        !inTransaction &&
        !raced &&
        sql.includes('FROM projects WHERE tenant_id = $1 AND id = $2')
      ) {
        const tenantId = params?.[0];
        const projectId = params?.[1];
        const previousStatus = (result.rows[0] as { status?: ProjectStatus } | undefined)?.status;
        if (typeof tenantId === 'string' && typeof projectId === 'string' && previousStatus === 'closing') {
          raced = true;
          // 按转换表逐步改动，触发器只允许转换表内的变更。
          await target.query(
            `UPDATE projects SET status = 'closed' WHERE tenant_id = $1 AND id = $2 AND status = 'closing'`,
            [tenantId, projectId],
          );
          await target.query(
            `UPDATE projects SET status = $3 WHERE tenant_id = $1 AND id = $2 AND status = 'closed'`,
            [tenantId, projectId, racedStatus],
          );
        }
      }
      return result;
    },
    transaction: (fn) => target.transaction((tx) => fn(wrap(tx, true))),
    close: () => target.close(),
  });
  return wrap(base, false);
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

interface ProjectDetailBody {
  id: string;
  code: string;
  name: string;
  status: ProjectStatus;
  startDate: string;
  endDate: string | null;
  memberCount: number;
  workerCount: number;
  chiefSupervisor: { memberId: string; displayName: string } | null;
  /** 按当前请求者权限与该行状态计算的可操作标记。 */
  canClose: boolean;
  canDelete: boolean;
  /** 使用费用（整数分）；仅持有 `company.project.manage` 的账号返回该键。 */
  cost?: number | null;
  members: {
    id: string;
    memberId: string;
    displayName: string;
    position: string;
  }[];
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
          id: ctx.fixture.projectAlphaId,
          code: `测试-A-甲-list`,
          name: '演示项目-甲（测试）',
          status: 'in_progress',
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

    it('验收1b：名称筛选把 % 与 _ 按字面量处理，不当成 LIKE 通配符', async () => {
      const ctx = await setup(config, 'like');
      try {
        await createProject(ctx.db, tScope(ctx.fixture.tenantAId), {
          code: '测试-A-百分号-like',
          name: '演示项目-百分号%测试（测试）',
          startDate: '2026-06-01',
        });
        await createProject(ctx.db, tScope(ctx.fixture.tenantAId), {
          code: '测试-A-下划线-like',
          name: '演示项目-下划线_测试（测试）',
          startDate: '2026-06-02',
        });

        const percent = await listBody(
          ctx.app,
          ctx.fixture.adminAToken,
          ctx.fixture.tenantAId,
          '?page=1&pageSize=50&name=%25',
        );
        expect(percent.total).toBe(1);
        expect(percent.items[0]?.name).toBe('演示项目-百分号%测试（测试）');

        const underscore = await listBody(
          ctx.app,
          ctx.fixture.adminAToken,
          ctx.fixture.tenantAId,
          '?page=1&pageSize=50&name=%5F',
        );
        expect(underscore.total).toBe(1);
        expect(underscore.items[0]?.name).toBe('演示项目-下划线_测试（测试）');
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
        expect(plain.items[0]?.id).toBe(ctx.fixture.projectAlphaId);

        const readonly = await listBody(ctx.app, ctx.fixture.readonlyToken, ctx.fixture.tenantAId, '?pageSize=50');
        expect(readonly.total).toBe(1);
        expect(readonly.items[0]?.id).toBe(ctx.fixture.projectAlphaId);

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
          url: projectPath(ctx.fixture.projectAlphaId),
          headers,
          payload: { name: '演示项目-只读改名（测试）' },
        });
        expect(patch.statusCode).toBe(403);

        const transition = await ctx.app.inject({
          method: 'POST',
          url: `${projectPath(ctx.fixture.projectAlphaId)}/transitions`,
          headers,
          payload: { to: 'closing' },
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

    it('验收3：公司管理员新建项目 201、直接进行中、编号唯一；别家/停用成员做总监被拒', async () => {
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
        expect(firstBody.status).toBe('in_progress');
        expect(await listProjectStatusEvents(ctx.db, pScope(ctx.fixture.tenantAId, firstBody.id))).toEqual([]);
        expect(firstBody.code).toMatch(/^PRJ-\d{8}-[0-9A-F]{8}$/u);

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
          status: 'in_progress',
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

    it('验收3b：编号冲突时有限次重试，后续尝试成功创建', async () => {
      const ctx = await setup(config, 'code_retry', {
        wrapAppDb: (db) => projectInsertConflicts(db, 2),
      });
      try {
        const response = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects',
          headers: auth(ctx.fixture.adminAToken, ctx.fixture.tenantAId),
          payload: { name: '演示项目-冲突后重试（测试）', startDate: '2026-07-01' },
        });
        expect(response.statusCode).toBe(201);
        expect(response.json<{ status: string; code: string }>()).toMatchObject({
          status: 'in_progress',
        });
        expect(response.json<{ code: string }>().code).toMatch(/^PRJ-\d{8}-[0-9A-F]{8}$/u);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收3c：编号冲突重试耗尽返回 409 PROJECT_CODE_CONFLICT，且不落库', async () => {
      const ctx = await setup(config, 'code_conflict', {
        wrapAppDb: (db) => projectInsertConflicts(db, 5),
      });
      try {
        const response = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects',
          headers: auth(ctx.fixture.adminAToken, ctx.fixture.tenantAId),
          payload: { name: '演示项目-编号冲突（测试）', startDate: '2026-07-02' },
        });
        expect(response.statusCode).toBe(409);
        expect(response.json()).toMatchObject({
          code: 'PROJECT_CODE_CONFLICT',
          message: '项目创建冲突，请重试',
        });

        const list = await listBody(
          ctx.app,
          ctx.fixture.adminAToken,
          ctx.fixture.tenantAId,
          '?page=1&pageSize=50',
        );
        expect(list.total).toBe(3);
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
          url: projectPath(ctx.fixture.projectAlphaId),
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
          id: ctx.fixture.projectAlphaId,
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
          url: projectPath(ctx.fixture.projectAlphaId),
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

    it('验收4b：已有其他在职岗位的成员不能直接指定为总监；先停用原岗位后成功', async () => {
      const ctx = await setup(config, 'chief_position');
      try {
        await addProjectMember(ctx.db, pScope(ctx.fixture.tenantAId, ctx.fixture.projectInProgressId), {
          tenantMemberId: ctx.fixture.staff2MemberId,
          position: 'prof_supervisor',
        });
        const headers = auth(ctx.fixture.adminAToken, ctx.fixture.tenantAId);

        const conflict = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(ctx.fixture.projectInProgressId),
          headers,
          payload: { chiefMemberId: ctx.fixture.staff2MemberId },
        });
        expect(conflict.statusCode).toBe(409);
        expect(conflict.json()).toMatchObject({
          code: 'PROJECT_CHIEF_POSITION_CONFLICT',
          message: '该成员在本项目已有其他岗位，请先停用原岗位后再指定为总监',
        });

        const kept = await ctx.db.query<{ position: string; is_active: boolean }>(
          `SELECT position, is_active FROM project_members
           WHERE tenant_id = $1 AND project_id = $2 AND tenant_member_id = $3`,
          [ctx.fixture.tenantAId, ctx.fixture.projectInProgressId, ctx.fixture.staff2MemberId],
        );
        expect(kept.rows[0]).toMatchObject({ position: 'prof_supervisor', is_active: true });

        await ctx.db.query(
          `UPDATE project_members SET is_active = FALSE
           WHERE tenant_id = $1 AND project_id = $2 AND tenant_member_id = $3`,
          [ctx.fixture.tenantAId, ctx.fixture.projectInProgressId, ctx.fixture.staff2MemberId],
        );
        const success = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(ctx.fixture.projectInProgressId),
          headers,
          payload: { chiefMemberId: ctx.fixture.staff2MemberId },
        });
        expect(success.statusCode).toBe(200);

        const chiefs = await ctx.db.query<{ tenant_member_id: string }>(
          `SELECT tenant_member_id FROM project_members
           WHERE tenant_id = $1 AND project_id = $2
             AND position = 'chief_supervisor' AND is_active = TRUE`,
          [ctx.fixture.tenantAId, ctx.fixture.projectInProgressId],
        );
        expect(chiefs.rows).toHaveLength(1);
        expect(chiefs.rows[0]?.tenant_member_id).toBe(ctx.fixture.staff2MemberId);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收5：拒绝已移除的状态，公司可申请结束，重新启动直接进行中', async () => {
      const ctx = await setup(config, 'transition');
      try {
        const headers = auth(ctx.fixture.adminAToken, ctx.fixture.tenantAId);

        const illegal = await ctx.app.inject({
          method: 'POST',
          url: `${projectPath(ctx.fixture.projectAlphaId)}/transitions`,
          headers,
          payload: { to: 'closed' },
        });
        expect(illegal.statusCode).toBe(409);
        expect(illegal.json()).toMatchObject({ code: 'TRANSITION_NOT_ALLOWED' });

        const projectId = ctx.fixture.projectAlphaId;
        for (const to of ['pending_approval', 'negotiating']) {
          const retired = await ctx.app.inject({
            method: 'POST',
            url: `${projectPath(projectId)}/transitions`,
            headers,
            payload: { to },
          });
          expect(retired.statusCode).toBe(400);
          expect(retired.json()).toMatchObject({ code: 'INVALID_REQUEST' });
        }
        const scope = pScope(ctx.fixture.tenantAId, projectId);
        expect(await listProjectStatusEvents(ctx.db, scope)).toEqual([]);
        expect((await findProjectById(ctx.db, tScope(ctx.fixture.tenantAId), projectId))?.status).toBe('in_progress');

        const close = await ctx.app.inject({
          method: 'POST',
          url: `${projectPath(projectId)}/transitions`,
          headers,
          payload: { to: 'closing', reason: '测试-申请结束（演示）' },
        });
        expect(close.statusCode).toBe(200);
        expect(close.json()).toMatchObject({
          project: { status: 'closing' },
          event: { fromStatus: 'in_progress', toStatus: 'closing', actorMemberId: ctx.fixture.adminAMemberId },
        });
        const events = await listProjectStatusEvents(ctx.db, scope);
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
          fromStatus: 'in_progress', toStatus: 'closing', reason: '测试-申请结束（演示）',
        });

        const alreadyClosed = await ctx.app.inject({
          method: 'POST',
          url: `${projectPath(ctx.fixture.projectClosedId)}/transitions`,
          headers,
          payload: { to: 'closed' },
        });
        expect(alreadyClosed.statusCode).toBe(409);
        expect(alreadyClosed.json()).toMatchObject({
          code: 'TRANSITION_NOT_ALLOWED',
          message: '项目已结束',
        });
        expect(
          await findProjectById(ctx.db, tScope(ctx.fixture.tenantAId), ctx.fixture.projectClosedId),
        ).not.toBeNull();

        const restart = await ctx.app.inject({
          method: 'POST',
          url: `${projectPath(ctx.fixture.projectClosedId)}/transitions`,
          headers,
          payload: { to: 'in_progress', reason: '测试-重新启动（演示）' },
        });
        expect(restart.statusCode).toBe(200);
        expect(restart.json()).toMatchObject({
          project: { status: 'in_progress' },
          event: { fromStatus: 'closed', toStatus: 'in_progress', actorMemberId: ctx.fixture.adminAMemberId },
        });
        const reset = await findProjectById(ctx.db, tScope(ctx.fixture.tenantAId), ctx.fixture.projectClosedId);
        expect(reset?.status).toBe('in_progress');
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收5b：预读后状态变回进行中时，公司侧驳回结束返回 409 且不写事件', async () => {
      const ctx = await setup(config, 'stale_transition', {
        wrapAppDb: (db) => projectStatusChangesAfterPreRead(db, 'in_progress'),
      });
      try {
        const tenantScope = tScope(ctx.fixture.tenantAId);
        // 先把进行中的项目推进到「结束申请中」，此时可合法驳回回进行中。
        await transitionProjectStatus(ctx.db, tenantScope, {
          projectId: ctx.fixture.projectInProgressId,
          toStatus: 'closing',
          actorMemberId: ctx.fixture.adminAMemberId,
          actorPermissions: ALL_TENANT_PERMISSIONS,
          expectedFromStatus: 'in_progress',
          reason: '测试-申请结束（演示）',
        });
        const eventsBefore = await listProjectStatusEvents(
          ctx.db,
          pScope(ctx.fixture.tenantAId, ctx.fixture.projectInProgressId),
        );
        expect(eventsBefore).toHaveLength(1);

        // 路由预读时仍是 closing；随后（事务外）项目被确认结束又重新开启。
        // 本次驳回结束不能覆盖重新开启后的状态。
        const response = await ctx.app.inject({
          method: 'POST',
          url: `${projectPath(ctx.fixture.projectInProgressId)}/transitions`,
          headers: auth(ctx.fixture.adminAToken, ctx.fixture.tenantAId),
          payload: { to: 'in_progress', reason: '测试-驳回结束（演示）' },
        });
        expect(response.statusCode).toBe(409);
        expect(response.json()).toMatchObject({ code: 'TRANSITION_NOT_ALLOWED' });

        const after = await findProjectById(
          ctx.db,
          tenantScope,
          ctx.fixture.projectInProgressId,
        );
        expect(after?.status).toBe('in_progress');
        const eventsAfter = await listProjectStatusEvents(
          ctx.db,
          pScope(ctx.fixture.tenantAId, ctx.fixture.projectInProgressId),
        );
        expect(eventsAfter).toHaveLength(eventsBefore.length);
        expect(
          eventsAfter.some(
            (event) => event.toStatus === 'in_progress' && event.reason === '测试-驳回结束（演示）',
          ),
        ).toBe(false);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收6：批量结束逐个返回结果；超过 50 个 400', async () => {
      const ctx = await setup(config, 'batch');
      try {
        await advanceTo(ctx.db, ctx.fixture.tenantAId, ctx.fixture.projectAlphaId, ctx.fixture.adminAMemberId, 'closing');
        const headers = auth(ctx.fixture.adminAToken, ctx.fixture.tenantAId);
        const response = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects/batch-close',
          headers,
          payload: {
            ids: [
              ctx.fixture.projectInProgressId,
              ctx.fixture.projectAlphaId,
              ctx.fixture.projectClosedId,
            ],
          },
        });
        expect(response.statusCode).toBe(200);
        const body = response.json<{
          results: { id: string; ok: boolean; status?: string; code?: string; message?: string }[];
        }>();
        expect(body.results).toHaveLength(3);
        const ok = body.results.find((item) => item.id === ctx.fixture.projectInProgressId);
        const failed = body.results.find((item) => item.id === ctx.fixture.projectAlphaId);
        const alreadyClosed = body.results.find(
          (item) => item.id === ctx.fixture.projectClosedId,
        );
        expect(ok).toMatchObject({ ok: true, status: 'closing' });
        expect(failed).toMatchObject({ ok: false, code: 'TRANSITION_NOT_ALLOWED' });
        expect(alreadyClosed).toMatchObject({
          ok: false,
          code: 'TRANSITION_NOT_ALLOWED',
          message: '项目已结束',
        });

        const events = await listProjectStatusEvents(
          ctx.db,
          pScope(ctx.fixture.tenantAId, ctx.fixture.projectInProgressId),
        );
        const batchEvent = events.find((event) => event.toStatus === 'closing');
        expect(batchEvent?.reason).toBe('批量结束项目');

        const tooMany = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects/batch-close',
          headers,
          payload: { ids: Array.from({ length: 51 }, () => randomUUID()) },
        });
        expect(tooMany.statusCode).toBe(400);
        expect(tooMany.json()).toMatchObject({
          code: 'INVALID_REQUEST',
          message: '有字段未填写或格式错误！',
        });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('（测试）验收7：主管理员删除已结束项目 204；非已结束 409 且项目仍在、canDelete=false', async () => {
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
          url: projectPath(ctx.fixture.projectAlphaId),
          headers,
        });
        expect(notClosed.statusCode).toBe(409);
        expect(notClosed.json()).toMatchObject({
          code: 'PROJECT_DELETE_NOT_ALLOWED',
          message: '仅已结束的项目可删除',
        });
        expect(
          await findProjectById(ctx.db, tScope(ctx.fixture.tenantAId), ctx.fixture.projectAlphaId),
        ).not.toBeNull();

        const pendingDetail = await ctx.app.inject({
          method: 'GET',
          url: projectPath(ctx.fixture.projectAlphaId),
          headers,
        });
        expect(pendingDetail.statusCode).toBe(200);
        expect(pendingDetail.json<ProjectDetailBody>()).toMatchObject({
          status: 'in_progress',
          canDelete: false,
        });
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
          payload: { to: 'closing' },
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
        expect(unchanged?.status).toBe('in_progress');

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

    it('验收10b：负责人候选接口有 manage 仅见本租户在职员工；只读/普通 403；未登录 401；跨租户隔离', async () => {
      const ctx = await setup(config, 'candidates');
      try {
        const admin = await ctx.app.inject({
          method: 'GET',
          url: '/company/projects/chief-candidates',
          headers: auth(ctx.fixture.adminAToken, ctx.fixture.tenantAId),
        });
        expect(admin.statusCode).toBe(200);
        const adminMembers = admin.json<{ members: { id: string; displayName: string }[] }>().members;
        const adminIds = adminMembers.map((member) => member.id).sort();
        expect(adminIds).toEqual(
          [
            ctx.fixture.adminAMemberId,
            ctx.fixture.plainMemberId,
            ctx.fixture.readonlyMemberId,
            ctx.fixture.staffMemberId,
            ctx.fixture.staff2MemberId,
          ].sort(),
        );
        expect(adminIds).not.toContain(ctx.fixture.inactiveMemberId);
        expect(adminIds).not.toContain(ctx.fixture.externalMemberId);
        expect(adminIds).not.toContain(ctx.fixture.adminBMemberId);

        for (const token of [ctx.fixture.plainToken, ctx.fixture.readonlyToken]) {
          const denied = await ctx.app.inject({
            method: 'GET',
            url: '/company/projects/chief-candidates',
            headers: auth(token, ctx.fixture.tenantAId),
          });
          expect(denied.statusCode).toBe(403);
          expect(denied.json()).toMatchObject({ code: 'FORBIDDEN' });
        }

        const unauthenticated = await ctx.app.inject({
          method: 'GET',
          url: '/company/projects/chief-candidates',
          headers: { 'x-tenant-id': ctx.fixture.tenantAId },
        });
        expect(unauthenticated.statusCode).toBe(401);
        expect(unauthenticated.json()).toMatchObject({ code: 'UNAUTHENTICATED' });

        const crossTenant = await ctx.app.inject({
          method: 'GET',
          url: '/company/projects/chief-candidates',
          headers: auth(ctx.fixture.adminAToken, ctx.fixture.tenantBId),
        });
        expect(crossTenant.statusCode).toBe(403);

        const ownerB = await ctx.app.inject({
          method: 'GET',
          url: '/company/projects/chief-candidates',
          headers: auth(ctx.fixture.adminBToken, ctx.fixture.tenantBId),
        });
        expect(ownerB.statusCode).toBe(200);
        const ownerBMembers = ownerB.json<{ members: { id: string }[] }>().members;
        expect(ownerBMembers.map((member) => member.id)).toEqual([ctx.fixture.adminBMemberId]);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收10c：外部联系人对项目列表和所有写接口一律 403，管理员仍可正常查看', async () => {
      const ctx = await setup(config, 'external');
      try {
        const headers = auth(ctx.fixture.externalToken, ctx.fixture.tenantAId);

        const list = await ctx.app.inject({
          method: 'GET',
          url: '/company/projects?page=1&pageSize=10',
          headers,
        });
        expect(list.statusCode).toBe(403);
        expect(list.json()).toMatchObject({ code: 'FORBIDDEN' });

        const candidates = await ctx.app.inject({
          method: 'GET',
          url: '/company/projects/chief-candidates',
          headers,
        });
        expect(candidates.statusCode).toBe(403);

        const create = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects',
          headers,
          payload: { name: '演示项目-外部创建（测试）', startDate: '2026-08-01' },
        });
        expect(create.statusCode).toBe(403);

        const patch = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(ctx.fixture.projectAlphaId),
          headers,
          payload: { name: '演示项目-外部改名（测试）' },
        });
        expect(patch.statusCode).toBe(403);

        const transition = await ctx.app.inject({
          method: 'POST',
          url: `${projectPath(ctx.fixture.projectAlphaId)}/transitions`,
          headers,
          payload: { to: 'closing' },
        });
        expect(transition.statusCode).toBe(403);

        const batchClose = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects/batch-close',
          headers,
          payload: { ids: [ctx.fixture.projectInProgressId] },
        });
        expect(batchClose.statusCode).toBe(403);

        const remove = await ctx.app.inject({
          method: 'DELETE',
          url: projectPath(ctx.fixture.projectClosedId),
          headers,
        });
        expect(remove.statusCode).toBe(403);

        const unchanged = await findProjectById(
          ctx.db,
          tScope(ctx.fixture.tenantAId),
          ctx.fixture.projectAlphaId,
        );
        expect(unchanged?.name).toBe('演示项目-甲（测试）');
        expect(unchanged?.status).toBe('in_progress');
        expect(
          await findProjectById(ctx.db, tScope(ctx.fixture.tenantAId), ctx.fixture.projectClosedId),
        ).not.toBeNull();

        const adminList = await listBody(
          ctx.app,
          ctx.fixture.adminAToken,
          ctx.fixture.tenantAId,
          '?pageSize=50',
        );
        expect(adminList.total).toBe(3);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收11：详情回读现有字段与在职成员；施工人数按本项目真实统计，列表与详情一致', async () => {
      const ctx = await setup(config, 'detail');
      try {
        const {
          tenantAId,
          tenantBId,
          projectAlphaId,
          projectInProgressId,
          projectClosedId,
          tenantBProjectId,
          adminAToken,
          staffMemberId,
          plainMemberId,
          readonlyMemberId,
          staff2MemberId,
        } = ctx.fixture;

        await insertWorker(ctx.db, tenantAId, projectAlphaId, '测试-工人甲一（测试）');
        await insertWorker(ctx.db, tenantAId, projectAlphaId, '测试-工人甲二（测试）');
        await insertWorker(ctx.db, tenantAId, projectAlphaId, '测试-工人甲三（测试）');
        await insertWorker(ctx.db, tenantAId, projectInProgressId, '测试-工人甲四（测试）');
        // 他租户项目、本公司其他项目、未分配项目的工人都不计入「甲」项目。
        await insertWorker(ctx.db, tenantBId, tenantBProjectId, '测试-工人乙一（测试）');
        await insertWorker(ctx.db, tenantAId, null, '测试-工人未分配（测试）');

        const headers = auth(adminAToken, tenantAId);
        const response = await ctx.app.inject({
          method: 'GET',
          url: projectPath(projectAlphaId),
          headers,
        });
        expect(response.statusCode).toBe(200);
        const body = response.json<ProjectDetailBody>();
        expect(body).toMatchObject({
          id: projectAlphaId,
          code: '测试-A-甲-detail',
          name: '演示项目-甲（测试）',
          status: 'in_progress',
          startDate: '2026-01-01',
          endDate: null,
          memberCount: 3,
          workerCount: 3,
          chiefSupervisor: {
            memberId: staffMemberId,
            displayName: '测试-总监甲（演示）',
          },
        });
        expect(body.members).toHaveLength(3);
        expect(body.members.map((member) => member.memberId).sort()).toEqual(
          [staffMemberId, plainMemberId, readonlyMemberId].sort(),
        );
        expect(body.members.map((member) => `${member.displayName}:${member.position}`).sort()).toEqual(
          [
            '测试-总监甲（演示）:chief_supervisor',
            '测试-普通用户（演示）:prof_supervisor',
            '测试-只读用户（演示）:inspector',
          ].sort(),
        );
        expect(body.members.every((member) => member.id.length > 0)).toBe(true);

        // 管理员详情返回使用费用（未填为 null）；尚无数据库字段的监理费等不返回 0 或假值。
        expect(body).toHaveProperty('cost');
        expect(body.cost).toBeNull();
        for (const key of [
          'electronicSeal',
          'seal',
          'supervisionFee',
          'supervisionFeeProgress',
          'contractAmount',
        ]) {
          expect(body).not.toHaveProperty(key);
        }

        const listed = await listBody(
          ctx.app,
          adminAToken,
          tenantAId,
          '?page=1&pageSize=50&name=%E7%94%B2',
        );
        expect(listed.total).toBe(1);
        expect(listed.items[0]).toMatchObject({
          id: projectAlphaId,
          memberCount: body.memberCount,
          workerCount: body.workerCount,
        });
        expect(listed.items[0]?.workerCount).toBe(3);

        const inProgressDetail = await ctx.app.inject({
          method: 'GET',
          url: projectPath(projectInProgressId),
          headers,
        });
        expect(inProgressDetail.statusCode).toBe(200);
        expect(inProgressDetail.json<ProjectDetailBody>().workerCount).toBe(1);

        const closedDetail = await ctx.app.inject({
          method: 'GET',
          url: projectPath(projectClosedId),
          headers,
        });
        expect(closedDetail.statusCode).toBe(200);
        const closedBody = closedDetail.json<ProjectDetailBody>();
        expect(closedBody.workerCount).toBe(0);
        expect(closedBody.members).toEqual([]);

        // 新建后详情回读与创建入参、库值一致；新项目还没有施工人员。
        const created = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects',
          headers,
          payload: {
            name: '演示项目-甲新建回读（测试）',
            startDate: '2026-06-01',
            endDate: '2026-12-31',
            chiefMemberId: staffMemberId,
          },
        });
        expect(created.statusCode).toBe(201);
        const createdRecord = created.json<{ id: string; code: string }>();
        const createdDetail = await ctx.app.inject({
          method: 'GET',
          url: projectPath(createdRecord.id),
          headers,
        });
        expect(createdDetail.statusCode).toBe(200);
        const createdBody = createdDetail.json<ProjectDetailBody>();
        expect(createdBody).toMatchObject({
          id: createdRecord.id,
          code: createdRecord.code,
          name: '演示项目-甲新建回读（测试）',
          status: 'in_progress',
          startDate: '2026-06-01',
          endDate: '2026-12-31',
          memberCount: 1,
          workerCount: 0,
          chiefSupervisor: {
            memberId: staffMemberId,
            displayName: '测试-总监甲（演示）',
          },
        });
        expect(createdBody.members).toHaveLength(1);
        const createdStored = await findProjectById(ctx.db, tScope(tenantAId), createdRecord.id);
        if (createdStored === null) throw new Error('新建项目的详情回读时项目不存在');
        expect(createdBody).toMatchObject({
          name: createdStored.name,
          startDate: createdStored.startDate,
          endDate: createdStored.endDate,
        });

        // 编辑后详情回读与库中字段一致。
        const patched = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(projectAlphaId),
          headers,
          payload: {
            name: '演示项目-甲详情回读（测试）',
            startDate: '2026-01-15',
            endDate: '2026-09-30',
            chiefMemberId: staff2MemberId,
          },
        });
        expect(patched.statusCode).toBe(200);

        const after = await ctx.app.inject({
          method: 'GET',
          url: projectPath(projectAlphaId),
          headers,
        });
        expect(after.statusCode).toBe(200);
        const afterBody = after.json<ProjectDetailBody>();
        expect(afterBody).toMatchObject({
          name: '演示项目-甲详情回读（测试）',
          status: 'in_progress',
          startDate: '2026-01-15',
          endDate: '2026-09-30',
          memberCount: 3,
          workerCount: 3,
          chiefSupervisor: {
            memberId: staff2MemberId,
            displayName: '测试-总监乙（演示）',
          },
        });
        expect(afterBody.members.map((member) => member.displayName).sort()).toEqual(
          ['测试-总监乙（演示）', '测试-普通用户（演示）', '测试-只读用户（演示）'].sort(),
        );

        const stored = await findProjectById(ctx.db, tScope(tenantAId), projectAlphaId);
        if (stored === null) throw new Error('详情回读时项目不存在');
        expect(afterBody).toMatchObject({
          name: stored.name,
          startDate: stored.startDate,
          endDate: stored.endDate,
        });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收11b：使用费用按整数分读写；PATCH 省略不清零、null 才清空；仅管理员详情返回 cost', async () => {
      const logLines: string[] = [];
      const ctx = await setup(config, 'cost', {
        logSink: { write: (chunk) => logLines.push(chunk) },
      });
      try {
        const {
          tenantAId,
          tenantBId,
          projectAlphaId,
          plainToken,
          readonlyToken,
          externalToken,
          adminBToken,
          plainMemberId,
          adminAMemberId,
        } = ctx.fixture;
        const headers = auth(ctx.fixture.adminAToken, tenantAId);
        const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
        const specialUser = await createUser(ctx.db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-费用特殊用户（演示）',
          passwordHash,
        });
        const specialMember = await addTenantMember(ctx.db, tScope(tenantAId), {
          userId: specialUser.id,
          kind: 'staff',
          roleId: await findRoleIdByCode(ctx.db, 'company_special'),
        });
        await addProjectMember(ctx.db, pScope(tenantAId, projectAlphaId), {
          tenantMemberId: specialMember.id,
          position: 'inspector',
        });
        const specialToken = await loginToken(ctx.app, specialUser.phone);
        const getDetail = (token: string | null, tenantId: string, projectId: string) =>
          ctx.app.inject({
            method: 'GET',
            url: projectPath(projectId),
            headers: token === null ? { 'x-tenant-id': tenantId } : auth(token, tenantId),
          });
        const storedCost = async (projectId: string): Promise<string | null> => {
          const result = await ctx.db.query<{ cost: string | null }>(
            `SELECT cost::text AS cost FROM projects WHERE tenant_id = $1 AND id = $2`,
            [tenantAId, projectId],
          );
          return result.rows[0]?.cost ?? null;
        };

        // 新建带费用：详情回读相同分值，库中为元、两位小数（无浮点误差）。
        const created = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects',
          headers,
          payload: {
            name: '演示项目-费用二十九分（测试）',
            startDate: '2026-07-01',
            cost: 29,
          },
        });
        expect(created.statusCode).toBe(201);
        const createdId = created.json<{ id: string }>().id;
        const createdDetail = await getDetail(ctx.fixture.adminAToken, tenantAId, createdId);
        expect(createdDetail.statusCode).toBe(200);
        expect(createdDetail.json<ProjectDetailBody>().cost).toBe(29);
        expect(await storedCost(createdId)).toBe('0.29');
        const effective = await ctx.db.query<{ approved_cost: string | null; cost: string; apply_cost: string }>(
          'SELECT cost::text, apply_cost::text, approved_cost::text FROM projects WHERE tenant_id = $1 AND id = $2',
          [tenantAId, createdId],
        );
        expect(effective.rows[0]).toEqual({ cost: '0.29', apply_cost: '0.29', approved_cost: null });

        const createdLarge = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects',
          headers,
          payload: {
            name: '演示项目-费用千位（测试）',
            startDate: '2026-07-02',
            cost: 123450,
          },
        });
        expect(createdLarge.statusCode).toBe(201);
        const createdLargeId = createdLarge.json<{ id: string }>().id;
        expect(
          (await getDetail(ctx.fixture.adminAToken, tenantAId, createdLargeId)).json<ProjectDetailBody>()
            .cost,
        ).toBe(123450);
        expect(await storedCost(createdLargeId)).toBe('1234.50');

        // 上限 999,999,999,999 分（9,999,999,999.99 元）可写入；超上限 400。
        const maxCreated = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects',
          headers,
          payload: {
            name: '演示项目-费用上限（测试）',
            startDate: '2026-07-03',
            cost: 999_999_999_999,
          },
        });
        expect(maxCreated.statusCode).toBe(201);
        expect(await storedCost(maxCreated.json<{ id: string }>().id)).toBe('9999999999.99');

        // 编辑改费用：回读新值。
        const patched = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(projectAlphaId),
          headers,
          payload: { cost: 123450 },
        });
        expect(patched.statusCode).toBe(200);
        expect(
          (await getDetail(ctx.fixture.adminAToken, tenantAId, projectAlphaId)).json<ProjectDetailBody>()
            .cost,
        ).toBe(123450);
        expect(await storedCost(projectAlphaId)).toBe('1234.50');

        // 有意不同于立达：PATCH 不带 cost 时保留已有费用，不清零。
        const renameOnly = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(projectAlphaId),
          headers,
          payload: { name: '演示项目-只改名不清费用（测试）' },
        });
        expect(renameOnly.statusCode).toBe(200);
        expect(await storedCost(projectAlphaId)).toBe('1234.50');
        expect(
          (await getDetail(ctx.fixture.adminAToken, tenantAId, projectAlphaId)).json<ProjectDetailBody>()
            .cost,
        ).toBe(123450);

        // 显式 null 才清空；0 是合法值，不等于未填。
        const cleared = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(projectAlphaId),
          headers,
          payload: { cost: null },
        });
        expect(cleared.statusCode).toBe(200);
        expect(await storedCost(projectAlphaId)).toBeNull();
        const clearedDetail = await getDetail(ctx.fixture.adminAToken, tenantAId, projectAlphaId);
        expect(clearedDetail.json<ProjectDetailBody>()).toHaveProperty('cost');
        expect(clearedDetail.json<ProjectDetailBody>().cost).toBeNull();

        const zeroed = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(projectAlphaId),
          headers,
          payload: { cost: 0 },
        });
        expect(zeroed.statusCode).toBe(200);
        expect(await storedCost(projectAlphaId)).toBe('0.00');
        expect(
          (await getDetail(ctx.fixture.adminAToken, tenantAId, projectAlphaId)).json<ProjectDetailBody>()
            .cost,
        ).toBe(0);

        // 负数、小数分、字符串、超上限一律 400，且错误响应不含 SQL/堆栈。
        const invalidCosts: readonly unknown[] = [-1, 1.5, '100', 1_000_000_000_000, true];
        for (const cost of invalidCosts) {
          const invalid = await ctx.app.inject({
            method: 'PATCH',
            url: projectPath(projectAlphaId),
            headers,
            payload: { cost },
          });
          expect(invalid.statusCode).toBe(400);
          expect(invalid.json()).toMatchObject({ code: 'INVALID_REQUEST' });
          const text = invalid.body.toLowerCase();
          expect(text).not.toContain('stack');
          expect(text).not.toContain('select');
          expect(text).not.toContain('postgres');
        }
        const invalidCreate = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects',
          headers,
          payload: { name: '演示项目-费用非法新建（测试）', startDate: '2026-07-04', cost: -1 },
        });
        expect(invalidCreate.statusCode).toBe(400);
        expect(await storedCost(projectAlphaId)).toBe('0.00');
        const logText = logLines.join('').toLowerCase();
        expect(logText).not.toContain('stack');
        expect(logText).not.toContain('select');
        expect(logText).not.toContain('postgres');

        // 列表不返回 cost。
        const listed = await listBody(ctx.app, ctx.fixture.adminAToken, tenantAId, '?pageSize=50');
        expect(listed.items.length).toBeGreaterThan(0);
        for (const item of listed.items) {
          expect(item).not.toHaveProperty('cost');
        }

        // 非主管理员（公司管理员角色，is_owner=false）也可读写使用费用。
        const secondAdminUser = await createUser(ctx.db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-费用非主管理员（演示）',
          passwordHash,
        });
        const secondAdminMember = await addTenantMember(ctx.db, tScope(tenantAId), {
          userId: secondAdminUser.id,
          kind: 'staff',
          roleId: await findRoleIdByCode(ctx.db, 'company_user'),
        });
        await promoteMemberToCompanyAdmin(
          ctx.db,
          tScope(tenantAId),
          adminAMemberId,
          secondAdminMember.id,
        );
        const secondAdminToken = await loginToken(ctx.app, secondAdminUser.phone);
        const secondAdminCreate = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects',
          headers: auth(secondAdminToken, tenantAId),
          payload: { name: '测试-普通公司管理员新建（演示）', startDate: '2026-07-01' },
        });
        expect(secondAdminCreate.statusCode).toBe(201);
        expect(secondAdminCreate.json()).toMatchObject({ status: 'in_progress' });
        const secondAdminPatch = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(createdLargeId),
          headers: auth(secondAdminToken, tenantAId),
          payload: { cost: 29 },
        });
        expect(secondAdminPatch.statusCode).toBe(200);
        expect(
          (await getDetail(secondAdminToken, tenantAId, createdLargeId)).json<ProjectDetailBody>()
            .cost,
        ).toBe(29);
        expect(await storedCost(createdLargeId)).toBe('0.29');

        // 权限双向：非管理员详情无 cost 键；特殊/普通/只读/外部写费用 403；未登录 401。
        for (const token of [plainToken, readonlyToken, specialToken]) {
          const detail = await getDetail(token, tenantAId, projectAlphaId);
          expect(detail.statusCode).toBe(200);
          expect(detail.json()).not.toHaveProperty('cost');
        }
        for (const token of [plainToken, readonlyToken, specialToken, externalToken]) {
          const create = await ctx.app.inject({
            method: 'POST',
            url: '/company/projects',
            headers: auth(token, tenantAId),
            payload: { name: '测试-非管理员禁止新建（演示）', startDate: '2026-07-01' },
          });
          expect(create.statusCode).toBe(403);
          expect(create.json()).toMatchObject({ code: 'FORBIDDEN' });
          const denied = await ctx.app.inject({
            method: 'PATCH',
            url: projectPath(projectAlphaId),
            headers: auth(token, tenantAId),
            payload: { cost: 1 },
          });
          expect(denied.statusCode).toBe(403);
          expect(denied.json()).toMatchObject({ code: 'FORBIDDEN' });
        }
        const unauthenticated = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(projectAlphaId),
          headers: { 'x-tenant-id': tenantAId },
          payload: { cost: 1 },
        });
        expect(unauthenticated.statusCode).toBe(401);
        expect(unauthenticated.json()).toMatchObject({ code: 'UNAUTHENTICATED' });

        // 他公司项目 404；用别家租户头 403。
        const crossTenant = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(projectAlphaId),
          headers: auth(adminBToken, tenantBId),
          payload: { cost: 1 },
        });
        expect(crossTenant.statusCode).toBe(404);
        expect(crossTenant.json()).toMatchObject({ code: 'PROJECT_NOT_FOUND' });
        const wrongTenant = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(projectAlphaId),
          headers: auth(ctx.fixture.adminAToken, tenantBId),
          payload: { cost: 1 },
        });
        expect(wrongTenant.statusCode).toBe(403);
        expect(await storedCost(projectAlphaId)).toBe('0.00');

        // 停用用户已发令牌立即 401，费用不变。
        const plainUser = await ctx.db.query<{ user_id: string }>(
          `SELECT user_id FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
          [tenantAId, plainMemberId],
        );
        const plainUserId = plainUser.rows[0]?.user_id;
        if (plainUserId === undefined) throw new Error('测试夹具缺少普通用户');
        await setUserActive(ctx.db, plainUserId, false);
        const stopped = await ctx.app.inject({
          method: 'PATCH',
          url: projectPath(projectAlphaId),
          headers: auth(plainToken, tenantAId),
          payload: { cost: 1 },
        });
        expect(stopped.statusCode).toBe(401);
        expect(stopped.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
        expect(await storedCost(projectAlphaId)).toBe('0.00');
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收12：详情双向可见范围与列表一致；非所属/他公司 404，外部 403，未登录/停用 401', async () => {
      const ctx = await setup(config, 'detail_scope');
      try {
        const {
          tenantAId,
          tenantBId,
          projectAlphaId,
          projectInProgressId,
          projectClosedId,
          tenantBProjectId,
          adminAToken,
          adminAMemberId,
          adminBToken,
          plainToken,
          readonlyToken,
          externalToken,
        } = ctx.fixture;
        const tenantScopeA = tScope(tenantAId);
        const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);

        // 非主管理员：公司管理员角色但 is_owner=false，可见本公司全部项目。
        const secondAdminUser = await createUser(ctx.db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-非主管理员（演示）',
          passwordHash,
        });
        const secondAdminMember = await addTenantMember(ctx.db, tenantScopeA, {
          userId: secondAdminUser.id,
          kind: 'staff',
          roleId: await findRoleIdByCode(ctx.db, 'company_user'),
        });
        await promoteMemberToCompanyAdmin(
          ctx.db,
          tenantScopeA,
          adminAMemberId,
          secondAdminMember.id,
        );
        const secondAdminToken = await loginToken(ctx.app, secondAdminUser.phone);

        // 特殊用户：只是「进行中」项目的在册成员，未参与的项目不可见。
        const specialUser = await createUser(ctx.db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-特殊用户（演示）',
          passwordHash,
        });
        const specialMember = await addTenantMember(ctx.db, tenantScopeA, {
          userId: specialUser.id,
          kind: 'staff',
          roleId: await findRoleIdByCode(ctx.db, 'company_special'),
        });
        await addProjectMember(ctx.db, pScope(tenantAId, projectInProgressId), {
          tenantMemberId: specialMember.id,
          position: 'prof_supervisor',
        });
        const specialToken = await loginToken(ctx.app, specialUser.phone);

        const getDetail = (
          token: string | null,
          tenantId: string,
          projectId: string,
        ) =>
          ctx.app.inject({
            method: 'GET',
            url: projectPath(projectId),
            headers:
              token === null
                ? { 'x-tenant-id': tenantId }
                : auth(token, tenantId),
          });

        // 主管理员与非主管理员都可见本公司全部项目。
        expect((await getDetail(adminAToken, tenantAId, projectAlphaId)).statusCode).toBe(200);
        expect((await getDetail(secondAdminToken, tenantAId, projectInProgressId)).statusCode).toBe(200);
        expect((await getDetail(secondAdminToken, tenantAId, projectClosedId)).statusCode).toBe(200);

        // 特殊、普通、只读只见自己所属项目，非所属 404。
        expect((await getDetail(specialToken, tenantAId, projectInProgressId)).statusCode).toBe(200);
        const specialDenied = await getDetail(specialToken, tenantAId, projectAlphaId);
        expect(specialDenied.statusCode).toBe(404);
        expect(specialDenied.json()).toMatchObject({ code: 'PROJECT_NOT_FOUND' });

        expect((await getDetail(plainToken, tenantAId, projectAlphaId)).statusCode).toBe(200);
        expect((await getDetail(plainToken, tenantAId, projectInProgressId)).statusCode).toBe(404);
        expect((await getDetail(readonlyToken, tenantAId, projectAlphaId)).statusCode).toBe(200);
        expect((await getDetail(readonlyToken, tenantAId, projectClosedId)).statusCode).toBe(404);

        // 不存在、他公司项目一律 404。
        expect((await getDetail(adminAToken, tenantAId, randomUUID())).statusCode).toBe(404);
        expect((await getDetail(adminAToken, tenantAId, tenantBProjectId)).statusCode).toBe(404);
        expect((await getDetail(adminBToken, tenantBId, projectAlphaId)).statusCode).toBe(404);

        // 用别家租户头访问本公司项目：403。
        expect((await getDetail(adminAToken, tenantBId, projectAlphaId)).statusCode).toBe(403);

        // 外部单位账号、未登录。
        const external = await getDetail(externalToken, tenantAId, projectAlphaId);
        expect(external.statusCode).toBe(403);
        expect(external.json()).toMatchObject({ code: 'FORBIDDEN' });

        const unauthenticated = await getDetail(null, tenantAId, projectAlphaId);
        expect(unauthenticated.statusCode).toBe(401);
        expect(unauthenticated.json()).toMatchObject({ code: 'UNAUTHENTICATED' });

        // 停用用户已发令牌立即 401。
        await setUserActive(ctx.db, secondAdminUser.id, false);
        const stopped = await getDetail(secondAdminToken, tenantAId, projectAlphaId);
        expect(stopped.statusCode).toBe(401);
        expect(stopped.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收13：列表与详情的 canClose/canDelete 随角色与项目状态变化', async () => {
      const ctx = await setup(config, 'capabilities');
      try {
        const { tenantAId, adminAToken, readonlyToken, projectAlphaId, projectInProgressId, projectClosedId } =
          ctx.fixture;

        const adminList = await listBody(ctx.app, adminAToken, tenantAId, '?page=1&pageSize=50');
        const adminItems = new Map(adminList.items.map((item) => [item.id as string, item]));
        expect(adminItems.get(projectAlphaId)).toMatchObject({
          status: 'in_progress',
          canClose: true,
          canDelete: false,
        });
        expect(adminItems.get(projectInProgressId)).toMatchObject({
          status: 'in_progress',
          canClose: true,
          canDelete: false,
        });
        expect(adminItems.get(projectClosedId)).toMatchObject({
          status: 'closed',
          canClose: false,
          canDelete: true,
        });

        const inProgressDetail = await ctx.app.inject({
          method: 'GET',
          url: projectPath(projectInProgressId),
          headers: auth(adminAToken, tenantAId),
        });
        expect(inProgressDetail.statusCode).toBe(200);
        expect(inProgressDetail.json<ProjectDetailBody>()).toMatchObject({
          status: 'in_progress',
          canClose: true,
          canDelete: false,
        });

        const closedDetail = await ctx.app.inject({
          method: 'GET',
          url: projectPath(projectClosedId),
          headers: auth(adminAToken, tenantAId),
        });
        expect(closedDetail.statusCode).toBe(200);
        expect(closedDetail.json<ProjectDetailBody>()).toMatchObject({
          status: 'closed',
          canClose: false,
          canDelete: true,
        });

        // 只读角色只有 view：即使列表/详情可见，也不具备任何操作能力。
        const readonlyList = await listBody(ctx.app, readonlyToken, tenantAId, '?page=1&pageSize=50');
        expect(readonlyList.items.length).toBeGreaterThan(0);
        expect(readonlyList.items.every((item) => item.canClose === false && item.canDelete === false)).toBe(
          true,
        );
        const readonlyDetail = await ctx.app.inject({
          method: 'GET',
          url: projectPath(projectAlphaId),
          headers: auth(readonlyToken, tenantAId),
        });
        expect(readonlyDetail.statusCode).toBe(200);
        expect(readonlyDetail.json<ProjectDetailBody>()).toMatchObject({
          canClose: false,
          canDelete: false,
        });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收14：批量结束只对可结束项成功；非进行中与他公司 id 对应项失败', async () => {
      const ctx = await setup(config, 'batch_close_capabilities');
      try {
        const {
          tenantAId,
          tenantBId,
          adminAToken,
          projectClosedId,
          projectInProgressId,
          tenantBProjectId,
        } = ctx.fixture;
        const response = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects/batch-close',
          headers: auth(adminAToken, tenantAId),
          payload: { ids: [projectInProgressId, projectClosedId, tenantBProjectId] },
        });
        expect(response.statusCode).toBe(200);
        const body = response.json<{
          results: { id: string; ok: boolean; status?: string; code?: string; message?: string }[];
        }>();
        expect(body.results).toHaveLength(3);
        expect(body.results.find((item) => item.id === projectInProgressId)).toMatchObject({
          ok: true,
          status: 'closing',
        });
        expect(body.results.find((item) => item.id === projectClosedId)).toMatchObject({
          ok: false,
          code: 'TRANSITION_NOT_ALLOWED',
        });
        expect(body.results.find((item) => item.id === tenantBProjectId)).toMatchObject({
          ok: false,
          code: 'PROJECT_NOT_FOUND',
          message: '项目不存在',
        });

        expect(
          (await findProjectById(ctx.db, tScope(tenantAId), projectInProgressId))?.status,
        ).toBe('closing');
        expect((await findProjectById(ctx.db, tScope(tenantAId), projectClosedId))?.status).toBe(
          'closed',
        );
        // 他公司项目不受本租户批量操作影响。
        expect((await findProjectById(ctx.db, tScope(tenantBId), tenantBProjectId))?.status).toBe(
          'in_progress',
        );
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收15：批量删除逐项独立；已结束成功，非已结束 409，他公司/不存在 404，且不回滚成功项', async () => {
      const ctx = await setup(config, 'batch_delete');
      try {
        const {
          tenantAId,
          tenantBId,
          adminAToken,
          projectInProgressId,
          projectClosedId,
          tenantBProjectId,
        } = ctx.fixture;
        const missingId = randomUUID();
        const response = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects/batch-delete',
          headers: auth(adminAToken, tenantAId),
          payload: {
            ids: [projectClosedId, projectInProgressId, tenantBProjectId, missingId],
          },
        });
        expect(response.statusCode).toBe(200);
        const body = response.json<{
          results: { id: string; ok: boolean; code?: string; message?: string }[];
        }>();
        expect(body.results).toHaveLength(4);
        expect(body.results.find((item) => item.id === projectClosedId)).toEqual({
          id: projectClosedId,
          ok: true,
        });
        expect(body.results.find((item) => item.id === projectInProgressId)).toMatchObject({
          ok: false,
          code: 'PROJECT_DELETE_NOT_ALLOWED',
          message: '仅已结束的项目可删除',
        });
        expect(body.results.find((item) => item.id === tenantBProjectId)).toMatchObject({
          ok: false,
          code: 'PROJECT_NOT_FOUND',
          message: '项目不存在',
        });
        expect(body.results.find((item) => item.id === missingId)).toMatchObject({
          ok: false,
          code: 'PROJECT_NOT_FOUND',
          message: '项目不存在',
        });

        // 成功项已删除，失败项保持原样：批量内不会整体回滚。
        expect(await findProjectById(ctx.db, tScope(tenantAId), projectClosedId)).toBeNull();
        expect(await findProjectById(ctx.db, tScope(tenantAId), projectInProgressId)).not.toBeNull();
        expect(await findProjectById(ctx.db, tScope(tenantBId), tenantBProjectId)).not.toBeNull();

        const tooMany = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects/batch-delete',
          headers: auth(adminAToken, tenantAId),
          payload: { ids: Array.from({ length: 51 }, () => randomUUID()) },
        });
        expect(tooMany.statusCode).toBe(400);
        expect(tooMany.json()).toMatchObject({
          code: 'INVALID_REQUEST',
          message: '有字段未填写或格式错误！',
        });

        const badBody = await ctx.app.inject({
          method: 'POST',
          url: '/company/projects/batch-delete',
          headers: auth(adminAToken, tenantAId),
          payload: { ids: [projectInProgressId], extra: true },
        });
        expect(badBody.statusCode).toBe(400);
        expect(badBody.json()).toMatchObject({
          code: 'INVALID_REQUEST',
          message: '有字段未填写或格式错误！',
        });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('（测试）验收16：批量删除未登录 401、无 delete 权限 403；非主管理员即使有 delete 也单条与批量 403', async () => {
      const ctx = await setup(config, 'batch_delete_permissions');
      try {
        const {
          tenantAId,
          adminAMemberId,
          plainToken,
          readonlyToken,
          projectClosedId,
        } = ctx.fixture;
        const batchDeletePath = '/company/projects/batch-delete';

        const unauthenticated = await ctx.app.inject({
          method: 'POST',
          url: batchDeletePath,
          headers: { 'x-tenant-id': tenantAId },
          payload: { ids: [projectClosedId] },
        });
        expect(unauthenticated.statusCode).toBe(401);
        expect(unauthenticated.json()).toMatchObject({ code: 'UNAUTHENTICATED' });

        for (const token of [plainToken, readonlyToken]) {
          const denied = await ctx.app.inject({
            method: 'POST',
            url: batchDeletePath,
            headers: auth(token, tenantAId),
            payload: { ids: [projectClosedId] },
          });
          expect(denied.statusCode).toBe(403);
          expect(denied.json()).toMatchObject({ code: 'FORBIDDEN', message: '无权访问' });
        }

        // 非主管理员（公司管理员角色、is_owner=false）拥有 company.project.delete，
        // 但 PC-1 规定仅主管理员可删除，单条与批量都必须拒绝。
        const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
        const secondAdminUser = await createUser(ctx.db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-批删非主管理员（演示）',
          passwordHash,
        });
        const secondAdminMember = await addTenantMember(ctx.db, tScope(tenantAId), {
          userId: secondAdminUser.id,
          kind: 'staff',
          roleId: await findRoleIdByCode(ctx.db, 'company_user'),
        });
        await promoteMemberToCompanyAdmin(
          ctx.db,
          tScope(tenantAId),
          adminAMemberId,
          secondAdminMember.id,
        );
        const secondAdminToken = await loginToken(ctx.app, secondAdminUser.phone);

        // 列表/详情 canDelete 必须随 is_owner=false 变为 false，与单条删除规则一致。
        const secondAdminList = await listBody(
          ctx.app,
          secondAdminToken,
          tenantAId,
          '?page=1&pageSize=50',
        );
        expect(
          secondAdminList.items.find((item) => item.id === projectClosedId),
        ).toMatchObject({ status: 'closed', canDelete: false });

        const secondAdminDetail = await ctx.app.inject({
          method: 'GET',
          url: projectPath(projectClosedId),
          headers: auth(secondAdminToken, tenantAId),
        });
        expect(secondAdminDetail.statusCode).toBe(200);
        expect(secondAdminDetail.json<ProjectDetailBody>()).toMatchObject({
          status: 'closed',
          canDelete: false,
        });

        const singleDelete = await ctx.app.inject({
          method: 'DELETE',
          url: projectPath(projectClosedId),
          headers: auth(secondAdminToken, tenantAId),
        });
        expect(singleDelete.statusCode).toBe(403);
        expect(singleDelete.json()).toMatchObject({
          code: 'FORBIDDEN',
          message: '仅公司主管理员可删除项目',
        });
        expect(await findProjectById(ctx.db, tScope(tenantAId), projectClosedId)).not.toBeNull();

        const extraClosed = await createProject(ctx.db, tScope(tenantAId), {
          code: '测试-A-批删-非主管理员',
          name: '演示项目-批删非主管理员（测试）',
          startDate: '2026-09-01',
        });
        await advanceTo(ctx.db, tenantAId, extraClosed.id, adminAMemberId, 'closed');
        const batchDelete = await ctx.app.inject({
          method: 'POST',
          url: batchDeletePath,
          headers: auth(secondAdminToken, tenantAId),
          payload: { ids: [projectClosedId, extraClosed.id] },
        });
        expect(batchDelete.statusCode).toBe(403);
        expect(batchDelete.json()).toMatchObject({
          code: 'FORBIDDEN',
          message: '仅公司主管理员可删除项目',
        });
        expect(await findProjectById(ctx.db, tScope(tenantAId), projectClosedId)).not.toBeNull();
        expect(await findProjectById(ctx.db, tScope(tenantAId), extraClosed.id)).not.toBeNull();
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);
  });
});
