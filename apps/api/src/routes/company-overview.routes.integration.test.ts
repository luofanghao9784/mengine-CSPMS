/**
 * F-34 公司首页项目总览接口集成用例（只读聚合，不写业务数据）。
 */

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { createDb, type Db } from '../data/db.ts';
import { createParty, linkPartyToProject } from '../data/parties.ts';
import { deletePartyContact, softDeleteParty } from '../data/party-state.ts';
import { addProjectMember } from '../data/project-members.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import {
  findProjectById,
  getCompanyOverview,
  type CompanyOverviewSummary,
  OVERVIEW_PENDING_METRIC_KEYS,
  createProject,
} from '../data/projects.ts';
import { getProjectHomeData } from '../data/project-home.ts';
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
  readonly recordTotal: number;
  readonly siteLocation: string | null;
  readonly supervisionLog: number;
  readonly safetyLog: number;
  readonly hazards: { readonly total: number; readonly active: number };
  readonly events: { readonly handled: number; readonly pending: number };
  readonly workers: { readonly count: number; readonly trend: readonly number[] };
  readonly investmentProgress: string | null;
  readonly contractAmount: string | null;
  readonly constructionProgress: string | null;
  readonly supervisionFeeProgress: string | null;
}

interface OverviewTrendPointBody {
  readonly date: string;
  readonly inProgress: number;
  readonly closing: number;
  readonly total: number;
}

