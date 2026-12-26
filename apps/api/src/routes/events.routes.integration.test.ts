/**
 * F-59 总监审批「通知单-即时审批」与事件提醒集成用例（真实数据库）。
 *
 * 覆盖验收表 1～9：待审批范围、通过与不通过、事件处理三态、列表筛选与类别勾改、
 * 首页质量/安全通知单计数、已审批单据的记录修改、双向权限与跨项目/跨公司隔离、
 * 事件写入失败时单据状态与审批日志一起回滚。验收 10（回归）由原有集成用例保证。
 */

import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { addProjectMember } from '../data/project-members.ts';
import { findProjectById } from '../data/projects.ts';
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
  readonly status: string;
  readonly notice: FormBody | null;
  readonly contactForm: FormBody | null;
}

interface InstantItem {
  readonly id: string;
  readonly kind: 'notice' | 'contact_form';
  readonly projectName: string;
  readonly reason: string | null;
  readonly recipient: string | null;
  readonly content: string | null;
  readonly createdAt: string;
}

interface InstantList {
  readonly items: InstantItem[];
  readonly total: number;
}

interface EventItem {
  readonly id: string;
  readonly name: string;
  readonly content: string | null;
  readonly isQuality: boolean;
  readonly isSafety: boolean;
  readonly status: number;
  readonly sourceKind: 'notice' | 'contact_form';
  readonly sourceId: string;
  readonly completedAt: string | null;
  readonly createdAt: string;
  readonly submittedAt: string;
  readonly dueAt: string;
  readonly projectName: string;
  readonly source: {
    readonly kind: 'notice' | 'contact_form';
    readonly reason: string;
    readonly recipient: string | null;
  };
}

interface EventList {
  readonly items: EventItem[];
  readonly total: number;
}

interface EventRecordItem {
  readonly conclusion: string;
  readonly passed: boolean;
}

interface EventDetail extends EventItem {
  readonly records: EventRecordItem[];
  readonly currentUserName: string;
  readonly draftConclusion: string | null;
}

interface HomeBody {
  readonly constructionProgress: { readonly constructedDays: number };
  readonly dailyWork: {
    readonly items: Array<{ readonly key: string; readonly value: string; readonly pending: boolean }>;
  };
}

