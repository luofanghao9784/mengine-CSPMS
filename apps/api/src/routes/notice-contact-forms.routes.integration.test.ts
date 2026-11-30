/**
 * F-56 每日记录公共尾部（工作联系单 / 通知单）集成用例（真实数据库）。
 *
 * 覆盖验收表 1～7、9、10：四种分组生成单据、两张单据并存、修改/删除/新增、
 * 必填校验、事务回滚、已审批拒绝、级联删除、双向权限与跨项目/跨公司隔离。
 * 预览排版（验收 8）在前端组件用例里覆盖。
 */

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import type { AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { findNoticeContactForms } from '../data/notice-contact-forms.ts';
import { findProjectById } from '../data/projects.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import { findActiveTenantMemberForUser } from '../data/tenant-access.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import { type DatabaseSuite, registerDatabaseSuite, runCli } from '../db/test-support.ts';
import {
  DEFAULT_FILE_BATCH_MAX_BYTES,
  DEFAULT_FILE_MAX_BYTES,
  DEFAULT_FILE_STORAGE_DIR,
  type ApiEnv,
} from '../env.ts';
import type { ProjectStatus } from '../data/types.ts';
import { loginToken, seedAccessFixture, type AccessFixture } from './access-test-seed.ts';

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

const HAZARD_INSPECTION_ITEMS_COUNT = 16;

interface FormBody {
  readonly id: string;
  readonly approvalStatus: string;
  readonly processingTime: string;
  readonly recipient: string | null;
  readonly cc: string | null;
  readonly reason: string;
  readonly content: string | null;
  readonly archive: boolean;
  readonly isQuality: boolean;
  readonly isSafety: boolean;
}

interface RecordBody {
  readonly id: string;
  readonly projectName: string;
  readonly status: string;
  readonly content: Record<string, unknown>;
  readonly summary: string;
  readonly contactForm: FormBody | null;
  readonly notice: FormBody | null;
}

interface RecordTestContext {
  readonly db: Db;
  readonly handle: AppHandle;
  readonly fixture: AccessFixture;
  readonly tokens: {
    readonly adminA: string;
    readonly adminB: string;
    readonly readonlyInspector: string;
    readonly extOwner: string;
    readonly chief: string;
  };
}

const NOTICE_FORM = {
  processingTime: '2026-03-06',
  recipient: '演示施工单位（测试）',
  cc: '演示建设单位（测试）',
  reason: '演示通知事由（测试）',
  content: '演示通知内容（测试）',
  archive: true,
  isQuality: true,
  isSafety: false,
};

const CONTACT_FORM = {
  processingTime: '2026-03-05',
  recipient: '演示建设单位（测试）',
  cc: null,
  reason: '演示联系事由（测试）',
  content: '演示联系内容（测试）',
  archive: false,
  isQuality: false,
  isSafety: true,
};

const PROGRESS_CONTENT = {
  constructionPart: '演示施工部位-甲（测试）',
  workName: '演示工作名称-甲（测试）',
  progressDescription: '形象进度 30%（测试）',
  labor: [{ type: '木工（测试）', count: 8 }],
  machines: [{ type: '塔吊（测试）', count: 1 }],
};

const QUALITY_CONTENT = {
  inspectionPart: '演示巡查部位-甲（测试）',
  workName: '演示施工工作-甲（测试）',
  inspectionContent: '主要巡查内容：模板支撑（测试）',
  issues: '存在问题：无（测试）',
  rectification: '整改要求：无（测试）',
};

const DOCUMENT_CONTENT = {
  issuer: '演示监理机构（测试）',
  recipient: '演示施工单位（测试）',
  cc: '演示建设单位（测试）',
  subject: '演示工作联系事项（测试）',
  content: '演示单据内容（测试）',
  notes: '无（测试）',
  replied: false,
  replyStatus: '待回复（测试）',
};

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function recordsPath(projectId: string): string {
  return `/projects/${projectId}/records`;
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

async function insertHazard(db: Db, tenantId: string, projectId: string, userId: string): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO hazard_projects
       (tenant_id, project_id, category, content, part, is_super_danger,
        declaration_date, created_by_user_id)
     VALUES ($1, $2, 0, '演示危大内容（测试）', '演示危大部位（测试）', true,
             '2026-01-01', $3)
     RETURNING id`,
    [tenantId, projectId, userId],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('插入危大工程失败');
  return id;
}

function hazardContent(hazardId: string): Record<string, unknown> {
  return {
    hazardId,
    part: '演示危大部位（测试）',
    constructionUnit: '演示施工单位（测试）',
    monitoringPersonnel: '演示监测人员（测试）',
    inspectionItems: Array.from({ length: HAZARD_INSPECTION_ITEMS_COUNT }, () => null),
    otherSituation: '无（测试）',
    problemHandle: '无（测试）',
    rectificationRequirements: '无（测试）',
  };
}

async function setupContext(db: Db, suffix: string): Promise<{ fixture: AccessFixture; hazardId: string }> {
  const fixture = await seedAccessFixture(db);
  const tenantAId = fixture.tenantA.tenantId;
  const tenantBId = fixture.tenantB.tenantId;
  const adminA = await findActiveTenantMemberForUser(db, fixture.tenantA.ownerUserId, tenantAId);
  const adminB = await findActiveTenantMemberForUser(db, fixture.tenantB.adminUserId, tenantBId);
  const chief = await findActiveTenantMemberForUser(db, fixture.users.chief.id, tenantAId);
  if (adminA === null || adminB === null || chief === null) {
    throw new Error('测试夹具缺少公司成员');
  }
  await advanceTo(db, tenantAId, fixture.tenantA.projectAId, adminA.id, 'in_progress');
  await advanceTo(db, tenantAId, fixture.tenantA.projectBId, adminA.id, 'in_progress');
  await advanceTo(db, tenantBId, fixture.tenantB.projectId, adminB.id, 'in_progress');
  // 记录创建者可以是公司主管理员本人；跨项目用例需要同一人同时能进两个项目。
  const hazardId = await insertHazard(db, tenantAId, fixture.tenantA.projectAId, fixture.tenantA.ownerUserId);
  // 供「跨项目」用例使用：项目乙（同公司）也有一条带单据的记录。
  await createRecordViaDb(db, tenantAId, fixture.tenantA.projectBId, fixture.tenantA.ownerUserId, {
    groupCode: 'construction',
    subType: 'environment',
    content: { weatherOk: true },
    notice: NOTICE_FORM,
    suffix,
  });
  return { fixture, hazardId };
}

async function createRecordViaDb(
  db: Db,
  tenantId: string,
  projectId: string,
  userId: string,
  input: {
    readonly groupCode: string;
    readonly subType: string;
    readonly content: Record<string, unknown>;
    readonly notice: typeof NOTICE_FORM;
    readonly suffix: string;
  },
): Promise<string> {
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO daily_records
       (tenant_id, project_id, group_code, sub_type, record_date, content, summary,
        status, created_by_user_id)
     VALUES ($1, $2, $3, $4, '2026-02-01', $5::jsonb, $6, 'draft', $7)
     RETURNING id`,
    [
      tenantId,
      projectId,
      input.groupCode,
      input.subType,
      JSON.stringify(input.content),
      `演示-${input.suffix}（测试）`,
      userId,
    ],
  );
  const recordId = inserted.rows[0]?.id;
  if (recordId === undefined) throw new Error('插入每日记录失败');
  await db.query(
    `INSERT INTO notice_contact_forms
       (tenant_id, project_id, daily_record_id, kind, processing_time, recipient, cc,
        reason, content, archive, is_quality, is_safety, created_by_user_id)
     VALUES ($1, $2, $3, 'notice', $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      tenantId,
      projectId,
      recordId,
      input.notice.processingTime,
      input.notice.recipient,
      input.notice.cc,
      input.notice.reason,
      input.notice.content,
      input.notice.archive,
      input.notice.isQuality,
      input.notice.isSafety,
      userId,
    ],
  );
  return recordId;
}

async function withFormsApp(
  database: DatabaseSuite,
  suffix: string,
  fn: (context: RecordTestContext) => Promise<void>,
  wrapAppDb?: (db: Db) => Db,
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);

  const db = createDb(url);
  const handle = buildApp({ env: BASE_ENV, db: wrapAppDb?.(db) ?? db, sink: { write: () => {} } });
  await handle.app.ready();
  try {
    const { fixture } = await setupContext(db, suffix);
    await fn({
      db,
      handle,
      fixture,
      tokens: {
        adminA: await loginToken(handle.app, fixture.tenantA.ownerPhone),
        adminB: await loginToken(handle.app, fixture.users.otherTenantAdmin.phone),
        readonlyInspector: await loginToken(handle.app, fixture.users.readonlyInspector.phone),
        extOwner: await loginToken(handle.app, fixture.users.extOwner.phone),
        chief: await loginToken(handle.app, fixture.users.chief.phone),
      },
    });
  } finally {
    await handle.app.close();
    await handle.database.close();
    await db.close();
    await dropSchema(database.config.migrationUrl, schema);
  }
}

async function createRecord(
  ctx: RecordTestContext,
  token: string,
  projectId: string,
  payload: Record<string, unknown>,
): Promise<RecordBody> {
  const response = await ctx.handle.app.inject({
    method: 'POST',
    url: recordsPath(projectId),
    headers: auth(token),
    payload,
  });
  expect(response.statusCode).toBe(201);
  return response.json<RecordBody>();
}

async function getRecord(
  ctx: RecordTestContext,
  token: string,
  projectId: string,
  recordId: string,
): Promise<RecordBody> {
  const response = await ctx.handle.app.inject({
    method: 'GET',
    url: `${recordsPath(projectId)}/${recordId}`,
    headers: auth(token),
  });
  expect(response.statusCode).toBe(200);
  return response.json<RecordBody>();
}

async function countForms(db: Db, projectId: string): Promise<Record<string, number>> {
  const result = await db.query<{ kind: string; total: number }>(
    `SELECT kind, count(*)::int AS total
     FROM notice_contact_forms WHERE project_id = $1 GROUP BY kind`,
    [projectId],
  );
  return Object.fromEntries(result.rows.map((row) => [row.kind, row.total]));
}

async function countRecords(db: Db, projectId: string): Promise<number> {
  const result = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM daily_records WHERE project_id = $1`,
    [projectId],
  );
  return result.rows[0]?.total ?? 0;
}

