/**
 * F-38 监理周报接口集成用例。
 */

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import { findProjectById } from '../data/projects.ts';
import { tScope, pScope } from '../data/test-scope.ts';
import { createWeeklyReport, listWeeklyReports, type WeeklyReportStatus } from '../data/weekly-reports.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
import { type AccessFixture, loginToken, seedAccessFixture } from './access-test-seed.ts';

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
  LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES: 50,
  LOGIN_RATE_LIMIT_PHONE_WINDOW_SECONDS: 900,
  LOGIN_RATE_LIMIT_PHONE_LOCK_SECONDS: 900,
  LOGIN_RATE_LIMIT_IP_MAX_FAILURES: 100,
  LOGIN_RATE_LIMIT_IP_WINDOW_SECONDS: 900,
  LOGIN_RATE_LIMIT_IP_LOCK_SECONDS: 900,
  TRUST_PROXY: '127.0.0.1',
  FILE_STORAGE_DIR: DEFAULT_FILE_STORAGE_DIR,
  FILE_MAX_BYTES: DEFAULT_FILE_MAX_BYTES,
  FILE_BATCH_MAX_BYTES: DEFAULT_FILE_BATCH_MAX_BYTES,
};

const ALL_TENANT_PERMISSIONS: readonly string[] = [...TENANT_PERMISSION_CODES];

