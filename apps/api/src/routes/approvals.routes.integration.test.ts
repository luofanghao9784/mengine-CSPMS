/**
 * F-39 总监审批接口集成用例（真实数据库）。
 *
 * 覆盖验收表 2～9：批量通过、批量原子性与日志失败回滚、退回与重新提交联动、
 * 状态冲突、双向权限、项目/公司隔离、审批后锁定、项目状态限制。
 */

import { randomUUID } from 'node:crypto';

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { createDb, type Db } from '../data/db.ts';
import {
  approveApprovals,
  listApprovalLogs,
  listPendingApprovals,
  returnApproval,
} from '../data/approvals.ts';
import {
  buildDailyRecordSummary,
  parseDailyRecordContent,
} from '../data/daily-records-catalog.ts';
import { addProjectMember } from '../data/project-members.ts';
import { createProject } from '../data/projects.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { findActiveTenantMemberForUser } from '../data/tenant-access.ts';
import { addTenantMember, findRoleIdByCode } from '../data/tenant-members.ts';
import { createUser } from '../data/users.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
import type { ProjectStatus } from '../data/types.ts';
import {
  ACCESS_TEST_PASSWORD,
  loginToken,
  seedAccessFixture,
  type AccessFixture,
} from './access-test-seed.ts';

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

const PROGRESS_CONTENT = {
  constructionPart: '演示施工部位-甲（测试）',
  workName: '演示工作名称-甲（测试）',
  progressDescription: '形象进度 30%（测试）',
  labor: [{ type: '木工（测试）', count: 8 }],
  machines: [{ type: '塔吊（测试）', count: 1 }],
};

const ENVIRONMENT_CONTENT = { weatherOk: true };

const QUALITY_CONTENT = {
  inspectionPart: '演示巡查部位-甲（测试）',
  workName: '演示施工工作-甲（测试）',
  inspectionContent: '主要巡查内容：模板支撑（测试）',
  issues: '存在问题：一处隐患已整改（测试）',
  rectification: '整改要求：复查（测试）',
};

const WEEKLY_TEXT = {
  progressCompleted: '截止本周末完成形象进度（测试）',
  progressNextWeek: '下周计划完成形象进度（测试）',
  supervisionFocus: '工程监理的工作重点（测试）',
};

interface DailyBody {
  id: string;
  status: string;
  content: Record<string, unknown>;
  recordDate: string;
  submittedAt: string | null;
  returnReason: string | null;
}

interface WeeklyBody {
  id: string;
  status: string;
  submittedAt: string | null;
  returnReason: string | null;
}

interface PendingListBody {
  items: Array<{ id: string; targetType: string; typeLabel: string; submittedAt: string | null }>;
  total: number;
  page: number;
  pageSize: number;
}

interface LogsBody {
  items: Array<{
    id: string;
    targetType: string;
    typeLabel: string;
    decision: string;
    reason: string | null;
    decidedByUserId: string;
    decidedByName: string;
    decidedAt: string;
    batchId: string | null;
    targetSummary: string | null;
    targetDeleted: boolean;
  }>;
  total: number;
}

interface ApprovalFixture extends AccessFixture {
  readonly adminAMemberId: string;
  readonly adminBMemberId: string;
  readonly chiefMemberId: string;
  readonly plainMemberId: string;
  readonly bChiefPhone: string;
}

interface ApprovalContext {
  readonly db: Db;
  readonly handle: AppHandle;
  readonly fixture: ApprovalFixture;
  readonly tokens: {
    readonly adminA: string;
    readonly adminB: string;
    readonly chief: string;
    readonly prof: string;
    readonly safety: string;
    readonly inspector: string;
    readonly readonlyInspector: string;
    readonly special: string;
    readonly multi: string;
    readonly extOwner: string;
    readonly extAuthority: string;
    readonly extContractor: string;
    readonly bChief: string;
  };
}

interface SetupOptions {
  readonly wrapAppDb?: (db: Db) => Db;
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function pendingPath(projectId: string): string {
  return `/projects/${projectId}/approvals/pending`;
}

function approvePath(projectId: string): string {
  return `/projects/${projectId}/approvals/approve`;
}

function returnPath(projectId: string): string {
  return `/projects/${projectId}/approvals/return`;
}

function logsPath(projectId: string): string {
  return `/projects/${projectId}/approvals/logs`;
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
    const loaded = await db.query<{ status: ProjectStatus }>(
      'SELECT status FROM projects WHERE tenant_id = $1 AND id = $2',
      [tenantId, projectId],
    );
    const status = loaded.rows[0]?.status;
    if (status === undefined) throw new Error('项目不存在');
    if (status === target) return;
    if (status === step.from) {
      await transitionProjectStatus(db, tScope(tenantId), {
        projectId,
        toStatus: step.to,
        actorMemberId,
        actorPermissions: ALL_TENANT_PERMISSIONS,
        expectedFromStatus: step.from,
      });
    }
  }
  const final = await db.query<{ status: ProjectStatus }>(
    'SELECT status FROM projects WHERE tenant_id = $1 AND id = $2',
    [tenantId, projectId],
  );
  if (final.rows[0]?.status !== target) {
    throw new Error(`无法推进到目标状态 ${target}`);
  }
}

