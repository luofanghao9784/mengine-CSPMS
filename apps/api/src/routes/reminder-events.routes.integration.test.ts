/**
 * F-61 每日记录「提醒时间设置」与总监审批通过时生成提醒事件（真实数据库）。
 *
 * 覆盖验收表 1～8、10～12：5 类记录来源的事件名称/内容/类别/提交时间/处理时间、
 * 提醒时间为空不生成、分部工程验收只存字段不生成、暂存/退回不生成、
 * 批量通过同一生成时间、事件插入失败整体回滚、双向权限与跨项目/跨公司隔离、
 * 老记录读改审批正常、来源 CHECK 约束拒绝非法组合。
 */

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { listProjectEvents } from '../data/events.ts';
import { addProjectMember } from '../data/project-members.ts';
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

const QUALITY_INSPECTION = {
  inspectionPart: '演示巡查部位-甲（测试）',
  workName: '演示施工工作-甲（测试）',
  inspectionContent: '主要巡查内容：模板支撑（测试）',
  issues: '存在问题：一处隐患已整改（测试）',
  rectification: '演示整改（测试）',
  reminderTime: '2026-03-05T10:00',
};

const SAFETY_INSPECTION = {
  ...QUALITY_INSPECTION,
  workName: '演示施工工作-安全（测试）',
  rectification: '演示安全整改（测试）',
  reminderTime: '2026-03-06T09:30',
};

const INSPECTION_LOT = {
  workName: '演示检验批（测试）',
  part: '1# 楼 3 层（测试）',
  applicantUnit: '演示报验单位（测试）',
  acceptors: '测试-验收人（演示）',
  acceptedAt: '2026-03-05T09:00',
  result: 'pass',
  rectificationRequirement: '演示检验批整改要求（测试）',
  reminderTime: '2026-03-07T08:00',
};

const SAFETY_ACCEPTANCE = {
  ...INSPECTION_LOT,
  workName: '演示安全验收（测试）',
  rectificationRequirement: '演示安全验收整改要求（测试）',
  reminderTime: '2026-03-08T14:00',
};

const EXTERNAL_SAFETY = {
  reason: '演示外部检查事由-安全（测试）',
  category: 'safety',
  checkUnit: '演示检查单位（测试）',
  checkDate: '2026-03-01',
  record: '演示检查记录（测试）',
  replyDate: '2026-03-08',
};

const EXTERNAL_QUALITY = {
  ...EXTERNAL_SAFETY,
  reason: '演示外部检查事由-质量（测试）',
  category: 'quality',
  replyDate: '2026-03-09',
};

const NOTICE_FORM = {
  processingTime: '2026-03-05',
  recipient: '演示施工单位（测试）',
  cc: null,
  reason: '演示通知事由（测试）',
  content: '演示通知内容（测试）',
  archive: true,
  isQuality: true,
  isSafety: false,
};

interface RecordBody {
  readonly id: string;
  readonly status: string;
  readonly recordDate: string;
  readonly content: Record<string, unknown>;
  readonly submittedAt: string | null;
  readonly notice: { readonly id: string } | null;
}

interface EventItem {
  readonly id: string;
  readonly name: string;
  readonly content: string | null;
  readonly isQuality: boolean;
  readonly isSafety: boolean;
  readonly status: number;
  readonly sourceKind: string;
  readonly submittedAt: string;
  readonly dueAt: string;
  readonly source:
    | { readonly kind: 'record'; readonly groupCode: string; readonly subType: string; readonly recordDate: string }
    | { readonly kind: 'notice' | 'contact_form' };
}

interface EventList {
  readonly items: EventItem[];
  readonly total: number;
}

interface ReminderContext {
  readonly db: Db;
  readonly handle: AppHandle;
  readonly fixture: AccessFixture;
  readonly tokens: {
    readonly chief: string;
    readonly inspector: string;
    readonly extAuthority: string;
    readonly extOwner: string;
    readonly extContractor: string;
    readonly adminB: string;
  };
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

/** 去掉 content 的某个可选字段，模拟未填写提醒时间/回复日期的记录。 */
function omitField(
  content: Readonly<Record<string, unknown>>,
  key: string,
): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...content };
  delete copy[key];
  return copy;
}

function recordsPath(projectId: string, suffix = ''): string {
  return `/projects/${projectId}/records${suffix}`;
}