interface Harness {
  readonly app: AppHandle['app'];
  readonly db: Db;
  readonly fixture: AccessFixture;
  readonly logs: readonly string[];
  readonly ownerMemberId: string;
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

async function findMemberId(db: Db, tenantId: string, userId: string): Promise<string> {
  const result = await db.query<{ id: string }>(
    `SELECT id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
    [tenantId, userId],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('测试成员不存在');
  return id;
}

async function advanceTo(
  db: Db,
  tenantId: string,
  projectId: string,
  actorMemberId: string,
  target: 'in_progress' | 'closing' | 'closed',
): Promise<void> {
  const chain = [
    { from: 'in_progress', to: 'closing' },
    { from: 'closing', to: 'closed' },
  ] as const;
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
    throw new Error(`无法推进到 ${target}，当前 ${final?.status ?? 'missing'}`);
  }
}

interface SeedReportInput {
  readonly tenantId: string;
  readonly projectId: string;
  readonly userId: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly status?: WeeklyReportStatus;
  readonly required?: Partial<Record<'progressCompleted' | 'progressNextWeek' | 'supervisionFocus', string>>;
  readonly returnReason?: string | null;
}

const BASE_REQUIRED = {
  progressCompleted: '演示-本周完成主体结构二层（测试）',
  progressNextWeek: '演示-下周完成主体结构三层（测试）',
  supervisionFocus: '演示-重点检查模板支撑体系（测试）',
};

async function seedReport(db: Db, input: SeedReportInput): Promise<string> {
  const created = await createWeeklyReport(db, pScope(input.tenantId, input.projectId), {
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    progressCompleted: input.required?.progressCompleted ?? BASE_REQUIRED.progressCompleted,
    progressNextWeek: input.required?.progressNextWeek ?? BASE_REQUIRED.progressNextWeek,
    progressComparison: null,
    constructionSafetyReview: null,
    progressQualityControl: null,
    safetySupervision: null,
    issueProgress: null,
    issueQuality: null,
    issueSafety: null,
    issuePayment: null,
    issueContract: null,
    supervisionFocus: input.required?.supervisionFocus ?? BASE_REQUIRED.supervisionFocus,
    internalManagement: null,
    status: 'draft',
    createdByUserId: input.userId,
  });
  if (input.status !== undefined && input.status !== 'draft') {
    await db.query(`UPDATE weekly_reports SET status = $3, return_reason = $4 WHERE id = $1 AND tenant_id = $2`, [
      created.id,
      input.tenantId,
      input.status,
      input.returnReason ?? null,
    ]);
  }
  return created.id;
}

async function countReports(db: Db, tenantId: string, projectId: string): Promise<number> {
  const result = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM weekly_reports WHERE tenant_id = $1 AND project_id = $2`,
    [tenantId, projectId],
  );
  return result.rows[0]?.count ?? 0;
}

interface ReportStateRow {
  readonly id: string;
  readonly status: string;
  readonly submitted_at: Date | null;
  readonly return_reason: string | null;
  readonly issue_quality: string | null;
}

async function readReportStates(
  db: Db,
  tenantId: string,
  ids: readonly string[],
): Promise<Map<string, ReportStateRow>> {
  const result = await db.query<ReportStateRow>(
    `SELECT id, status, submitted_at, return_reason, issue_quality
     FROM weekly_reports
     WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
    [tenantId, ids],
  );
  return new Map(result.rows.map((row) => [row.id, row]));
}

/** 跳过项目状态校验直接落一行，用于构造「项目不可写但已有历史数据」的场景。 */
async function insertReportBypassingProjectState(
  db: Db,
  input: Pick<SeedReportInput, 'tenantId' | 'projectId' | 'userId' | 'periodStart' | 'periodEnd'>,
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO weekly_reports
       (tenant_id, project_id, period_start, period_end, status, created_by_user_id)
     VALUES ($1, $2, $3, $4, 'draft', $5)
     RETURNING id`,
    [input.tenantId, input.projectId, input.periodStart, input.periodEnd, input.userId],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('构造周报失败：没有返回 id');
  return id;
}

function json<T>(response: { json: () => unknown }): T {
  return response.json() as T;
}

describe('F-38 监理周报接口', () => {
  registerDatabaseSuite('监理周报接口', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(
      tag: string,
      run: (harness: Harness) => Promise<void>,
    ): Promise<void> {
      const schema = `${config.schema}_${tag}`;
      const url = withSchema(config.migrationUrl, schema);
      expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
      const db = createDb(url);
      const logs: string[] = [];
      const handle = buildApp({
        env: BASE_ENV,
        db,
        sink: {
          write: (chunk) => {
            logs.push(chunk);
          },
        },
      });
      await handle.app.ready();
      try {
        const fixture = await seedAccessFixture(db);
        const ownerMemberId = await findMemberId(db, fixture.tenantA.tenantId, fixture.tenantA.ownerUserId);
        await advanceTo(
          db,
          fixture.tenantA.tenantId,
          fixture.tenantA.projectAId,
          ownerMemberId,
          'in_progress',
        );
        await run({ app: handle.app, db, fixture, logs, ownerMemberId });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    }

    it(
      '验收 2/3：暂存得 draft、保存得 submitted；日期跨度/必填/超长/多余字段 400 且不落库',
      async () => {
        await withHarness('create_case', async ({ app, db, fixture }) => {
          const plainToken = await loginToken(app, fixture.users.plainUser.phone);
          const headers = auth(plainToken);
          const pid = fixture.tenantA.projectAId;

          const draft = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/weekly-reports`,
            headers,
            payload: {
              action: 'draft',
              periodStart: '2026-03-02',
              periodEnd: '2026-03-08',
              progressComparison: '  演示-实际与计划基本一致（测试）  ',
            },
          });
          expect(draft.statusCode).toBe(201);
          const draftBody = json<Record<string, unknown>>(draft);
          expect(draftBody.status).toBe('draft');
          expect(draftBody.createdByUserId).toBe(fixture.users.plainUser.id);
          expect(draftBody.progressComparison).toBe('演示-实际与计划基本一致（测试）');
          expect(draftBody.submittedAt).toBeNull();
          expect(draftBody.isOwn).toBe(true);
          expect(draftBody.periodStart).toBe('2026-03-02');
          expect(draftBody.periodEnd).toBe('2026-03-08');

          const draftRow = await db.query<{ status: string; tenant_id: string; project_id: string }>(
            `SELECT status, tenant_id, project_id FROM weekly_reports WHERE id = $1`,
            [String(draftBody.id)],
          );
          expect(draftRow.rows[0]).toEqual({
            status: 'draft',
            tenant_id: fixture.tenantA.tenantId,
            project_id: pid,
          });

          const submitted = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/weekly-reports`,
            headers,
            payload: {
              action: 'submit',
              periodStart: '2026-03-09',
              periodEnd: '2026-03-15',
              progressCompleted: BASE_REQUIRED.progressCompleted,
              progressNextWeek: BASE_REQUIRED.progressNextWeek,
              supervisionFocus: BASE_REQUIRED.supervisionFocus,
            },
          });
          expect(submitted.statusCode).toBe(201);
          const submittedBody = json<Record<string, unknown>>(submitted);
          expect(submittedBody.status).toBe('submitted');
          expect(submittedBody.submittedAt).not.toBeNull();
          const submittedRow = await db.query<{ status: string; submitted_at: Date | null }>(
            `SELECT status, submitted_at FROM weekly_reports WHERE id = $1`,
            [String(submittedBody.id)],
          );
          expect(submittedRow.rows[0]?.status).toBe('submitted');
          expect(submittedRow.rows[0]?.submitted_at).not.toBeNull();

          const invalidPayloads: readonly Record<string, unknown>[] = [
            {
              action: 'draft',
              periodStart: '2026-03-20',
              periodEnd: '2026-03-19',
            },
            {
              action: 'draft',
              periodStart: '2026-04-01',
              periodEnd: '2026-04-08',
            },
            {
              action: 'submit',
              periodStart: '2026-04-10',
              periodEnd: '2026-04-16',
              progressCompleted: '',
              progressNextWeek: '演示-下周计划（测试）',
              supervisionFocus: '演示-工作重点（测试）',
            },
            {
              action: 'draft',
              periodStart: '2026-04-20',
              periodEnd: '2026-04-26',
              issueProgress: '测'.repeat(2001),
            },
            {
              action: 'draft',
              periodStart: '2026-05-01',
              periodEnd: '2026-05-07',
              unknownField: '演示-多余字段（测试）',
            },
          ];

          for (const payload of invalidPayloads) {
            const response = await app.inject({
              method: 'POST',
              url: `/projects/${pid}/weekly-reports`,
              headers,
              payload,
            });
            expect(response.statusCode).toBe(400);
            expect(json<{ code: string }>(response).code).toBe('INVALID_REQUEST');
          }
          expect(await countReports(db, fixture.tenantA.tenantId, pid)).toBe(2);
        });
      },
    );

    it(
      '验收 4：同项目同 period_start 409 WEEKLY_REPORT_PERIOD_EXISTS，日志不含约束值；不同项目可同周期',
      async () => {
        await withHarness('duplicate_case', async ({ app, db, fixture, logs, ownerMemberId }) => {
          const plainToken = await loginToken(app, fixture.users.plainUser.phone);
          const specialToken = await loginToken(app, fixture.users.specialUser.phone);
          const headers = auth(plainToken);
          const pidA = fixture.tenantA.projectAId;
          const pidB = fixture.tenantA.projectBId;

          const first = await app.inject({
            method: 'POST',
            url: `/projects/${pidA}/weekly-reports`,
            headers,
            payload: { action: 'draft', periodStart: '2026-04-06', periodEnd: '2026-04-12' },
          });
          expect(first.statusCode).toBe(201);

          const duplicate = await app.inject({
            method: 'POST',
            url: `/projects/${pidA}/weekly-reports`,
            headers,
            payload: { action: 'draft', periodStart: '2026-04-06', periodEnd: '2026-04-10' },
          });
          expect(duplicate.statusCode).toBe(409);
          expect(json<{ code: string }>(duplicate).code).toBe('WEEKLY_REPORT_PERIOD_EXISTS');
          expect(await countReports(db, fixture.tenantA.tenantId, pidA)).toBe(1);

          const logText = logs.join('');
          expect(logText).not.toContain('weekly_reports_tenant_project_period_key');
          expect(logText).not.toContain('2026-04-06');

          await advanceTo(db, fixture.tenantA.tenantId, pidB, ownerMemberId, 'in_progress');
          const otherProject = await app.inject({
            method: 'POST',
            url: `/projects/${pidB}/weekly-reports`,
            headers: auth(specialToken),
            payload: { action: 'draft', periodStart: '2026-04-06', periodEnd: '2026-04-12' },
          });
          expect(otherProject.statusCode).toBe(201);
          expect(await countReports(db, fixture.tenantA.tenantId, pidB)).toBe(1);
        });
      },
    );

    it(
      '验收 5：本人 draft/returned 可改；本人 submitted 403；总监可改他人 submitted；approved 409；returned 保存清退回原因',
      async () => {
        await withHarness('update_case', async ({ app, db, fixture }) => {
          const plainToken = await loginToken(app, fixture.users.plainUser.phone);
          const chiefToken = await loginToken(app, fixture.users.chief.phone);
          const pid = fixture.tenantA.projectAId;

          const ownDraftId = await seedReport(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pid,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-06-01',
            periodEnd: '2026-06-07',
          });
          const ownDraft = await app.inject({
            method: 'PATCH',
            url: `/projects/${pid}/weekly-reports/${ownDraftId}`,
            headers: auth(plainToken),
            payload: { action: 'draft', issueQuality: '演示-质量问题说明（测试）' },
          });
          expect(ownDraft.statusCode).toBe(200);
          expect(json<{ issueQuality: string }>(ownDraft).issueQuality).toBe('演示-质量问题说明（测试）');

          const ownSubmittedId = await seedReport(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pid,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-06-08',
            periodEnd: '2026-06-14',
            status: 'submitted',
          });
          const ownSubmitted = await app.inject({
            method: 'PATCH',
            url: `/projects/${pid}/weekly-reports/${ownSubmittedId}`,
            headers: auth(plainToken),
            payload: { action: 'submit', progressComparison: '演示-本人改已提交（测试）' },
          });
          expect(ownSubmitted.statusCode).toBe(403);
          expect(json<{ code: string }>(ownSubmitted).code).toBe('FORBIDDEN');

          const chiefEdit = await app.inject({
            method: 'PATCH',
            url: `/projects/${pid}/weekly-reports/${ownSubmittedId}`,
            headers: auth(chiefToken),
            payload: { action: 'submit', progressComparison: '演示-总监修改已提交（测试）' },
          });
          expect(chiefEdit.statusCode).toBe(200);
          expect(json<{ status: string }>(chiefEdit).status).toBe('submitted');

          await db.query(`UPDATE weekly_reports SET status = 'approved', decided_at = NOW() WHERE id = $1`, [
            ownSubmittedId,
          ]);
          const locked = await app.inject({
            method: 'PATCH',
            url: `/projects/${pid}/weekly-reports/${ownSubmittedId}`,
            headers: auth(chiefToken),
            payload: { action: 'submit', progressComparison: '演示-锁定后修改（测试）' },
          });
          expect(locked.statusCode).toBe(409);
          expect(json<{ code: string }>(locked).code).toBe('REPORT_LOCKED');

          const returnedId = await seedReport(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pid,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-06-15',
            periodEnd: '2026-06-21',
            status: 'returned',
            returnReason: '演示-请补充本周安全问题（测试）',
          });
          const resubmitted = await app.inject({
            method: 'PATCH',
            url: `/projects/${pid}/weekly-reports/${returnedId}`,
            headers: auth(plainToken),
            payload: { action: 'submit' },
          });
          expect(resubmitted.statusCode).toBe(200);
          const resubmittedBody = json<{ status: string; returnReason: string | null; submittedAt: string | null }>(
            resubmitted,
          );
          expect(resubmittedBody.status).toBe('submitted');
          expect(resubmittedBody.returnReason).toBeNull();
          expect(resubmittedBody.submittedAt).not.toBeNull();
        });
      },
    );