async function setupApprovalFixture(db: Db): Promise<ApprovalFixture> {
  const seeded = await seedAccessFixture(db);
  const tenantAId = seeded.tenantA.tenantId;
  const tenantBId = seeded.tenantB.tenantId;

  const adminAMember = await findActiveTenantMemberForUser(
    db,
    seeded.tenantA.ownerUserId,
    tenantAId,
  );
  const adminBMember = await findActiveTenantMemberForUser(
    db,
    seeded.tenantB.adminUserId,
    tenantBId,
  );
  const chiefMember = await findActiveTenantMemberForUser(db, seeded.users.chief.id, tenantAId);
  const plainMember = await findActiveTenantMemberForUser(db, seeded.users.plainUser.id, tenantAId);
  if (adminAMember === null || adminBMember === null || chiefMember === null || plainMember === null) {
    throw new Error('测试夹具缺少公司成员');
  }

  await advanceTo(db, tenantAId, seeded.tenantA.projectAId, adminAMember.id, 'in_progress');
  await advanceTo(db, tenantAId, seeded.tenantA.projectBId, adminAMember.id, 'in_progress');
  await advanceTo(db, tenantBId, seeded.tenantB.projectId, adminBMember.id, 'in_progress');

  // 同公司项目 B 的总监：专监账号在 B 项目内的角色为总监，用于跨项目隔离。
  await addProjectMember(db, pScope(tenantAId, seeded.tenantA.projectBId), {
    tenantMemberId: plainMember.id,
    position: 'chief_supervisor',
  });

  // 跨项目和跨公司待审批样本由普通成员填报，避免总监提交直接生效。
  const reporter = await findActiveTenantMemberForUser(db, seeded.users.inspectorStaff.id, tenantAId);
  if (!reporter) throw new Error('测试夹具缺少填报人');
  await addProjectMember(db, pScope(tenantAId, seeded.tenantA.projectBId), {
    tenantMemberId: reporter.id, position: 'inspector',
  });
  await addProjectMember(db, pScope(tenantBId, seeded.tenantB.projectId), {
    tenantMemberId: adminBMember.id, position: 'inspector',
  });

  // 乙公司总监：用于跨公司双向隔离与审批拒绝。
  const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
  const bChiefUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-乙公司总监（演示）',
    passwordHash,
  });
  const userRoleId = await findRoleIdByCode(db, 'company_user');
  const bChiefMember = await addTenantMember(db, tScope(tenantBId), {
    userId: bChiefUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  await addProjectMember(db, pScope(tenantBId, seeded.tenantB.projectId), {
    tenantMemberId: bChiefMember.id,
    position: 'chief_supervisor',
  });

  return {
    ...seeded,
    adminAMemberId: adminAMember.id,
    adminBMemberId: adminBMember.id,
    chiefMemberId: chiefMember.id,
    plainMemberId: plainMember.id,
    bChiefPhone: bChiefUser.phone,
  };
}

async function withApprovalApp(
  database: DatabaseSuite,
  suffix: string,
  fn: (context: ApprovalContext) => Promise<void>,
  options: SetupOptions = {},
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);

  const db = createDb(url);
  const appDb = options.wrapAppDb === undefined ? db : options.wrapAppDb(db);
  const handle = buildApp({ env: BASE_ENV, db: appDb, sink: { write: () => {} } });
  await handle.app.ready();
  try {
    const fixture = await setupApprovalFixture(db);
    await fn({
      db,
      handle,
      fixture,
      tokens: {
        adminA: await loginToken(handle.app, fixture.tenantA.ownerPhone),
        adminB: await loginToken(handle.app, fixture.users.otherTenantAdmin.phone),
        chief: await loginToken(handle.app, fixture.users.chief.phone),
        prof: await loginToken(handle.app, fixture.users.plainUser.phone),
        safety: await loginToken(handle.app, fixture.users.safetySupervisor.phone),
        inspector: await loginToken(handle.app, fixture.users.inspectorStaff.phone),
        readonlyInspector: await loginToken(handle.app, fixture.users.readonlyInspector.phone),
        special: await loginToken(handle.app, fixture.users.specialUser.phone),
        multi: await loginToken(handle.app, fixture.users.multi.phone),
        extOwner: await loginToken(handle.app, fixture.users.extOwner.phone),
        extAuthority: await loginToken(handle.app, fixture.users.extAuthority.phone),
        extContractor: await loginToken(handle.app, fixture.users.extContractor.phone),
        bChief: await loginToken(handle.app, fixture.bChiefPhone),
      },
    });
  } finally {
    await handle.app.close();
    await handle.database.close();
    await db.close();
    await dropSchema(database.config.migrationUrl, schema);
  }
}

async function createDaily(
  handle: AppHandle,
  token: string,
  projectId: string,
  input: {
    readonly action: 'draft' | 'submit';
    readonly groupCode?: string;
    readonly subType?: string;
    readonly content?: Record<string, unknown>;
  },
): Promise<DailyBody> {
  const groupCode = input.groupCode ?? 'construction';
  const subType = input.subType ?? 'progress';
  const content = input.content
    ?? (groupCode === 'construction' && subType === 'progress'
      ? PROGRESS_CONTENT
      : groupCode === 'construction'
        ? ENVIRONMENT_CONTENT
        : QUALITY_CONTENT);
  const response = await handle.app.inject({
    method: 'POST',
    url: `/projects/${projectId}/records`,
    headers: auth(token),
    payload: {
      groupCode,
      subType,
      recordDate: '2026-03-01',
      content,
      action: input.action,
    },
  });
  expect(response.statusCode).toBe(201);
  return response.json<DailyBody>();
}

