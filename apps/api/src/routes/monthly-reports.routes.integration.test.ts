/**
 * F-57 监理月报接口集成用例。
 *
 * 覆盖：四态流转与总监审批、期间/必填校验、删除规则、首页计数、
 * 双向权限与跨项目/跨公司隔离、approval_logs 新类型约束。
 */

import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import {
  createMonthlyReport,
  listMonthlyReports,
  type MonthlyReportStatus,
} from '../data/monthly-reports.ts';
import { pScope } from '../data/test-scope.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import { type DatabaseSuite, registerDatabaseSuite, runCli } from '../db/test-support.ts';
import {
  DEFAULT_FILE_BATCH_MAX_BYTES,
  DEFAULT_FILE_MAX_BYTES,
  DEFAULT_FILE_STORAGE_DIR,
  type ApiEnv,
} from '../env.ts';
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


interface Harness {
  readonly app: AppHandle['app'];
  readonly db: Db;
  readonly fixture: AccessFixture;
  readonly logs: readonly string[];
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function json<T>(response: { json: () => unknown }): T {
  return response.json() as T;
}

const BASE_TEXT = {
  finishedProgress: '演示-本月完成主体结构二层（测试）',
  nextMonthPlanProgress: '演示-下月完成主体结构三层（测试）',
  progressComparison: '演示-实际与计划基本一致（测试）',
  safetyManagementReview: '演示-安全生产评述（测试）',
  progressControlWork: '演示-进度控制工作（测试）',
  qualityControlWork: '演示-质量控制工作（测试）',
  safetySupervisionWork: '演示-安全监理工作（测试）',
  progressControlProblem: '演示-进度问题（测试）',
  qualityControlProblem: '演示-质量问题（测试）',
  safetyManagementProblem: '演示-安全问题（测试）',
  measurementPaymentProblem: '演示-计量支付问题（测试）',
  contractManagementProblem: '演示-合同问题（测试）',
  supervisionEmphasis: '演示-重点检查模板支撑体系（测试）',
  internalManagementEmphasis: '演示-内部管理重点（测试）',
} as const;

interface SeedMonthlyInput {
  readonly tenantId: string;
  readonly projectId: string;
  readonly userId: string;
  readonly periodStart: string;
  readonly periodEnd?: string;
  readonly status?: MonthlyReportStatus;
  readonly returnReason?: string | null;
}

async function seedMonthly(db: Db, input: SeedMonthlyInput): Promise<string> {
  const created = await createMonthlyReport(db, pScope(input.tenantId, input.projectId), {
    periodStart: input.periodStart,
    periodEnd: input.periodEnd ?? input.periodStart,
    ...BASE_TEXT,
    status: 'draft',
    createdByUserId: input.userId,
  });
  if (input.status !== undefined && input.status !== 'draft') {
    await db.query(
      `UPDATE monthly_reports SET status = $3, return_reason = $4 WHERE id = $1 AND tenant_id = $2`,
      [created.id, input.tenantId, input.status, input.returnReason ?? null],
    );
  }
  return created.id;
}

async function countReports(db: Db, tenantId: string, projectId: string): Promise<number> {
  const result = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM monthly_reports WHERE tenant_id = $1 AND project_id = $2`,
    [tenantId, projectId],
  );
  return result.rows[0]?.count ?? 0;
}

async function monthlyWorkValue(
  app: AppHandle['app'], pid: string, token: string, key: 'monthly' | 'periodic' = 'monthly',
): Promise<string> {
  const response = await app.inject({ method: 'GET', url: `/projects/${pid}/home`, headers: auth(token) });
  expect(response.statusCode).toBe(200);
  const body = json<{ dailyWork: { items: { key: string; pending: boolean; value: string }[] } }>(response);
  const item = body.dailyWork.items.find((entry) => entry.key === key);
  if (item === undefined) throw new Error('首页缺少月报项');
  expect(item.pending).toBe(false);
  return item.value;
}

describe('F-57 监理月报接口', () => {
  registerDatabaseSuite('监理月报接口', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(run: (harness: Harness) => Promise<void>): Promise<void> {
      const schema = `${config.schema}_monthly`;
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
        await run({ app: handle.app, db, fixture, logs });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    }

    it(
      '验收 2/3：暂存、保存、期间校验、必填、长度、跨度与同周期唯一',
      async () => {
        await withHarness(async ({ app, db, fixture }) => {
          const token = await loginToken(app, fixture.users.plainUser.phone);
          const headers = auth(token);
          const pid = fixture.tenantA.projectAId;

          const draft = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/monthly-reports`,
            headers,
            payload: { action: 'draft', periodStart: '2026-03-01', periodEnd: '2026-03-31' },
          });
          expect(draft.statusCode).toBe(201);
          const draftBody = json<Record<string, unknown>>(draft);
          expect(draftBody.status).toBe('draft');
          expect(draftBody.submittedAt).toBeNull();
          expect(draftBody.isOwn).toBe(true);
          expect(draftBody.periodStart).toBe('2026-03-01');
          expect(draftBody.periodEnd).toBe('2026-03-31');
          expect(draftBody.createdByUserId).toBe(fixture.users.plainUser.id);

          const submitted = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/monthly-reports`,
            headers,
            payload: {
              action: 'submit',
              periodStart: '2026-04-01',
              periodEnd: '2026-04-30',
              ...BASE_TEXT,
            },
          });
          expect(submitted.statusCode).toBe(201);
          const submittedBody = json<Record<string, string | null>>(submitted);
          expect(submittedBody.status).toBe('submitted');
          expect(submittedBody.supervisionEmphasis).toBe(BASE_TEXT.supervisionEmphasis);
          expect(submittedBody.internalManagementEmphasis).toBe(BASE_TEXT.internalManagementEmphasis);
          expect(submittedBody.submittedAt).not.toBeNull();

          // 立达对期间跨度无限制：两个月也允许。
          const longSpan = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/monthly-reports`,
            headers,
            payload: { action: 'draft', periodStart: '2025-11-01', periodEnd: '2026-01-31' },
          });
          expect(longSpan.statusCode).toBe(201);

          const invalidPayloads: readonly Record<string, unknown>[] = [
            { action: 'draft', periodStart: '2026-05-31', periodEnd: '2026-05-01' },
            {
              action: 'submit',
              periodStart: '2026-06-01',
              periodEnd: '2026-06-30',
              internalManagementEmphasis: '演示-缺工作重点（测试）',
            },
            {
              action: 'draft',
              periodStart: '2026-07-01',
              periodEnd: '2026-07-31',
              finishedProgress: '测'.repeat(2001),
            },
            {
              action: 'draft',
              periodStart: '2026-08-01',
              periodEnd: '2026-08-31',
              unknownField: '演示-多余字段（测试）',
            },
          ];
          for (const payload of invalidPayloads) {
            const response = await app.inject({
              method: 'POST',
              url: `/projects/${pid}/monthly-reports`,
              headers,
              payload,
            });
            expect(response.statusCode).toBe(400);
            expect(json<{ code: string }>(response).code).toBe('INVALID_REQUEST');
          }
          expect(await countReports(db, fixture.tenantA.tenantId, pid)).toBe(3);

          const duplicate = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/monthly-reports`,
            headers,
            payload: { action: 'draft', periodStart: '2026-03-01', periodEnd: '2026-03-15' },
          });
          expect(duplicate.statusCode).toBe(409);
          expect(json<{ code: string }>(duplicate).code).toBe('WEEKLY_REPORT_PERIOD_EXISTS');
        });
      },
    );

    it('期报与月报同日独立暂存，期报可提交并由总监审批归档', async () => {
      await withHarness(async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const writer = await loginToken(app, fixture.users.plainUser.phone);
        const headers = auth(writer);
        const chief = auth(await loginToken(app, fixture.users.chief.phone));
        const external = auth(await loginToken(app, fixture.users.extContractor.phone));
        const url = `/projects/${pid}/monthly-reports`;
        const period = { action: 'draft', periodStart: '2026-12-01', periodEnd: '2026-12-15' };
        const monthly = await app.inject({ method: 'POST', url, headers, payload: period });
        expect(monthly.statusCode).toBe(201);
        const periodicFields = {
          periodProgress: '测试-期内进展',
          periodQuality: '测试-工程质量',
          completedPayment: '测试-已付统计',
          paymentControl: '测试-支付控制',
          workStatistics: '测试-监理统计',
        };
        const payload = { ...period, periodicFields };
        const denied = await app.inject({ method: 'POST', url, headers: external, payload });
        expect(denied.statusCode).toBe(403);
        const draft = await app.inject({ method: 'POST', url, headers, payload });
        expect(draft.statusCode).toBe(201);
        const id = json<{ id: string }>(draft).id;
        const list = await app.inject({ method: 'GET', url: url + '?periodic=true', headers });
        expect(json<{ items: { id: string }[] }>(list).items.map(item => item.id)).toEqual([id]);
        const combined = await app.inject({ method: 'GET', url: url + '?periodic=all', headers });
        expect(combined.statusCode).toBe(200);
        expect(combined.json().total).toBe(2);
        expect(combined.json().items.map((row: { id: string; periodic: boolean }) => [row.id, row.periodic]))
          .toEqual([[id, true], [monthly.json().id, false]]);
        const normal = await app.inject({ method: 'GET', url, headers });
        expect(json<{ items: { id: string }[] }>(normal).items.map(item => item.id)).toEqual([json<{ id: string }>(monthly).id]);
        const submit = await app.inject({
          method: 'PATCH', url: `${url}/${id}`, headers,
          payload: { action: 'submit', supervisionEmphasis: '测试-下期工作' },
        });
        expect(submit.statusCode).toBe(200);
        expect(json<{ periodicFields: unknown }>(submit).periodicFields).toEqual(periodicFields);
        expect(await monthlyWorkValue(app, pid, writer)).toBe('0份');
        expect(await monthlyWorkValue(app, pid, writer, 'periodic')).toBe('1份');
        const pendingPath = `/projects/${pid}/approvals/pending?targetType=monthly_report`;
        const monthlyPending = await app.inject({ method: 'GET', url: pendingPath + '&periodic=false', headers: chief });
        const periodicPending = await app.inject({ method: 'GET', url: pendingPath + '&periodic=true', headers: chief });
        expect(monthlyPending.statusCode).toBe(200);
        expect(monthlyPending.json()).toMatchObject({ total: 0, items: [] });
        expect(periodicPending.statusCode).toBe(200);
        expect(periodicPending.json()).toMatchObject({ total: 1, items: [{ id, typeLabel: '监理期报' }] });
        const approval = {
          method: 'POST' as const, url: `/projects/${pid}/approvals/approve`,
          payload: { targetType: 'monthly_report', ids: [id], expectedStatus: 'submitted' },
        };
        expect((await app.inject({ ...approval, headers })).statusCode).toBe(403);
        const approved = await app.inject({ ...approval, headers: chief });
        expect(approved.statusCode).toBe(200);
        const files = await db.query<{ original_name: string; content_text: string }>(
          `SELECT original_name, content_text FROM document_files WHERE project_id = $1 AND folder_code = 'f27'`, [pid],
        );
        expect(files.rows.map(file => file.original_name)).toEqual(['监理期报_2026-12-01 至 2026-12-15.docx']);
        const content = files.rows[0]!.content_text;
        let previous = -1;
        for (const value of [...Object.values(periodicFields), '测试-下期工作']) {
          const index = content.indexOf(value);
          expect(index).toBeGreaterThan(previous);
          previous = index;
        }
      });
    });

    it(
      '验收 2/6：总监通过/退回月报，审批日志 target_type=monthly_report；退回后修改再保存',
      async () => {
        await withHarness(async ({ app, db, fixture }) => {
          const plainToken = await loginToken(app, fixture.users.plainUser.phone);
          const chiefToken = await loginToken(app, fixture.users.chief.phone);
          const profToken = await loginToken(app, fixture.users.plainUser.phone);
          const pid = fixture.tenantA.projectAId;
          const tenantId = fixture.tenantA.tenantId;

          const approveId = await seedMonthly(db, {
            tenantId,
            projectId: pid,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-09-01',
            periodEnd: '2026-09-30',
            status: 'submitted',
          });
          const returnId = await seedMonthly(db, {
            tenantId,
            projectId: pid,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-10-01',
            periodEnd: '2026-10-31',
            status: 'submitted',
          });

          const pending = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/approvals/pending?targetType=monthly_report`,
            headers: auth(chiefToken),
          });
          expect(pending.statusCode).toBe(200);
          const pendingBody = json<{
            total: number;
            items: { id: string; targetType: string; typeLabel: string; monthlyReport: Record<string, unknown> }[];
          }>(pending);
          expect(pendingBody.total).toBe(2);
          expect(pendingBody.items.map((item) => item.id).sort()).toEqual([approveId, returnId].sort());
          expect(pendingBody.items[0]?.targetType).toBe('monthly_report');
          expect(pendingBody.items[0]?.typeLabel).toBe('监理月报');
          expect(pendingBody.items[0]?.monthlyReport.supervisionEmphasis).toBe(BASE_TEXT.supervisionEmphasis);

          // 专监没有审批权限。
          const profApprove = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/approvals/approve`,
            headers: auth(profToken),
            payload: { targetType: 'monthly_report', ids: [approveId], expectedStatus: 'submitted' },
          });
          expect(profApprove.statusCode).toBe(403);
          expect(json<{ code: string }>(profApprove).code).toBe('FORBIDDEN');

          const approved = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/approvals/approve`,
            headers: auth(chiefToken),
            payload: { targetType: 'monthly_report', ids: [approveId], expectedStatus: 'submitted' },
          });
          expect(approved.statusCode).toBe(200);
          expect(json<{ approvedCount: number }>(approved).approvedCount).toBe(1);
          const approvedRow = await db.query<{ status: string; decided_by_user_id: string }>(
            `SELECT status, decided_by_user_id FROM monthly_reports WHERE id = $1`,
            [approveId],
          );
          expect(approvedRow.rows[0]).toEqual({
            status: 'approved',
            decided_by_user_id: fixture.users.chief.id,
          });

          const returned = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/approvals/return`,
            headers: auth(chiefToken),
            payload: {
              targetType: 'monthly_report',
              id: returnId,
              reason: '演示-请补充本月安全问题（测试）',
              expectedStatus: 'submitted',
            },
          });
          expect(returned.statusCode).toBe(200);
          const returnedRow = await db.query<{ status: string; return_reason: string | null }>(
            `SELECT status, return_reason FROM monthly_reports WHERE id = $1`,
            [returnId],
          );
          expect(returnedRow.rows[0]).toEqual({
            status: 'returned',
            return_reason: '演示-请补充本月安全问题（测试）',
          });

          const logs = await db.query<{ target_type: string; decision: string; reason: string | null }>(
            `SELECT target_type, decision, reason FROM approval_logs
             WHERE tenant_id = $1 AND project_id = $2 AND target_id = ANY($3::uuid[])
             ORDER BY decision`,
            [tenantId, pid, [approveId, returnId]],
          );
          expect(logs.rows).toEqual([
            { target_type: 'monthly_report', decision: 'approved', reason: null },
            {
              target_type: 'monthly_report',
              decision: 'returned',
              reason: '演示-请补充本月安全问题（测试）',
            },
          ]);

          // 退回后修改并保存：清退回原因、刷新提交时间。
          const resubmitted = await app.inject({
            method: 'PATCH',
            url: `/projects/${pid}/monthly-reports/${returnId}`,
            headers: auth(plainToken),
            payload: { action: 'submit', safetyManagementProblem: '演示-已补充安全问题（测试）' },
          });
          expect(resubmitted.statusCode).toBe(200);
          const resubmittedBody = json<{ status: string; returnReason: string | null; submittedAt: string | null }>(
            resubmitted,
          );
          expect(resubmittedBody.status).toBe('submitted');
          expect(resubmittedBody.returnReason).toBeNull();
          expect(resubmittedBody.submittedAt).not.toBeNull();

          // 已通过月报锁定，修改与改回暂存都拒绝。
          const locked = await app.inject({
            method: 'PATCH',
            url: `/projects/${pid}/monthly-reports/${approveId}`,
            headers: auth(chiefToken),
            payload: { action: 'submit', progressComparison: '演示-锁定后修改（测试）' },
          });
          expect(locked.statusCode).toBe(409);
          expect(json<{ code: string }>(locked).code).toBe('REPORT_LOCKED');
        });
      },
    );

    it(
      '验收 4：只能删除暂存月报；整批回滚；注入删除失败时全部保留',
      async () => {
        await withHarness(async ({ app, db, fixture }) => {
          const chiefToken = await loginToken(app, fixture.users.chief.phone);
          const pid = fixture.tenantA.projectAId;
          const tenantId = fixture.tenantA.tenantId;

          const draftA = await seedMonthly(db, {
            tenantId,
            projectId: pid,
            userId: fixture.users.chief.id,
            periodStart: '2026-01-01',
            periodEnd: '2026-01-31',
          });
          const draftB = await seedMonthly(db, {
            tenantId,
            projectId: pid,
            userId: fixture.users.chief.id,
            periodStart: '2026-02-01',
            periodEnd: '2026-02-28',
          });
          const submitted = await seedMonthly(db, {
            tenantId,
            projectId: pid,
            userId: fixture.users.chief.id,
            periodStart: '2026-03-01',
            periodEnd: '2026-03-31',
            status: 'submitted',
          });

          const mixed = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/monthly-reports/batch-delete`,
            headers: auth(chiefToken),
            payload: { ids: [draftA, submitted] },
          });
          expect(mixed.statusCode).toBe(409);
          expect(json<{ code: string }>(mixed).code).toBe('WEEKLY_REPORT_NOT_DELETABLE');
          expect(await countReports(db, tenantId, pid)).toBe(3);

          const deleted = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/monthly-reports/batch-delete`,
            headers: auth(chiefToken),
            payload: { ids: [draftA, draftB] },
          });
          expect(deleted.statusCode).toBe(204);
          expect(await countReports(db, tenantId, pid)).toBe(1);

          // 注入删除第二行失败：整批回滚，一行都不能少。
          const rollbackA = await seedMonthly(db, {
            tenantId,
            projectId: pid,
            userId: fixture.users.chief.id,
            periodStart: '2026-04-01',
            periodEnd: '2026-04-30',
          });
          const rollbackB = await seedMonthly(db, {
            tenantId,
            projectId: pid,
            userId: fixture.users.chief.id,
            periodStart: '2026-05-01',
            periodEnd: '2026-05-31',
          });
          await db.query(
            `CREATE OR REPLACE FUNCTION f57_block_monthly_delete() RETURNS trigger
             LANGUAGE plpgsql AS $$
             BEGIN
               IF OLD.id = '${rollbackB}'::uuid THEN
                 RAISE EXCEPTION 'f57 injected delete failure';
               END IF;
               RETURN OLD;
             END;
             $$`,
          );
          await db.query(
            `CREATE TRIGGER f57_block_monthly_delete
             BEFORE DELETE ON monthly_reports
             FOR EACH ROW EXECUTE FUNCTION f57_block_monthly_delete()`,
          );
          const injected = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/monthly-reports/batch-delete`,
            headers: auth(chiefToken),
            payload: { ids: [rollbackA, rollbackB] },
          });
          expect(injected.statusCode).toBe(500);
          const remaining = await db.query<{ id: string }>(
            `SELECT id FROM monthly_reports WHERE id = ANY($1::uuid[]) ORDER BY id`,
            [[rollbackA, rollbackB]],
          );
          expect(remaining.rows.map((row) => row.id).sort()).toEqual([rollbackA, rollbackB].sort());
          await db.query(`DROP TRIGGER f57_block_monthly_delete ON monthly_reports`);
          await db.query(`DROP FUNCTION f57_block_monthly_delete()`);
        });
      },
    );

    it(
      '验收 5：首页「月报」无记录 0 份、暂存不计数、保存两条 2 份，其他项不变',
      async () => {
        await withHarness(async ({ app, db, fixture }) => {
          const token = await loginToken(app, fixture.users.plainUser.phone);
          const pid = fixture.tenantA.projectAId;

          expect(await monthlyWorkValue(app, pid, token)).toBe('0份');

          await seedMonthly(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pid,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-06-01',
            periodEnd: '2026-06-30',
          });
          expect(await monthlyWorkValue(app, pid, token)).toBe('0份');

          const first = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/monthly-reports`,
            headers: auth(token),
            payload: { action: 'submit', periodStart: '2026-07-01', periodEnd: '2026-07-31', ...BASE_TEXT },
          });
          expect(first.statusCode).toBe(201);
          expect(await monthlyWorkValue(app, pid, token)).toBe('1份');

          const second = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/monthly-reports`,
            headers: auth(token),
            payload: { action: 'submit', periodStart: '2026-08-01', periodEnd: '2026-08-31', ...BASE_TEXT },
          });
          expect(second.statusCode).toBe(201);
          expect(await monthlyWorkValue(app, pid, token)).toBe('2份');

          const home = await app.inject({ method: 'GET', url: `/projects/${pid}/home`, headers: auth(token) });
          const body = json<{ dailyWork: { items: { key: string; value: string }[] } }>(home);
          const weekly = body.dailyWork.items.find((entry) => entry.key === 'weekly');
          expect(weekly?.value).toBe('0份');
        });
      },
    );

    it(
      '验收 6/7：双向权限、跨项目/跨公司隔离、仓储双条件、审计日志约束',
      async () => {
        await withHarness(async ({ app, db, fixture }) => {
          const plainToken = await loginToken(app, fixture.users.plainUser.phone);
          const chiefToken = await loginToken(app, fixture.users.chief.phone);
          const extToken = await loginToken(app, fixture.users.extContractor.phone);
          const otherToken = await loginToken(app, fixture.users.otherTenantAdmin.phone);
          const specialToken = await loginToken(app, fixture.users.specialUser.phone);
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const pidA = fixture.tenantA.projectAId;
          const pidB = fixture.tenantA.projectBId;
          const tenantId = fixture.tenantA.tenantId;

          const reportA = await seedMonthly(db, {
            tenantId,
            projectId: pidA,
            userId: fixture.users.plainUser.id,
            periodStart: '2026-11-01',
            periodEnd: '2026-11-30',
          });

          // 有权限：监理员能看、能建、能改本人。
          const list = await app.inject({
            method: 'GET',
            url: `/projects/${pidA}/monthly-reports`,
            headers: auth(plainToken),
          });
          expect(list.statusCode).toBe(200);
          expect(json<{ total: number }>(list).total).toBe(1);
          const ownEdit = await app.inject({
            method: 'PATCH',
            url: `/projects/${pidA}/monthly-reports/${reportA}`,
            headers: auth(plainToken),
            payload: { action: 'draft', qualityControlWork: '演示-本人修改（测试）' },
          });
          expect(ownEdit.statusCode).toBe(200);

          // 没权限：外部成员看不到、改不了；公司管理员只读、不能建；未登录 401。
          for (const token of [extToken, otherToken]) {
            const denied = await app.inject({
              method: 'GET',
              url: `/projects/${pidA}/monthly-reports`,
              headers: auth(token),
            });
            expect(denied.statusCode).toBe(403);
            expect(json<{ code: string }>(denied).code).toBe('FORBIDDEN');
          }
          const ownerCreate = await app.inject({
            method: 'POST',
            url: `/projects/${pidA}/monthly-reports`,
            headers: auth(ownerToken),
            payload: { action: 'draft', periodStart: '2026-12-01', periodEnd: '2026-12-31' },
          });
          expect(ownerCreate.statusCode).toBe(403);
          const anonymous = await app.inject({ method: 'GET', url: `/projects/${pidA}/monthly-reports` });
          expect(anonymous.statusCode).toBe(401);
          expect(json<{ code: string }>(anonymous).code).toBe('UNAUTHENTICATED');

          // 跨项目：同公司另一个项目只看得到自己的；用 A 的 id 在 B 下改/删/审批均为 404。
          const reportB = await seedMonthly(db, {
            tenantId,
            projectId: pidB,
            userId: fixture.users.specialUser.id,
            periodStart: '2026-11-01',
            periodEnd: '2026-11-30',
          });
          const listA = await app.inject({
            method: 'GET',
            url: `/projects/${pidA}/monthly-reports`,
            headers: auth(plainToken),
          });
          expect(json<{ items: { id: string }[] }>(listA).items.map((item) => item.id)).toEqual([reportA]);
          const listB = await app.inject({
            method: 'GET',
            url: `/projects/${pidB}/monthly-reports`,
            headers: auth(specialToken),
          });
          expect(listB.statusCode).toBe(200);
          expect(json<{ items: { id: string }[] }>(listB).items.map((item) => item.id)).toEqual([reportB]);

          const crossDetail = await app.inject({
            method: 'GET',
            url: `/projects/${pidB}/monthly-reports/${reportA}`,
            headers: auth(specialToken),
          });
          expect(crossDetail.statusCode).toBe(404);
          const crossPatch = await app.inject({
            method: 'PATCH',
            url: `/projects/${pidB}/monthly-reports/${reportA}`,
            headers: auth(specialToken),
            payload: { action: 'draft' },
          });
          expect(crossPatch.statusCode).toBe(404);
          const crossDelete = await app.inject({
            method: 'POST',
            url: `/projects/${pidB}/monthly-reports/batch-delete`,
            headers: auth(specialToken),
            payload: { ids: [reportA] },
          });
          expect(crossDelete.statusCode).toBe(404);

          const pendingB = await app.inject({
            method: 'GET',
            url: `/projects/${pidB}/approvals/pending?targetType=monthly_report`,
            headers: auth(chiefToken),
          });
          expect(pendingB.statusCode).toBe(403);
          const crossApprove = await app.inject({
            method: 'POST',
            url: `/projects/${pidB}/approvals/approve`,
            headers: auth(chiefToken),
            payload: { targetType: 'monthly_report', ids: [reportA], expectedStatus: 'submitted' },
          });
          expect(crossApprove.statusCode).toBe(403);

          // 仓储层双条件：租户或项目任一不匹配都不能读到数据。
          const wrongTenant = await listMonthlyReports(db, pScope(fixture.tenantB.tenantId, pidA), {
            page: 1,
            pageSize: 10,
          });
          expect(wrongTenant.total).toBe(0);
          const otherProject = await listMonthlyReports(db, pScope(tenantId, pidB), { page: 1, pageSize: 10 });
          expect(otherProject.items.map((item) => item.id)).toEqual([reportB]);

          // approval_logs：旧类型与新类型可写，未知类型被约束拒绝。
          await db.query(
            `INSERT INTO approval_logs
               (tenant_id, project_id, target_type, target_id, decision, decided_by_user_id, batch_id)
             VALUES ($1, $2, 'weekly_report', $3, 'approved', $4, gen_random_uuid())`,
            [tenantId, pidA, reportA, fixture.users.chief.id],
          );
          await db.query(
            `INSERT INTO approval_logs
               (tenant_id, project_id, target_type, target_id, decision, decided_by_user_id, batch_id)
             VALUES ($1, $2, 'monthly_report', $3, 'approved', $4, gen_random_uuid())`,
            [tenantId, pidA, reportA, fixture.users.chief.id],
          );
          await expect(
            db.query(
              `INSERT INTO approval_logs
                 (tenant_id, project_id, target_type, target_id, decision, decided_by_user_id, batch_id)
               VALUES ($1, $2, 'foo', $3, 'approved', $4, gen_random_uuid())`,
              [tenantId, pidA, reportA, fixture.users.chief.id],
            ),
          ).rejects.toMatchObject({ code: '23514' });
        });
      },
    );
  });
});