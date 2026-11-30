/**
 * F-64 通知单 / 工作联系单「上传图片」集成用例（真实数据库）。
 *
 * 覆盖验收表 1～11：上传暂存与保存回显、编辑替换、选「否」/删除记录级联、
 * 已审批单据 409、他人/别项目/别单据/槽位不符的 id 整笔回滚、第 10 张、
 * 扩展名与文件头不符/超大/空文件、响应头、双向权限与跨项目跨公司隔离、
 * 删除暂存、暂存清理命令与孤儿清理认得新表。验收 12 由 F-56/F-59 原有用例保证。
 */

import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { addProjectMember } from '../data/project-members.ts';
import { findProjectById } from '../data/projects.ts';
import { findRecordAttachmentById } from '../data/record-attachments.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import { findActiveTenantMemberForUser } from '../data/tenant-access.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import { type DatabaseSuite, registerDatabaseSuite, runCli } from '../db/test-support.ts';
import {
  DEFAULT_FILE_BATCH_MAX_BYTES,
  DEFAULT_FILE_MAX_BYTES,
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
  FILE_STORAGE_DIR: tmpdir(),
  FILE_MAX_BYTES: DEFAULT_FILE_MAX_BYTES,
  FILE_BATCH_MAX_BYTES: DEFAULT_FILE_BATCH_MAX_BYTES,
};

const ALL_TENANT_PERMISSIONS: readonly string[] = [...TENANT_PERMISSION_CODES];

const JPG_CONTENT = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PNG_CONTENT = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const EXE_CONTENT = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);

type Slot = 'contact_form_image' | 'notice_image';

interface UploadBody {
  readonly id: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly createdAt: string;
  readonly code?: string;
}

interface ImageBody {
  readonly id: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly createdAt: string;
}

interface FormBody {
  readonly id: string;
  readonly approvalStatus: string;
  readonly images: ImageBody[];
}

interface RecordBody {
  readonly id: string;
  readonly contactForm: FormBody | null;
  readonly notice: FormBody | null;
  readonly code?: string;
}

interface AttachmentContext {
  readonly db: Db;
  readonly app: ReturnType<typeof buildApp>['app'];
  readonly fixture: AccessFixture;
  readonly storageDir: string;
  readonly url: string;
  readonly tokens: {
    readonly adminA: string;
    readonly adminB: string;
    readonly chief: string;
    readonly inspector: string;
    readonly extAuthority: string;
    readonly extOwner: string;
    readonly extContractor: string;
  };
}

const CONTACT_FORM = {
  processingTime: '2026-04-01',
  recipient: '演示建设单位（测试）',
  cc: null,
  reason: '演示联系事由（测试）',
  content: '演示联系内容（测试）',
  archive: false,
  isQuality: false,
  isSafety: true,
};

const NOTICE_FORM = {
  processingTime: '2026-04-02',
  recipient: '演示施工单位（测试）',
  cc: '演示建设单位（测试）',
  reason: '演示通知事由（测试）',
  content: '演示通知内容（测试）',
  archive: true,
  isQuality: true,
  isSafety: false,
};

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function recordsPath(projectId: string): string {
  return `/projects/${projectId}/records`;
}

function attachmentsPath(projectId: string, suffix = ''): string {
  return `/projects/${projectId}/record-attachments${suffix}`;
}

const RECORD_PAYLOAD = {
  groupCode: 'construction',
  subType: 'environment',
  recordDate: '2026-04-01',
  content: { weatherOk: true },
  action: 'draft',
};

function buildMultipart(file: {
  readonly fileName: string;
  readonly content: Buffer;
}): { readonly payload: Buffer; readonly headers: Record<string, string> } {
  const boundary = `----mengine-f64-${randomUUID()}`;
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.fileName}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
      'utf8',
    ),
    file.content,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ]);
  return {
    payload,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}

async function listFilesRecursive(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return [];
    }
    throw error;
  }
  const files: string[] = [];
  for (const entry of entries) {
    const child = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listFilesRecursive(child)));
    else files.push(child);
  }
  return files;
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