async function createWeekly(
  handle: AppHandle,
  token: string,
  projectId: string,
  periodStart: string,
): Promise<WeeklyBody> {
  const periodEnd = new Date(Date.parse(`${periodStart}T00:00:00Z`) + 6 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const response = await handle.app.inject({
    method: 'POST',
    url: `/projects/${projectId}/weekly-reports`,
    headers: auth(token),
    payload: { action: 'submit', periodStart, periodEnd, ...WEEKLY_TEXT },
  });
  expect(response.statusCode).toBe(201);
  return response.json<WeeklyBody>();
}

async function pendingViaApi(
  handle: AppHandle,
  token: string,
  projectId: string,
  query: string,
): Promise<PendingListBody> {
  const response = await handle.app.inject({
    method: 'GET',
    url: `${pendingPath(projectId)}?${query}`,
    headers: auth(token),
  });
  expect(response.statusCode).toBe(200);
  return response.json<PendingListBody>();
}

async function logsViaApi(
  handle: AppHandle,
  token: string,
  projectId: string,
  query = 'page=1&pageSize=20',
): Promise<LogsBody> {
  const response = await handle.app.inject({
    method: 'GET',
    url: `${logsPath(projectId)}?${query}`,
    headers: auth(token),
  });
  expect(response.statusCode).toBe(200);
  return response.json<LogsBody>();
}

async function approveViaApi(
  handle: AppHandle,
  token: string,
  projectId: string,
  targetType: 'daily_record' | 'weekly_report',
  ids: readonly string[],
): Promise<{ statusCode: number; body: { approvedCount?: number; archiveCount?: number; batchId?: string; code?: string } }> {
  const response = await handle.app.inject({
    method: 'POST',
    url: approvePath(projectId),
    headers: auth(token),
    payload: { targetType, ids, expectedStatus: 'submitted' },
  });
  return { statusCode: response.statusCode, body: response.json() };
}

async function returnViaApi(
  handle: AppHandle,
  token: string,
  projectId: string,
  targetType: 'daily_record' | 'weekly_report',
  id: string,
  reason: string,
): Promise<{ statusCode: number; body: { id?: string; reason?: string; code?: string } }> {
  const response = await handle.app.inject({
    method: 'POST',
    url: returnPath(projectId),
    headers: auth(token),
    payload: { targetType, id, reason, expectedStatus: 'submitted' },
  });
  return { statusCode: response.statusCode, body: response.json() };
}

function returnBatch(ctx: ApprovalContext, ids: string[], reason = '测试-补充资料', token = ctx.tokens.chief) {
  return ctx.handle.app.inject({
    method: 'POST',
    url: returnPath(ctx.fixture.tenantA.projectAId),
    headers: auth(token),
    payload: { targetType: 'daily_record', ids, reason, expectedStatus: 'submitted' },
  });
}

async function readDailyRow(
  db: Db,
  tenantId: string,
  projectId: string,
  id: string,
): Promise<{
  status: string;
  decided_at: Date | null;
  decided_by_user_id: string | null;
  return_reason: string | null;
  submitted_at: Date | null;
}> {
  const result = await db.query<{
    status: string;
    decided_at: Date | null;
    decided_by_user_id: string | null;
    return_reason: string | null;
    submitted_at: Date | null;
  }>(
    `SELECT status, decided_at, decided_by_user_id, return_reason, submitted_at
     FROM daily_records WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
    [tenantId, projectId, id],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('读取每日记录失败');
  return row;
}

async function readWeeklyRow(
  db: Db,
  tenantId: string,
  projectId: string,
  id: string,
): Promise<{
  status: string;
  decided_at: Date | null;
  decided_by_user_id: string | null;
  return_reason: string | null;
  submitted_at: Date | null;
}> {
  const result = await db.query<{
    status: string;
    decided_at: Date | null;
    decided_by_user_id: string | null;
    return_reason: string | null;
    submitted_at: Date | null;
  }>(
    `SELECT status, decided_at, decided_by_user_id, return_reason, submitted_at
     FROM weekly_reports WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
    [tenantId, projectId, id],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('读取周报失败');
  return row;
}

async function logsOf(
  db: Db,
  tenantId: string,
  projectId: string,
): Promise<Array<{
  target_type: string;
  target_id: string;
  decision: string;
  reason: string | null;
  decided_by_user_id: string;
  batch_id: string | null;
}>> {
  const result = await db.query<{
    target_type: string;
    target_id: string;
    decision: string;
    reason: string | null;
    decided_by_user_id: string;
    batch_id: string | null;
  }>(
    `SELECT target_type, target_id, decision, reason, decided_by_user_id, batch_id
     FROM approval_logs WHERE tenant_id = $1 AND project_id = $2
     ORDER BY decided_at, id`,
    [tenantId, projectId],
  );
  return [...result.rows];
}

async function insertSubmittedDaily(
  db: Db,
  tenantId: string,
  projectId: string,
  userId: string,
): Promise<string> {
  const parsed = parseDailyRecordContent('construction', 'environment', ENVIRONMENT_CONTENT);
  if (!parsed.ok) throw new Error('测试内容不合法');
  const result = await db.query<{ id: string }>(
    `INSERT INTO daily_records
       (tenant_id, project_id, group_code, sub_type, record_date, content, summary,
        status, created_by_user_id, submitted_at)
     VALUES ($1, $2, 'construction', 'environment', '2026-01-05', $3::jsonb, $4,
             'submitted', $5, NOW())
     RETURNING id`,
    [
      tenantId,
      projectId,
      JSON.stringify(parsed.content),
      buildDailyRecordSummary('construction', 'environment', parsed.content),
      userId,
    ],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('插入待审批记录失败');
  return id;
}

function failOnLogInsert(base: Db): Db {
  const wrap = (target: Db): Db => ({
    query: async (sql, params) => {
      if (sql.includes('INSERT INTO approval_logs')) {
        throw new Error('测试注入：写审批日志失败');
      }
      return target.query(sql, params);
    },
    transaction: (fn) => target.transaction((tx) => fn(wrap(tx))),
    close: () => target.close(),
  });
  return wrap(base);
}

describe('F-39 总监审批', () => {
  registerDatabaseSuite('项目总监审批', (database: DatabaseSuite) => {
    it('验收2：总监批量通过 3 条每日记录与 2 份周报，日志同批共享 batch_id；待审批分组筛选正确', async () => {
      await withApprovalApp(database, 'approve', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const progress = await createDaily(ctx.handle, ctx.tokens.inspector, projectId, {
          action: 'submit',
        });
        const quality = await createDaily(ctx.handle, ctx.tokens.inspector, projectId, {
          action: 'submit',
          groupCode: 'inspection',
          subType: 'quality',
        });
        const environment = await createDaily(ctx.handle, ctx.tokens.inspector, projectId, {
          action: 'submit',
          subType: 'environment',
        });

        const pending = await pendingViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectId,
          'targetType=daily_record&page=1&pageSize=10',
        );
        expect(pending.total).toBe(3);
        expect(pending.items.map((item) => item.typeLabel).sort()).toEqual([
          '巡视检查 / 质量巡视',
          '施工情况 / 工程施工进展情况',
          '施工情况 / 施工环境情况',
        ].sort());

        const construction = await pendingViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectId,
          'targetType=daily_record&groupCode=construction&page=1&pageSize=10',
        );
        expect(construction.total).toBe(2);
        expect(construction.items.every((item) => item.typeLabel.startsWith('施工情况'))).toBe(true);

        const paged = await pendingViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectId,
          'targetType=daily_record&page=2&pageSize=2',
        );
        expect(paged.total).toBe(3);
        expect(paged.items).toHaveLength(1);
        expect(paged.page).toBe(2);

        const ids = [progress.id, quality.id, environment.id];
        const approved = await approveViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectId,
          'daily_record',
          ids,
        );
        expect(approved.statusCode).toBe(200);
        expect(approved.body.approvedCount).toBe(3);
        // 同日三条质量记录只生成一份日志，每个审批条目均指向这份归档。
        expect(approved.body.archiveCount).toBe(1);
        const archived = await ctx.db.query<{ folder_code: string; links: number; publication: string }>(
          `SELECT df.folder_code, df.publication, count(*)::int AS links
           FROM approval_logs al
           JOIN document_files df ON df.tenant_id = al.tenant_id AND df.project_id = al.project_id
             AND df.id = ANY(al.archive_ids)
           WHERE al.tenant_id = $1 AND al.project_id = $2 AND al.batch_id = $3
           GROUP BY df.id, df.folder_code, df.publication`,
          [ctx.fixture.tenantA.tenantId, projectId, approved.body.batchId],
        );
        expect(archived.rows).toEqual([{ folder_code: 'f88', links: 3, publication: 'internal' }]);
        expect(approved.body.batchId).toMatch(/^[0-9a-f-]{36}$/u);

        for (const id of ids) {
          const row = await readDailyRow(ctx.db, ctx.fixture.tenantA.tenantId, projectId, id);
          expect(row.status).toBe('approved');
          expect(row.decided_by_user_id).toBe(ctx.fixture.users.chief.id);
          expect(row.decided_at).not.toBeNull();
          expect(row.return_reason).toBeNull();
        }
        const dailyLogs = await logsOf(ctx.db, ctx.fixture.tenantA.tenantId, projectId);
        const batchLogs = dailyLogs.filter((log) => log.batch_id === approved.body.batchId);
        expect(batchLogs).toHaveLength(3);
        expect(batchLogs.map((log) => log.target_id).sort()).toEqual([...ids].sort());
        expect(batchLogs.every((log) => log.target_type === 'daily_record')).toBe(true);

        const weeklyA = await createWeekly(ctx.handle, ctx.tokens.inspector, projectId, '2026-03-02');
        const weeklyB = await createWeekly(ctx.handle, ctx.tokens.inspector, projectId, '2026-03-09');
        const submittedAtA = weeklyA.submittedAt;
        const weeklyApproved = await approveViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectId,
          'weekly_report',
          [weeklyA.id, weeklyB.id],
        );
        expect(weeklyApproved.statusCode).toBe(200);
        expect(weeklyApproved.body.approvedCount).toBe(2);
        expect(weeklyApproved.body.archiveCount).toBe(2);
        expect(weeklyApproved.body.batchId).not.toBe(approved.body.batchId);

        for (const id of [weeklyA.id, weeklyB.id]) {
          const row = await readWeeklyRow(ctx.db, ctx.fixture.tenantA.tenantId, projectId, id);
          expect(row.status).toBe('approved');
          expect(row.decided_by_user_id).toBe(ctx.fixture.users.chief.id);
        }
        const weeklyAfter = await readWeeklyRow(
          ctx.db,
          ctx.fixture.tenantA.tenantId,
          projectId,
          weeklyA.id,
        );
        expect(weeklyAfter.submitted_at?.toISOString()).toBe(new Date(submittedAtA ?? 0).toISOString());
        const weeklyLogs = (await logsOf(ctx.db, ctx.fixture.tenantA.tenantId, projectId))
          .filter((log) => log.batch_id === weeklyApproved.body.batchId);
        expect(weeklyLogs).toHaveLength(2);
        const fieldLogs = await logsViaApi(ctx.handle, ctx.tokens.chief, projectId, 'view=myField');
        expect(fieldLogs.total).toBe(3);
        expect(fieldLogs.items.map((item) => ('sourceRecordId' in item ? item.sourceRecordId : null)).sort())
          .toEqual([...ids].sort());
        expect(weeklyLogs.every((log) => log.target_type === 'weekly_report')).toBe(true);
      });
    });

    it('验收3：批量混入 draft 或别的项目 id 整批回滚；写日志失败时状态也不变', async () => {
      await withApprovalApp(database, 'rollback', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const tenantAId = ctx.fixture.tenantA.tenantId;
        const submittedA = await createDaily(ctx.handle, ctx.tokens.inspector, projectA, {
          action: 'submit',
        });
        const submittedB = await createDaily(ctx.handle, ctx.tokens.inspector, projectA, {
          action: 'submit',
        });
        const draft = await createDaily(ctx.handle, ctx.tokens.inspector, projectA, {
          action: 'draft',
          subType: 'environment',
        });

        const mixed = await approveViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'daily_record',
          [submittedA.id, submittedB.id, draft.id],
        );
        expect(mixed.statusCode).toBe(409);
        expect(mixed.body.code).toBe('APPROVAL_STATE_CONFLICT');
        for (const id of [submittedA.id, submittedB.id]) {
          expect((await readDailyRow(ctx.db, tenantAId, projectA, id)).status).toBe('submitted');
        }
        expect((await readDailyRow(ctx.db, tenantAId, projectA, draft.id)).status).toBe('draft');
        expect(await logsOf(ctx.db, tenantAId, projectA)).toEqual([]);

        const projectB = ctx.fixture.tenantA.projectBId;
        const otherProject = await createDaily(ctx.handle, ctx.tokens.inspector, projectB, {
          action: 'submit',
          subType: 'environment',
        });
        const crossProject = await approveViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'daily_record',
          [submittedA.id, otherProject.id],
        );
        expect(crossProject.statusCode).toBe(404);
        expect(crossProject.body.code).toBe('APPROVAL_TARGET_NOT_FOUND');
        expect((await readDailyRow(ctx.db, tenantAId, projectA, submittedA.id)).status).toBe('submitted');
        expect((await readDailyRow(ctx.db, tenantAId, projectB, otherProject.id)).status).toBe('submitted');
        expect(await logsOf(ctx.db, tenantAId, projectA)).toEqual([]);
      });

      await withApprovalApp(
        database,
        'rollback_log',
        async (ctx) => {
          const projectA = ctx.fixture.tenantA.projectAId;
          const first = await createDaily(ctx.handle, ctx.tokens.inspector, projectA, {
            action: 'submit',
          });
          const second = await createDaily(ctx.handle, ctx.tokens.inspector, projectA, {
            action: 'submit',
          });
          const response = await approveViaApi(
            ctx.handle,
            ctx.tokens.chief,
            projectA,
            'daily_record',
            [first.id, second.id],
          );
          expect(response.statusCode).toBe(500);
          expect((await returnBatch(ctx, [first.id, second.id])).statusCode).toBe(500);
          for (const id of [first.id, second.id]) {
            const row = await readDailyRow(
              ctx.db,
              ctx.fixture.tenantA.tenantId,
              projectA,
              id,
            );
            expect(row.status).toBe('submitted');
            expect(row.decided_at).toBeNull();
          }
          expect(await logsOf(ctx.db, ctx.fixture.tenantA.tenantId, projectA)).toEqual([]);
        },
        { wrapAppDb: failOnLogInsert },
      );
    });

    it('批量退回仅允许总监处理本项目待审批项，失败整批不变，成功逐条留存原因和快照', async () => {
      await withApprovalApp(database, 'batch_return', async (ctx) => {
        const { tenantId, projectAId, projectBId } = ctx.fixture.tenantA;
        const submit = (projectId: string) => createDaily(ctx.handle, ctx.tokens.inspector, projectId, { action: 'submit' });
        const first = await submit(projectAId);
        const second = await submit(projectAId);
        const other = await submit(projectBId);
        const draft = await createDaily(ctx.handle, ctx.tokens.inspector, projectAId, { action: 'draft' });
        const ids = [first.id, second.id];
        for (const invalid of [[], [first.id, first.id], Array.from({ length: 51 }, () => randomUUID())]) {
          expect((await returnBatch(ctx, invalid)).statusCode).toBe(400);
        }
        for (const reason of ['   ', '测'.repeat(501)]) {
          expect((await returnBatch(ctx, ids, reason)).statusCode).toBe(400);
        }
        for (const token of [ctx.tokens.adminA, ctx.tokens.inspector]) {
          expect((await returnBatch(ctx, ids, '测试-无权限', token)).statusCode).toBe(403);
        }
        expect((await returnBatch(ctx, [...ids, other.id])).statusCode).toBe(404);
        expect((await returnBatch(ctx, [...ids, draft.id])).statusCode).toBe(409);
        expect((await readDailyRow(ctx.db, tenantId, projectBId, other.id)).status).toBe('submitted');
        expect((await readDailyRow(ctx.db, tenantId, projectAId, draft.id)).status).toBe('draft');
        for (const id of ids) {
          expect(await readDailyRow(ctx.db, tenantId, projectAId, id)).toMatchObject({
            status: 'submitted', return_reason: null, decided_at: null,
          });
        }
        expect(await logsOf(ctx.db, tenantId, projectAId)).toEqual([]);

        const result = await returnBatch(ctx, ids, '  测试-补充资料  ');
        expect(result.statusCode).toBe(200);
        expect(result.json()).toEqual({ returnedCount: 2, reason: '测试-补充资料', decision: 'returned' });
        expect((await returnBatch(ctx, ids)).statusCode).toBe(409);
        const logs = await logsOf(ctx.db, tenantId, projectAId);
        expect(logs).toHaveLength(2);
        for (const id of ids) {
          expect(await readDailyRow(ctx.db, tenantId, projectAId, id)).toMatchObject({
            status: 'returned', return_reason: '测试-补充资料', decided_by_user_id: ctx.fixture.users.chief.id,
          });
          expect(logs.find(row => row.target_id === id)).toMatchObject({
            decision: 'returned', reason: '测试-补充资料', batch_id: null, decided_by_user_id: ctx.fixture.users.chief.id,
          });
        }
        const snapshots = await ctx.db.query<{ id: string }>(
          `SELECT content_snapshot->>'id' AS id FROM approval_logs
           WHERE tenant_id = $1 AND project_id = $2 AND target_id::text = content_snapshot->>'id'`,
          [tenantId, projectAId],
        );
        expect(snapshots.rows.map(row => row.id).sort()).toEqual([...ids].sort());
      });
    });

    it('验收4：退回原因校验、退回后可编辑重新提交、submitted_at 更新并可再次审批（记录与周报）', async () => {
      await withApprovalApp(database, 'return', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const tenantAId = ctx.fixture.tenantA.tenantId;
        const record = await createDaily(ctx.handle, ctx.tokens.inspector, projectA, {
          action: 'submit',
        });

        for (const reason of ['', '   ', '长'.repeat(501)]) {
          const invalid = await returnViaApi(
            ctx.handle,
            ctx.tokens.chief,
            projectA,
            'daily_record',
            record.id,
            reason,
          );
          expect(invalid.statusCode).toBe(400);
          expect(invalid.body.code).toBe('INVALID_REQUEST');
        }
        expect((await readDailyRow(ctx.db, tenantAId, projectA, record.id)).status).toBe('submitted');

        const returned = await returnViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'daily_record',
          record.id,
          '  退回原因：补充现场影像（测试）  ',
        );
        expect(returned.statusCode).toBe(200);
        expect(returned.body.reason).toBe('退回原因：补充现场影像（测试）');
        const afterReturn = await readDailyRow(ctx.db, tenantAId, projectA, record.id);
        expect(afterReturn.status).toBe('returned');
        expect(afterReturn.return_reason).toBe('退回原因：补充现场影像（测试）');
        expect(afterReturn.decided_by_user_id).toBe(ctx.fixture.users.chief.id);
        let dailyLogs = await logsOf(ctx.db, tenantAId, projectA);
        expect(dailyLogs).toHaveLength(1);
        expect(dailyLogs[0]?.decision).toBe('returned');
        expect(dailyLogs[0]?.batch_id).toBeNull();
        expect(dailyLogs[0]?.reason).toBe('退回原因：补充现场影像（测试）');

        await ctx.db.query(
          `UPDATE daily_records SET submitted_at = '2026-01-01T00:00:00Z'
           WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
          [tenantAId, projectA, record.id],
        );
        const resubmitted = await ctx.handle.app.inject({
          method: 'PATCH',
          url: `/projects/${projectA}/records/${record.id}`,
          headers: auth(ctx.tokens.inspector),
          payload: {
            recordDate: record.recordDate,
            content: record.content,
            action: 'submit',
          },
        });
        expect(resubmitted.statusCode).toBe(200);
        const resubmittedBody = resubmitted.json<DailyBody>();
        expect(resubmittedBody.status).toBe('submitted');
        expect(resubmittedBody.returnReason).toBeNull();
        expect(Date.parse(resubmittedBody.submittedAt ?? '')).toBeGreaterThan(
          Date.parse('2026-01-01T00:00:00Z'),
        );

        const pendingAfterResubmit = await pendingViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'targetType=daily_record&page=1&pageSize=10',
        );
        expect(pendingAfterResubmit.items.map((item) => item.id)).toContain(record.id);

        const approvedAgain = await approveViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'daily_record',
          [record.id],
        );
        expect(approvedAgain.statusCode).toBe(200);
        expect((await readDailyRow(ctx.db, tenantAId, projectA, record.id)).status).toBe('approved');
        dailyLogs = await logsOf(ctx.db, tenantAId, projectA);
        expect(dailyLogs).toHaveLength(2);
        expect(dailyLogs[1]?.decision).toBe('approved');
        expect(dailyLogs[1]?.reason).toBeNull();

        const weekly = await createWeekly(ctx.handle, ctx.tokens.inspector, projectA, '2026-04-06');
        const weeklyReturn = await returnViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'weekly_report',
          weekly.id,
          '周报数据需复核（测试）',
        );
        expect(weeklyReturn.statusCode).toBe(200);
        await ctx.db.query(
          `UPDATE weekly_reports SET submitted_at = '2026-01-01T00:00:00Z'
           WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
          [tenantAId, projectA, weekly.id],
        );
        const weeklyResubmit = await ctx.handle.app.inject({
          method: 'PATCH',
          url: `/projects/${projectA}/weekly-reports/${weekly.id}`,
          headers: auth(ctx.tokens.inspector),
          payload: { action: 'submit' },
        });
        expect(weeklyResubmit.statusCode).toBe(200);
        const weeklyBody = weeklyResubmit.json<WeeklyBody>();
        expect(weeklyBody.status).toBe('submitted');
        expect(weeklyBody.returnReason).toBeNull();
        expect(Date.parse(weeklyBody.submittedAt ?? '')).toBeGreaterThan(
          Date.parse('2026-01-01T00:00:00Z'),
        );
        const weeklyApproveAgain = await approveViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'weekly_report',
          [weekly.id],
        );
        expect(weeklyApproveAgain.statusCode).toBe(200);
        expect((await readWeeklyRow(ctx.db, tenantAId, projectA, weekly.id)).status).toBe('approved');
      });
    });

    it('验收5：draft/approved/returned 审批一律 409，重复审批不重复写日志；expectedStatus 只能为 submitted', async () => {
      await withApprovalApp(database, 'conflict', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const tenantAId = ctx.fixture.tenantA.tenantId;
        const draft = await createDaily(ctx.handle, ctx.tokens.inspector, projectA, {
          action: 'draft',
          subType: 'environment',
        });
        const draftApprove = await approveViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'daily_record',
          [draft.id],
        );
        expect(draftApprove.statusCode).toBe(409);
        expect(draftApprove.body.code).toBe('APPROVAL_STATE_CONFLICT');
        const draftReturn = await returnViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'daily_record',
          draft.id,
          '不应生效（测试）',
        );
        expect(draftReturn.statusCode).toBe(409);
        expect(draftReturn.body.code).toBe('APPROVAL_STATE_CONFLICT');

        const approved = await createDaily(ctx.handle, ctx.tokens.inspector, projectA, {
          action: 'submit',
        });
        expect(
          (await approveViaApi(ctx.handle, ctx.tokens.chief, projectA, 'daily_record', [approved.id]))
            .statusCode,
        ).toBe(200);
        const repeatApprove = await approveViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'daily_record',
          [approved.id],
        );
        expect(repeatApprove.statusCode).toBe(409);
        expect(repeatApprove.body.code).toBe('APPROVAL_STATE_CONFLICT');
        expect(
          (await returnViaApi(
            ctx.handle,
            ctx.tokens.chief,
            projectA,
            'daily_record',
            approved.id,
            '已通过不应退回（测试）',
          )).statusCode,
        ).toBe(409);

        const returned = await createDaily(ctx.handle, ctx.tokens.inspector, projectA, {
          action: 'submit',
        });
        expect(
          (await returnViaApi(
            ctx.handle,
            ctx.tokens.chief,
            projectA,
            'daily_record',
            returned.id,
            '退回一次（测试）',
          )).statusCode,
        ).toBe(200);
        expect(
          (await approveViaApi(ctx.handle, ctx.tokens.chief, projectA, 'daily_record', [returned.id]))
            .statusCode,
        ).toBe(409);
        expect(
          (await returnViaApi(
            ctx.handle,
            ctx.tokens.chief,
            projectA,
            'daily_record',
            returned.id,
            '重复退回（测试）',
          )).statusCode,
        ).toBe(409);

        const invalidExpected = await ctx.handle.app.inject({
          method: 'POST',
          url: approvePath(projectA),
          headers: auth(ctx.tokens.chief),
          payload: {
            targetType: 'daily_record',
            ids: [approved.id],
            expectedStatus: 'approved',
          },
        });
        expect(invalidExpected.statusCode).toBe(400);
        expect(invalidExpected.json<{ code: string }>().code).toBe('INVALID_REQUEST');

        const logs = await logsOf(ctx.db, tenantAId, projectA);
        expect(logs).toHaveLength(2);
        expect(logs.filter((log) => log.target_id === approved.id)).toHaveLength(1);
        expect(logs.filter((log) => log.target_id === returned.id)).toHaveLength(1);
        expect((await readDailyRow(ctx.db, tenantAId, projectA, approved.id)).status).toBe('approved');
        expect((await readDailyRow(ctx.db, tenantAId, projectA, returned.id)).status).toBe('returned');
      });
    });

    it('验收5补充：批量上限 50、ids 非空且不重复、周报不接受分组筛选，非法入参 400 且不改库', async () => {
      await withApprovalApp(database, 'validation', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const record = await createDaily(ctx.handle, ctx.tokens.inspector, projectA, {
          action: 'submit',
        });

        const tooMany = await approveViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'daily_record',
          Array.from({ length: 51 }, () => randomUUID()),
        );
        expect(tooMany.statusCode).toBe(400);
        expect(tooMany.body.code).toBe('INVALID_REQUEST');

        const emptyIds = await ctx.handle.app.inject({
          method: 'POST',
          url: approvePath(projectA),
          headers: auth(ctx.tokens.chief),
          payload: { targetType: 'daily_record', ids: [], expectedStatus: 'submitted' },
        });
        expect(emptyIds.statusCode).toBe(400);
        expect(emptyIds.json<{ code: string }>().code).toBe('INVALID_REQUEST');

        const duplicated = await approveViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'daily_record',
          [record.id, record.id],
        );
        expect(duplicated.statusCode).toBe(400);
        expect(duplicated.body.code).toBe('INVALID_REQUEST');

        const weeklyWithGroup = await ctx.handle.app.inject({
          method: 'GET',
          url: `${pendingPath(projectA)}?targetType=weekly_report&groupCode=construction`,
          headers: auth(ctx.tokens.chief),
        });
        expect(weeklyWithGroup.statusCode).toBe(400);
        expect(weeklyWithGroup.json<{ code: string }>().code).toBe('INVALID_REQUEST');

        expect(
          (await readDailyRow(ctx.db, ctx.fixture.tenantA.tenantId, projectA, record.id)).status,
        ).toBe('submitted');
        expect(await logsOf(ctx.db, ctx.fixture.tenantA.tenantId, projectA)).toEqual([]);
      });
    });

    it('验收6：双向权限：总监能看能审；专监/安监/监理员/外部三类/非项目成员 403；公司管理员只读；未登录 401', async () => {
      await withApprovalApp(database, 'permission', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const record = await createDaily(ctx.handle, ctx.tokens.inspector, projectA, {
          action: 'submit',
        });
        await createWeekly(ctx.handle, ctx.tokens.inspector, projectA, '2026-05-04');

        const chiefPending = await pendingViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'targetType=daily_record&page=1&pageSize=10',
        );
        expect(chiefPending.items.map((item) => item.id)).toContain(record.id);
        await logsViaApi(ctx.handle, ctx.tokens.chief, projectA);

        const denied = [
          ['专监', ctx.tokens.prof],
          ['安监', ctx.tokens.safety],
          ['监理员', ctx.tokens.inspector],
          ['只读监理员', ctx.tokens.readonlyInspector],
          ['外部建设单位', ctx.tokens.extOwner],
          ['外部主管部门', ctx.tokens.extAuthority],
          ['外部施工单位', ctx.tokens.extContractor],
          ['非本项目成员（特殊用户）', ctx.tokens.special],
          ['非本项目成员（多公司员工）', ctx.tokens.multi],
        ] as const;
        for (const [name, token] of denied) {
          const pending = await ctx.handle.app.inject({
            method: 'GET',
            url: `${pendingPath(projectA)}?targetType=daily_record&page=1&pageSize=10`,
            headers: auth(token),
          });
          expect(pending.statusCode, `${name} 待审批列表`).toBe(403);
          expect(pending.json<{ code: string }>().code, `${name} 待审批列表错误码`).toBe('FORBIDDEN');
          const logs = await ctx.handle.app.inject({
            method: 'GET',
            url: logsPath(projectA),
            headers: auth(token),
          });
          expect(logs.statusCode, `${name} 审批记录`).toBe(403);
          const approve = await approveViaApi(
            ctx.handle,
            token,
            projectA,
            'daily_record',
            [record.id],
          );
          expect(approve.statusCode, `${name} 通过`).toBe(403);
          expect(approve.body.code, `${name} 通过错误码`).toBe('FORBIDDEN');
          const returned = await returnViaApi(
            ctx.handle,
            token,
            projectA,
            'daily_record',
            record.id,
            '无权退回（测试）',
          );
          expect(returned.statusCode, `${name} 退回`).toBe(403);
        }
        expect((await readDailyRow(ctx.db, ctx.fixture.tenantA.tenantId, projectA, record.id)).status).toBe(
          'submitted',
        );

        const adminPending = await pendingViaApi(
          ctx.handle,
          ctx.tokens.adminA,
          projectA,
          'targetType=weekly_report&page=1&pageSize=10',
        );
        expect(adminPending.total).toBe(1);
        await logsViaApi(ctx.handle, ctx.tokens.adminA, projectA);
        expect(
          (await approveViaApi(ctx.handle, ctx.tokens.adminA, projectA, 'weekly_report', [
            adminPending.items[0]?.id ?? '',
          ])).statusCode,
        ).toBe(403);
        expect(
          (await returnViaApi(
            ctx.handle,
            ctx.tokens.adminA,
            projectA,
            'weekly_report',
            adminPending.items[0]?.id ?? '',
            '公司管理员不能退回（测试）',
          )).statusCode,
        ).toBe(403);

        const anonymousPending = await ctx.handle.app.inject({
          method: 'GET',
          url: `${pendingPath(projectA)}?targetType=daily_record&page=1&pageSize=10`,
        });
        expect(anonymousPending.statusCode).toBe(401);
        expect(anonymousPending.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
        const anonymousApprove = await ctx.handle.app.inject({
          method: 'POST',
          url: approvePath(projectA),
          payload: { targetType: 'daily_record', ids: [record.id], expectedStatus: 'submitted' },
        });
        expect(anonymousApprove.statusCode).toBe(401);
        expect(anonymousApprove.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
      });
    });

    it('验收7：同公司跨项目、跨公司双向隔离；看不到别处待审批，审批别处 id 404，跨公司项目 403', async () => {
      await withApprovalApp(database, 'isolation', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const projectB = ctx.fixture.tenantA.projectBId;
        const projectTenantB = ctx.fixture.tenantB.projectId;
        const tenantAId = ctx.fixture.tenantA.tenantId;
        const tenantBId = ctx.fixture.tenantB.tenantId;

        const recordA = await createDaily(ctx.handle, ctx.tokens.inspector, projectA, {
          action: 'submit',
        });
        const recordB = await createDaily(ctx.handle, ctx.tokens.inspector, projectB, {
          action: 'submit',
          subType: 'environment',
        });
        const recordTenantB = await createDaily(ctx.handle, ctx.tokens.adminB, projectTenantB, {
          action: 'submit',
          subType: 'environment',
        });

        const pendingA = await pendingViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'targetType=daily_record&page=1&pageSize=50',
        );
        expect(pendingA.items.map((item) => item.id)).toEqual([recordA.id]);
        const pendingB = await pendingViaApi(
          ctx.handle,
          ctx.tokens.prof,
          projectB,
          'targetType=daily_record&page=1&pageSize=50',
        );
        expect(pendingB.items.map((item) => item.id)).toEqual([recordB.id]);
        const crossProjectView = await ctx.handle.app.inject({
          method: 'GET',
          url: `${pendingPath(projectB)}?targetType=daily_record&page=1&pageSize=10`,
          headers: auth(ctx.tokens.chief),
        });
        expect(crossProjectView.statusCode).toBe(403);
        expect(crossProjectView.json<{ code: string }>().code).toBe('FORBIDDEN');
        const reverseCrossProjectView = await ctx.handle.app.inject({
          method: 'GET',
          url: `${pendingPath(projectA)}?targetType=daily_record&page=1&pageSize=10`,
          headers: auth(ctx.tokens.prof),
        });
        expect(reverseCrossProjectView.statusCode).toBe(403);
        expect(reverseCrossProjectView.json<{ code: string }>().code).toBe('FORBIDDEN');
        const pendingTenantB = await pendingViaApi(
          ctx.handle,
          ctx.tokens.bChief,
          projectTenantB,
          'targetType=daily_record&page=1&pageSize=50',
        );
        expect(pendingTenantB.items.map((item) => item.id)).toEqual([recordTenantB.id]);

        const crossProject = await approveViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'daily_record',
          [recordB.id],
        );
        expect(crossProject.statusCode).toBe(404);
        expect(crossProject.body.code).toBe('APPROVAL_TARGET_NOT_FOUND');
        const crossTenantTarget = await approveViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'daily_record',
          [recordTenantB.id],
        );
        expect(crossTenantTarget.statusCode).toBe(404);
        expect(crossTenantTarget.body.code).toBe('APPROVAL_TARGET_NOT_FOUND');
        const reverseCrossProject = await approveViaApi(
          ctx.handle,
          ctx.tokens.prof,
          projectB,
          'daily_record',
          [recordA.id],
        );
        expect(reverseCrossProject.statusCode).toBe(404);
        const reverseCrossTenant = await approveViaApi(
          ctx.handle,
          ctx.tokens.bChief,
          projectTenantB,
          'daily_record',
          [recordA.id],
        );
        expect(reverseCrossTenant.statusCode).toBe(404);
        expect(reverseCrossTenant.body.code).toBe('APPROVAL_TARGET_NOT_FOUND');

        const crossTenantView = await ctx.handle.app.inject({
          method: 'GET',
          url: `${pendingPath(projectTenantB)}?targetType=daily_record&page=1&pageSize=10`,
          headers: auth(ctx.tokens.chief),
        });
        expect(crossTenantView.statusCode).toBe(403);
        expect(crossTenantView.json<{ code: string }>().code).toBe('FORBIDDEN');
        const reverseCrossTenantView = await ctx.handle.app.inject({
          method: 'GET',
          url: `${pendingPath(projectA)}?targetType=daily_record&page=1&pageSize=10`,
          headers: auth(ctx.tokens.bChief),
        });
        expect(reverseCrossTenantView.statusCode).toBe(403);

        for (const [tenantId, projectId, id] of [
          [tenantAId, projectA, recordA.id],
          [tenantAId, projectB, recordB.id],
          [tenantBId, projectTenantB, recordTenantB.id],
        ] as const) {
          expect((await readDailyRow(ctx.db, tenantId, projectId, id)).status).toBe('submitted');
        }
        expect(await logsOf(ctx.db, tenantAId, projectA)).toEqual([]);
        expect(await logsOf(ctx.db, tenantAId, projectB)).toEqual([]);
        expect(await logsOf(ctx.db, tenantBId, projectTenantB)).toEqual([]);
      });
    });

    it('验收7补充：仓储层伪造租户/项目范围一律查不到（去掉 tenant_id 或 project_id 条件会变红）', async () => {
      await withApprovalApp(database, 'scope_guard', async (ctx) => {
        const tenantAId = ctx.fixture.tenantA.tenantId;
        const tenantBId = ctx.fixture.tenantB.tenantId;
        const projectA = ctx.fixture.tenantA.projectAId;
        const projectB = ctx.fixture.tenantA.projectBId;
        const approved = await createDaily(ctx.handle, ctx.tokens.inspector, projectA, {
          action: 'submit',
        });
        await approveApprovals(ctx.db, pScope(tenantAId, projectA), {
          targetType: 'daily_record',
          ids: [approved.id],
          expectedStatus: 'submitted',
          actorUserId: ctx.fixture.users.chief.id,
        });
        const pending = await createDaily(ctx.handle, ctx.tokens.inspector, projectA, {
          action: 'submit',
          subType: 'environment',
        });

        const forgedTenant = pScope(tenantBId, projectA);
        const forgedProject = pScope(tenantAId, projectB);
        for (const scope of [forgedTenant, forgedProject]) {
          expect(
            (await listPendingApprovals(ctx.db, scope, {
              targetType: 'daily_record',
              page: 1,
              pageSize: 10,
            })).total,
          ).toBe(0);
          expect(
            (await listApprovalLogs(ctx.db, scope, { page: 1, pageSize: 10 })).total,
          ).toBe(0);
          await expect(
            approveApprovals(ctx.db, scope, {
              targetType: 'daily_record',
              ids: [pending.id],
              expectedStatus: 'submitted',
              actorUserId: ctx.fixture.users.chief.id,
            }),
          ).rejects.toMatchObject({
            code: expect.stringMatching(/^APPROVAL_(?:TARGET|PROJECT)_NOT_FOUND$/u),
          });
          await expect(
            returnApproval(ctx.db, scope, {
              targetType: 'daily_record',
              id: pending.id,
              reason: '伪造范围退回（测试）',
              expectedStatus: 'submitted',
              actorUserId: ctx.fixture.users.chief.id,
            }),
          ).rejects.toMatchObject({
            code: expect.stringMatching(/^APPROVAL_(?:TARGET|PROJECT)_NOT_FOUND$/u),
          });
        }

        expect(
          (await readDailyRow(ctx.db, tenantAId, projectA, pending.id)).status,
        ).toBe('submitted');
        expect(await logsOf(ctx.db, tenantAId, projectA)).toHaveLength(1);
      });
    });

    it('验收7补充：审批记录接口返回决定、原因、审批人、批次与对象摘要，对象删除后标记且分页正确', async () => {
      await withApprovalApp(database, 'logs_api', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const tenantAId = ctx.fixture.tenantA.tenantId;
        const record = await createDaily(ctx.handle, ctx.tokens.inspector, projectA, {
          action: 'submit',
        });
        const weekly = await createWeekly(ctx.handle, ctx.tokens.inspector, projectA, '2026-03-02');

        const approved = await approveViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'daily_record',
          [record.id],
        );
        expect(approved.statusCode).toBe(200);
        const returned = await returnViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'weekly_report',
          weekly.id,
          '周报需补充影像资料（测试）',
        );
        expect(returned.statusCode).toBe(200);

        const logs = await logsViaApi(ctx.handle, ctx.tokens.chief, projectA);
        expect(logs.total).toBe(2);
        expect(logs.items).toHaveLength(2);
        const returnLog = logs.items.find((item) => item.targetType === 'weekly_report');
        expect(returnLog).toMatchObject({
          typeLabel: '监理周报',
          decision: 'returned',
          reason: '周报需补充影像资料（测试）',
          decidedByUserId: ctx.fixture.users.chief.id,
          decidedByName: '测试-总监（演示）',
          batchId: null,
          targetSummary: '2026-03-02 至 2026-03-08',
          targetDeleted: false,
        });
        const approveLog = logs.items.find((item) => item.targetType === 'daily_record');
        expect(approveLog).toMatchObject({
          typeLabel: '施工情况 / 工程施工进展情况',
          decision: 'approved',
          reason: null,
          decidedByUserId: ctx.fixture.users.chief.id,
          batchId: approved.body.batchId,
          targetDeleted: false,
        });
        expect(approveLog?.targetSummary).toContain('（测试）');
        await ctx.db.query(
          `UPDATE weekly_reports SET period_start = '2026-03-09', period_end = '2026-03-15'
           WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
          [tenantAId, projectA, weekly.id],
        );
        const afterEdit = await logsViaApi(ctx.handle, ctx.tokens.chief, projectA);
        expect(afterEdit.items.find((item) => item.targetType === 'weekly_report')).toMatchObject({
          targetSummary: '2026-03-02 至 2026-03-08',
          hasSummarySnapshot: true,
          snapshot: {
            periodStart: '2026-03-02',
            periodEnd: '2026-03-08',
            weeklyReport: WEEKLY_TEXT,
          },
          documents: [],
        });

        const secondPage = await logsViaApi(ctx.handle, ctx.tokens.chief, projectA, 'page=2&pageSize=1');
        expect(secondPage.total).toBe(2);
        expect(secondPage.items).toHaveLength(1);

        await ctx.db.query(
          'DELETE FROM daily_records WHERE tenant_id = $1 AND project_id = $2 AND id = $3',
          [tenantAId, projectA, record.id],
        );
        const afterDelete = await logsViaApi(ctx.handle, ctx.tokens.chief, projectA);
        expect(afterDelete.total).toBe(2);
        const deletedLog = afterDelete.items.find((item) => item.targetType === 'daily_record');
        expect(deletedLog?.targetDeleted).toBe(true);
        expect(deletedLog?.targetSummary).toBeNull();
        expect(deletedLog?.decision).toBe('approved');
      });
    });

    it('验收8：审批通过后填写人与总监都不能改/删；总监本人提交直接生效，不能重复审批', async () => {
      await withApprovalApp(database, 'locked', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const tenantAId = ctx.fixture.tenantA.tenantId;
        const record = await createDaily(ctx.handle, ctx.tokens.inspector, projectA, {
          action: 'submit',
        });
        const weekly = await createWeekly(ctx.handle, ctx.tokens.inspector, projectA, '2026-06-01');
        expect(
          (await approveViaApi(ctx.handle, ctx.tokens.chief, projectA, 'daily_record', [record.id]))
            .statusCode,
        ).toBe(200);
        expect(
          (await approveViaApi(ctx.handle, ctx.tokens.chief, projectA, 'weekly_report', [weekly.id]))
            .statusCode,
        ).toBe(200);

        for (const token of [ctx.tokens.inspector, ctx.tokens.chief]) {
          const patch = await ctx.handle.app.inject({
            method: 'PATCH',
            url: `/projects/${projectA}/records/${record.id}`,
            headers: auth(token),
            payload: {
              recordDate: record.recordDate,
              content: record.content,
              action: 'submit',
            },
          });
          expect(patch.statusCode).toBe(409);
          expect(patch.json<{ code: string }>().code).toBe('RECORD_LOCKED');
          const remove = await ctx.handle.app.inject({
            method: 'POST',
            url: `/projects/${projectA}/records/batch-delete`,
            headers: auth(token),
            payload: { ids: [record.id] },
          });
          expect(remove.statusCode).toBe(409);
          expect(remove.json<{ code: string }>().code).toBe('RECORD_LOCKED');

          const weeklyPatch = await ctx.handle.app.inject({
            method: 'PATCH',
            url: `/projects/${projectA}/weekly-reports/${weekly.id}`,
            headers: auth(token),
            payload: { action: 'submit' },
          });
          expect(weeklyPatch.statusCode).toBe(409);
          expect(weeklyPatch.json<{ code: string }>().code).toBe('REPORT_LOCKED');
          const weeklyRemove = await ctx.handle.app.inject({
            method: 'POST',
            url: `/projects/${projectA}/weekly-reports/batch-delete`,
            headers: auth(token),
            payload: { ids: [weekly.id] },
          });
          expect(weeklyRemove.statusCode).toBe(409);
          expect(weeklyRemove.json<{ code: string }>().code).toBe('WEEKLY_REPORT_NOT_DELETABLE');
        }

        const own = await createDaily(ctx.handle, ctx.tokens.chief, projectA, {
          action: 'submit',
          subType: 'environment',
        });
        expect(own.status).toBe('approved');
        const pending = await pendingViaApi(ctx.handle, ctx.tokens.chief, projectA, 'targetType=daily_record&page=1&pageSize=20');
        expect(pending.items.map(row => row.id)).not.toContain(own.id);
        const ownApproved = await approveViaApi(
          ctx.handle,
          ctx.tokens.chief,
          projectA,
          'daily_record',
          [own.id],
        );
        expect(ownApproved.statusCode).toBe(409);
        const ownRow = await readDailyRow(ctx.db, tenantAId, projectA, own.id);
        expect(ownRow.status).toBe('approved');
        expect(ownRow.decided_by_user_id).toBe(ctx.fixture.users.chief.id);
      });
    });

    it('验收9：非 in_progress/closing 项目审批 409 PROJECT_NOT_WRITABLE，查看 200；closing 可审批', async () => {
      await withApprovalApp(database, 'project_status', async (ctx) => {
        const tenantAId = ctx.fixture.tenantA.tenantId;
        const suffix = `${Date.now()}`;
        const createWithChief = async (label: string) => {
          const project = await createProject(ctx.db, tScope(tenantAId), {
            code: `测试-F39-${label}-${suffix}`,
            name: `演示项目-${label}（测试）`,
            startDate: '2026-01-01',
          });
          await addProjectMember(ctx.db, pScope(tenantAId, project.id), {
            tenantMemberId: ctx.fixture.chiefMemberId,
            position: 'chief_supervisor',
          });
          return project.id;
        };
        const closing = await createWithChief('结束申请');
        await advanceTo(ctx.db, tenantAId, closing, ctx.fixture.adminAMemberId, 'closing');
        const closed = await createWithChief('已结束');
        await advanceTo(ctx.db, tenantAId, closed, ctx.fixture.adminAMemberId, 'closed');

        const ids = {
          closing: await insertSubmittedDaily(
            ctx.db,
            tenantAId,
            closing,
            ctx.fixture.users.chief.id,
          ),
          closed: await insertSubmittedDaily(ctx.db, tenantAId, closed, ctx.fixture.users.chief.id),
        };

        for (const projectId of [closing, closed]) {
          const pending = await pendingViaApi(
            ctx.handle,
            ctx.tokens.chief,
            projectId,
            'targetType=daily_record&page=1&pageSize=10',
          );
          expect(pending.total).toBe(1);
        }

        const response = await approveViaApi(
          ctx.handle,
          ctx.tokens.chief,
          closed,
          'daily_record',
          [ids.closed],
        );
        expect(response.statusCode).toBe(409);
        expect(response.body.code).toBe('PROJECT_NOT_WRITABLE');
        expect((await readDailyRow(ctx.db, tenantAId, closed, ids.closed)).status).toBe('submitted');

        const closingApproved = await approveViaApi(
          ctx.handle,
          ctx.tokens.chief,
          closing,
          'daily_record',
          [ids.closing],
        );
        expect(closingApproved.statusCode).toBe(200);
        expect((await readDailyRow(ctx.db, tenantAId, closing, ids.closing)).status).toBe('approved');
      });
    });
  });
});