interface OverviewBody {
  readonly summary: CompanyOverviewSummary;
  readonly tenant: { readonly id: string; readonly name: string };
  readonly counts: {
    readonly inProgress: number;
    readonly closing: number;
    readonly total: number;
  };
  readonly trend: {
    readonly points: readonly OverviewTrendPointBody[];
    readonly delta: {
      readonly inProgress: number;
      readonly closing: number;
      readonly total: number;
    };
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
  readonly plainUserId: string;
  readonly chiefMemberId: string;
  readonly chiefDisplayName: string;
  readonly inactiveDisplayName: string;
  readonly ownerPartyId: string;
  readonly projectInProgressCId: string;
  readonly projectInProgressAId: string;
  readonly projectInProgressBId: string;
  readonly projectClosingId: string;
  readonly projectArchivedId: string;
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

/**
 * 把项目的状态事件按顺序改到指定时间，用于构造固定 now 下的历史趋势。
 * 状态链本身仍由 `transitionProjectStatus` 写入，测试只调整审计时间。
 */
async function retimeEvents(db: Db, projectId: string, times: readonly string[]): Promise<void> {
  const rows = await db.query<{ id: string }>(
    `SELECT id FROM project_status_events WHERE project_id = $1 ORDER BY at, id`,
    [projectId],
  );
  expect(rows.rows).toHaveLength(times.length);
  for (let index = 0; index < times.length; index += 1) {
    await db.query(`UPDATE project_status_events SET at = $2::timestamptz WHERE id = $1`, [
      rows.rows[index]?.id,
      times[index],
    ]);
  }
}

/** 插入一条危大记录；status 0 未进行 / 1 进行中 / 2 已完成。 */
async function insertHazard(
  db: Db,
  input: {
    readonly tenantId: string;
    readonly projectId: string;
    readonly userId: string;
    readonly status: number;
    readonly part: string;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO hazard_projects
       (tenant_id, project_id, category, content, part, is_super_danger, declaration_date,
        status, created_by_user_id)
     VALUES ($1, $2, 0, '演示-危大条目（测试）', $3, false, '2026-03-01'::date, $4, $5)`,
    [input.tenantId, input.projectId, input.part, input.status, input.userId],
  );
}

/** 插入一条通知单来源的事件；status 0 待办 / 1 已完成 / 2 未通过。 */
async function insertEvent(
  db: Db,
  input: {
    readonly tenantId: string;
    readonly projectId: string;
    readonly userId: string;
    readonly status: number;
    readonly suffix: string;
  },
): Promise<void> {
  const record = await db.query<{ id: string }>(
    `INSERT INTO daily_records
       (tenant_id, project_id, group_code, sub_type, record_date, content, summary,
        status, created_by_user_id)
     VALUES ($1, $2, 'construction', 'environment', '2026-04-01',
             '{"weatherOk":true}'::jsonb, $3, 'submitted', $4)
     RETURNING id`,
    [input.tenantId, input.projectId, `演示记录-${input.suffix}（测试）`, input.userId],
  );
  const recordId = record.rows[0]?.id;
  if (recordId === undefined) throw new Error('插入每日记录失败');
  const form = await db.query<{ id: string }>(
    `INSERT INTO notice_contact_forms
       (tenant_id, project_id, daily_record_id, kind, processing_time, recipient, cc,
        reason, content, archive, is_quality, is_safety, approval_status, created_by_user_id)
     VALUES ($1, $2, $3, 'notice', '2026-04-01', '演示单位（测试）', NULL,
             $4, '演示内容（测试）', false, true, false, 'approved', $5)
     RETURNING id`,
    [input.tenantId, input.projectId, recordId, `演示事由-${input.suffix}（测试）`, input.userId],
  );
  const formId = form.rows[0]?.id;
  if (formId === undefined) throw new Error('插入单据失败');
  await db.query(
    `INSERT INTO project_events
       (tenant_id, project_id, source_type, source_id, name, content,
        is_quality, is_safety, status, completed_at, submitted_at, due_at)
     VALUES ($1, $2, 'notice', $3, $4, '演示事由（测试）',
             true, false, $5::smallint,
             CASE WHEN $5::int = 1 THEN NOW() ELSE NULL END, NOW(), NOW())`,
    [
      input.tenantId,
      input.projectId,
      formId,
      `通知单-${input.suffix}（测试）`,
      input.status,
    ],
  );
}

/** 插入一名施工人员；entry_time 为空时用 created_at 的 UTC+8 日期作为进场日。 */
async function insertWorker(
  db: Db,
  input: {
    readonly tenantId: string;
    readonly projectId: string;
    readonly name: string;
    readonly entryTime: string | null;
    readonly screenTime: string | null;
    readonly createdAt: string;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO construction_workers
       (tenant_id, name, entry_time, screen_time, project_id, created_at)
     VALUES ($1, $2, $3::date, $4::date, $5, $6::timestamptz)`,
    [
      input.tenantId,
      input.name,
      input.entryTime,
      input.screenTime,
      input.projectId,
      input.createdAt,
    ],
  );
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

  const projectInProgressC = await createProject(db, tScope(tenantA.id), {
    code: `测试-OV-进行丙-${suffix}`,
    name: '演示项目-进行中丙（测试）',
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
  const projectArchived = await createProject(db, tScope(tenantA.id), {
    code: `测试-OV-归档-${suffix}`,
    name: '演示项目-归档（测试）',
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
  await addProjectMember(db, pScope(tenantA.id, projectInProgressC.id), {
    tenantMemberId: plainMember.id,
    position: 'prof_supervisor',
  });
  await linkPartyToProject(db, pScope(tenantA.id, projectInProgressA.id), partyOne.id);
  await linkPartyToProject(db, pScope(tenantA.id, projectInProgressA.id), partyTwo.id);

  await advanceTo(db, tenantA.id, projectArchived.id, adminA.id, 'closed');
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
      plainUserId: plainUser.id,
      chiefMemberId: chiefMember.id,
      chiefDisplayName: '测试-总览总监（演示）',
      inactiveDisplayName: '测试-总览停用成员（演示）',
      ownerPartyId: partyOne.id,
      projectInProgressCId: projectInProgressC.id,
      projectInProgressAId: projectInProgressA.id,
      projectInProgressBId: projectInProgressB.id,
      projectClosingId: projectClosing.id,
      projectArchivedId: projectArchived.id,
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

    it('经营统计跨页配对金额，缺项和超额筛选遵守项目可见范围', async () => {
      const ctx = await setup(config, 'finance');
      try {
        const { tenantAId, adminAToken, plainToken, projectInProgressAId, projectInProgressBId,
          projectInProgressCId, projectClosingId } = ctx.fixture;
        await ctx.db.query(
          `INSERT INTO project_profiles (tenant_id, project_id, provisional_sum)
           VALUES ($1,$2,'1000'), ($1,$3,'500'), ($1,$4,'测试-未定'), ($1,$5,'0')`,
          [tenantAId, projectInProgressAId, projectInProgressBId, projectInProgressCId, projectClosingId],
        );
        await ctx.db.query(
          `UPDATE projects SET supervision_fee_progress = CASE id
             WHEN $2 THEN 250.50 WHEN $3 THEN 600.01 WHEN $4 THEN 40.58 END
           WHERE tenant_id=$1`,
          [tenantAId, projectInProgressAId, projectInProgressBId, projectInProgressCId],
        );
        const view = (query: string) => overviewBody(ctx.app, adminAToken, tenantAId, query);
        const page = await view('?pageSize=1&page=2');
        expect(page.projects).toHaveLength(1);
        expect(page.total).toBe(4);
        expect(page.summary).toMatchObject({
          contractTotal: '1500.00', contractCount: 3, progressTotal: '891.09', progressCount: 3,
          pairedContract: '1500.00', pairedProgress: '850.51', pairedCount: 2,
          progressRate: '56.70', overCount: 1,
        });
        const missing = await view('?attention=contract_missing');
        expect(missing.projects.map((project) => project.id)).toEqual([projectInProgressCId]);
        expect(missing.summary.progressRate).toBeNull();
        const missingProgress = await view('?attention=progress_missing');
        expect(missingProgress.projects.map((project) => project.id)).toEqual([projectClosingId]);
        const over = await view('?attention=over_contract');
        expect(over.projects.map((project) => project.id)).toEqual([projectInProgressBId]);
        expect(over.summary.progressRate).toBe('120.00');
        const plain = await overviewBody(ctx.app, plainToken, tenantAId, '?attention=over_contract');
        expect(plain.total).toBe(0);
        expect(plain.summary.overCount).toBe(0);
        expect(plain.summary.pairedContract).toBeNull();
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('履职按在岗员工去重，区分报告期、草稿和当前状态。公司只处理待办结项目', async () => {
      const ctx = await setup(config, 'staff_tasks');
      try {
        const { tenantAId, tenantBId, adminAToken, adminBToken, plainToken, readonlyToken,
          projectInProgressAId, projectInProgressCId, projectClosingId, plainUserId } = ctx.fixture;
        const headers = auth(adminAToken, tenantAId);
        const read = (url: string) => ctx.app.inject({ method: 'GET', url: `/company/overview/${url}`, headers });
        for (const url of ['/company/overview/staff', '/company/overview/tasks']) {
          for (const token of [plainToken, readonlyToken]) {
            const denied = await ctx.app.inject({ method: 'GET', url, headers: auth(token, tenantAId) });
            expect(denied.statusCode).toBe(403);
          }
          const other = await ctx.app.inject({ method: 'GET', url, headers: auth(adminBToken, tenantBId) });
          expect(other.statusCode).toBe(200);
          expect(other.json().items).toEqual([]);
          expect(other.json().total).toBe(0);
        }
        const before = await read('tasks');
        expect(before.statusCode).toBe(200);
        expect(before.json().total).toBe(1);
        expect(before.json().items).toMatchObject([{ id: projectClosingId, status: 'closing' }]);
        const after = await read('tasks?pageSize=1');
        expect(after.json().total).toBe(1);
        expect(after.json().items).toHaveLength(1);
        const args = [tenantAId, projectInProgressAId, plainUserId];
        await ctx.db.query(
          `INSERT INTO daily_records
            (tenant_id, project_id, created_by_user_id, group_code, sub_type, record_date, content, summary, status)
           SELECT $1, $2, $3, 'payment_claim', 'construction_payment', '2026-07-03', '{}', '测试-履职', status
           FROM unnest(ARRAY['draft','returned','approved']) AS status`, args,
        );
        await ctx.db.query(
          `INSERT INTO weekly_reports (tenant_id, project_id, created_by_user_id, period_start, period_end, status)
           VALUES ($1,$2,$3,'2026-07-01','2026-07-07','submitted')`, args,
        );
        await ctx.db.query(
          `INSERT INTO monthly_reports (tenant_id, project_id, created_by_user_id, period_start, period_end, status)
           VALUES ($1,$2,$3,'2026-07-01','2026-07-31','approved')`, args,
        );
        await ctx.db.query(
          `INSERT INTO monthly_reports
             (tenant_id, project_id, created_by_user_id, period_start, period_end, status, periodic_fields)
           VALUES ($1,$2,$3,'2026-07-01','2026-07-15','approved','{"periodProgress":"测试-进展"}'),
                  ($1,$2,$3,'2026-07-03','2026-07-04','draft','{"periodProgress":"测试-草稿"}')`, args,
        );
        const overview = await overviewBody(ctx.app, adminAToken, tenantAId);
        expect(overview.projects.find(project => project.id === projectInProgressAId)?.recordTotal).toBe(2);
        const inspector = overview.projects.find(project => project.id === projectInProgressAId)
          ?.positions.find(position => position.position === 'inspector');
        expect(inspector).toMatchObject({ recordCount: 2, recordDays: 1 });
        const ordinary = await overviewBody(ctx.app, plainToken, tenantAId);
        const restricted = ordinary.projects.find(project => project.id === projectInProgressAId)
          ?.positions.find(position => position.position === 'inspector');
        expect(restricted).toEqual({ position: 'inspector', displayName: '测试-总览普通用户（演示）' });
        expect(overview.projects.find(project => project.id === projectInProgressCId)?.recordTotal).toBe(0);
        const staff = await read('staff?pageSize=1');
        expect(staff.statusCode).toBe(200);
        expect(staff.json().total).toBe(4);
        expect(staff.json().items).toHaveLength(1);
        const query = `staff?member=${encodeURIComponent('普通用户')}&from=2026-07-03&to=2026-07-03`;
        const person = (await read(query)).json();
        expect(person.total).toBe(1);
        expect(person.items[0].projects).toHaveLength(2);
        expect(person.items[0].projects).toEqual(expect.arrayContaining([
          expect.objectContaining({ projectId: projectInProgressAId, daily: 2, weekly: 1, monthly: 1, periodic: 1, submitted: 1, returned: 1 }),
          expect.objectContaining({ projectId: projectInProgressCId, daily: 0, weekly: 0, monthly: 0, periodic: 0, submitted: 0, returned: 0 }),
        ]));
        await ctx.db.query(
          `UPDATE daily_records SET status='submitted'
           WHERE tenant_id=$1 AND project_id=$2 AND created_by_user_id=$3 AND status='returned'`, args,
        );
        const updated = await overviewBody(ctx.app, adminAToken, tenantAId);
        expect(updated.projects.find(project => project.id === projectInProgressAId)?.recordTotal).toBe(2);
        const again = await read(`${query}&status=in_progress`);
        expect(again.json().items[0].projects).toHaveLength(2);
        expect(again.json().items[0].projects).toEqual(expect.arrayContaining([
          expect.objectContaining({ projectId: projectInProgressAId, daily: 2, submitted: 2, returned: 0 }),
          expect.objectContaining({ projectId: projectInProgressCId, daily: 0, submitted: 0, returned: 0 }),
        ]));
        expect((await read('staff?from=2026-07-03&to=2026-07-02')).statusCode).toBe(400);
        expect((await read('staff?member=%25')).json().total).toBe(0);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收1：管理员看到本公司全部未结束项目，计数与夹具精确相等', async () => {
      const ctx = await setup(config, 'admin');
      try {
        const body = await overviewBody(ctx.app, ctx.fixture.adminAToken, ctx.fixture.tenantAId);
        expect(body.tenant).toEqual({
          id: ctx.fixture.tenantAId,
          name: ctx.fixture.tenantAName,
        });
        expect(body.counts).toEqual({
          inProgress: 3,
          closing: 1,
          total: 4,
        });
        expect(body.trend.points).toHaveLength(12);
        expect(body.trend.points[body.trend.points.length - 1]?.total).toBe(4);
        for (const point of body.trend.points) {
          expect(point.total).toBe(point.inProgress + point.closing);
        }
        expect(body.total).toBe(4);
        expect(body.projects.map((project) => project.id).sort()).toEqual(
          [
            ctx.fixture.projectInProgressCId,
            ctx.fixture.projectInProgressAId,
            ctx.fixture.projectInProgressBId,
            ctx.fixture.projectClosingId,
          ].sort(),
        );
        expect(body.projects.map((project) => project.id)).not.toContain(
          ctx.fixture.projectArchivedId,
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
          inProgress: 2,
          closing: 0,
          total: 2,
        });
        expect(plain.projects.map((project) => project.id).sort()).toEqual(
          [ctx.fixture.projectInProgressCId, ctx.fixture.projectInProgressAId].sort(),
        );

        expect(readonly.counts).toEqual({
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
          { position: 'chief_supervisor', displayName: '测试-总览总监（演示）', recordCount: 0, recordDays: 0 },
          { position: 'prof_supervisor', displayName: '测试-总览专监（演示）', recordCount: 0, recordDays: 0 },
          { position: 'inspector', displayName: '测试-总览普通用户（演示）', recordCount: 0, recordDays: 0 },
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

    it('项目卡参建单位数排除仍有关联的软删单位', async () => {
      const ctx = await setup(config, 'deleted_party');
      try {
        const { app, db, fixture } = ctx;
        const { adminAToken, tenantAId, projectInProgressAId, ownerPartyId } = fixture;
        const scope = tScope(tenantAId);
        const readCount = async () => {
          const body = await overviewBody(app, adminAToken, tenantAId);
          return body.projects.find((project) => project.id === projectInProgressAId)?.partyCount;
        };
        expect(await readCount()).toBe(2);

        const contact = await createUser(db, {
          displayName: '（测试）软删单位历史联系人',
          phone: nextUniqueTestPhone(),
          passwordHash: await hashPassword(ACCESS_TEST_PASSWORD),
        });
        const member = await addTenantMember(db, scope, {
          userId: contact.id, kind: 'external', partyId: ownerPartyId,
        });
        await addProjectMember(db, pScope(tenantAId, projectInProgressAId), {
          tenantMemberId: member.id, position: 'external',
        });
        await db.transaction((tx) => deletePartyContact(tx, scope, member.id));
        const deletion = await db.transaction((tx) => softDeleteParty(tx, scope, ownerPartyId, 'owner'));
        expect(deletion.outcome).toBe('deleted');
        const link = await db.query<{ party_id: string }>(
          `SELECT party_id FROM project_parties WHERE tenant_id = $1 AND project_id = $2 AND party_id = $3`,
          [tenantAId, projectInProgressAId, ownerPartyId],
        );
        expect(link.rows).toEqual([{ party_id: ownerPartyId }]);
        expect(await readCount()).toBe(1);
      } finally {
        await ctx.close();
      }
    });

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
          '?pageSize=50&q=%E4%B8%99',
        );
        expect(keyword.total).toBe(1);
        expect(keyword.projects[0]?.id).toBe(ctx.fixture.projectInProgressCId);
        expect(keyword.projects[0]?.name).toBe('演示项目-进行中丙（测试）');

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
          inProgress: 3,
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

    it('验收4：近 3 月趋势按状态事件还原，固定 now 下 12 个月度点与 delta 正确', async () => {
      const ctx = await setup(config, 'trend');
      try {
        const fixedNow = new Date('2026-07-15T02:00:00.000Z');
        const tenantId = ctx.fixture.tenantAId;
        await ctx.db.query(
          `UPDATE projects SET created_at = '2026-01-01T00:00:00Z' WHERE tenant_id = $1`,
          [tenantId],
        );
        // 两个已结束项目在抽样区间前办结，另两个项目分别在 5 月、6 月创建。
        for (const id of [ctx.fixture.projectClosedId, ctx.fixture.projectArchivedId]) {
          await retimeEvents(ctx.db, id, ['2026-01-02T12:00:00Z', '2026-01-03T12:00:00Z']);
        }
        await ctx.db.query(
          `UPDATE projects SET created_at = CASE WHEN id=$1 THEN '2026-05-01'::date ELSE '2026-06-20'::date END
           WHERE id IN ($1, $2)`,
          [ctx.fixture.projectInProgressAId, ctx.fixture.projectInProgressCId],
        );
        await retimeEvents(ctx.db, ctx.fixture.projectClosingId, ['2026-06-01T12:00:00Z']);

        // 无事件项目：状态直接取 projects.status；created_at 早于全部抽样点时全程计入。
        const noEventProject = await createProject(ctx.db, tScope(tenantId), {
          code: '测试-OV-无事件-趋势',
          name: '演示项目-无事件（测试）',
          startDate: '2026-01-01',
        });
        await ctx.db.query(
          `UPDATE projects SET created_at = '2026-01-01T00:00:00Z' WHERE tenant_id = $1 AND id = $2`,
          [tenantId, noEventProject.id],
        );

        // 晚于部分抽样点创建的项目：在 it 之前的时间点不应计入。
        const lateProject = await createProject(ctx.db, tScope(tenantId), {
          code: '测试-OV-后建-趋势',
          name: '演示项目-后建（测试）',
          startDate: '2026-07-01',
        });
        await ctx.db.query(
          `UPDATE projects SET created_at = '2026-07-10T00:00:00Z' WHERE tenant_id = $1 AND id = $2`,
          [tenantId, lateProject.id],
        );

        const admin = await getCompanyOverview(
          ctx.db,
          tScope(tenantId),
          { page: 1, pageSize: 50 },
          { userId: ctx.fixture.plainUserId, kind: 'staff', roleCode: 'company_admin' },
          fixedNow,
        );
        expect(admin.trend.points).toHaveLength(12);
        expect(admin.trend.points.map((point) => point.date)).toEqual([
          '2025-08-15',
          '2025-09-15',
          '2025-10-15',
          '2025-11-15',
          '2025-12-15',
          '2026-01-15',
          '2026-02-15',
          '2026-03-15',
          '2026-04-15',
          '2026-05-15',
          '2026-06-15',
          '2026-07-15',
        ]);
        expect(admin.trend.points[8]).toEqual({ date: '2026-04-15', inProgress: 3, closing: 0, total: 3 });
        expect(admin.trend.points[9]).toEqual({ date: '2026-05-15', inProgress: 4, closing: 0, total: 4 });
        expect(admin.trend.points[10]).toEqual({ date: '2026-06-15', inProgress: 3, closing: 1, total: 4 });
        expect(admin.trend.points[11]).toEqual({ date: '2026-07-15', inProgress: 5, closing: 1, total: 6 });
        expect(admin.trend.delta).toEqual({ inProgress: 2, closing: 1, total: 3 });

        const plain = await getCompanyOverview(
          ctx.db,
          tScope(tenantId),
          { page: 1, pageSize: 50 },
          { userId: ctx.fixture.plainUserId, kind: 'staff', roleCode: 'company_user' },
          fixedNow,
        );
        expect(plain.trend.points[8]).toEqual({ date: '2026-04-15', inProgress: 0, closing: 0, total: 0 });
        expect(plain.trend.points[11]).toEqual({ date: '2026-07-15', inProgress: 2, closing: 0, total: 2 });
        expect(plain.trend.points.every((point) => point.total <= 2)).toBe(true);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收4（补）：近 3 月内已结束的项目仍计入其结束前的历史点，不计入今天', async () => {
      const ctx = await setup(config, 'trend_closed');
      try {
        const fixedNow = new Date('2026-07-15T02:00:00.000Z');
        const tenantId = ctx.fixture.tenantAId;
        await ctx.db.query(
          `UPDATE projects SET created_at = '2026-01-01T00:00:00Z' WHERE tenant_id = $1`,
          [tenantId],
        );
        await retimeEvents(ctx.db, ctx.fixture.projectClosedId, [
          '2026-01-02T12:00:00Z',
          '2026-01-03T12:00:00Z',
        ]);
        const actor = {
          userId: ctx.fixture.plainUserId,
          kind: 'staff',
          roleCode: 'company_admin',
        } as const;
        const baseline = await getCompanyOverview(
          ctx.db,
          tScope(tenantId),
          { page: 1, pageSize: 50 },
          actor,
          fixedNow,
        );

        // 已结束项目改为 5 月 1 日申请结束，6 月 1 日结束。
        await retimeEvents(ctx.db, ctx.fixture.projectClosedId, [
          '2026-05-01T12:00:00Z',
          '2026-06-01T12:00:00Z',
        ]);
        const after = await getCompanyOverview(
          ctx.db,
          tScope(tenantId),
          { page: 1, pageSize: 50 },
          actor,
          fixedNow,
        );

        const at = (result: typeof after, date: string) =>
          result.trend.points.find((point) => point.date === date);
        // 04-15：进行中多 1 个。
        expect(at(after, '2026-04-15')).toEqual({
          ...at(baseline, '2026-04-15'),
          inProgress: (at(baseline, '2026-04-15')?.inProgress ?? 0) + 1,
          total: (at(baseline, '2026-04-15')?.total ?? 0) + 1,
        });
        // 05-15：结束申请中多 1 个。
        expect(at(after, '2026-05-15')).toEqual({
          ...at(baseline, '2026-05-15'),
          closing: (at(baseline, '2026-05-15')?.closing ?? 0) + 1,
          total: (at(baseline, '2026-05-15')?.total ?? 0) + 1,
        });
        // 06-15 起已结束：与基线相同，今天的点也不计入它。
        expect(at(after, '2026-06-15')).toEqual(at(baseline, '2026-06-15'));
        expect(at(after, '2026-07-15')).toEqual(at(baseline, '2026-07-15'));
        expect(after.counts).toEqual(baseline.counts);
        expect(after.trend.delta.total).toBe(baseline.trend.delta.total - 1);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收7/8：项目卡字段与项目首页同口径，缺数据为 null，daysSinceStart 按 UTC+8', async () => {
      const ctx = await setup(config, 'metrics');
      try {
        const fixedNow = new Date('2026-07-15T02:00:00.000Z');
        const projectAId = ctx.fixture.projectInProgressAId;
        await ctx.db.query(
          `UPDATE projects SET end_date = '2026-12-31' WHERE tenant_id = $1 AND id = $2`,
          [ctx.fixture.tenantAId, projectAId],
        );
        await ctx.db.query(
          `INSERT INTO project_profiles
             (tenant_id, project_id, construction_site, building_installation_investment, provisional_sum)
           VALUES ($1, $2, $3, $4, $5)`,
          [ctx.fixture.tenantAId, projectAId, '演示建设地点（测试）', '1000000.00', '356.00'],
        );
        await ctx.db.query(
          `INSERT INTO daily_records
             (tenant_id, project_id, group_code, sub_type, record_date, content, summary, status, created_by_user_id)
           VALUES ($1, $2, 'payment_claim', 'construction_payment', '2026-07-01'::date,
                   $3::jsonb, '演示-记录（测试）', 'approved', $4)`,
          [
            ctx.fixture.tenantAId,
            projectAId,
            JSON.stringify({ supervisorApprovedValue: '200000.00' }),
            ctx.fixture.plainUserId,
          ],
        );

        const body = await getCompanyOverview(
          ctx.db,
          tScope(ctx.fixture.tenantAId),
          { page: 1, pageSize: 50 },
          { userId: ctx.fixture.plainUserId, kind: 'staff', roleCode: 'company_admin' },
          fixedNow,
        );

        const projectA = body.projects.find((project) => project.id === projectAId);
        expect(projectA).toBeDefined();
        expect(projectA?.siteLocation).toBe('演示建设地点（测试）');
        expect(projectA?.constructionProgress).toBe('53.57');
        expect(projectA?.investmentProgress).toBe('20.00');
        expect(projectA?.daysSinceStart).toBe(195);

        const home = await getProjectHomeData(ctx.db, pScope(ctx.fixture.tenantAId, projectAId), {
          now: fixedNow,
          reader: { userId: ctx.fixture.plainUserId, permissions: ['project.approval.view'] },
          canSeeInternal: false,
        });
        expect(projectA?.siteLocation).toBe(home.profile.constructionSite);
        expect(projectA?.constructionProgress).toBe(home.progress.ratio);
        expect(projectA?.investmentProgress).toBe(home.investment.ratio);

        const projectB = body.projects.find(
          (project) => project.id === ctx.fixture.projectInProgressBId,
        );
        expect(projectB?.siteLocation).toBeNull();
        expect(projectB?.constructionProgress).toBeNull();
        expect(projectB?.investmentProgress).toBeNull();

        for (const project of body.projects) {
          expect(project.pendingMetrics).toEqual([...OVERVIEW_PENDING_METRIC_KEYS]);
          expect(project.supervisionLog).toBe(0);
          expect(project.safetyLog).toBe(0);
          expect(project.hazards).toEqual({ total: 0, active: 0 });
          expect(project.events).toEqual({ handled: 0, pending: 0 });
          expect(project.workers.count).toBe(0);
          expect(project.workers.trend).toEqual(Array.from({ length: 12 }, () => 0));
          expect(project.contractAmount).toBe(project.id === projectAId ? '356.00' : null);
          expect(project.pendingMetrics).not.toContain('contractAmount');
          expect(project).not.toHaveProperty('feeProgress');
          expect(project.pendingMetrics).not.toContain('feeProgress');
          expect(project.supervisionFeeProgress).toBeNull();
          expect(Number.isInteger(project.daysSinceStart)).toBe(true);
          expect(project.daysSinceStart).toBeGreaterThanOrEqual(0);
        }

        const future = body.projects.find(
          (project) => project.id === ctx.fixture.projectInProgressBId,
        );
        expect(future?.daysSinceStart).toBe(0);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收10/11：危大、事件、施工人数按项目与可见性统计，跨项目跨公司双向隔离', async () => {
      const ctx = await setup(config, 'live_metrics');
      try {
        const fixedNow = new Date('2026-07-15T02:00:00.000Z');
        const tenantA = ctx.fixture.tenantAId;
        const userId = ctx.fixture.plainUserId;
        const projectA = ctx.fixture.projectInProgressAId;
        const projectHidden = ctx.fixture.projectInProgressBId;

        // 可见项目 A：危大 3 条（2 条进行中）、事件 3 条（2 已处理 / 1 待办）。
        await insertHazard(ctx.db, { tenantId: tenantA, projectId: projectA, userId, status: 1, part: '演示部位一（测试）' });
        await insertHazard(ctx.db, { tenantId: tenantA, projectId: projectA, userId, status: 1, part: '演示部位二（测试）' });
        await insertHazard(ctx.db, { tenantId: tenantA, projectId: projectA, userId, status: 0, part: '演示部位三（测试）' });
        await insertEvent(ctx.db, { tenantId: tenantA, projectId: projectA, userId, status: 0, suffix: '甲一' });
        await insertEvent(ctx.db, { tenantId: tenantA, projectId: projectA, userId, status: 1, suffix: '甲二' });
        await insertEvent(ctx.db, { tenantId: tenantA, projectId: projectA, userId, status: 2, suffix: '甲三' });

        // 施工人数：全部以 UTC+8 自然日判断在场。
        // 甲一 7/8 进场、未出场；甲二无进场时间，按 created_at 计入全部点；
        // 甲三 1/1 进场、6/1 出场（出场日当天不算在场）。
        await insertWorker(ctx.db, { tenantId: tenantA, projectId: projectA, name: '演示-工人甲一（测试）', entryTime: '2026-07-08', screenTime: null, createdAt: '2026-07-08T02:00:00Z' });
        await insertWorker(ctx.db, { tenantId: tenantA, projectId: projectA, name: '演示-工人甲二（测试）', entryTime: null, screenTime: null, createdAt: '2026-01-01T02:00:00Z' });
        await insertWorker(ctx.db, { tenantId: tenantA, projectId: projectA, name: '演示-工人甲三（测试）', entryTime: '2026-01-01', screenTime: '2026-06-01', createdAt: '2026-01-01T02:00:00Z' });

        // 同公司另一个项目（普通成员不在册）：只给管理员看，数值不能混进 A。
        await insertHazard(ctx.db, { tenantId: tenantA, projectId: projectHidden, userId, status: 1, part: '演示部位-隐藏（测试）' });
        await insertEvent(ctx.db, { tenantId: tenantA, projectId: projectHidden, userId, status: 0, suffix: '隐藏' });

        // 乙公司项目：两家都要有同类数据，双向都看不到对方。
        await insertHazard(ctx.db, {
          tenantId: ctx.fixture.tenantBId,
          projectId: ctx.fixture.tenantBProjectId,
          userId,
          status: 1,
          part: '演示部位-乙公司（测试）',
        });
        await insertWorker(ctx.db, {
          tenantId: ctx.fixture.tenantBId,
          projectId: ctx.fixture.tenantBProjectId,
          name: '演示-工人乙一（测试）',
          entryTime: '2026-01-01',
          screenTime: null,
          createdAt: '2026-01-01T02:00:00Z',
        });

        const admin = await getCompanyOverview(
          ctx.db,
          tScope(tenantA),
          { page: 1, pageSize: 50 },
          { userId, kind: 'staff', roleCode: 'company_admin' },
          fixedNow,
        );
        const adminA = admin.projects.find((project) => project.id === projectA);
        expect(adminA?.hazards).toEqual({ total: 3, active: 2 });
        expect(adminA?.events).toEqual({ handled: 2, pending: 1 });
        expect(adminA?.workers).toEqual({
          count: 2,
          trend: [2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 2, 2],
        });
        expect(admin.projects.map((project) => project.id)).toContain(projectHidden);
        expect(admin.projects.map((project) => project.id)).not.toContain(
          ctx.fixture.tenantBProjectId,
        );

        const plain = await getCompanyOverview(
          ctx.db,
          tScope(tenantA),
          { page: 1, pageSize: 50 },
          { userId, kind: 'staff', roleCode: 'company_user' },
          fixedNow,
        );
        expect(plain.projects.map((project) => project.id)).not.toContain(projectHidden);
        const plainA = plain.projects.find((project) => project.id === projectA);
        // 隐藏项目的危大/事件不能混进可见项目，数字与管理员看 A 时一致。
        expect(plainA?.hazards).toEqual({ total: 3, active: 2 });
        expect(plainA?.events).toEqual({ handled: 2, pending: 1 });
        expect(plainA?.workers.trend).toEqual(adminA?.workers.trend);

        const tenantB = await getCompanyOverview(
          ctx.db,
          tScope(ctx.fixture.tenantBId),
          { page: 1, pageSize: 50 },
          {
            userId: ctx.fixture.plainUserId,
            kind: 'staff',
            roleCode: 'company_admin',
          },
          fixedNow,
        );
        expect(tenantB.projects.map((project) => project.id)).not.toContain(projectA);
        const projectB = tenantB.projects.find(
          (project) => project.id === ctx.fixture.tenantBProjectId,
        );
        expect(projectB?.hazards).toEqual({ total: 1, active: 1 });
        expect(projectB?.events).toEqual({ handled: 0, pending: 0 });
        expect(projectB?.workers.count).toBe(1);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);
  });
});