async function withAttachmentApp(
  database: DatabaseSuite,
  suffix: string,
  fn: (context: AttachmentContext) => Promise<void>,
  options: {
    readonly fileMaxBytes?: number;
    readonly wrapAppDb?: (db: Db) => Db;
  } = {},
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  const storageDir = await mkdtemp(path.join(tmpdir(), `mengine-f64-${suffix}-`));

  const db = createDb(url);
  const handle = buildApp({
    env: {
      ...BASE_ENV,
      FILE_STORAGE_DIR: storageDir,
      ...(options.fileMaxBytes === undefined ? {} : { FILE_MAX_BYTES: options.fileMaxBytes }),
    },
    db: options.wrapAppDb?.(db) ?? db,
    sink: { write: () => {} },
  });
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
    // 同一总监同时是两个项目的总监：用于跨项目直链 404。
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
      app: handle.app,
      fixture,
      storageDir,
      url,
      tokens: {
        adminA: await loginToken(handle.app, fixture.tenantA.ownerPhone),
        adminB: await loginToken(handle.app, fixture.users.otherTenantAdmin.phone),
        chief: await loginToken(handle.app, fixture.users.chief.phone),
        inspector: await loginToken(handle.app, fixture.users.inspectorStaff.phone),
        extAuthority: await loginToken(handle.app, fixture.users.extAuthority.phone),
        extOwner: await loginToken(handle.app, fixture.users.extOwner.phone),
        extContractor: await loginToken(handle.app, fixture.users.extContractor.phone),
      },
    });
  } finally {
    await handle.app.close();
    await handle.database.close();
    await db.close();
    await rm(storageDir, { recursive: true, force: true });
    await dropSchema(database.config.migrationUrl, schema);
  }
}

async function upload(
  ctx: AttachmentContext,
  token: string,
  projectId: string,
  slot: Slot,
  file: { readonly fileName: string; readonly content: Buffer },
): Promise<{ statusCode: number; body: UploadBody }> {
  const { payload, headers } = buildMultipart(file);
  const response = await ctx.app.inject({
    method: 'POST',
    url: `${attachmentsPath(projectId)}?slot=${slot}`,
    headers: { ...auth(token), ...headers },
    payload,
  });
  return { statusCode: response.statusCode, body: response.json() };
}

async function uploadJpg(
  ctx: AttachmentContext,
  token: string,
  projectId: string,
  slot: Slot,
  name: string,
): Promise<UploadBody> {
  const result = await upload(ctx, token, projectId, slot, { fileName: name, content: JPG_CONTENT });
  expect(result.statusCode).toBe(201);
  return result.body;
}

async function createRecord(
  ctx: AttachmentContext,
  token: string,
  projectId: string,
  payload: Record<string, unknown>,
): Promise<RecordBody> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: recordsPath(projectId),
    headers: auth(token),
    payload,
  });
  expect(response.statusCode).toBe(201);
  return response.json();
}

async function getRecord(
  ctx: AttachmentContext,
  token: string,
  projectId: string,
  recordId: string,
): Promise<RecordBody> {
  const response = await ctx.app.inject({
    method: 'GET',
    url: `${recordsPath(projectId)}/${recordId}`,
    headers: auth(token),
  });
  expect(response.statusCode).toBe(200);
  return response.json();
}

async function countAttachments(db: Db, projectId: string): Promise<number> {
  const result = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM record_attachments WHERE project_id = $1`,
    [projectId],
  );
  return result.rows[0]?.total ?? 0;
}

async function countRecords(db: Db, projectId: string): Promise<number> {
  const result = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM daily_records WHERE project_id = $1`,
    [projectId],
  );
  return result.rows[0]?.total ?? 0;
}