function approvePath(projectId: string): string {
  return `/projects/${projectId}/approvals/approve`;
}

function eventsPath(projectId: string, suffix = ''): string {
  return `/projects/${projectId}/events${suffix}`;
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

async function withReminderApp(
  database: DatabaseSuite,
  suffix: string,
  fn: (context: ReminderContext) => Promise<void>,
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
    await advanceTo(db, tenantAId, fixture.tenantA.projectAId, adminA.id, 'in_progress');
    await advanceTo(db, tenantAId, fixture.tenantA.projectBId, adminA.id, 'in_progress');
    await advanceTo(db, tenantBId, fixture.tenantB.projectId, adminB.id, 'in_progress');
    // 同一总监同时是项目甲、乙的总监：用于跨项目隔离。
    await addProjectMember(db, pScope(tenantAId, fixture.tenantA.projectBId), {
      tenantMemberId: chief.id,
      position: 'chief_supervisor',
    });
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
  ctx: ReminderContext,
  token: string,
  projectId: string,
  input: {
    readonly groupCode: string;
    readonly subType: string;
    readonly content: Readonly<Record<string, unknown>>;
    readonly action?: 'draft' | 'submit';
    readonly recordDate?: string;
    readonly notice?: typeof NOTICE_FORM;
  },
): Promise<RecordBody> {
  const response = await ctx.handle.app.inject({
    method: 'POST',
    url: recordsPath(projectId),
    headers: auth(token),
    payload: {
      groupCode: input.groupCode,
      subType: input.subType,
      recordDate: input.recordDate ?? '2026-03-05',
      content: input.content,
      action: input.action ?? 'submit',
      ...(input.notice === undefined ? {} : { notice: input.notice }),
    },
  });
  expect(response.statusCode).toBe(201);
  return response.json<RecordBody>();
}

async function updateRecord(
  ctx: ReminderContext,
  token: string,
  projectId: string,
  id: string,
  content: Readonly<Record<string, unknown>>,
): Promise<RecordBody> {
  const response = await ctx.handle.app.inject({
    method: 'PATCH',
    url: recordsPath(projectId, `/${id}`),
    headers: auth(token),
    payload: { recordDate: '2026-03-05', content, action: 'submit' },
  });
  expect(response.statusCode).toBe(200);
  return response.json<RecordBody>();
}

async function approve(
  ctx: ReminderContext,
  token: string,
  projectId: string,
  ids: readonly string[],
): Promise<number> {
  const response = await ctx.handle.app.inject({
    method: 'POST',
    url: approvePath(projectId),
    headers: auth(token),
    payload: { targetType: 'daily_record', ids, expectedStatus: 'submitted' },
  });
  return response.statusCode;
}

async function returnRecord(
  ctx: ReminderContext,
  token: string,
  projectId: string,
  id: string,
): Promise<number> {
  const response = await ctx.handle.app.inject({
    method: 'POST',
    url: `/projects/${projectId}/approvals/return`,
    headers: auth(token),
    payload: {
      targetType: 'daily_record',
      id,
      reason: '演示退回原因（测试）',
      expectedStatus: 'submitted',
    },
  });
  return response.statusCode;
}

async function listEvents(
  ctx: ReminderContext,
  token: string,
  projectId: string,
): Promise<{ statusCode: number; body: EventList & { code?: string } }> {
  const response = await ctx.handle.app.inject({
    method: 'GET',
    url: `${eventsPath(projectId)}?filter=all&page=1&pageSize=20`,
    headers: auth(token),
  });
  return { statusCode: response.statusCode, body: response.json<EventList & { code?: string }>() };
}

interface EventRow {
  id: string;
  name: string;
  content: string | null;
  is_quality: boolean;
  is_safety: boolean;
  status: number;
  source_type: string;
  source_id: string | null;
  source_record_id: string | null;
  submitted_at: Date;
  due_at: Date;
  created_at: Date;
}

async function eventRowsOf(
  ctx: ReminderContext,
  tenantId: string,
  projectId: string,
): Promise<EventRow[]> {
  const result = await ctx.db.query<EventRow>(
    `SELECT id, name, content, is_quality, is_safety, status, source_type, source_id,
            source_record_id, submitted_at, due_at, created_at
     FROM project_events
     WHERE tenant_id = $1 AND project_id = $2
     ORDER BY created_at, id`,
    [tenantId, projectId],
  );
  return [...result.rows];
}

/** 用事件生成时间推导期望名称里的日期，避免依赖运行时的真实日期。 */
function eventNameOf(row: EventRow, prefix: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(row.created_at);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${prefix} ${read('year')}.${read('month')}.${read('day')}`;
}

async function readRecordCreatedAt(
  ctx: ReminderContext,
  tenantId: string,
  projectId: string,
  id: string,
): Promise<Date> {
  const result = await ctx.db.query<{ created_at: Date }>(
    `SELECT created_at FROM daily_records
     WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
    [tenantId, projectId, id],
  );
  const value = result.rows[0]?.created_at;
  if (value === undefined) throw new Error('读取每日记录创建时间失败');
  return value;
}