    it(
      '复审 1：总监对本人/他人已提交周报暂存 409，状态与提交时间不变，批量删除仍拒绝',
      async () => {
        await withHarness('review_submitted_draft_case', async ({ app, db, fixture }) => {
          const chiefToken = await loginToken(app, fixture.users.chief.phone);
          const pid = fixture.tenantA.projectAId;
          const tenantId = fixture.tenantA.tenantId;

          const chiefOwnId = await seedReport(db, {
            tenantId,
            projectId: pid,
            userId: fixture.users.chief.id,
            periodStart: '2026-06-01',
            periodEnd: '2026-06-07',
            status: 'submitted',
          });
          const otherSubmittedId = await seedReport(db, {
            tenantId,
            projectId: pid,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-06-08',
            periodEnd: '2026-06-14',
            status: 'submitted',
          });
          await db.query(`UPDATE weekly_reports SET submitted_at = $3::timestamptz WHERE id = $1 AND tenant_id = $2`, [
            chiefOwnId,
            tenantId,
            '2026-01-10T08:30:00.456Z',
          ]);
          await db.query(`UPDATE weekly_reports SET submitted_at = $3::timestamptz WHERE id = $1 AND tenant_id = $2`, [
            otherSubmittedId,
            tenantId,
            '2026-01-11T09:45:10.789Z',
          ]);
          const ids = [chiefOwnId, otherSubmittedId];
          const before = await readReportStates(db, tenantId, ids);

          // 总监对本人、他人的已提交周报做「暂存」都返回 409，内容和提交时间不变。
          for (const id of ids) {
            const response = await app.inject({
              method: 'PATCH',
              url: `/projects/${pid}/weekly-reports/${id}`,
              headers: auth(chiefToken),
              payload: { action: 'draft', issueQuality: '演示-试图改回暂存（测试）' },
            });
            expect(response.statusCode).toBe(409);
            expect(json<{ code: string }>(response).code).toBe('REPORT_STATUS_CONFLICT');
          }
          const after = await readReportStates(db, tenantId, ids);
          for (const id of ids) {
            expect(after.get(id)?.status).toBe('submitted');
            expect(after.get(id)?.issue_quality).toBeNull();
            expect(after.get(id)?.return_reason).toBeNull();
            expect(after.get(id)?.submitted_at?.getTime()).toBe(before.get(id)?.submitted_at?.getTime());
          }

          const batch = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/weekly-reports/batch-delete`,
            headers: auth(chiefToken),
            payload: { ids },
          });
          expect(batch.statusCode).toBe(409);
          expect(json<{ code: string }>(batch).code).toBe('WEEKLY_REPORT_NOT_DELETABLE');
          const stillThere = await db.query<{ id: string }>(
            `SELECT id FROM weekly_reports WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY id`,
            [tenantId, ids],
          );
          expect(stillThere.rows.map((row) => row.id).sort()).toEqual([...ids].sort());
        });
      },
    );

    it(
      '复审 2：填写人对本人已退回周报暂存 409，状态、退回原因与提交时间不变',
      async () => {
        await withHarness('review_returned_draft_case', async ({ app, db, fixture }) => {
          const plainToken = await loginToken(app, fixture.users.plainUser.phone);
          const pid = fixture.tenantA.projectAId;
          const tenantId = fixture.tenantA.tenantId;

          const returnedId = await seedReport(db, {
            tenantId,
            projectId: pid,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-06-15',
            periodEnd: '2026-06-21',
            status: 'returned',
            returnReason: '演示-请补充安全问题（测试）',
          });
          await db.query(`UPDATE weekly_reports SET submitted_at = $3::timestamptz WHERE id = $1 AND tenant_id = $2`, [
            returnedId,
            tenantId,
            '2026-02-01T00:00:00.000Z',
          ]);
          const before = await readReportStates(db, tenantId, [returnedId]);

          const response = await app.inject({
            method: 'PATCH',
            url: `/projects/${pid}/weekly-reports/${returnedId}`,
            headers: auth(plainToken),
            payload: { action: 'draft', issueQuality: '演示-退回后暂存（测试）' },
          });
          expect(response.statusCode).toBe(409);
          expect(json<{ code: string }>(response).code).toBe('REPORT_STATUS_CONFLICT');

          const after = await readReportStates(db, tenantId, [returnedId]);
          expect(after.get(returnedId)?.status).toBe('returned');
          expect(after.get(returnedId)?.issue_quality).toBeNull();
          expect(after.get(returnedId)?.return_reason).toBe('演示-请补充安全问题（测试）');
          expect(after.get(returnedId)?.submitted_at?.getTime()).toBe(
            before.get(returnedId)?.submitted_at?.getTime(),
          );
        });
      },
    );

    it(
      '复审 3：总监再保存他人已提交周报 200，submitted_at 保持原值',
      async () => {
        await withHarness('review_resave_case', async ({ app, db, fixture }) => {
          const chiefToken = await loginToken(app, fixture.users.chief.phone);
          const pid = fixture.tenantA.projectAId;
          const tenantId = fixture.tenantA.tenantId;
          const originalSubmittedAt = '2026-01-11T09:45:10.789Z';

          const submittedId = await seedReport(db, {
            tenantId,
            projectId: pid,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-06-08',
            periodEnd: '2026-06-14',
            status: 'submitted',
          });
          await db.query(`UPDATE weekly_reports SET submitted_at = $3::timestamptz WHERE id = $1 AND tenant_id = $2`, [
            submittedId,
            tenantId,
            originalSubmittedAt,
          ]);

          const response = await app.inject({
            method: 'PATCH',
            url: `/projects/${pid}/weekly-reports/${submittedId}`,
            headers: auth(chiefToken),
            payload: { action: 'submit', progressComparison: '演示-总监再保存（测试）' },
          });
          expect(response.statusCode).toBe(200);
          const body = json<{ status: string; submittedAt: string | null }>(response);
          expect(body.status).toBe('submitted');
          expect(body.submittedAt).toBe(originalSubmittedAt);

          const after = await readReportStates(db, tenantId, [submittedId]);
          expect(after.get(submittedId)?.submitted_at?.toISOString()).toBe(originalSubmittedAt);
        });
      },
    );

    it(
      '复审 4：已退回周报重新提交刷新 submitted_at 并清空退回原因',
      async () => {
        await withHarness('review_resubmit_case', async ({ app, db, fixture }) => {
          const plainToken = await loginToken(app, fixture.users.plainUser.phone);
          const pid = fixture.tenantA.projectAId;
          const tenantId = fixture.tenantA.tenantId;
          const previousSubmittedAt = '2026-01-01T00:00:00.000Z';

          const returnedId = await seedReport(db, {
            tenantId,
            projectId: pid,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-06-22',
            periodEnd: '2026-06-28',
            status: 'returned',
            returnReason: '演示-请补充进度说明（测试）',
          });
          await db.query(`UPDATE weekly_reports SET submitted_at = $3::timestamptz WHERE id = $1 AND tenant_id = $2`, [
            returnedId,
            tenantId,
            previousSubmittedAt,
          ]);

          const startedAt = Date.now();
          const response = await app.inject({
            method: 'PATCH',
            url: `/projects/${pid}/weekly-reports/${returnedId}`,
            headers: auth(plainToken),
            payload: { action: 'submit' },
          });
          expect(response.statusCode).toBe(200);
          const body = json<{ status: string; returnReason: string | null; submittedAt: string | null }>(response);
          expect(body.status).toBe('submitted');
          expect(body.returnReason).toBeNull();
          if (body.submittedAt === null) throw new Error('重新提交后缺少提交时间');
          const submittedAt = Date.parse(body.submittedAt);
          expect(submittedAt).toBeGreaterThan(Date.parse(previousSubmittedAt));
          expect(submittedAt).toBeGreaterThanOrEqual(startedAt - 5_000);
          expect(submittedAt).toBeLessThanOrEqual(Date.now() + 5_000);

          const after = await readReportStates(db, tenantId, [returnedId]);
          expect(after.get(returnedId)?.status).toBe('submitted');
          expect(after.get(returnedId)?.return_reason).toBeNull();
          expect(after.get(returnedId)?.submitted_at?.toISOString()).toBe(body.submittedAt);
        });
      },
    );

    it(
      '验收 6：只能删 draft；批量里含不允许项整批回滚；他人 draft 仅总监可删',
      async () => {
        await withHarness('delete_case', async ({ app, db, fixture }) => {
          const plainToken = await loginToken(app, fixture.users.plainUser.phone);
          const chiefToken = await loginToken(app, fixture.users.chief.phone);
          const pid = fixture.tenantA.projectAId;

          const firstDraft = await seedReport(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pid,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-07-06',
            periodEnd: '2026-07-12',
          });
          const secondDraft = await seedReport(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pid,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-07-13',
            periodEnd: '2026-07-19',
          });
          const submittedId = await seedReport(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pid,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-07-20',
            periodEnd: '2026-07-26',
            status: 'submitted',
          });

          const deleted = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/weekly-reports/batch-delete`,
            headers: auth(plainToken),
            payload: { ids: [firstDraft, secondDraft] },
          });
          expect(deleted.statusCode).toBe(204);
          expect(await countReports(db, fixture.tenantA.tenantId, pid)).toBe(1);

          const mixed = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/weekly-reports/batch-delete`,
            headers: auth(plainToken),
            payload: { ids: [submittedId] },
          });
          expect(mixed.statusCode).toBe(409);
          expect(json<{ code: string }>(mixed).code).toBe('WEEKLY_REPORT_NOT_DELETABLE');
          expect(await countReports(db, fixture.tenantA.tenantId, pid)).toBe(1);

          const mixedDraft = await seedReport(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pid,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-07-27',
            periodEnd: '2026-08-02',
          });
          const batchWithLocked = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/weekly-reports/batch-delete`,
            headers: auth(plainToken),
            payload: { ids: [mixedDraft, submittedId] },
          });
          expect(batchWithLocked.statusCode).toBe(409);
          expect(await countReports(db, fixture.tenantA.tenantId, pid)).toBe(2);
          const stillThere = await db.query<{ id: string }>(
            `SELECT id FROM weekly_reports WHERE id = ANY($1::uuid[]) ORDER BY id`,
            [[mixedDraft, submittedId]],
          );
          expect(stillThere.rows.map((row) => row.id).sort()).toEqual([mixedDraft, submittedId].sort());