describe('F-56 工作联系单 / 通知单', () => {
  registerDatabaseSuite('每日记录公共尾部', (database: DatabaseSuite) => {
    it('验收1/2：四个分组子类型都能生成通知单；联系单与通知单可同时存在', async () => {
      await withFormsApp(database, 'create', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const hazardId = (
          await ctx.db.query<{ id: string }>(
            `SELECT id FROM hazard_projects WHERE project_id = $1 LIMIT 1`,
            [projectId],
          )
        ).rows[0]?.id;
        if (hazardId === undefined) throw new Error('夹具缺少危大工程');
        const cases = [
          { groupCode: 'construction', subType: 'progress', content: PROGRESS_CONTENT },
          { groupCode: 'inspection', subType: 'quality', content: QUALITY_CONTENT },
          { groupCode: 'document', subType: 'contact_sheet', content: DOCUMENT_CONTENT },
          { groupCode: 'inspection', subType: 'hazard', content: hazardContent(hazardId) },
        ];
        for (const [index, item] of cases.entries()) {
          const created = await createRecord(ctx, ctx.tokens.chief, projectId, {
            ...item,
            recordDate: `2026-03-0${index + 1}`,
            action: 'submit',
            notice: NOTICE_FORM,
          });
          expect(created.notice).not.toBeNull();
          expect(created.notice).toMatchObject({
            ...NOTICE_FORM,
            approvalStatus: 'pending',
          });
          expect(created.contactForm).toBeNull();

          const detail = await getRecord(ctx, ctx.tokens.chief, projectId, created.id);
          expect(detail.notice?.reason).toBe(NOTICE_FORM.reason);
          expect(detail.notice?.processingTime).toBe(NOTICE_FORM.processingTime);
          expect(detail.contactForm).toBeNull();
        }

        const both = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'inspection',
          subType: 'quality',
          recordDate: '2026-03-10',
          content: QUALITY_CONTENT,
          action: 'draft',
          contactForm: CONTACT_FORM,
          notice: NOTICE_FORM,
        });
        expect(both.contactForm?.approvalStatus).toBe('pending');
        expect(both.notice?.approvalStatus).toBe('pending');
        const bothKinds = await ctx.db.query<{ kind: string }>(
          `SELECT kind FROM notice_contact_forms WHERE daily_record_id = $1 ORDER BY kind`,
          [both.id],
        );
        expect(bothKinds.rows.map((row) => row.kind)).toEqual(['contact_form', 'notice']);
      });
    });

    it('验收3：修改可更新、传 null 删除、缺省不变；新增联系单；记录其他字段保持不变', async () => {
      await withFormsApp(database, 'update', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const created = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'construction',
          subType: 'progress',
          recordDate: '2026-03-11',
          content: PROGRESS_CONTENT,
          action: 'draft',
          notice: NOTICE_FORM,
        });
        const originalSummary = created.summary;

        const changed = await ctx.handle.app.inject({
          method: 'PATCH',
          url: `${recordsPath(projectId)}/${created.id}`,
          headers: auth(ctx.tokens.chief),
          payload: {
            recordDate: '2026-03-11',
            content: PROGRESS_CONTENT,
            action: 'draft',
            notice: { ...NOTICE_FORM, reason: '演示修改后的事由（测试）' },
            contactForm: CONTACT_FORM,
          },
        });
        expect(changed.statusCode).toBe(200);
        const changedBody = changed.json<RecordBody>();
        expect(changedBody.notice?.reason).toBe('演示修改后的事由（测试）');
        expect(changedBody.contactForm?.reason).toBe(CONTACT_FORM.reason);
        expect(changedBody.summary).toBe(originalSummary);
        expect(changedBody.content.constructionPart).toBe(PROGRESS_CONTENT.constructionPart);
        expect(await countForms(ctx.db, projectId)).toEqual({ contact_form: 1, notice: 1 });

        const keep = await ctx.handle.app.inject({
          method: 'PATCH',
          url: `${recordsPath(projectId)}/${created.id}`,
          headers: auth(ctx.tokens.chief),
          payload: { recordDate: '2026-03-12', content: PROGRESS_CONTENT, action: 'draft' },
        });
        expect(keep.statusCode).toBe(200);
        const keepBody = keep.json<RecordBody>();
        expect(keepBody.notice?.reason).toBe('演示修改后的事由（测试）');
        expect(keepBody.contactForm).not.toBeNull();

        const removed = await ctx.handle.app.inject({
          method: 'PATCH',
          url: `${recordsPath(projectId)}/${created.id}`,
          headers: auth(ctx.tokens.chief),
          payload: {
            recordDate: '2026-03-12',
            content: PROGRESS_CONTENT,
            action: 'draft',
            contactForm: null,
          },
        });
        expect(removed.statusCode).toBe(200);
        const removedBody = removed.json<RecordBody>();
        expect(removedBody.contactForm).toBeNull();
        expect(removedBody.notice?.reason).toBe('演示修改后的事由（测试）');
        expect(await countForms(ctx.db, projectId)).toEqual({ notice: 1 });

        // 已删除后再传 null（不存在）不报错，仍是删除语义。
        const removedAgain = await ctx.handle.app.inject({
          method: 'PATCH',
          url: `${recordsPath(projectId)}/${created.id}`,
          headers: auth(ctx.tokens.chief),
          payload: {
            recordDate: '2026-03-12',
            content: PROGRESS_CONTENT,
            action: 'draft',
            contactForm: null,
          },
        });
        expect(removedAgain.statusCode).toBe(200);
        expect(removedAgain.json<RecordBody>().contactForm).toBeNull();
      });
    });

    it('验收4：选「是」但缺处理时间或事由返回 400，记录与单据都不落库', async () => {
      await withFormsApp(database, 'required', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const before = await countRecords(ctx.db, projectId);
        for (const notice of [
          { ...NOTICE_FORM, processingTime: undefined },
          { ...NOTICE_FORM, reason: '   ' },
        ]) {
          const response = await ctx.handle.app.inject({
            method: 'POST',
            url: recordsPath(projectId),
            headers: auth(ctx.tokens.chief),
            payload: {
              groupCode: 'construction',
              subType: 'progress',
              recordDate: '2026-03-14',
              content: PROGRESS_CONTENT,
              action: 'submit',
              notice,
            },
          });
          expect(response.statusCode).toBe(400);
          expect(response.json<{ code: string }>().code).toBe('INVALID_REQUEST');
        }
        expect(await countRecords(ctx.db, projectId)).toBe(before);
        expect(await countForms(ctx.db, projectId)).toEqual({});
      });
    });

    it('验收5：单据插入失败时整条记录回滚', async () => {
      let failed = false;
      const failOnFormInsert = (base: Db): Db => {
        const wrap = (target: Db): Db => ({
          query: async (sql, params) => {
            if (!failed && sql.includes('INSERT INTO notice_contact_forms')) {
              failed = true;
              throw new Error('测试注入：单据插入失败');
            }
            return target.query(sql, params);
          },
          transaction: (fn) => target.transaction((tx) => fn(wrap(tx))),
          close: () => target.close(),
        });
        return wrap(base);
      };
      await withFormsApp(database, 'rollback', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const before = await countRecords(ctx.db, projectId);
        const response = await ctx.handle.app.inject({
          method: 'POST',
          url: recordsPath(projectId),
          headers: auth(ctx.tokens.chief),
          payload: {
            groupCode: 'construction',
            subType: 'progress',
            recordDate: '2026-03-15',
            content: PROGRESS_CONTENT,
            action: 'submit',
            notice: NOTICE_FORM,
          },
        });
        expect(response.statusCode).toBe(500);
        expect(failed).toBe(true);
        expect(await countRecords(ctx.db, projectId)).toBe(before);
        expect(await countForms(ctx.db, projectId)).toEqual({});
      }, failOnFormInsert);
    });

    it('验收6：已审批单据不可改、不可删，返回 409 NOTICE_ALREADY_DECIDED', async () => {
      await withFormsApp(database, 'decided', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const created = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'construction',
          subType: 'progress',
          recordDate: '2026-03-16',
          content: PROGRESS_CONTENT,
          action: 'draft',
          notice: NOTICE_FORM,
        });
        await ctx.db.query(
          `UPDATE notice_contact_forms SET approval_status = 'approved'
           WHERE project_id = $1 AND daily_record_id = $2 AND kind = 'notice'`,
          [projectId, created.id],
        );
        for (const notice of [{ ...NOTICE_FORM, reason: '演示改（测试）' }, null]) {
          const response = await ctx.handle.app.inject({
            method: 'PATCH',
            url: `${recordsPath(projectId)}/${created.id}`,
            headers: auth(ctx.tokens.chief),
            payload: {
              recordDate: '2026-03-16',
              content: PROGRESS_CONTENT,
              action: 'draft',
              notice,
            },
          });
          expect(response.statusCode).toBe(409);
          expect(response.json<{ code: string }>().code).toBe('NOTICE_ALREADY_DECIDED');
        }
        // 单据仍保留原值。
        const detail = await getRecord(ctx, ctx.tokens.chief, projectId, created.id);
        expect(detail.notice?.reason).toBe(NOTICE_FORM.reason);
      });
    });

    it('验收7/10：删除暂存记录级联删除单据；旧记录详情返回两个 null', async () => {
      await withFormsApp(database, 'delete_old', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const created = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'construction',
          subType: 'progress',
          recordDate: '2026-03-17',
          content: PROGRESS_CONTENT,
          action: 'draft',
          contactForm: CONTACT_FORM,
          notice: NOTICE_FORM,
        });
        const deleted = await ctx.handle.app.inject({
          method: 'POST',
          url: `${recordsPath(projectId)}/batch-delete`,
          headers: auth(ctx.tokens.chief),
          payload: { ids: [created.id] },
        });
        expect(deleted.statusCode).toBe(204);
        expect(await countForms(ctx.db, projectId)).toEqual({});

        const oldRecord = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'construction',
          subType: 'environment',
          recordDate: '2026-03-18',
          content: { weatherOk: true },
          action: 'draft',
        });
        expect(oldRecord.contactForm).toBeNull();
        expect(oldRecord.notice).toBeNull();
        const detail = await getRecord(ctx, ctx.tokens.chief, projectId, oldRecord.id);
        expect(detail.contactForm).toBeNull();
        expect(detail.notice).toBeNull();
      });
    });

    it('验收9：参建单位建议双向权限；跨项目、跨公司读不到别人记录上的单据', async () => {
      await withFormsApp(database, 'isolation', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const projectB = ctx.fixture.tenantA.projectBId;

        const options = await ctx.handle.app.inject({
          method: 'GET',
          url: `/projects/${projectA}/daily-records/unit-options`,
          headers: auth(ctx.tokens.chief),
        });
        expect(options.statusCode).toBe(200);
        expect(options.json<{ items: string[] }>().items).toEqual([
          '测试-主管部门（演示）',
          '测试-建设单位（演示）',
          '测试-施工单位（演示）',
        ]);

        for (const token of [ctx.tokens.readonlyInspector, ctx.tokens.extOwner]) {
          const deniedOptions = await ctx.handle.app.inject({
            method: 'GET',
            url: `/projects/${projectA}/daily-records/unit-options`,
            headers: auth(token),
          });
          expect(deniedOptions.statusCode).toBe(403);
          const deniedCreate = await ctx.handle.app.inject({
            method: 'POST',
            url: recordsPath(projectA),
            headers: auth(token),
            payload: {
              groupCode: 'construction',
              subType: 'progress',
              recordDate: '2026-03-19',
              content: PROGRESS_CONTENT,
              action: 'draft',
              notice: NOTICE_FORM,
            },
          });
          expect(deniedCreate.statusCode).toBe(403);
        }

        // 同公司另一个项目的记录：经项目甲路径读不到，数据层同样查不到。
        const projectBForm = await ctx.db.query<{ daily_record_id: string }>(
          `SELECT daily_record_id FROM notice_contact_forms WHERE project_id = $1 LIMIT 1`,
          [projectB],
        );
        const projectBRecordId = projectBForm.rows[0]?.daily_record_id;
        if (projectBRecordId === undefined) throw new Error('项目乙缺少单据');
        const detailViaB = await getRecord(ctx, ctx.tokens.adminA, projectB, projectBRecordId);
        expect(detailViaB.notice).not.toBeNull();
        const crossProject = await ctx.handle.app.inject({
          method: 'GET',
          url: `${recordsPath(projectA)}/${projectBRecordId}`,
          headers: auth(ctx.tokens.chief),
        });
        expect(crossProject.statusCode).toBe(404);
        expect(
          await findNoticeContactForms(ctx.db, pScope(ctx.fixture.tenantA.tenantId, projectA), projectBRecordId),
        ).toEqual({ contactForm: null, notice: null });

        // 跨公司：乙公司的记录经甲公司的租户/项目范围一律查不到。
        const tenantBProject = ctx.fixture.tenantB.projectId;
        const tenantBRecordId = await createRecordViaDb(
          ctx.db,
          ctx.fixture.tenantB.tenantId,
          tenantBProject,
          ctx.fixture.tenantB.adminUserId,
          {
            groupCode: 'construction',
            subType: 'environment',
            content: { weatherOk: true },
            notice: NOTICE_FORM,
            suffix: 'tenant-b',
          },
        );
        const crossTenant = await ctx.handle.app.inject({
          method: 'GET',
          url: `${recordsPath(projectA)}/${tenantBRecordId}`,
          headers: auth(ctx.tokens.chief),
        });
        expect(crossTenant.statusCode).toBe(404);
        expect(
          await findNoticeContactForms(
            ctx.db,
            pScope(ctx.fixture.tenantA.tenantId, tenantBProject),
            tenantBRecordId,
          ),
        ).toEqual({ contactForm: null, notice: null });
      });
    });
  });
});