interface EventContext {
  readonly db: Db;
  readonly handle: AppHandle;
  readonly fixture: AccessFixture;
  readonly tokens: {
    readonly chief: string;
    readonly prof: string;
    readonly inspector: string;
    readonly extAuthority: string;
    readonly extOwner: string;
    readonly extContractor: string;
    readonly adminB: string;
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

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function recordsPath(projectId: string): string {
  return `/projects/${projectId}/records`;
}

function instantPath(projectId: string, suffix = ''): string {
  return `/projects/${projectId}/approvals/instant${suffix}`;
}

function eventsPath(projectId: string, suffix = ''): string {
  return `/projects/${projectId}/events${suffix}`;
}

async function withEventApp(
  database: DatabaseSuite,
  suffix: string,
  fn: (context: EventContext) => Promise<void>,
  wrapAppDb?: (db: Db) => Db,
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);

  const db = createDb(url);
  const handle = buildApp({ env: BASE_ENV, db: wrapAppDb?.(db) ?? db, sink: { write: () => {} } });
  await handle.app.ready();
  try {
    const fixture = await seedAccessFixture(db);
    const tenantAId = fixture.tenantA.tenantId;
    const tenantBId = fixture.tenantB.tenantId;
    const adminA = await findActiveTenantMemberForUser(db, fixture.tenantA.ownerUserId, tenantAId);
    const adminB = await findActiveTenantMemberForUser(
      db,
      fixture.users.otherTenantAdmin.id,
      tenantBId,
    );
    const chief = await findActiveTenantMemberForUser(db, fixture.users.chief.id, tenantAId);
    if (adminA === null || adminB === null || chief === null) {
      throw new Error('测试夹具缺少公司成员');
    }
    expect((await findProjectById(db, tScope(tenantAId), fixture.tenantA.projectAId))?.status).toBe('in_progress');
    expect((await findProjectById(db, tScope(tenantAId), fixture.tenantA.projectBId))?.status).toBe('in_progress');
    expect((await findProjectById(db, tScope(tenantBId), fixture.tenantB.projectId))?.status).toBe('in_progress');
    // 同一总监同时是项目甲、乙的总监：用于跨项目隔离（去掉 project_id 条件必须变红）。
    await addProjectMember(db, pScope(tenantAId, fixture.tenantA.projectBId), {
      tenantMemberId: chief.id,
      position: 'chief_supervisor',
    });
    // 乙公司管理员在乙公司项目内任总监：用于跨公司双向隔离。
    await addProjectMember(db, pScope(tenantBId, fixture.tenantB.projectId), {
      tenantMemberId: adminB.id,
      position: 'chief_supervisor',
    });

    await fn({
      db,
      handle,
      fixture,
      tokens: {
        chief: await loginToken(handle.app, fixture.users.chief.phone),
        prof: await loginToken(handle.app, fixture.users.plainUser.phone),
        inspector: await loginToken(handle.app, fixture.users.inspectorStaff.phone),
        extAuthority: await loginToken(handle.app, fixture.users.extAuthority.phone),
        extOwner: await loginToken(handle.app, fixture.users.extOwner.phone),
        extContractor: await loginToken(handle.app, fixture.users.extContractor.phone),
        adminB: await loginToken(handle.app, fixture.users.otherTenantAdmin.phone),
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
  ctx: EventContext,
  token: string,
  projectId: string,
  options: {
    readonly action: 'draft' | 'submit';
    readonly recordDate: string;
    readonly notice?: typeof NOTICE_FORM;
    readonly contactForm?: typeof CONTACT_FORM;
  },
): Promise<RecordBody> {
  const response = await ctx.handle.app.inject({
    method: 'POST',
    url: recordsPath(projectId),
    headers: auth(token),
    payload: {
      groupCode: 'construction',
      subType: 'environment',
      recordDate: options.recordDate,
      content: { weatherOk: true },
      action: options.action,
      ...(options.notice === undefined ? {} : { notice: options.notice }),
      ...(options.contactForm === undefined ? {} : { contactForm: options.contactForm }),
    },
  });
  expect(response.statusCode).toBe(201);
  return response.json<RecordBody>();
}

async function listInstant(
  ctx: EventContext,
  token: string,
  projectId: string,
): Promise<InstantList> {
  const response = await ctx.handle.app.inject({
    method: 'GET',
    url: instantPath(projectId),
    headers: auth(token),
  });
  expect(response.statusCode).toBe(200);
  return response.json<InstantList>();
}

async function decide(
  ctx: EventContext,
  token: string,
  projectId: string,
  id: string,
  decision: 'approved' | 'rejected',
): Promise<{ statusCode: number; body: { id?: string; decision?: string; eventId?: string | null; code?: string } }> {
  const response = await ctx.handle.app.inject({
    method: 'POST',
    url: instantPath(projectId, `/${id}/decision`),
    headers: auth(token),
    payload: { decision },
  });
  return { statusCode: response.statusCode, body: response.json() };
}

async function approveNotice(
  ctx: EventContext,
  projectId: string,
  recordDate: string,
  notice: typeof NOTICE_FORM = NOTICE_FORM,
): Promise<{ formId: string; eventId: string }> {
  const record = await createRecord(ctx, ctx.tokens.chief, projectId, {
    action: 'submit',
    recordDate,
    notice,
  });
  if (record.notice === null) throw new Error('创建记录后没有通知单');
  const result = await decide(ctx, ctx.tokens.chief, projectId, record.notice.id, 'approved');
  expect(result.statusCode).toBe(200);
  if (result.body.eventId === null || result.body.eventId === undefined) {
    throw new Error('通过后没有生成事件');
  }
  return { formId: record.notice.id, eventId: result.body.eventId };
}

async function handleEvent(
  ctx: EventContext,
  token: string,
  projectId: string,
  eventId: string,
  payload: { readonly conclusion: string; readonly passed?: boolean; readonly draft: boolean },
): Promise<{ statusCode: number; body: { status?: number; code?: string } }> {
  const response = await ctx.handle.app.inject({
    method: 'POST',
    url: eventsPath(projectId, `/${eventId}/handle`),
    headers: auth(token),
    payload,
  });
  return { statusCode: response.statusCode, body: response.json() };
}

async function listEvents(
  ctx: EventContext,
  token: string,
  projectId: string,
  query: string,
): Promise<{ statusCode: number; body: EventList & { code?: string } }> {
  const response = await ctx.handle.app.inject({
    method: 'GET',
    url: `${eventsPath(projectId)}?${query}`,
    headers: auth(token),
  });
  return { statusCode: response.statusCode, body: response.json() };
}

function shanghaiToday(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${read('year')}-${read('month')}-${read('day')}`;
}

async function insertNoticeRecord(
  ctx: EventContext,
  input: {
    readonly tenantId: string;
    readonly projectId: string;
    readonly recordDate: string;
    readonly recordStatus: 'draft' | 'submitted';
    readonly kind: 'notice' | 'contact_form';
    readonly approvalStatus: 'pending' | 'approved' | 'rejected';
    readonly isQuality: boolean;
    readonly isSafety: boolean;
  },
): Promise<{ recordId: string; formId: string }> {
  const userId = ctx.fixture.users.chief.id;
  const record = await ctx.db.query<{ id: string }>(
    `INSERT INTO daily_records
       (tenant_id, project_id, group_code, sub_type, record_date, content, summary,
        status, created_by_user_id)
     VALUES ($1, $2, 'construction', 'environment', $3, '{"weatherOk":true}'::jsonb,
             '演示记录（测试）', $4, $5)
     RETURNING id`,
    [input.tenantId, input.projectId, input.recordDate, input.recordStatus, userId],
  );
  const recordId = record.rows[0]?.id;
  if (recordId === undefined) throw new Error('插入每日记录失败');
  const form = await ctx.db.query<{ id: string }>(
    `INSERT INTO notice_contact_forms
       (tenant_id, project_id, daily_record_id, kind, processing_time, recipient, cc,
        reason, content, archive, is_quality, is_safety, approval_status, created_by_user_id)
     VALUES ($1, $2, $3, $4, '2026-01-01', '演示单位（测试）', NULL, '演示事由（测试）',
             '演示内容（测试）', false, $5, $6, $7, $8)
     RETURNING id`,
    [
      input.tenantId,
      input.projectId,
      recordId,
      input.kind,
      input.isQuality,
      input.isSafety,
      input.approvalStatus,
      userId,
    ],
  );
  const formId = form.rows[0]?.id;
  if (formId === undefined) throw new Error('插入单据失败');
  return { recordId, formId };
}

async function insertEvent(
  ctx: EventContext,
  input: {
    readonly tenantId: string;
    readonly projectId: string;
    readonly sourceId: string;
    readonly status: 0 | 1 | 2;
    readonly isQuality: boolean;
    readonly isSafety: boolean;
  },
): Promise<string> {
  const result = await ctx.db.query<{ id: string }>(
    `INSERT INTO project_events
       (tenant_id, project_id, source_type, source_id, name, content,
        is_quality, is_safety, status, completed_at, submitted_at, due_at)
     VALUES ($1, $2, 'notice', $3, '通知单 2026.01.05', '演示事由（测试）',
             $4, $5, $6::smallint, CASE WHEN $6::int = 1 THEN NOW() ELSE NULL END,
             NOW(), NOW())
     RETURNING id`,
    [input.tenantId, input.projectId, input.sourceId, input.isQuality, input.isSafety, input.status],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('插入事件失败');
  return id;
}

describe('F-59 通知单即时审批与事件提醒', () => {
  registerDatabaseSuite('通知单即时审批与事件提醒', (database: DatabaseSuite) => {
    it('验收1：只列非暂存记录上的待审批通知单/联系单，按创建时间正序', async () => {
      await withEventApp(database, 'instant_list', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;

        const first = await createRecord(ctx, ctx.tokens.chief, projectId, {
          action: 'submit',
          recordDate: '2026-04-01',
          notice: NOTICE_FORM,
        });
        const second = await createRecord(ctx, ctx.tokens.chief, projectId, {
          action: 'submit',
          recordDate: '2026-04-02',
          contactForm: CONTACT_FORM,
        });
        await createRecord(ctx, ctx.tokens.chief, projectId, {
          action: 'draft',
          recordDate: '2026-04-03',
          notice: NOTICE_FORM,
        });

        const list = await listInstant(ctx, ctx.tokens.chief, projectId);
        expect(list.total).toBe(2);
        expect(list.items.map((item) => item.kind)).toEqual(['notice', 'contact_form']);
        expect(list.items[0]?.id).toBe(first.notice?.id);
        expect(list.items[1]?.id).toBe(second.contactForm?.id);
        expect(list.items[0]).toMatchObject({
          projectName: '测试-项目甲（演示）',
          reason: NOTICE_FORM.reason,
          recipient: NOTICE_FORM.recipient,
          content: NOTICE_FORM.content,
        });

        expect((await decide(ctx, ctx.tokens.chief, projectId, first.notice!.id, 'approved')).statusCode)
          .toBe(200);
        const remaining = await listInstant(ctx, ctx.tokens.chief, projectId);
        expect(remaining.items.map((item) => item.id)).toEqual([second.contactForm?.id]);
      });
    });

    it('验收2：通过后单据 approved、日志 1 条，事件名称/内容/类别按单据生成', async () => {
      await withEventApp(database, 'instant_approve', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const tenantId = ctx.fixture.tenantA.tenantId;
        const record = await createRecord(ctx, ctx.tokens.chief, projectId, {
          action: 'submit',
          recordDate: '2026-04-05',
          notice: NOTICE_FORM,
        });
        const formId = record.notice!.id;

        const result = await decide(ctx, ctx.tokens.chief, projectId, formId, 'approved');
        expect(result.statusCode).toBe(200);
        expect(result.body.decision).toBe('approved');
        expect(result.body.eventId).toBeTruthy();

        const form = await ctx.db.query<{ approval_status: string }>(
          `SELECT approval_status FROM notice_contact_forms
           WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
          [tenantId, projectId, formId],
        );
        expect(form.rows[0]?.approval_status).toBe('approved');

        const logs = await ctx.db.query<{
          target_type: string;
          decision: string;
          reason: string | null;
          batch_id: string | null;
        }>(
          `SELECT target_type, decision, reason, batch_id FROM approval_logs
           WHERE tenant_id = $1 AND project_id = $2 AND target_id = $3`,
          [tenantId, projectId, formId],
        );
        expect(logs.rows).toHaveLength(1);
        expect(logs.rows[0]).toMatchObject({
          target_type: 'notice_contact_form',
          decision: 'approved',
          reason: null,
        });
        expect(logs.rows[0]?.batch_id).not.toBeNull();

        const event = await ctx.db.query<{
          name: string;
          content: string | null;
          is_quality: boolean;
          is_safety: boolean;
          source_type: string;
          status: number;
        }>(
          `SELECT name, content, is_quality, is_safety, source_type, status
           FROM project_events WHERE tenant_id = $1 AND project_id = $2 AND source_id = $3`,
          [tenantId, projectId, formId],
        );
        expect(event.rows).toHaveLength(1);
        const expectedName = `通知单 ${shanghaiToday().replaceAll('-', '.')}`;
        expect(event.rows[0]).toEqual({
          name: expectedName,
          content: NOTICE_FORM.reason,
          is_quality: true,
          is_safety: false,
          source_type: 'notice',
          status: 0,
        });

        const detail = await ctx.handle.app.inject({
          method: 'GET',
          url: eventsPath(projectId, `/${result.body.eventId}`),
          headers: auth(ctx.tokens.chief),
        });
        expect(detail.statusCode).toBe(200);
        const detailBody = detail.json<EventDetail>();
        expect(detailBody.name).toBe(expectedName);
        expect(detailBody.source.reason).toBe(NOTICE_FORM.reason);
        expect(detailBody.source.recipient).toBe(NOTICE_FORM.recipient);
        expect(detailBody.records).toEqual([]);

        // F-61：提交时间取单据创建时间，处理时间取审批（事件生成）时间。
        const created = await ctx.db.query<{ created_at: Date }>(
          `SELECT created_at FROM notice_contact_forms WHERE id = $1`,
          [formId],
        );
        expect(detailBody.submittedAt).toBe(created.rows[0]?.created_at.toISOString());
        expect(Date.parse(detailBody.dueAt)).toBe(Date.parse(detailBody.createdAt));

        const logList = await ctx.handle.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/approvals/logs?page=1&pageSize=10`,
          headers: auth(ctx.tokens.chief),
        });
        expect(logList.statusCode).toBe(200);
        const logBody = logList.json<{
          items: Array<{ targetType: string; typeLabel: string; decision: string }>;
        }>();
        expect(logBody.items[0]).toMatchObject({
          targetType: 'notice_contact_form',
          typeLabel: '通知单',
          decision: 'approved',
        });
      });
    });

    it('验收3：不通过后单据 rejected、不生成事件，再次决定 409 NOTICE_ALREADY_DECIDED', async () => {
      await withEventApp(database, 'instant_reject', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const tenantId = ctx.fixture.tenantA.tenantId;
        const record = await createRecord(ctx, ctx.tokens.chief, projectId, {
          action: 'submit',
          recordDate: '2026-04-06',
          contactForm: CONTACT_FORM,
        });
        const formId = record.contactForm!.id;

        const rejected = await decide(ctx, ctx.tokens.chief, projectId, formId, 'rejected');
        expect(rejected.statusCode).toBe(200);
        expect(rejected.body.decision).toBe('rejected');
        expect(rejected.body.eventId).toBeNull();

        const form = await ctx.db.query<{ approval_status: string }>(
          `SELECT approval_status FROM notice_contact_forms WHERE id = $1`,
          [formId],
        );
        expect(form.rows[0]?.approval_status).toBe('rejected');
        const events = await ctx.db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM project_events WHERE tenant_id = $1 AND source_id = $2`,
          [tenantId, formId],
        );
        expect(events.rows[0]?.total).toBe(0);
        const log = await ctx.db.query<{ decision: string; reason: string | null; batch_id: string | null }>(
          `SELECT decision, reason, batch_id FROM approval_logs WHERE target_id = $1`,
          [formId],
        );
        expect(log.rows[0]).toEqual({ decision: 'rejected', reason: null, batch_id: null });

        const again = await decide(ctx, ctx.tokens.chief, projectId, formId, 'approved');
        expect(again.statusCode).toBe(409);
        expect(again.body.code).toBe('NOTICE_ALREADY_DECIDED');
      });
    });

    it('施工单位只可回复本单位通知，退回重提后旧回复不得被再次审批', async () => {
      await withEventApp(database, 'event_reply', async (ctx) => {
        const pid = ctx.fixture.tenantA.projectAId;
        const { formId, eventId } = await approveNotice(ctx, pid, '2026-04-06');
        const path = eventsPath(pid, `/${eventId}`);
        const noticeQuery = `filter=notices&noticeId=${formId}`;
        const completedQuery = `filter=completed_notices&noticeId=${formId}`;
        const notices = await listEvents(ctx, ctx.tokens.chief, pid, noticeQuery);
        expect(notices.body.items.map((item) => item.id)).toEqual([eventId]);
        expect((await listEvents(ctx, ctx.tokens.chief, pid, `filter=notices&noticeId=${eventId}`)).body.total).toBe(0);
        expect((await listEvents(ctx, ctx.tokens.extContractor, pid, noticeQuery)).statusCode).toBe(403);
        const post = (token: string, url: string, payload: Record<string, unknown>) =>
          ctx.handle.app.inject({ method: 'POST', url, headers: auth(token), payload });
        const details = await ctx.handle.app.inject({ method: 'GET', url: path, headers: auth(ctx.tokens.chief) });
        const recipients = details.json<{ recipients: { id: string }[] }>().recipients;
        expect(recipients).toHaveLength(1);
        const assign = { contractorId: recipients[0]?.id, dueDate: '2099-12-31' };
        const expectAttachmentLocked = async () => {
          const form = new FormData();
          form.append('file', new Blob(['%PDF-1.4\n%%EOF'], { type: 'application/pdf' }), '测试-复查.pdf');
          const body = new Response(form);
          const response = await ctx.handle.app.inject({
            method: 'POST',
            url: path + '/attachments?kind=reply_file',
            headers: { ...auth(ctx.tokens.chief), 'content-type': body.headers.get('content-type')! },
            payload: Buffer.from(await body.arrayBuffer()),
          });
          expect(response.statusCode).toBe(409);
          expect(response.json().code).toBe('EVENT_ATTACHMENT_CONFLICT');
        };
        const reply = (token: string) => post(token, `/projects/${pid}/rectifications/${eventId}/reply`,
          { content: '测试-整改已落实' });
        const review = (replyId: string, passed: boolean) => post(ctx.tokens.chief, path + '/handle',
          { replyId, draft: false, passed, conclusion: passed ? '测试-通过' : '测试-补充整改' });
        expect((await reply(ctx.tokens.extContractor)).statusCode).toBe(403);
        expect((await post(ctx.tokens.extOwner, path + '/assign', assign)).statusCode).toBe(403);
        expect((await post(ctx.tokens.chief, path + '/assign', assign)).statusCode).toBe(200);
        await expectAttachmentLocked();
        expect((await post(ctx.tokens.chief, path + '/assign', assign)).statusCode).toBe(409);
        expect((await reply(ctx.tokens.extOwner)).statusCode).toBe(403);
        expect((await reply(ctx.tokens.chief)).statusCode).toBe(403);
        const first = await reply(ctx.tokens.extContractor);
        expect(first.statusCode).toBe(200);
        expect((await reply(ctx.tokens.extContractor)).statusCode).toBe(409);
        const firstId = first.json<{ id: string }>().id;
        expect((await review(firstId, false)).json().status).toBe(2);
        expect((await listEvents(ctx, ctx.tokens.chief, pid, completedQuery)).body.total).toBe(0);
        await expectAttachmentLocked();
        const second = await reply(ctx.tokens.extContractor);
        expect(second.statusCode).toBe(200);
        const secondId = second.json<{ id: string }>().id;
        expect((await review(firstId, true)).statusCode).toBe(409);
        expect((await review(secondId, true)).json().status).toBe(1);
        const completed = await listEvents(ctx, ctx.tokens.chief, pid, completedQuery);
        expect(completed.body.items.map((item) => item.id)).toEqual([eventId]);
        expect((await reply(ctx.tokens.extContractor)).statusCode).toBe(409);
        const home = await ctx.handle.app.inject({
          method: 'GET', url: `/projects/${pid}/home`, headers: auth(ctx.tokens.extContractor),
        });
        const tasks = home.json<{ rectifications: { id: string; replies: { passed: boolean }[] }[] }>().rectifications;
        expect(tasks[0]?.id).toBe(eventId);
        expect(tasks[0]?.replies.map((item) => item.passed)).toEqual([true, false]);

        // 回复和复查记录在同一目录，审批历史应按整改轮次展示，最终复查排在两次回复之后。
        const logs = await ctx.handle.app.inject({
          method: 'GET', url: `/projects/${pid}/approvals/logs`, headers: auth(ctx.tokens.chief),
        });
        expect(logs.statusCode).toBe(200);
        const { items } = logs.json<{
          items: {
            snapshot: { id: string; fields: [string, string][] } | null;
            documents: { fileName: string }[];
          }[];
        }>();
        const notice = items.find((item) => item.snapshot?.id === formId);
        expect(notice?.snapshot?.fields).toContainEqual(['处理时间', NOTICE_FORM.processingTime]);
        expect(notice?.snapshot?.fields.map(([label]) => label)).not.toContain('单据编号');
        expect(notice?.documents.map((file) => file.fileName)).toEqual([
          '监理通知单_2026-03-06.docx',
          '施工单位整改回复_2026-03-06 第1次回复.docx',
          '施工单位整改回复_2026-03-06 第2次回复.docx',
          '监理通知单复查记录_2026-03-06.docx',
        ]);
      });
    });

    it('验收4：暂存不改状态；保存「否」→未通过；再保存「是」→已完成；已完成再处理 409', async () => {
      await withEventApp(database, 'event_handle', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const { eventId } = await approveNotice(ctx, projectId, '2026-04-07');

        const draft = await handleEvent(ctx, ctx.tokens.inspector, projectId, eventId, {
          conclusion: '演示暂存结论（测试）',
          draft: true,
        });
        expect(draft.statusCode).toBe(200);
        expect(draft.body.status).toBe(0);

        const detailAfterDraft = await ctx.handle.app.inject({
          method: 'GET',
          url: eventsPath(projectId, `/${eventId}`),
          headers: auth(ctx.tokens.inspector),
        });
        const draftBody = detailAfterDraft.json<EventDetail>();
        expect(draftBody.status).toBe(0);
        expect(draftBody.draftConclusion).toBe('演示暂存结论（测试）');
        expect(draftBody.records).toEqual([]);

        const failed = await handleEvent(ctx, ctx.tokens.inspector, projectId, eventId, {
          conclusion: '演示复查未通过（测试）',
          passed: false,
          draft: false,
        });
        expect(failed.statusCode).toBe(200);
        expect(failed.body.status).toBe(2);

        const passed = await handleEvent(ctx, ctx.tokens.inspector, projectId, eventId, {
          conclusion: '演示复查通过（测试）',
          passed: true,
          draft: false,
        });
        expect(passed.statusCode).toBe(200);
        expect(passed.body.status).toBe(1);

        const detail = await ctx.handle.app.inject({
          method: 'GET',
          url: eventsPath(projectId, `/${eventId}`),
          headers: auth(ctx.tokens.inspector),
        });
        const body = detail.json<EventDetail>();
        expect(body.status).toBe(1);
        expect(body.completedAt).not.toBeNull();
        expect(body.records.map((item) => [item.conclusion, item.passed])).toEqual([
          ['演示复查通过（测试）', true],
          ['演示复查未通过（测试）', false],
        ]);

        const again = await handleEvent(ctx, ctx.tokens.inspector, projectId, eventId, {
          conclusion: '演示再次处理（测试）',
          passed: true,
          draft: false,
        });
        expect(again.statusCode).toBe(409);
        expect(again.body.code).toBe('EVENT_ALREADY_COMPLETED');
      });
    });

    it('验收5：全部/未处理/已处理筛选、按生成日筛选、类别勾改后列表回显', async () => {
      await withEventApp(database, 'event_list', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const first = await approveNotice(ctx, projectId, '2026-04-08');
        const second = await approveNotice(ctx, projectId, '2026-04-09', {
          ...NOTICE_FORM,
          reason: '演示第二条事由（测试）',
          isQuality: false,
          isSafety: true,
        });
        const third = await approveNotice(ctx, projectId, '2026-04-10', {
          ...NOTICE_FORM,
          reason: '演示第三条事由（测试）',
        });

        await ctx.db.query(
          `UPDATE project_events SET created_at = '2026-01-05T02:00:00Z' WHERE id = $1`,
          [first.eventId],
        );
        await ctx.db.query(
          `UPDATE project_events SET created_at = '2026-01-06T02:00:00Z' WHERE id = $1`,
          [second.eventId],
        );
        expect(
          (await handleEvent(ctx, ctx.tokens.inspector, projectId, first.eventId, {
            conclusion: '演示已完成（测试）',
            passed: true,
            draft: false,
          })).statusCode,
        ).toBe(200);
        expect(
          (await handleEvent(ctx, ctx.tokens.inspector, projectId, second.eventId, {
            conclusion: '演示未通过（测试）',
            passed: false,
            draft: false,
          })).statusCode,
        ).toBe(200);

        const all = await listEvents(ctx, ctx.tokens.inspector, projectId, 'filter=all&page=1&pageSize=10');
        expect(all.statusCode).toBe(200);
        expect(all.body.total).toBe(3);

        const pending = await listEvents(
          ctx,
          ctx.tokens.inspector,
          projectId,
          'filter=pending&page=1&pageSize=10',
        );
        expect(pending.body.total).toBe(1);
        expect(pending.body.items.map((item) => item.id)).toEqual([third.eventId]);

        const handled = await listEvents(
          ctx,
          ctx.tokens.inspector,
          projectId,
          'filter=handled&page=1&pageSize=10',
        );
        expect(handled.body.total).toBe(2);
        expect(handled.body.items.map((item) => item.status).sort()).toEqual([1, 2]);

        const direct = await listEvents(ctx, ctx.tokens.inspector, projectId, 'filter=direct&page=1&pageSize=10');
        expect(direct.body.total).toBe(2);
        expect(direct.body.items.map((item) => item.id).sort()).toEqual([second.eventId, third.eventId].sort());

        const byDate = await listEvents(
          ctx,
          ctx.tokens.inspector,
          projectId,
          'date=2026-01-05&filter=all&page=1&pageSize=10',
        );
        expect(byDate.body.total).toBe(1);
        expect(byDate.body.items[0]?.id).toBe(first.eventId);

        const updateType = await ctx.handle.app.inject({
          method: 'PATCH',
          url: eventsPath(projectId, `/${third.eventId}/type`),
          headers: auth(ctx.tokens.inspector),
          payload: { isQuality: false, isSafety: true },
        });
        expect(updateType.statusCode).toBe(200);
        expect(updateType.json<EventItem>()).toMatchObject({ isQuality: false, isSafety: true });

        const afterUpdate = await listEvents(
          ctx,
          ctx.tokens.inspector,
          projectId,
          'filter=all&page=1&pageSize=10',
        );
        const reloaded = afterUpdate.body.items.find((item) => item.id === third.eventId);
        expect(reloaded?.isQuality).toBe(false);
        expect(reloaded?.isSafety).toBe(true);
        const formStill = await ctx.db.query<{ is_quality: boolean; is_safety: boolean }>(
          `SELECT is_quality, is_safety FROM notice_contact_forms WHERE id = $1`,
          [third.formId],
        );
        expect(formStill.rows[0]).toEqual({ is_quality: true, is_safety: false });
      });
    });

    it('验收6：首页显示「已完成/总数份」，两项都勾计入两边，联系单与暂存/不通过不计', async () => {
      await withEventApp(database, 'home_counts', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const tenantId = ctx.fixture.tenantA.tenantId;

        const safetyPending = await insertNoticeRecord(ctx, {
          tenantId,
          projectId,
          recordDate: '2026-05-01',
          recordStatus: 'submitted',
          kind: 'notice',
          approvalStatus: 'pending',
          isQuality: false,
          isSafety: true,
        });
        const safetyCompleted = await insertNoticeRecord(ctx, {
          tenantId,
          projectId,
          recordDate: '2026-05-02',
          recordStatus: 'submitted',
          kind: 'notice',
          approvalStatus: 'approved',
          isQuality: false,
          isSafety: true,
        });
        const safetyFailed = await insertNoticeRecord(ctx, {
          tenantId,
          projectId,
          recordDate: '2026-05-03',
          recordStatus: 'submitted',
          kind: 'notice',
          approvalStatus: 'approved',
          isQuality: false,
          isSafety: true,
        });
        const qualityRejected = await insertNoticeRecord(ctx, {
          tenantId,
          projectId,
          recordDate: '2026-05-04',
          recordStatus: 'submitted',
          kind: 'notice',
          approvalStatus: 'rejected',
          isQuality: true,
          isSafety: false,
        });
        const draftSafety = await insertNoticeRecord(ctx, {
          tenantId,
          projectId,
          recordDate: '2026-05-05',
          recordStatus: 'draft',
          kind: 'notice',
          approvalStatus: 'approved',
          isQuality: false,
          isSafety: true,
        });
        const contact = await insertNoticeRecord(ctx, {
          tenantId,
          projectId,
          recordDate: '2026-05-06',
          recordStatus: 'submitted',
          kind: 'contact_form',
          approvalStatus: 'approved',
          isQuality: true,
          isSafety: true,
        });

        await insertEvent(ctx, {
          tenantId,
          projectId,
          sourceId: safetyCompleted.formId,
          status: 1,
          isQuality: false,
          isSafety: true,
        });
        await insertEvent(ctx, {
          tenantId,
          projectId,
          sourceId: safetyFailed.formId,
          status: 2,
          isQuality: false,
          isSafety: true,
        });
        await insertEvent(ctx, {
          tenantId,
          projectId,
          sourceId: qualityRejected.formId,
          status: 1,
          isQuality: true,
          isSafety: false,
        });
        await insertEvent(ctx, {
          tenantId,
          projectId,
          sourceId: draftSafety.formId,
          status: 1,
          isQuality: false,
          isSafety: true,
        });
        await insertEvent(ctx, {
          tenantId,
          projectId,
          sourceId: contact.formId,
          status: 1,
          isQuality: true,
          isSafety: true,
        });

        // 乙公司项目里也有一张已完成的安全通知单：不得计入甲公司项目首页。
        const tenantBNotice = await insertNoticeRecord(ctx, {
          tenantId: ctx.fixture.tenantB.tenantId,
          projectId: ctx.fixture.tenantB.projectId,
          recordDate: '2026-05-08',
          recordStatus: 'submitted',
          kind: 'notice',
          approvalStatus: 'approved',
          isQuality: false,
          isSafety: true,
        });
        await insertEvent(ctx, {
          tenantId: ctx.fixture.tenantB.tenantId,
          projectId: ctx.fixture.tenantB.projectId,
          sourceId: tenantBNotice.formId,
          status: 1,
          isQuality: false,
          isSafety: true,
        });

        const home = await ctx.handle.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/home`,
          headers: auth(ctx.tokens.chief),
        });
        expect(home.statusCode).toBe(200);
        const body = home.json<HomeBody>();
        expect(body.dailyWork.items.find((item) => item.key === 'safetyNotice')).toMatchObject({
          notice: { pending: 1, approved: 2 },
        });
        expect(body.dailyWork.items.map((item) => [item.key, item.value, item.pending])).toEqual([
          ['log', `0/${body.constructionProgress.constructedDays}天`, false],
          ['safetyLog', `0/${body.constructionProgress.constructedDays}天`, false],
          ['weekly', '0份', false],
          ['monthly', '0份', false],
          ['periodic', '0份', false],
          ['qualityNotice', '0/0份', false],
          ['safetyNotice', '1/3份', false],
          ['specialCheck', '0次', false],
          ['externalCheck', '0次', false],
        ]);

        const both = await insertNoticeRecord(ctx, {
          tenantId,
          projectId,
          recordDate: '2026-05-07',
          recordStatus: 'submitted',
          kind: 'notice',
          approvalStatus: 'approved',
          isQuality: true,
          isSafety: true,
        });
        await insertEvent(ctx, {
          tenantId,
          projectId,
          sourceId: both.formId,
          status: 1,
          isQuality: true,
          isSafety: true,
        });

        const homeAgain = await ctx.handle.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/home`,
          headers: auth(ctx.tokens.chief),
        });
        const again = homeAgain.json<HomeBody>();
        const values = Object.fromEntries(again.dailyWork.items.map((item) => [item.key, item.value]));
        expect(values.qualityNotice).toBe('1/1份');
        expect(values.safetyNotice).toBe('2/4份');
        expect(values.weekly).toBe('0份');
        expect(values.monthly).toBe('0份');
        expect(values.specialCheck).toBe('0次');
        expect(values.externalCheck).toBe('0次');
        expect(safetyPending.formId).toBeTruthy();
      });
    });

    it('验收7：已通过单据直接改 409；记录保存不带 notice 时成功且单据保持 approved', async () => {
      await withEventApp(database, 'decided_record', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const created = await createRecord(ctx, ctx.tokens.inspector, projectId, {
          action: 'submit',
          recordDate: '2026-06-01',
          notice: NOTICE_FORM,
        });
        const formId = created.notice!.id;
        expect((await decide(ctx, ctx.tokens.chief, projectId, formId, 'approved')).statusCode).toBe(200);

        const direct = await ctx.handle.app.inject({
          method: 'PATCH',
          url: `${recordsPath(projectId)}/${created.id}`,
          headers: auth(ctx.tokens.chief),
          payload: {
            recordDate: '2026-06-01',
            content: { weatherOk: true },
            action: 'submit',
            notice: { ...NOTICE_FORM, reason: '演示试图修改已审批单据（测试）' },
          },
        });
        expect(direct.statusCode).toBe(409);
        expect(direct.json<{ code: string }>().code).toBe('NOTICE_ALREADY_DECIDED');

        const withoutNotice = await ctx.handle.app.inject({
          method: 'PATCH',
          url: `${recordsPath(projectId)}/${created.id}`,
          headers: auth(ctx.tokens.chief),
          payload: {
            recordDate: '2026-06-02',
            content: { weatherOk: true },
            action: 'submit',
          },
        });
        expect(withoutNotice.statusCode).toBe(200);
        const body = withoutNotice.json<RecordBody>();
        expect(body.status).toBe('submitted');
        expect(body.notice?.approvalStatus).toBe('approved');
        expect(body.notice?.reason).toBe(NOTICE_FORM.reason);

        const persisted = await ctx.db.query<{ record_date: string }>(
          `SELECT record_date::text AS record_date FROM daily_records WHERE id = $1`,
          [created.id],
        );
        expect(persisted.rows[0]?.record_date).toBe('2026-06-02');
      });
    });

    it('验收8：即时审批与事件的双向权限，跨项目/跨公司互相看不到也操作不了', async () => {
      await withEventApp(database, 'event_isolation', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const projectB = ctx.fixture.tenantA.projectBId;
        const projectTenantB = ctx.fixture.tenantB.projectId;

        const recordA = await createRecord(ctx, ctx.tokens.chief, projectA, {
          action: 'submit',
          recordDate: '2026-07-01',
          notice: NOTICE_FORM,
        });
        const recordB = await createRecord(ctx, ctx.tokens.chief, projectB, {
          action: 'submit',
          recordDate: '2026-07-02',
          notice: { ...NOTICE_FORM, reason: '演示项目乙事由（测试）' },
        });
        const recordTenantB = await createRecord(ctx, ctx.tokens.adminB, projectTenantB, {
          action: 'submit',
          recordDate: '2026-07-03',
          notice: { ...NOTICE_FORM, reason: '演示乙公司事由（测试）' },
        });
        const approvedA = await decide(ctx, ctx.tokens.chief, projectA, recordA.notice!.id, 'approved');
        expect(approvedA.statusCode).toBe(200);
        const approvedB = await decide(ctx, ctx.tokens.chief, projectB, recordB.notice!.id, 'approved');
        expect(approvedB.statusCode).toBe(200);
        const approvedTenantB = await decide(
          ctx,
          ctx.tokens.adminB,
          projectTenantB,
          recordTenantB.notice!.id,
          'approved',
        );
        expect(approvedTenantB.statusCode).toBe(200);

        // 没有审批权限的角色看不到即时审批。
        for (const token of [
          ctx.tokens.prof,
          ctx.tokens.inspector,
          ctx.tokens.extAuthority,
          ctx.tokens.extContractor,
        ]) {
          const denied = await ctx.handle.app.inject({
            method: 'GET',
            url: instantPath(projectA),
            headers: auth(token),
          });
          expect(denied.statusCode).toBe(403);
          expect(denied.json<{ code: string }>().code).toBe('FORBIDDEN');
        }
        // 跨公司读即时审批 403。
        const crossCompanyInstant = await ctx.handle.app.inject({
          method: 'GET',
          url: instantPath(projectA),
          headers: auth(ctx.tokens.adminB),
        });
        expect(crossCompanyInstant.statusCode).toBe(403);

        // 跨项目读即时审批：总监同时属于甲、乙，但两边各自只看到自己的单据。
        const pendingA = await listInstant(ctx, ctx.tokens.chief, projectA);
        expect(pendingA.items).toEqual([]);
        const pendingB = await listInstant(ctx, ctx.tokens.chief, projectB);
        expect(pendingB.items).toEqual([]);
        // 项目乙的另一张待审批单据在项目甲下按 id 决定 → 404。
        const otherPending = await createRecord(ctx, ctx.tokens.chief, projectB, {
          action: 'submit',
          recordDate: '2026-07-04',
          notice: { ...NOTICE_FORM, reason: '演示项目乙待审批（测试）' },
        });
        const crossProjectDecide = await decide(
          ctx,
          ctx.tokens.chief,
          projectA,
          otherPending.notice!.id,
          'approved',
        );
        expect(crossProjectDecide.statusCode).toBe(404);
        expect(crossProjectDecide.body.code).toBe('APPROVAL_TARGET_NOT_FOUND');

        // 事件列表：外部只读角色能看；施工单位 403；跨公司 403。
        const extView = await listEvents(
          ctx,
          ctx.tokens.extAuthority,
          projectA,
          'filter=all&page=1&pageSize=10',
        );
        expect(extView.statusCode).toBe(200);
        expect(extView.body.total).toBe(1);
        const ownerView = await listEvents(
          ctx,
          ctx.tokens.extOwner,
          projectA,
          'filter=all&page=1&pageSize=10',
        );
        expect(ownerView.statusCode).toBe(200);
        const contractorView = await listEvents(
          ctx,
          ctx.tokens.extContractor,
          projectA,
          'filter=all&page=1&pageSize=10',
        );
        expect(contractorView.statusCode).toBe(403);
        const crossCompanyEvents = await listEvents(
          ctx,
          ctx.tokens.adminB,
          projectA,
          'filter=all&page=1&pageSize=10',
        );
        expect(crossCompanyEvents.statusCode).toBe(403);

        // 项目乙的事件：总监在甲看不到，按 id 查详情/改类别/处理都 404。
        const eventBId = approvedB.body.eventId!;
        const listA = await listEvents(
          ctx,
          ctx.tokens.chief,
          projectA,
          'filter=all&page=1&pageSize=10',
        );
        expect(listA.body.items.map((item) => item.id)).toEqual([approvedA.body.eventId]);
        const listB = await listEvents(
          ctx,
          ctx.tokens.chief,
          projectB,
          'filter=all&page=1&pageSize=10',
        );
        expect(listB.body.items.map((item) => item.id)).toEqual([eventBId]);

        const crossProjectDetail = await ctx.handle.app.inject({
          method: 'GET',
          url: eventsPath(projectA, `/${eventBId}`),
          headers: auth(ctx.tokens.chief),
        });
        expect(crossProjectDetail.statusCode).toBe(404);
        expect(crossProjectDetail.json<{ code: string }>().code).toBe('EVENT_NOT_FOUND');
        const crossProjectType = await ctx.handle.app.inject({
          method: 'PATCH',
          url: eventsPath(projectA, `/${eventBId}/type`),
          headers: auth(ctx.tokens.chief),
          payload: { isQuality: true, isSafety: true },
        });
        expect(crossProjectType.statusCode).toBe(404);
        const crossProjectHandle = await handleEvent(ctx, ctx.tokens.chief, projectA, eventBId, {
          conclusion: '演示跨项目处理（测试）',
          passed: true,
          draft: false,
        });
        expect(crossProjectHandle.statusCode).toBe(404);

        // 跨公司事件按 id 也拿不到。
        const crossTenantDetail = await ctx.handle.app.inject({
          method: 'GET',
          url: eventsPath(projectA, `/${approvedTenantB.body.eventId}`),
          headers: auth(ctx.tokens.chief),
        });
        expect(crossTenantDetail.statusCode).toBe(404);

        // 外部只读角色能看详情，但不能改类别、不能处理。
        const extDetail = await ctx.handle.app.inject({
          method: 'GET',
          url: eventsPath(projectA, `/${approvedA.body.eventId}`),
          headers: auth(ctx.tokens.extAuthority),
        });
        expect(extDetail.statusCode).toBe(200);
        const extType = await ctx.handle.app.inject({
          method: 'PATCH',
          url: eventsPath(projectA, `/${approvedA.body.eventId}/type`),
          headers: auth(ctx.tokens.extAuthority),
          payload: { isQuality: false, isSafety: true },
        });
        expect(extType.statusCode).toBe(403);
        const extHandle = await handleEvent(ctx, ctx.tokens.extAuthority, projectA, approvedA.body.eventId!, {
          conclusion: '演示外部处理（测试）',
          passed: true,
          draft: false,
        });
        expect(extHandle.statusCode).toBe(403);
        const contractorDetail = await ctx.handle.app.inject({
          method: 'GET',
          url: eventsPath(projectA, `/${approvedA.body.eventId}`),
          headers: auth(ctx.tokens.extContractor),
        });
        expect(contractorDetail.statusCode).toBe(403);

        // 监理员能处理事件。
        const inspectorHandle = await handleEvent(
          ctx,
          ctx.tokens.inspector,
          projectA,
          approvedA.body.eventId!,
          { conclusion: '演示监理员处理（测试）', passed: true, draft: false },
        );
        expect(inspectorHandle.statusCode).toBe(200);
        expect(inspectorHandle.body.status).toBe(1);
      });
    });

    it('验收9：事件写入注入失败时，单据状态与审批日志一起回滚', async () => {
      await withEventApp(
        database,
        'event_rollback',
        async (ctx) => {
          const projectId = ctx.fixture.tenantA.projectAId;
          const record = await createRecord(ctx, ctx.tokens.chief, projectId, {
            action: 'submit',
            recordDate: '2026-08-01',
            notice: NOTICE_FORM,
          });

          const failed = await decide(
            ctx,
            ctx.tokens.chief,
            projectId,
            record.notice!.id,
            'approved',
          );
          expect(failed.statusCode).toBe(500);

          const form = await ctx.db.query<{ approval_status: string }>(
            `SELECT approval_status FROM notice_contact_forms WHERE id = $1`,
            [record.notice!.id],
          );
          expect(form.rows[0]?.approval_status).toBe('pending');
          const logs = await ctx.db.query<{ total: number }>(
            `SELECT count(*)::int AS total FROM approval_logs
             WHERE tenant_id = $1 AND project_id = $2 AND target_id = $3`,
            [ctx.fixture.tenantA.tenantId, projectId, record.notice!.id],
          );
          expect(logs.rows[0]?.total).toBe(0);
          const events = await ctx.db.query<{ total: number }>(
            `SELECT count(*)::int AS total FROM project_events WHERE source_id = $1`,
            [record.notice!.id],
          );
          expect(events.rows[0]?.total).toBe(0);
        },
        (base) => {
          const wrap = (target: Db): Db => ({
            query: async (sql, params) => {
              if (sql.includes('INSERT INTO project_events')) {
                throw new Error('测试注入：事件写入失败');
              }
              return target.query(sql, params);
            },
            transaction: (fn) => target.transaction((tx) => fn(wrap(tx))),
            close: () => target.close(),
          });
          return wrap(base);
        },
      );
    });
  });
});