describe('F-64 单据图片', () => {
  registerDatabaseSuite('每日记录单据图片', (database: DatabaseSuite) => {
    it('验收1：联系单 2 张 jpg、通知单 1 张 png，保存后详情回显且库里转正', async () => {
      await withAttachmentApp(database, 'create', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const contact1 = await uploadJpg(ctx, ctx.tokens.inspector, projectId, 'contact_form_image', '演示联系图片甲（测试）.jpg');
        const contact2 = await uploadJpg(ctx, ctx.tokens.inspector, projectId, 'contact_form_image', '演示联系图片乙（测试）.jpg');
        const notice = await upload(ctx, ctx.tokens.inspector, projectId, 'notice_image', {
          fileName: '演示通知图片（测试）.png',
          content: PNG_CONTENT,
        });
        expect(notice.statusCode).toBe(201);
        expect(notice.body).toMatchObject({
          fileName: '演示通知图片（测试）.png',
          sizeBytes: PNG_CONTENT.length,
        });

        const created = await createRecord(ctx, ctx.tokens.inspector, projectId, {
          ...RECORD_PAYLOAD,
          contactForm: { ...CONTACT_FORM, imageIds: [contact1.id, contact2.id] },
          notice: { ...NOTICE_FORM, imageIds: [notice.body.id] },
        });
        expect(created.contactForm?.images.map((item) => item.fileName)).toEqual([
          '演示联系图片甲（测试）.jpg',
          '演示联系图片乙（测试）.jpg',
        ]);
        expect(created.notice?.images.map((item) => item.fileName)).toEqual([
          '演示通知图片（测试）.png',
        ]);

        const detail = await getRecord(ctx, ctx.tokens.inspector, projectId, created.id);
        expect(detail.contactForm?.images).toHaveLength(2);
        expect(detail.notice?.images).toHaveLength(1);
        expect(detail.notice?.images[0]?.sizeBytes).toBe(PNG_CONTENT.length);

        const rows = await ctx.db.query<{
          slot: string;
          claimed_at: Date | null;
          daily_record_id: string | null;
          notice_contact_form_id: string | null;
        }>(
          `SELECT slot, claimed_at, daily_record_id, notice_contact_form_id
           FROM record_attachments WHERE project_id = $1 ORDER BY slot`,
          [projectId],
        );
        expect(rows.rows).toHaveLength(3);
        for (const row of rows.rows) {
          expect(row.claimed_at).not.toBeNull();
          expect(row.daily_record_id).toBe(created.id);
          expect(row.notice_contact_form_id).not.toBeNull();
        }
        expect(new Set(rows.rows.map((row) => row.slot))).toEqual(
          new Set(['contact_form_image', 'notice_image']),
        );
      });
    });

    it('验收2：编辑通知单去掉 1 张、加 1 张，联系单图片不变', async () => {
      await withAttachmentApp(database, 'edit', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const contactImage = await uploadJpg(ctx, ctx.tokens.chief, projectId, 'contact_form_image', '演示联系图片（测试）.jpg');
        const noticeKeep = await uploadJpg(ctx, ctx.tokens.chief, projectId, 'notice_image', '演示通知保留（测试）.jpg');
        const noticeDrop = await uploadJpg(ctx, ctx.tokens.chief, projectId, 'notice_image', '演示通知移除（测试）.jpg');
        const created = await createRecord(ctx, ctx.tokens.chief, projectId, {
          ...RECORD_PAYLOAD,
          contactForm: { ...CONTACT_FORM, imageIds: [contactImage.id] },
          notice: { ...NOTICE_FORM, imageIds: [noticeKeep.id, noticeDrop.id] },
        });
        expect(created.notice?.images).toHaveLength(2);

        const noticeAdd = await uploadJpg(ctx, ctx.tokens.chief, projectId, 'notice_image', '演示通知新增（测试）.jpg');
        const patch = await ctx.app.inject({
          method: 'PATCH',
          url: `${recordsPath(projectId)}/${created.id}`,
          headers: auth(ctx.tokens.chief),
          payload: {
            recordDate: RECORD_PAYLOAD.recordDate,
            content: RECORD_PAYLOAD.content,
            action: 'draft',
            contactForm: { ...CONTACT_FORM, imageIds: [contactImage.id] },
            notice: { ...NOTICE_FORM, imageIds: [noticeKeep.id, noticeAdd.id] },
          },
        });
        expect(patch.statusCode).toBe(200);
        const body = patch.json<RecordBody>();
        expect(body.notice?.images.map((item) => item.fileName)).toEqual([
          '演示通知保留（测试）.jpg',
          '演示通知新增（测试）.jpg',
        ]);
        expect(body.contactForm?.images.map((item) => item.fileName)).toEqual([
          '演示联系图片（测试）.jpg',
        ]);

        const dropped = await ctx.db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM record_attachments WHERE id = $1`,
          [noticeDrop.id],
        );
        expect(dropped.rows[0]?.total).toBe(0);
        expect(await countAttachments(ctx.db, projectId)).toBe(3);
      });
    });

    it('验收3：单据选「否」与删除记录都级联删除图片行', async () => {
      await withAttachmentApp(database, 'cascade', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const contactImage = await uploadJpg(ctx, ctx.tokens.chief, projectId, 'contact_form_image', '演示联系图片（测试）.jpg');
        const noticeImage = await uploadJpg(ctx, ctx.tokens.chief, projectId, 'notice_image', '演示通知图片（测试）.jpg');
        const created = await createRecord(ctx, ctx.tokens.chief, projectId, {
          ...RECORD_PAYLOAD,
          contactForm: { ...CONTACT_FORM, imageIds: [contactImage.id] },
          notice: { ...NOTICE_FORM, imageIds: [noticeImage.id] },
        });

        const removedForm = await ctx.app.inject({
          method: 'PATCH',
          url: `${recordsPath(projectId)}/${created.id}`,
          headers: auth(ctx.tokens.chief),
          payload: {
            recordDate: RECORD_PAYLOAD.recordDate,
            content: RECORD_PAYLOAD.content,
            action: 'draft',
            contactForm: null,
          },
        });
        expect(removedForm.statusCode).toBe(200);
        const afterForm = await ctx.db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM record_attachments WHERE id = $1`,
          [contactImage.id],
        );
        expect(afterForm.rows[0]?.total).toBe(0);
        const noticeLeft = await ctx.db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM record_attachments WHERE id = $1`,
          [noticeImage.id],
        );
        expect(noticeLeft.rows[0]?.total).toBe(1);

        const deleted = await ctx.app.inject({
          method: 'POST',
          url: `${recordsPath(projectId)}/batch-delete`,
          headers: auth(ctx.tokens.chief),
          payload: { ids: [created.id] },
        });
        expect(deleted.statusCode).toBe(204);
        expect(await countAttachments(ctx.db, projectId)).toBe(0);
      });
    });

    it('验收4：已审批单据带不同 imageIds 提交返回 409，图片不变', async () => {
      await withAttachmentApp(database, 'decided', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const image = await uploadJpg(ctx, ctx.tokens.chief, projectId, 'notice_image', '演示通知图片（测试）.jpg');
        const created = await createRecord(ctx, ctx.tokens.chief, projectId, {
          ...RECORD_PAYLOAD,
          notice: { ...NOTICE_FORM, imageIds: [image.id] },
        });
        await ctx.db.query(
          `UPDATE notice_contact_forms SET approval_status = 'approved'
           WHERE project_id = $1 AND daily_record_id = $2 AND kind = 'notice'`,
          [projectId, created.id],
        );

        const response = await ctx.app.inject({
          method: 'PATCH',
          url: `${recordsPath(projectId)}/${created.id}`,
          headers: auth(ctx.tokens.chief),
          payload: {
            recordDate: RECORD_PAYLOAD.recordDate,
            content: RECORD_PAYLOAD.content,
            action: 'draft',
            notice: { ...NOTICE_FORM, reason: '演示改（测试）', imageIds: [] },
          },
        });
        expect(response.statusCode).toBe(409);
        expect(response.json<{ code: string }>().code).toBe('NOTICE_ALREADY_DECIDED');
        const kept = await ctx.db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM record_attachments
           WHERE notice_contact_form_id IS NOT NULL AND id = $1`,
          [image.id],
        );
        expect(kept.rows[0]?.total).toBe(1);
      });
    });

    it('验收5：别人的暂存、别项目、别单据、槽位不符的 id 一律明确错误并整笔回滚', async () => {
      await withAttachmentApp(database, 'invalid', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const projectB = ctx.fixture.tenantA.projectBId;
        const before = await countRecords(ctx.db, projectA);

        // 别人的暂存 id。
        const othersStaged = await uploadJpg(ctx, ctx.tokens.inspector, projectA, 'contact_form_image', '演示他人暂存（测试）.jpg');
        const stolen = await ctx.app.inject({
          method: 'POST',
          url: recordsPath(projectA),
          headers: auth(ctx.tokens.chief),
          payload: {
            ...RECORD_PAYLOAD,
            contactForm: { ...CONTACT_FORM, imageIds: [othersStaged.id] },
          },
        });
        expect(stolen.statusCode).toBe(400);
        expect(stolen.json<{ code: string }>().code).toBe('RECORD_ATTACHMENT_INVALID');

        // 别项目的 id。
        const projectBImage = await uploadJpg(ctx, ctx.tokens.chief, projectB, 'contact_form_image', '演示别项目（测试）.jpg');
        const crossProject = await ctx.app.inject({
          method: 'POST',
          url: recordsPath(projectA),
          headers: auth(ctx.tokens.chief),
          payload: {
            ...RECORD_PAYLOAD,
            contactForm: { ...CONTACT_FORM, imageIds: [projectBImage.id] },
          },
        });
        expect(crossProject.statusCode).toBe(400);
        expect(crossProject.json<{ code: string }>().code).toBe('RECORD_ATTACHMENT_INVALID');

        // 槽位不符：通知单图片放到联系单。
        const wrongSlot = await uploadJpg(ctx, ctx.tokens.chief, projectA, 'notice_image', '演示槽位不符（测试）.jpg');
        const wrongSlotResponse = await ctx.app.inject({
          method: 'POST',
          url: recordsPath(projectA),
          headers: auth(ctx.tokens.chief),
          payload: {
            ...RECORD_PAYLOAD,
            contactForm: { ...CONTACT_FORM, imageIds: [wrongSlot.id] },
          },
        });
        expect(wrongSlotResponse.statusCode).toBe(400);
        expect(wrongSlotResponse.json<{ code: string }>().code).toBe('RECORD_ATTACHMENT_INVALID');

        // 别单据的已保存 id。
        const otherRecordImage = await uploadJpg(ctx, ctx.tokens.chief, projectA, 'contact_form_image', '演示别单据（测试）.jpg');
        const otherRecord = await createRecord(ctx, ctx.tokens.chief, projectA, {
          ...RECORD_PAYLOAD,
          recordDate: '2026-04-03',
          contactForm: { ...CONTACT_FORM, imageIds: [otherRecordImage.id] },
        });
        expect(otherRecord.contactForm?.images).toHaveLength(1);
        const otherRecordResponse = await ctx.app.inject({
          method: 'POST',
          url: recordsPath(projectA),
          headers: auth(ctx.tokens.chief),
          payload: {
            ...RECORD_PAYLOAD,
            contactForm: { ...CONTACT_FORM, imageIds: [otherRecordImage.id] },
          },
        });
        expect(otherRecordResponse.statusCode).toBe(400);
        expect(otherRecordResponse.json<{ code: string }>().code).toBe('RECORD_ATTACHMENT_INVALID');

        // 以上失败都不落记录，暂存行仍未转正。
        expect(await countRecords(ctx.db, projectA)).toBe(before + 1);
        const staged = await ctx.db.query<{ claimed_at: Date | null }>(
          `SELECT claimed_at FROM record_attachments WHERE id = ANY($1::uuid[])`,
          [[othersStaged.id, projectBImage.id, wrongSlot.id]],
        );
        expect(staged.rows).toHaveLength(3);
        for (const row of staged.rows) expect(row.claimed_at).toBeNull();
      });
    });

    it('验收5b：图片转正写入失败时整条记录回滚，暂存行保持未转正', async () => {
      let failed = false;
      const failOnClaim = (base: Db): Db => {
        const wrap = (target: Db): Db => ({
          query: async (sql, params) => {
            if (!failed && sql.includes('UPDATE record_attachments')) {
              failed = true;
              throw new Error('测试注入：图片转正失败');
            }
            return target.query(sql, params);
          },
          transaction: (fn) => target.transaction((tx) => fn(wrap(tx))),
          close: () => target.close(),
        });
        return wrap(base);
      };
      await withAttachmentApp(database, 'rollback', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const image = await uploadJpg(ctx, ctx.tokens.chief, projectId, 'contact_form_image', '演示联系图片（测试）.jpg');
        const before = await countRecords(ctx.db, projectId);
        const response = await ctx.app.inject({
          method: 'POST',
          url: recordsPath(projectId),
          headers: auth(ctx.tokens.chief),
          payload: {
            ...RECORD_PAYLOAD,
            contactForm: { ...CONTACT_FORM, imageIds: [image.id] },
          },
        });
        expect(response.statusCode).toBe(500);
        expect(failed).toBe(true);
        expect(await countRecords(ctx.db, projectId)).toBe(before);
        const staged = await ctx.db.query<{ claimed_at: Date | null }>(
          `SELECT claimed_at FROM record_attachments WHERE id = $1`,
          [image.id],
        );
        expect(staged.rows[0]?.claimed_at).toBeNull();
      }, { wrapAppDb: failOnClaim });
    });

    it('验收6：第 10 张图片返回 400 明确错误码', async () => {
      await withAttachmentApp(database, 'limit', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const imageIds: string[] = [];
        for (let index = 1; index <= 10; index += 1) {
          const uploaded = await uploadJpg(ctx, ctx.tokens.chief, projectId, 'contact_form_image', `演示图片${index}（测试）.jpg`);
          imageIds.push(uploaded.id);
        }
        const response = await ctx.app.inject({
          method: 'POST',
          url: recordsPath(projectId),
          headers: auth(ctx.tokens.chief),
          payload: {
            ...RECORD_PAYLOAD,
            contactForm: { ...CONTACT_FORM, imageIds },
          },
        });
        expect(response.statusCode).toBe(400);
        expect(response.json<{ code: string }>().code).toBe('RECORD_ATTACHMENT_LIMIT_EXCEEDED');
        expect(await countRecords(ctx.db, projectId)).toBe(0);
      });
    });

    it('验收7：改名的 exe、超大文件、空文件返回 400/413 且无残留文件', async () => {
      await withAttachmentApp(database, 'bad_files', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const renamed = await upload(ctx, ctx.tokens.chief, projectId, 'contact_form_image', {
          fileName: '演示改名图片（测试）.png',
          content: EXE_CONTENT,
        });
        expect(renamed.statusCode).toBe(400);
        expect(renamed.body.code).toBe('FILE_TYPE_NOT_ALLOWED');

        const notImage = await upload(ctx, ctx.tokens.chief, projectId, 'notice_image', {
          fileName: '演示文本（测试）.txt',
          content: Buffer.from('演示（测试）', 'utf8'),
        });
        expect(notImage.statusCode).toBe(400);
        expect(notImage.body.code).toBe('FILE_TYPE_NOT_ALLOWED');

        const empty = await upload(ctx, ctx.tokens.chief, projectId, 'contact_form_image', {
          fileName: '演示空图片（测试）.png',
          content: Buffer.alloc(0),
        });
        expect(empty.statusCode).toBe(400);
        expect(empty.body.code).toBe('INVALID_REQUEST');
        expect(await listFilesRecursive(ctx.storageDir)).toEqual([]);
      }, { fileMaxBytes: 1024 });

      await withAttachmentApp(database, 'too_large', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const result = await upload(ctx, ctx.tokens.chief, projectId, 'contact_form_image', {
          fileName: '演示超大图片（测试）.png',
          content: Buffer.concat([PNG_CONTENT, Buffer.alloc(2048, 0x20)]),
        });
        expect(result.statusCode).toBe(413);
        expect(result.body.code).toBe('FILE_TOO_LARGE');
        expect(await listFilesRecursive(ctx.storageDir)).toEqual([]);
      }, { fileMaxBytes: 1024 });
    });

    it('验收8：预览/下载响应头符合文件安全口径', async () => {
      await withAttachmentApp(database, 'headers', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const image = await upload(ctx, ctx.tokens.chief, projectId, 'notice_image', {
          fileName: '演示图片（测试）.png',
          content: PNG_CONTENT,
        });
        expect(image.statusCode).toBe(201);
        await createRecord(ctx, ctx.tokens.chief, projectId, {
          ...RECORD_PAYLOAD,
          notice: { ...NOTICE_FORM, imageIds: [image.body.id] },
        });

        const download = await ctx.app.inject({
          method: 'GET',
          url: attachmentsPath(projectId, `/${image.body.id}/download`),
          headers: auth(ctx.tokens.inspector),
        });
        expect(download.statusCode).toBe(200);
        expect(download.headers['content-type']).toBe('image/png');
        expect(download.headers['x-content-type-options']).toBe('nosniff');
        const disposition = String(download.headers['content-disposition']);
        expect(disposition.startsWith('attachment;')).toBe(true);
        expect(disposition).toContain("filename*=UTF-8''");
        expect(decodeURIComponent(disposition.split("filename*=UTF-8''")[1] ?? '')).toBe(
          '演示图片（测试）.png',
        );

        const preview = await ctx.app.inject({
          method: 'GET',
          url: attachmentsPath(projectId, `/${image.body.id}/preview`),
          headers: auth(ctx.tokens.inspector),
        });
        expect(preview.statusCode).toBe(200);
        expect(preview.headers['content-type']).toBe('image/png');
        expect(preview.headers['x-content-type-options']).toBe('nosniff');
        expect(preview.headers['content-security-policy']).toBe('sandbox');
        expect(String(preview.headers['content-disposition']).startsWith('inline;')).toBe(true);
      });
    });

    it('验收9：上传/查看双向权限，跨项目跨公司直链 404，暂存行他人 404', async () => {
      await withAttachmentApp(database, 'permissions', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const projectB = ctx.fixture.tenantA.projectBId;
        const staged = await uploadJpg(ctx, ctx.tokens.inspector, projectA, 'contact_form_image', '演示联系图片（测试）.jpg');
        const createWith = await createRecord(ctx, ctx.tokens.inspector, projectA, {
          ...RECORD_PAYLOAD,
          contactForm: { ...CONTACT_FORM, imageIds: [staged.id] },
        });

        // 有权限的监理员/总监能看能下。
        for (const token of [ctx.tokens.inspector, ctx.tokens.chief]) {
          const detail = await getRecord(ctx, token, projectA, createWith.id);
          expect(detail.contactForm?.images.map((item) => item.fileName)).toEqual([
            '演示联系图片（测试）.jpg',
          ]);
          const download = await ctx.app.inject({
            method: 'GET',
            url: attachmentsPath(projectA, `/${staged.id}/download`),
            headers: auth(token),
          });
          expect(download.statusCode).toBe(200);
        }

        // 主管部门、建设单位、施工单位不能上传。
        for (const token of [
          ctx.tokens.extAuthority,
          ctx.tokens.extOwner,
          ctx.tokens.extContractor,
        ]) {
          const denied = await upload(ctx, token, projectA, 'contact_form_image', {
            fileName: '演示无权图片（测试）.jpg',
            content: JPG_CONTENT,
          });
          expect(denied.statusCode).toBe(403);
        }

        // 看不到记录的人直链 404：同公司另一个项目、别的公司。
        const crossProject = await ctx.app.inject({
          method: 'GET',
          url: attachmentsPath(projectB, `/${staged.id}/download`),
          headers: auth(ctx.tokens.chief),
        });
        expect(crossProject.statusCode).toBe(404);
        expect(crossProject.json()).toMatchObject({ code: 'RECORD_ATTACHMENT_NOT_FOUND' });
        const crossCompany = await ctx.app.inject({
          method: 'GET',
          url: attachmentsPath(ctx.fixture.tenantB.projectId, `/${staged.id}/preview`),
          headers: auth(ctx.tokens.adminB),
        });
        expect(crossCompany.statusCode).toBe(404);

        // 仓储层自检：只换租户或只换项目都必须查不到（去掉任一条件下面断言会变红）。
        const tenantAId = ctx.fixture.tenantA.tenantId;
        const tenantBId = ctx.fixture.tenantB.tenantId;
        expect(
          await findRecordAttachmentById(ctx.db, pScope(tenantBId, projectA), staged.id),
        ).toBeNull();
        expect(
          await findRecordAttachmentById(ctx.db, pScope(tenantAId, projectB), staged.id),
        ).toBeNull();
        expect(
          await findRecordAttachmentById(ctx.db, pScope(tenantAId, projectA), staged.id),
        ).toMatchObject({ id: staged.id, fileName: '演示联系图片（测试）.jpg' });

        // 暂存行他人直链 404。
        const otherStaged = await uploadJpg(ctx, ctx.tokens.chief, projectA, 'contact_form_image', '演示暂存（测试）.jpg');
        const stagedByOther = await ctx.app.inject({
          method: 'GET',
          url: attachmentsPath(projectA, `/${otherStaged.id}/preview`),
          headers: auth(ctx.tokens.inspector),
        });
        expect(stagedByOther.statusCode).toBe(404);
      });
    });

    it('验收10：本人暂存可删；已保存、他人的暂存一律 404', async () => {
      await withAttachmentApp(database, 'delete', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const own = await uploadJpg(ctx, ctx.tokens.chief, projectId, 'contact_form_image', '演示本人暂存（测试）.jpg');
        const file = await ctx.db.query<{ storage_key: string }>(
          `SELECT storage_key FROM record_attachments WHERE id = $1`,
          [own.id],
        );
        const storageKey = file.rows[0]?.storage_key;
        if (storageKey === undefined) throw new Error('暂存行不存在');
        expect((await stat(path.join(ctx.storageDir, storageKey))).size).toBe(JPG_CONTENT.length);

        const deleted = await ctx.app.inject({
          method: 'DELETE',
          url: attachmentsPath(projectId, `/${own.id}`),
          headers: auth(ctx.tokens.chief),
        });
        expect(deleted.statusCode).toBe(204);
        expect(await countAttachments(ctx.db, projectId)).toBe(0);
        await expect(stat(path.join(ctx.storageDir, storageKey))).rejects.toMatchObject({
          code: 'ENOENT',
        });

        const saved = await uploadJpg(ctx, ctx.tokens.chief, projectId, 'notice_image', '演示已保存（测试）.jpg');
        await createRecord(ctx, ctx.tokens.chief, projectId, {
          ...RECORD_PAYLOAD,
          notice: { ...NOTICE_FORM, imageIds: [saved.id] },
        });
        const deleteSaved = await ctx.app.inject({
          method: 'DELETE',
          url: attachmentsPath(projectId, `/${saved.id}`),
          headers: auth(ctx.tokens.chief),
        });
        expect(deleteSaved.statusCode).toBe(404);
        expect(deleteSaved.json()).toMatchObject({ code: 'RECORD_ATTACHMENT_NOT_FOUND' });

        const othersStaged = await uploadJpg(ctx, ctx.tokens.inspector, projectId, 'contact_form_image', '演示他人暂存（测试）.jpg');
        const deleteOthers = await ctx.app.inject({
          method: 'DELETE',
          url: attachmentsPath(projectId, `/${othersStaged.id}`),
          headers: auth(ctx.tokens.chief),
        });
        expect(deleteOthers.statusCode).toBe(404);
        expect(deleteOthers.json()).toMatchObject({ code: 'RECORD_ATTACHMENT_NOT_FOUND' });
      });
    });

    it('验收11：清理命令只删超过 24 小时的暂存；孤儿清理不删新表引用的文件', async () => {
      await withAttachmentApp(database, 'cleanup', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const fresh = await uploadJpg(ctx, ctx.tokens.chief, projectId, 'contact_form_image', '演示新暂存（测试）.jpg');
        const expired = await uploadJpg(ctx, ctx.tokens.chief, projectId, 'notice_image', '演示过期暂存（测试）.jpg');
        const kept = await uploadJpg(ctx, ctx.tokens.chief, projectId, 'contact_form_image', '演示已保存（测试）.jpg');
        await createRecord(ctx, ctx.tokens.chief, projectId, {
          ...RECORD_PAYLOAD,
          contactForm: { ...CONTACT_FORM, imageIds: [kept.id] },
        });
        await ctx.db.query(
          `UPDATE record_attachments SET created_at = NOW() - INTERVAL '25 hours' WHERE id = $1`,
          [expired.id],
        );
        const keys = await ctx.db.query<{ id: string; storage_key: string }>(
          `SELECT id, storage_key FROM record_attachments WHERE id = ANY($1::uuid[])`,
          [[fresh.id, expired.id, kept.id]],
        );
        const keyOf = (id: string): string => {
          const key = keys.rows.find((row) => row.id === id)?.storage_key;
          if (key === undefined) throw new Error('存储键不存在');
          return key;
        };
        const expiredKey = keyOf(expired.id);
        const keptKey = keyOf(kept.id);

        // 孤儿清理只认库记录，新表引用的文件不能删。
        const orphanCleanup = await runCli(['event:cleanup-attachments'], {
          DATABASE_URL: ctx.url,
          FILE_STORAGE_DIR: ctx.storageDir,
          APP_ENV: 'test',
        });
        expect(orphanCleanup.code).toBe(0);
        expect((await stat(path.join(ctx.storageDir, keptKey))).size).toBe(JPG_CONTENT.length);
        expect((await stat(path.join(ctx.storageDir, expiredKey))).size).toBe(JPG_CONTENT.length);

        const cleanup = await runCli(['record:cleanup-uploads'], {
          DATABASE_URL: ctx.url,
          FILE_STORAGE_DIR: ctx.storageDir,
          APP_ENV: 'test',
        });
        expect(cleanup.code).toBe(0);
        expect(cleanup.output).toContain('已清理记录图片暂存 1 个');
        await expect(stat(path.join(ctx.storageDir, expiredKey))).rejects.toMatchObject({
          code: 'ENOENT',
        });
        expect((await stat(path.join(ctx.storageDir, keyOf(fresh.id)))).size).toBe(JPG_CONTENT.length);
        expect((await stat(path.join(ctx.storageDir, keptKey))).size).toBe(JPG_CONTENT.length);

        const remaining = await ctx.db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM record_attachments WHERE id = $1`,
          [expired.id],
        );
        expect(remaining.rows[0]?.total).toBe(0);
      });
    });
  });
});