describe('F-61 每日记录提醒时间与审批生成提醒事件', () => {
  registerDatabaseSuite('每日记录提醒事件', (database: DatabaseSuite) => {
    it('验收1：质量巡视填提醒时间，通过后事件名称/内容/类别/提交与处理时间按立达口径', async () => {
      await withReminderApp(database, 'quality', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const tenantId = ctx.fixture.tenantA.tenantId;

        const record = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'inspection',
          subType: 'quality',
          content: QUALITY_INSPECTION,
        });
        expect(await approve(ctx, ctx.tokens.chief, projectId, [record.id])).toBe(200);

        const rows = await eventRowsOf(ctx, tenantId, projectId);
        expect(rows).toHaveLength(1);
        const row = rows[0]!;
        expect(row.name).toBe(eventNameOf(row, '巡视检查（质量）'));
        expect(row.content).toBe('演示整改（测试）');
        expect(row.is_quality).toBe(true);
        expect(row.is_safety).toBe(false);
        expect(row.status).toBe(0);
        expect(row.source_type).toBe('inspection_quality');
        expect(row.source_id).toBeNull();
        expect(row.source_record_id).toBe(record.id);
        expect(row.submitted_at.toISOString()).toBe(
          (await readRecordCreatedAt(ctx, tenantId, projectId, record.id)).toISOString(),
        );
        expect(row.due_at.toISOString()).toBe('2026-03-05T02:00:00.000Z');

        const detail = await ctx.handle.app.inject({
          method: 'GET',
          url: eventsPath(projectId, `/${row.id}`),
          headers: auth(ctx.tokens.inspector),
        });
        expect(detail.statusCode).toBe(200);
        const body = detail.json<EventItem>();
        expect(body.sourceKind).toBe('inspection_quality');
        expect(body.source).toEqual({
          kind: 'record',
          groupCode: 'inspection',
          subType: 'quality',
          recordDate: '2026-03-05',
        });
        expect(body.submittedAt).toBe(row.submitted_at.toISOString());
        expect(body.dueAt).toBe('2026-03-05T02:00:00.000Z');
      });
    });

    it('验收2：安全巡视、检验批验收、安全验收的名称前缀与类别', async () => {
      await withReminderApp(database, 'prefixes', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const tenantId = ctx.fixture.tenantA.tenantId;

        const safety = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'inspection',
          subType: 'safety',
          content: SAFETY_INSPECTION,
        });
        const lot = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'acceptance',
          subType: 'inspection_lot',
          content: INSPECTION_LOT,
        });
        const acceptance = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'acceptance',
          subType: 'safety',
          content: SAFETY_ACCEPTANCE,
        });
        expect(await approve(ctx, ctx.tokens.chief, projectId, [safety.id, lot.id, acceptance.id]))
          .toBe(200);

        const rows = await eventRowsOf(ctx, tenantId, projectId);
        expect(rows).toHaveLength(3);
        const bySource = new Map(rows.map((row) => [row.source_record_id, row]));

        const safetyRow = bySource.get(safety.id)!;
        expect(safetyRow.source_type).toBe('inspection_safety');
        expect(safetyRow.name).toBe(eventNameOf(safetyRow, '巡视检查（安全）'));
        expect(safetyRow.is_quality).toBe(false);
        expect(safetyRow.is_safety).toBe(true);
        expect(safetyRow.content).toBe('演示安全整改（测试）');
        expect(safetyRow.due_at.toISOString()).toBe('2026-03-06T01:30:00.000Z');

        const lotRow = bySource.get(lot.id)!;
        expect(lotRow.source_type).toBe('acceptance_inspection_lot');
        expect(lotRow.name).toBe(eventNameOf(lotRow, '检验批验收'));
        expect(lotRow.is_quality).toBe(true);
        expect(lotRow.is_safety).toBe(false);
        expect(lotRow.content).toBe('演示检验批整改要求（测试）');
        expect(lotRow.due_at.toISOString()).toBe('2026-03-07T00:00:00.000Z');

        const acceptanceRow = bySource.get(acceptance.id)!;
        expect(acceptanceRow.source_type).toBe('acceptance_safety');
        expect(acceptanceRow.name).toBe(eventNameOf(acceptanceRow, '安全验收'));
        expect(acceptanceRow.is_quality).toBe(false);
        expect(acceptanceRow.is_safety).toBe(true);
        expect(acceptanceRow.content).toBe('演示安全验收整改要求（测试）');
        expect(acceptanceRow.due_at.toISOString()).toBe('2026-03-08T06:00:00.000Z');
      });
    });

    it('验收3：外部检查按记录类别生成，处理时间取回复日期当天 00:00', async () => {
      await withReminderApp(database, 'external', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const tenantId = ctx.fixture.tenantA.tenantId;

        const safety = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'check',
          subType: 'external',
          content: EXTERNAL_SAFETY,
        });
        const quality = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'check',
          subType: 'external',
          content: EXTERNAL_QUALITY,
        });
        expect(await approve(ctx, ctx.tokens.chief, projectId, [safety.id, quality.id])).toBe(200);

        const rows = await eventRowsOf(ctx, tenantId, projectId);
        expect(rows).toHaveLength(2);
        const bySource = new Map(rows.map((row) => [row.source_record_id, row]));

        const safetyRow = bySource.get(safety.id)!;
        expect(safetyRow.source_type).toBe('check_external');
        expect(safetyRow.name).toBe(eventNameOf(safetyRow, '外部检查'));
        expect(safetyRow.content).toBe('演示外部检查事由-安全（测试）');
        expect(safetyRow.is_quality).toBe(false);
        expect(safetyRow.is_safety).toBe(true);
        expect(safetyRow.due_at.toISOString()).toBe('2026-03-07T16:00:00.000Z');

        const qualityRow = bySource.get(quality.id)!;
        expect(qualityRow.is_quality).toBe(true);
        expect(qualityRow.is_safety).toBe(false);
        expect(qualityRow.due_at.toISOString()).toBe('2026-03-08T16:00:00.000Z');
      });
    });

    it('验收4、11：未填提醒时间/回复日期不生成；老记录读改审批正常且不生成', async () => {
      await withReminderApp(database, 'missing_time', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const tenantId = ctx.fixture.tenantA.tenantId;

        const inspection = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'inspection',
          subType: 'quality',
          content: omitField(QUALITY_INSPECTION, 'reminderTime'),
        });
        const external = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'check',
          subType: 'external',
          content: omitField(EXTERNAL_SAFETY, 'replyDate'),
        });
        expect(await approve(ctx, ctx.tokens.chief, projectId, [inspection.id, external.id]))
          .toBe(200);
        expect(await eventRowsOf(ctx, tenantId, projectId)).toHaveLength(0);

        // 老记录（content 里没有 reminderTime）读、改、审批都正常。
        const old = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'inspection',
          subType: 'safety',
          content: {
            inspectionPart: '演示巡查部位-老（测试）',
            workName: '演示施工工作-老（测试）',
            inspectionContent: '演示巡查内容-老（测试）',
            issues: '演示问题-老（测试）',
            rectification: '演示整改-老（测试）',
          },
        });
        const read = await ctx.handle.app.inject({
          method: 'GET',
          url: recordsPath(projectId, `/${old.id}`),
          headers: auth(ctx.tokens.chief),
        });
        expect(read.statusCode).toBe(200);
        expect(read.json<RecordBody>().content['reminderTime']).toBeUndefined();

        const updated = await updateRecord(ctx, ctx.tokens.chief, projectId, old.id, {
          inspectionPart: '演示巡查部位-老（测试）',
          workName: '演示施工工作-老（测试）',
          inspectionContent: '演示巡查内容-老（测试）',
          issues: '演示问题-老（测试）',
          rectification: '演示整改-老已修改（测试）',
        });
        expect(updated.content['reminderTime']).toBeUndefined();
        expect(await approve(ctx, ctx.tokens.chief, projectId, [old.id])).toBe(200);
        expect(await eventRowsOf(ctx, tenantId, projectId)).toHaveLength(0);
      });
    });

    it('验收5：分部工程验收的提醒时间保存并回显，但不生成事件', async () => {
      await withReminderApp(database, 'division', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const tenantId = ctx.fixture.tenantA.tenantId;

        const record = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'acceptance',
          subType: 'division',
          content: SAFETY_ACCEPTANCE,
        });
        const read = await ctx.handle.app.inject({
          method: 'GET',
          url: recordsPath(projectId, `/${record.id}`),
          headers: auth(ctx.tokens.chief),
        });
        expect(read.statusCode).toBe(200);
        expect(read.json<RecordBody>().content['reminderTime']).toBe('2026-03-08T14:00');

        expect(await approve(ctx, ctx.tokens.chief, projectId, [record.id])).toBe(200);
        expect(await eventRowsOf(ctx, tenantId, projectId)).toHaveLength(0);
      });
    });

    it('验收6：暂存、退回不生成；退回后重新提交再通过只生成 1 条', async () => {
      await withReminderApp(database, 'return_flow', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const tenantId = ctx.fixture.tenantA.tenantId;

        await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'inspection',
          subType: 'quality',
          content: QUALITY_INSPECTION,
          action: 'draft',
        });
        expect(await eventRowsOf(ctx, tenantId, projectId)).toHaveLength(0);

        const record = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'inspection',
          subType: 'quality',
          content: QUALITY_INSPECTION,
        });
        expect(await returnRecord(ctx, ctx.tokens.chief, projectId, record.id)).toBe(200);
        expect(await eventRowsOf(ctx, tenantId, projectId)).toHaveLength(0);

        await updateRecord(ctx, ctx.tokens.chief, projectId, record.id, QUALITY_INSPECTION);
        expect(await approve(ctx, ctx.tokens.chief, projectId, [record.id])).toBe(200);
        const rows = await eventRowsOf(ctx, tenantId, projectId);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.source_record_id).toBe(record.id);
      });
    });

    it('验收7：一次批量通过 3 条（2 条有提醒）生成 2 条，生成时间相同', async () => {
      await withReminderApp(database, 'batch', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const tenantId = ctx.fixture.tenantA.tenantId;

        const withReminder = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'inspection',
          subType: 'quality',
          content: QUALITY_INSPECTION,
        });
        const withoutReminder = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'acceptance',
          subType: 'safety',
          content: omitField(SAFETY_ACCEPTANCE, 'reminderTime'),
        });
        const second = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'acceptance',
          subType: 'inspection_lot',
          content: INSPECTION_LOT,
        });
        expect(
          await approve(ctx, ctx.tokens.chief, projectId, [
            withReminder.id,
            withoutReminder.id,
            second.id,
          ]),
        ).toBe(200);

        const rows = await eventRowsOf(ctx, tenantId, projectId);
        expect(rows).toHaveLength(2);
        expect(rows.map((row) => row.source_record_id).sort()).toEqual(
          [withReminder.id, second.id].sort(),
        );
        expect(rows[0]?.created_at.toISOString()).toBe(rows[1]?.created_at.toISOString());
      });
    });

    it('验收8：事件插入注入失败时，记录状态与审批日志一起回滚', async () => {
      await withReminderApp(
        database,
        'rollback',
        async (ctx) => {
          const projectId = ctx.fixture.tenantA.projectAId;
          const tenantId = ctx.fixture.tenantA.tenantId;
          const record = await createRecord(ctx, ctx.tokens.chief, projectId, {
            groupCode: 'inspection',
            subType: 'quality',
            content: QUALITY_INSPECTION,
          });

          expect(await approve(ctx, ctx.tokens.chief, projectId, [record.id])).toBe(500);

          const status = await ctx.db.query<{ status: string }>(
            `SELECT status FROM daily_records
             WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
            [tenantId, projectId, record.id],
          );
          expect(status.rows[0]?.status).toBe('submitted');
          const logs = await ctx.db.query<{ total: number }>(
            `SELECT count(*)::int AS total FROM approval_logs
             WHERE tenant_id = $1 AND project_id = $2 AND target_id = $3`,
            [tenantId, projectId, record.id],
          );
          expect(logs.rows[0]?.total).toBe(0);
          expect(await eventRowsOf(ctx, tenantId, projectId)).toHaveLength(0);
        },
        (base) => {
          const wrap = (target: Db): Db => ({
            query: async (sql, params) => {
              if (sql.includes('INSERT INTO project_events')) {
                throw new Error('测试注入：提醒事件写入失败');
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

    it('验收10：双向权限，跨项目、跨公司互相看不到也操作不了', async () => {
      await withReminderApp(database, 'isolation', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const projectB = ctx.fixture.tenantA.projectBId;
        const projectTenantB = ctx.fixture.tenantB.projectId;

        const recordA = await createRecord(ctx, ctx.tokens.chief, projectA, {
          groupCode: 'inspection',
          subType: 'quality',
          content: QUALITY_INSPECTION,
        });
        const recordB = await createRecord(ctx, ctx.tokens.chief, projectB, {
          groupCode: 'inspection',
          subType: 'quality',
          content: { ...QUALITY_INSPECTION, rectification: '演示项目乙整改（测试）' },
        });
        const recordTenantB = await createRecord(ctx, ctx.tokens.adminB, projectTenantB, {
          groupCode: 'inspection',
          subType: 'quality',
          content: { ...QUALITY_INSPECTION, rectification: '演示乙公司整改（测试）' },
        });
        expect(await approve(ctx, ctx.tokens.chief, projectA, [recordA.id])).toBe(200);
        expect(await approve(ctx, ctx.tokens.chief, projectB, [recordB.id])).toBe(200);
        expect(await approve(ctx, ctx.tokens.adminB, projectTenantB, [recordTenantB.id])).toBe(200);

        // 有权限：监理员能看列表与详情，也能改类别。
        const listA = await listEvents(ctx, ctx.tokens.inspector, projectA);
        expect(listA.statusCode).toBe(200);
        expect(listA.body.total).toBe(1);
        const eventAId = listA.body.items[0]!.id;
        expect(listA.body.items[0]?.source.kind).toBe('record');
        const detailA = await ctx.handle.app.inject({
          method: 'GET',
          url: eventsPath(projectA, `/${eventAId}`),
          headers: auth(ctx.tokens.inspector),
        });
        expect(detailA.statusCode).toBe(200);
        const updateType = await ctx.handle.app.inject({
          method: 'PATCH',
          url: eventsPath(projectA, `/${eventAId}/type`),
          headers: auth(ctx.tokens.inspector),
          payload: { isQuality: false, isSafety: true },
        });
        expect(updateType.statusCode).toBe(200);
        expect(updateType.json<EventItem>()).toMatchObject({ isQuality: false, isSafety: true });

        // 无权限：施工单位列表/详情 403；主管部门、建设单位只读。
        const contractorList = await listEvents(ctx, ctx.tokens.extContractor, projectA);
        expect(contractorList.statusCode).toBe(403);
        expect(contractorList.body.code).toBe('FORBIDDEN');
        const contractorDetail = await ctx.handle.app.inject({
          method: 'GET',
          url: eventsPath(projectA, `/${eventAId}`),
          headers: auth(ctx.tokens.extContractor),
        });
        expect(contractorDetail.statusCode).toBe(403);

        const authorityList = await listEvents(ctx, ctx.tokens.extAuthority, projectA);
        expect(authorityList.statusCode).toBe(200);
        expect(authorityList.body.total).toBe(1);
        const ownerList = await listEvents(ctx, ctx.tokens.extOwner, projectA);
        expect(ownerList.statusCode).toBe(200);
        expect(ownerList.body.total).toBe(1);
        const authorityType = await ctx.handle.app.inject({
          method: 'PATCH',
          url: eventsPath(projectA, `/${eventAId}/type`),
          headers: auth(ctx.tokens.extAuthority),
          payload: { isQuality: true, isSafety: false },
        });
        expect(authorityType.statusCode).toBe(403);
        const authorityHandle = await ctx.handle.app.inject({
          method: 'POST',
          url: eventsPath(projectA, `/${eventAId}/handle`),
          headers: auth(ctx.tokens.extAuthority),
          payload: { conclusion: '演示外部处理（测试）', passed: true, draft: false },
        });
        expect(authorityHandle.statusCode).toBe(403);

        // 跨项目：同一总监在甲只看到甲的，在乙只看到乙的；按 id 跨项目 404。
        const listB = await listEvents(ctx, ctx.tokens.chief, projectB);
        expect(listB.statusCode).toBe(200);
        expect(listB.body.total).toBe(1);
        const eventBId = listB.body.items[0]!.id;
        expect(eventBId).not.toBe(eventAId);
        const crossProjectDetail = await ctx.handle.app.inject({
          method: 'GET',
          url: eventsPath(projectA, `/${eventBId}`),
          headers: auth(ctx.tokens.chief),
        });
        expect(crossProjectDetail.statusCode).toBe(404);
        expect(crossProjectDetail.json<{ code: string }>().code).toBe('EVENT_NOT_FOUND');

        // 跨公司：乙公司管理员读甲公司事件 403。
        const crossCompany = await listEvents(ctx, ctx.tokens.adminB, projectA);
        expect(crossCompany.statusCode).toBe(403);
        expect(crossCompany.body.code).toBe('FORBIDDEN');
        const crossCompanyDetail = await ctx.handle.app.inject({
          method: 'GET',
          url: eventsPath(projectA, `/${eventAId}`),
          headers: auth(ctx.tokens.adminB),
        });
        expect(crossCompanyDetail.statusCode).toBe(403);

        // 乙公司项目里的事件只属于乙公司。
        const tenantBEvents = await eventRowsOf(ctx, ctx.fixture.tenantB.tenantId, projectTenantB);
        expect(tenantBEvents).toHaveLength(1);
        expect(tenantBEvents[0]?.source_record_id).toBe(recordTenantB.id);

        // 仓储层直接拿错租户访问项目甲：tenant_id 条件去掉后这里会变红。
        const crossTenantLookup = await listProjectEvents(
          ctx.db,
          pScope(ctx.fixture.tenantB.tenantId, projectA),
          { filter: 'all', page: 1, pageSize: 20 },
        );
        expect(crossTenantLookup.total).toBe(0);
        expect(crossTenantLookup.items).toEqual([]);
      });
    });

    it('验收12：来源类型与来源列的 CHECK 约束拒绝非法组合', async () => {
      await withReminderApp(database, 'checks', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const tenantId = ctx.fixture.tenantA.tenantId;
        const record = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'inspection',
          subType: 'quality',
          content: QUALITY_INSPECTION,
        });
        const noticeRecord = await createRecord(ctx, ctx.tokens.chief, projectId, {
          groupCode: 'construction',
          subType: 'environment',
          content: { weatherOk: true },
          notice: NOTICE_FORM,
        });
        const formId = noticeRecord.notice?.id;
        if (formId === undefined) throw new Error('创建记录后没有通知单');

        // 通知单来源却带 source_record_id：拒绝（CHECK 23514）。
        await expect(
          ctx.db.query(
            `INSERT INTO project_events
               (tenant_id, project_id, source_type, source_id, source_record_id, name, content,
                submitted_at, due_at)
             VALUES ($1, $2, 'notice', $3, $4, '演示非法事件（测试）', NULL, NOW(), NOW())`,
            [tenantId, projectId, formId, record.id],
          ),
        ).rejects.toMatchObject({ code: '23514' });

        // 记录来源却带 source_id：拒绝（CHECK 23514）。
        await expect(
          ctx.db.query(
            `INSERT INTO project_events
               (tenant_id, project_id, source_type, source_id, source_record_id, name, content,
                submitted_at, due_at)
             VALUES ($1, $2, 'inspection_quality', $3, NULL, '演示非法事件（测试）', NULL, NOW(), NOW())`,
            [tenantId, projectId, record.id],
          ),
        ).rejects.toMatchObject({ code: '23514' });

        // 非法来源类型：拒绝（CHECK 23514）。
        await expect(
          ctx.db.query(
            `INSERT INTO project_events
               (tenant_id, project_id, source_type, source_id, source_record_id, name, content,
                submitted_at, due_at)
             VALUES ($1, $2, 'inspection_hazard', $3, NULL, '演示非法事件（测试）', NULL, NOW(), NOW())`,
            [tenantId, projectId, record.id],
          ),
        ).rejects.toMatchObject({ code: '23514' });
      });
    });
  });
});