          const chiefDraft = await seedReport(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pid,
            userId: fixture.users.chief.id,
            periodStart: '2026-08-03',
            periodEnd: '2026-08-09',
          });
          const plainDeletesChief = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/weekly-reports/batch-delete`,
            headers: auth(plainToken),
            payload: { ids: [chiefDraft] },
          });
          expect(plainDeletesChief.statusCode).toBe(403);
          const chiefDeletesOwn = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/weekly-reports/batch-delete`,
            headers: auth(chiefToken),
            payload: { ids: [chiefDraft] },
          });
          expect(chiefDeletesOwn.statusCode).toBe(204);

          // 注入删除失败：删除第二行时触发器报错，整批回滚，一行都不能少。
          const rollbackA = await seedReport(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pid,
            userId: fixture.users.chief.id,
            periodStart: '2026-08-10',
            periodEnd: '2026-08-16',
          });
          const rollbackB = await seedReport(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pid,
            userId: fixture.users.chief.id,
            periodStart: '2026-08-17',
            periodEnd: '2026-08-23',
          });
          await db.query(
            `CREATE OR REPLACE FUNCTION f38_block_report_delete() RETURNS trigger
             LANGUAGE plpgsql AS $$
             BEGIN
               IF OLD.id = '${rollbackB}'::uuid THEN
                 RAISE EXCEPTION 'f38 injected delete failure';
               END IF;
               RETURN OLD;
             END;
             $$`,
          );
          await db.query(
            `CREATE TRIGGER f38_block_report_delete
             BEFORE DELETE ON weekly_reports
             FOR EACH ROW EXECUTE FUNCTION f38_block_report_delete()`,
          );
          const injected = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/weekly-reports/batch-delete`,
            headers: auth(chiefToken),
            payload: { ids: [rollbackA, rollbackB] },
          });
          expect(injected.statusCode).toBe(500);
          const rollbackRows = await db.query<{ id: string }>(
            `SELECT id FROM weekly_reports WHERE id = ANY($1::uuid[]) ORDER BY id`,
            [[rollbackA, rollbackB]],
          );
          expect(rollbackRows.rows.map((row) => row.id)).toEqual(
            [rollbackA, rollbackB].sort((left, right) => (left < right ? -1 : 1)),
          );
          await db.query(`DROP TRIGGER f38_block_report_delete ON weekly_reports`);
          await db.query(`DROP FUNCTION f38_block_report_delete()`);
        });
      },
    );

    it(
      '验收 7：非进行中/结束申请中的项目写操作 409 PROJECT_NOT_WRITABLE，查看 200；closing 可写',
      async () => {
        await withHarness('project_status_case', async ({ app, db, fixture, ownerMemberId }) => {
          const specialToken = await loginToken(app, fixture.users.specialUser.phone);
          const plainToken = await loginToken(app, fixture.users.plainUser.phone);
          const pidB = fixture.tenantA.projectBId;

          await advanceTo(db, fixture.tenantA.tenantId, pidB, ownerMemberId, 'closed');
          const viewClosed = await app.inject({
            method: 'GET',
            url: `/projects/${pidB}/weekly-reports`,
            headers: auth(specialToken),
          });
          expect(viewClosed.statusCode).toBe(200);

          const createClosed = await app.inject({
            method: 'POST',
            url: `/projects/${pidB}/weekly-reports`,
            headers: auth(specialToken),
            payload: { action: 'draft', periodStart: '2026-09-07', periodEnd: '2026-09-13' },
          });
          expect(createClosed.statusCode).toBe(409);
          expect(json<{ code: string }>(createClosed).code).toBe('PROJECT_NOT_WRITABLE');
          expect(await countReports(db, fixture.tenantA.tenantId, pidB)).toBe(0);

          // 已有历史数据时，修改和删除同样被项目状态拦截，且库里数据不变。
          const closedReport = await insertReportBypassingProjectState(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pidB,
            userId: fixture.users.specialUser.id,
            periodStart: '2026-09-14',
            periodEnd: '2026-09-20',
          });
          const updateClosed = await app.inject({
            method: 'PATCH',
            url: `/projects/${pidB}/weekly-reports/${closedReport}`,
            headers: auth(specialToken),
            payload: { action: 'draft', issueProgress: '演示-不可写项目修改（测试）' },
          });
          expect(updateClosed.statusCode).toBe(409);
          expect(json<{ code: string }>(updateClosed).code).toBe('PROJECT_NOT_WRITABLE');
          const deleteClosed = await app.inject({
            method: 'POST',
            url: `/projects/${pidB}/weekly-reports/batch-delete`,
            headers: auth(specialToken),
            payload: { ids: [closedReport] },
          });
          expect(deleteClosed.statusCode).toBe(409);
          expect(json<{ code: string }>(deleteClosed).code).toBe('PROJECT_NOT_WRITABLE');
          const closedRow = await db.query<{ id: string; status: string }>(
            `SELECT id, status FROM weekly_reports WHERE id = $1`,
            [closedReport],
          );
          expect(closedRow.rows).toEqual([{ id: closedReport, status: 'draft' }]);
          expect(await countReports(db, fixture.tenantA.tenantId, pidB)).toBe(1);

          const pidA = fixture.tenantA.projectAId;
          await advanceTo(db, fixture.tenantA.tenantId, pidA, ownerMemberId, 'closing');
          const createClosing = await app.inject({
            method: 'POST',
            url: `/projects/${pidA}/weekly-reports`,
            headers: auth(plainToken),
            payload: { action: 'draft', periodStart: '2026-09-07', periodEnd: '2026-09-13' },
          });
          expect(createClosing.statusCode).toBe(201);
        });
      },
    );

    it(
      '验收 8：双向权限（成员可看/建/改本人，外部与无成员 403，公司管理员只读，未登录 401）',
      async () => {
        await withHarness('permission_case', async ({ app, db, fixture }) => {
          const pid = fixture.tenantA.projectAId;
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const plainToken = await loginToken(app, fixture.users.plainUser.phone);
          const readonlyToken = await loginToken(app, fixture.users.readonlyInspector.phone);
          const chiefToken = await loginToken(app, fixture.users.chief.phone);
          const inspectorToken = await loginToken(app, fixture.users.inspectorStaff.phone);
          const safetyToken = await loginToken(app, fixture.users.safetySupervisor.phone);
          const extOwnerToken = await loginToken(app, fixture.users.extOwner.phone);
          const extAuthorityToken = await loginToken(app, fixture.users.extAuthority.phone);
          const extContractorToken = await loginToken(app, fixture.users.extContractor.phone);
          const specialToken = await loginToken(app, fixture.users.specialUser.phone);
          const otherAdminToken = await loginToken(app, fixture.users.otherTenantAdmin.phone);

          for (const token of [plainToken, readonlyToken, chiefToken, ownerToken]) {
            const response = await app.inject({
              method: 'GET',
              url: `/projects/${pid}/weekly-reports`,
              headers: auth(token),
            });
            expect(response.statusCode).toBe(200);
          }

          for (const token of [
            extOwnerToken,
            extAuthorityToken,
            extContractorToken,
            specialToken,
            otherAdminToken,
          ]) {
            const response = await app.inject({
              method: 'GET',
              url: `/projects/${pid}/weekly-reports`,
              headers: auth(token),
            });
            expect(response.statusCode).toBe(403);
            expect(json<{ code: string }>(response).code).toBe('FORBIDDEN');
          }

          const anonymous = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/weekly-reports`,
          });
          expect(anonymous.statusCode).toBe(401);
          expect(json<{ code: string }>(anonymous).code).toBe('UNAUTHENTICATED');

          const ownerCreate = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/weekly-reports`,
            headers: auth(ownerToken),
            payload: { action: 'draft', periodStart: '2026-10-05', periodEnd: '2026-10-11' },
          });
          expect(ownerCreate.statusCode).toBe(403);

          const readonlyCreate = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/weekly-reports`,
            headers: auth(readonlyToken),
            payload: { action: 'draft', periodStart: '2026-10-05', periodEnd: '2026-10-11' },
          });
          expect(readonlyCreate.statusCode).toBe(403);

          let index = 0;
          const periods = [
            { start: '2026-10-05', end: '2026-10-11' },
            { start: '2026-10-12', end: '2026-10-18' },
            { start: '2026-10-19', end: '2026-10-25' },
            { start: '2026-10-26', end: '2026-11-01' },
          ] as const;
          for (const token of [plainToken, chiefToken, inspectorToken, safetyToken]) {
            const period = periods[index];
            index += 1;
            if (period === undefined) throw new Error('测试周期不足');
            const response = await app.inject({
              method: 'POST',
              url: `/projects/${pid}/weekly-reports`,
              headers: auth(token),
              payload: {
                action: 'draft',
                periodStart: period.start,
                periodEnd: period.end,
              },
            });
            expect(response.statusCode).toBe(201);
          }

          const plainOwn = await seedReport(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pid,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-11-02',
            periodEnd: '2026-11-08',
          });
          const readonlyEdit = await app.inject({
            method: 'PATCH',
            url: `/projects/${pid}/weekly-reports/${plainOwn}`,
            headers: auth(readonlyToken),
            payload: { action: 'draft', issueSafety: '演示-只读用户修改（测试）' },
          });
          expect(readonlyEdit.statusCode).toBe(403);
          const ownEdit = await app.inject({
            method: 'PATCH',
            url: `/projects/${pid}/weekly-reports/${plainOwn}`,
            headers: auth(plainToken),
            payload: { action: 'draft', issueSafety: '演示-本人修改（测试）' },
          });
          expect(ownEdit.statusCode).toBe(200);
        });
      },
    );

    it(
      '验收 9：同公司跨项目、跨公司双向隔离；别家 id 一律 404',
      async () => {
        await withHarness('isolation_case', async ({ app, db, fixture, ownerMemberId }) => {
          const plainToken = await loginToken(app, fixture.users.plainUser.phone);
          const specialToken = await loginToken(app, fixture.users.specialUser.phone);
          const otherAdminToken = await loginToken(app, fixture.users.otherTenantAdmin.phone);
          const pidA = fixture.tenantA.projectAId;
          const pidB = fixture.tenantA.projectBId;
          const pidOther = fixture.tenantB.projectId;

          const aReport = await seedReport(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pidA,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-12-07',
            periodEnd: '2026-12-13',
          });
          await advanceTo(db, fixture.tenantA.tenantId, pidB, ownerMemberId, 'in_progress');
          const bReport = await seedReport(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pidB,
            userId: fixture.users.specialUser.id,
            periodStart: '2026-12-07',
            periodEnd: '2026-12-13',
          });

          const listA = await app.inject({
            method: 'GET',
            url: `/projects/${pidA}/weekly-reports`,
            headers: auth(plainToken),
          });
          const listABody = json<{ items: { id: string }[]; total: number }>(listA);
          expect(listABody.total).toBe(1);
          expect(listABody.items.map((item) => item.id)).toEqual([aReport]);

          const listB = await app.inject({
            method: 'GET',
            url: `/projects/${pidB}/weekly-reports`,
            headers: auth(specialToken),
          });
          const listBBody = json<{ items: { id: string }[]; total: number }>(listB);
          expect(listBBody.total).toBe(1);
          expect(listBBody.items.map((item) => item.id)).toEqual([bReport]);

          const crossProjectA = await app.inject({
            method: 'GET',
            url: `/projects/${pidA}/weekly-reports/${bReport}`,
            headers: auth(plainToken),
          });
          expect(crossProjectA.statusCode).toBe(404);
          const crossProjectB = await app.inject({
            method: 'GET',
            url: `/projects/${pidB}/weekly-reports/${aReport}`,
            headers: auth(specialToken),
          });
          expect(crossProjectB.statusCode).toBe(404);

          // 修改与删除同样按项目范围查，跨项目的 id 一律 404。
          const crossProjectPatch = await app.inject({
            method: 'PATCH',
            url: `/projects/${pidB}/weekly-reports/${aReport}`,
            headers: auth(specialToken),
            payload: { action: 'draft', issueProgress: '演示-跨项目修改（测试）' },
          });
          expect(crossProjectPatch.statusCode).toBe(404);
          const crossProjectDelete = await app.inject({
            method: 'POST',
            url: `/projects/${pidB}/weekly-reports/batch-delete`,
            headers: auth(specialToken),
            payload: { ids: [aReport] },
          });
          expect(crossProjectDelete.statusCode).toBe(404);
          expect(await countReports(db, fixture.tenantA.tenantId, pidA)).toBe(1);

          await advanceTo(
            db,
            fixture.tenantB.tenantId,
            pidOther,
            await findMemberId(db, fixture.tenantB.tenantId, fixture.tenantB.adminUserId),
            'in_progress',
          );
          const otherReport = await seedReport(db, {
            tenantId: fixture.tenantB.tenantId,
            projectId: pidOther,
            userId: fixture.tenantB.adminUserId,
            periodStart: '2026-12-07',
            periodEnd: '2026-12-13',
          });

          const otherList = await app.inject({
            method: 'GET',
            url: `/projects/${pidOther}/weekly-reports`,
            headers: auth(otherAdminToken),
          });
          expect(otherList.statusCode).toBe(200);
          expect(json<{ items: { id: string }[] }>(otherList).items.map((item) => item.id)).toEqual([
            otherReport,
          ]);

          const crossCompany = await app.inject({
            method: 'GET',
            url: `/projects/${pidA}/weekly-reports/${otherReport}`,
            headers: auth(plainToken),
          });
          expect(crossCompany.statusCode).toBe(404);
          expect(json<{ code: string }>(crossCompany).code).toBe('NOT_FOUND');

          // 反向：乙公司管理员也进不了甲公司项目，列表与详情都拒绝。
          const reverseList = await app.inject({
            method: 'GET',
            url: `/projects/${pidA}/weekly-reports`,
            headers: auth(otherAdminToken),
          });
          expect(reverseList.statusCode).toBe(403);
          expect(json<{ code: string }>(reverseList).code).toBe('FORBIDDEN');
          const reverseDetail = await app.inject({
            method: 'GET',
            url: `/projects/${pidA}/weekly-reports/${aReport}`,
            headers: auth(otherAdminToken),
          });
          expect(reverseDetail.statusCode).toBe(403);
          expect(json<{ code: string }>(reverseDetail).code).toBe('FORBIDDEN');

          // 仓储层双条件：租户或项目任一不匹配都不得读到数据。
          const wrongTenantScope = pScope(fixture.tenantB.tenantId, pidA);
          const tenantLeak = await listWeeklyReports(db, wrongTenantScope, { page: 1, pageSize: 10 });
          expect(tenantLeak.total).toBe(0);
          const wrongProjectScope = pScope(fixture.tenantA.tenantId, pidB);
          const projectLeak = await listWeeklyReports(db, wrongProjectScope, { page: 1, pageSize: 10 });
          expect(projectLeak.total).toBe(1);
          expect(projectLeak.items.map((item) => item.id)).toEqual([bReport]);
        });
      },
    );

    it(
      '验收 10：周期重叠边界、状态筛选、分页与排序正确',
      async () => {
        await withHarness('list_case', async ({ app, db, fixture }) => {
          const plainToken = await loginToken(app, fixture.users.plainUser.phone);
          const headers = auth(plainToken);
          const pid = fixture.tenantA.projectAId;

          const r1 = await seedReport(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pid,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-05-04',
            periodEnd: '2026-05-10',
          });
          const r2 = await seedReport(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pid,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-05-11',
            periodEnd: '2026-05-17',
            status: 'submitted',
          });
          const r3 = await seedReport(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pid,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-05-20',
            periodEnd: '2026-05-26',
          });

          const adjacent = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/weekly-reports?from=2026-05-10&to=2026-05-11`,
            headers,
          });
          expect(json<{ items: { id: string }[] }>(adjacent).items.map((item) => item.id)).toEqual([r2, r1]);

          const endBoundary = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/weekly-reports?from=2026-05-10&to=2026-05-10`,
            headers,
          });
          expect(json<{ items: { id: string }[] }>(endBoundary).items.map((item) => item.id)).toEqual([r1]);

          const startBoundary = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/weekly-reports?from=2026-05-11&to=2026-05-11`,
            headers,
          });
          expect(json<{ items: { id: string }[] }>(startBoundary).items.map((item) => item.id)).toEqual([r2]);

          const byStatus = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/weekly-reports?status=submitted`,
            headers,
          });
          expect(json<{ items: { id: string }[] }>(byStatus).items.map((item) => item.id)).toEqual([r2]);

          const pageOne = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/weekly-reports?page=1&pageSize=2`,
            headers,
          });
          const pageOneBody = json<{ items: { id: string }[]; total: number }>(pageOne);
          expect(pageOneBody.total).toBe(3);
          expect(pageOneBody.items.map((item) => item.id)).toEqual([r3, r2]);
          const pageTwo = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/weekly-reports?page=2&pageSize=2`,
            headers,
          });
          expect(json<{ items: { id: string }[] }>(pageTwo).items.map((item) => item.id)).toEqual([r1]);

          const invalidPageSize = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/weekly-reports?page=1&pageSize=51`,
            headers,
          });
          expect(invalidPageSize.statusCode).toBe(400);
          const invalidRange = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/weekly-reports?from=2026-05-20&to=2026-05-10`,
            headers,
          });
          expect(invalidRange.statusCode).toBe(400);
        });
      },
    );
  });
});