/**
 * F-63 事件提醒附件接口集成用例（真实数据库）。
 *
 * 覆盖验收表 1～9：上传回复文件/图片与回显、数量上限、扩展名与文件头不符/超大文件、
 * 已完成事件 409、删除后库与物理文件都删、下载/预览响应头、双向权限与跨项目/跨公司隔离、
 * 并发上传不超上限、清理命令只删无库记录的孤儿文件。验收 10 由原有事件用例保证。
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { findEventAttachmentById } from '../data/event-attachments.ts';
import { addProjectMember } from '../data/project-members.ts';
import { findProjectById } from '../data/projects.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import { findActiveTenantMemberForUser } from '../data/tenant-access.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import { type DatabaseSuite, registerDatabaseSuite, runCli } from '../db/test-support.ts';
import {
  DEFAULT_FILE_BATCH_MAX_BYTES,
  DEFAULT_FILE_MAX_BYTES,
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
  FILE_STORAGE_DIR: tmpdir(),
  FILE_MAX_BYTES: DEFAULT_FILE_MAX_BYTES,
  FILE_BATCH_MAX_BYTES: DEFAULT_FILE_BATCH_MAX_BYTES,
};


const PDF_CONTENT = Buffer.from('%PDF-1.4\n演示回复文件（测试）\n%%EOF\n', 'utf8');
const JPG_CONTENT = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PNG_CONTENT = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const RAR_CONTENT = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00, 0x01]);
const EXE_CONTENT = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);

interface AttachmentBody {
  readonly id: string;
  readonly kind: 'reply_file' | 'image';
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly mimeType: string;
  readonly uploadedAt: string;
}

interface ReplyFile {
  readonly id: string;
  readonly fileName: string;
}

interface ImageItem {
  readonly id: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly mimeType: string;
  readonly uploadedAt: string;
}

interface EventDetailBody {
  readonly id: string;
  readonly status: number;
  readonly replyFiles: ReplyFile[];
  readonly images: ImageItem[];
}

interface EventListBody {
  readonly items: Array<{ readonly id: string; readonly replyFiles: ReplyFile[] }>;
  readonly total: number;
}

interface AttachmentContext {
  readonly db: Db;
  readonly app: AppHandle['app'];
  readonly fixture: AccessFixture;
  readonly storageDir: string;
  readonly url: string;
  readonly tokens: {
    readonly chief: string;
    readonly inspector: string;
    readonly extAuthority: string;
    readonly extOwner: string;
    readonly extContractor: string;
    readonly adminB: string;
  };
}

interface HarnessOptions {
  readonly fileMaxBytes?: number;
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function eventPath(projectId: string, eventId: string, suffix = ''): string {
  return `/projects/${projectId}/events/${eventId}${suffix}`;
}

function attachmentsPath(projectId: string, eventId: string, suffix = ''): string {
  return eventPath(projectId, eventId, `/attachments${suffix}`);
}

interface MultipartFile {
  readonly fileName: string;
  readonly content: Buffer;
  readonly contentType?: string;
}

function buildMultipart(file: MultipartFile): {
  readonly payload: Buffer;
  readonly headers: Record<string, string>;
} {
  const boundary = `----mengine-f63-${randomUUID()}`;
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.fileName}"\r\nContent-Type: ${file.contentType ?? 'application/octet-stream'}\r\n\r\n`,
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

async function withAttachmentApp(
  database: DatabaseSuite,
  suffix: string,
  fn: (context: AttachmentContext) => Promise<void>,
  options: HarnessOptions = {},
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  const storageDir = await mkdtemp(path.join(tmpdir(), `mengine-f63-${suffix}-`));

  const db = createDb(url);
  const handle = buildApp({
    env: {
      ...BASE_ENV,
      FILE_STORAGE_DIR: storageDir,
      ...(options.fileMaxBytes === undefined ? {} : { FILE_MAX_BYTES: options.fileMaxBytes }),
    },
    db,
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
    expect((await findProjectById(db, tScope(tenantAId), fixture.tenantA.projectAId))?.status).toBe('in_progress');
    expect((await findProjectById(db, tScope(tenantAId), fixture.tenantA.projectBId))?.status).toBe('in_progress');
    expect((await findProjectById(db, tScope(tenantBId), fixture.tenantB.projectId))?.status).toBe('in_progress');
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
    await rm(storageDir, { recursive: true, force: true });
    await dropSchema(database.config.migrationUrl, schema);
  }
}

async function insertEvent(
  ctx: AttachmentContext,
  input: {
    readonly tenantId: string;
    readonly projectId: string;
    readonly status: 0 | 1 | 2;
  },
): Promise<{ eventId: string; formId: string }> {
  const userId = ctx.fixture.users.chief.id;
  const record = await ctx.db.query<{ id: string }>(
    `INSERT INTO daily_records
       (tenant_id, project_id, group_code, sub_type, record_date, content, summary,
        status, created_by_user_id)
     VALUES ($1, $2, 'construction', 'environment', '2026-04-01',
             '{"weatherOk":true}'::jsonb, '演示记录（测试）', 'submitted', $3)
     RETURNING id`,
    [input.tenantId, input.projectId, userId],
  );
  const recordId = record.rows[0]?.id;
  if (recordId === undefined) throw new Error('插入每日记录失败');
  const form = await ctx.db.query<{ id: string }>(
    `INSERT INTO notice_contact_forms
       (tenant_id, project_id, daily_record_id, kind, processing_time, recipient, cc,
        reason, content, archive, is_quality, is_safety, approval_status, created_by_user_id)
     VALUES ($1, $2, $3, 'notice', '2026-04-01', '演示单位（测试）', NULL,
             '演示事由（测试）', '演示内容（测试）', false, true, false, 'approved', $4)
     RETURNING id`,
    [input.tenantId, input.projectId, recordId, userId],
  );
  const formId = form.rows[0]?.id;
  if (formId === undefined) throw new Error('插入单据失败');
  const event = await ctx.db.query<{ id: string }>(
    `INSERT INTO project_events
       (tenant_id, project_id, source_type, source_id, name, content,
        is_quality, is_safety, status, completed_at, submitted_at, due_at)
     VALUES ($1, $2, 'notice', $3, '通知单 2026.04.01', '演示事由（测试）',
             true, false, $4::smallint,
             CASE WHEN $4::int = 1 THEN NOW() ELSE NULL END, NOW(), NOW())
     RETURNING id`,
    [input.tenantId, input.projectId, formId, input.status],
  );
  const eventId = event.rows[0]?.id;
  if (eventId === undefined) throw new Error('插入事件失败');
  return { eventId, formId };
}

async function upload(
  ctx: AttachmentContext,
  token: string,
  projectId: string,
  eventId: string,
  kind: 'reply_file' | 'image',
  file: MultipartFile,
): Promise<{ statusCode: number; body: AttachmentBody & { code?: string } }> {
  const { payload, headers } = buildMultipart(file);
  const response = await ctx.app.inject({
    method: 'POST',
    url: `${attachmentsPath(projectId, eventId)}?kind=${kind}`,
    headers: { ...auth(token), ...headers },
    payload,
  });
  return { statusCode: response.statusCode, body: response.json() };
}

async function getDetail(
  ctx: AttachmentContext,
  token: string,
  projectId: string,
  eventId: string,
): Promise<{ statusCode: number; body: EventDetailBody }> {
  const response = await ctx.app.inject({
    method: 'GET',
    url: eventPath(projectId, eventId),
    headers: auth(token),
  });
  return { statusCode: response.statusCode, body: response.json() };
}

async function listEvents(
  ctx: AttachmentContext,
  token: string,
  projectId: string,
): Promise<{ statusCode: number; body: EventListBody }> {
  const response = await ctx.app.inject({
    method: 'GET',
    url: `/projects/${projectId}/events?filter=all&page=1&pageSize=10`,
    headers: auth(token),
  });
  return { statusCode: response.statusCode, body: response.json() };
}

async function insertAttachmentRow(
  ctx: AttachmentContext,
  input: {
    readonly tenantId: string;
    readonly projectId: string;
    readonly eventId: string;
    readonly kind: 'reply_file' | 'image';
    readonly fileName: string;
  },
): Promise<{ id: string; storageKey: string }> {
  const storageKey = `${input.tenantId}/${input.projectId}/${randomUUID()}`;
  const result = await ctx.db.query<{ id: string }>(
    `INSERT INTO project_event_attachments
       (tenant_id, project_id, event_id, kind, file_name, storage_key,
        size_bytes, sha256, mime_type, uploaded_by_user_id)
     VALUES ($1, $2, $3, $4, $5, $6, 16, $7, 'application/pdf', $8)
     RETURNING id`,
    [
      input.tenantId,
      input.projectId,
      input.eventId,
      input.kind,
      input.fileName,
      storageKey,
      createHash('sha256').update('演示（测试）').digest('hex'),
      ctx.fixture.users.chief.id,
    ],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('插入附件失败');
  return { id, storageKey };
}

function storageFile(ctx: AttachmentContext, storageKey: string): string {
  return path.join(ctx.storageDir, storageKey);
}

describe('F-63 事件提醒附件', () => {
  registerDatabaseSuite('事件提醒附件', (database: DatabaseSuite) => {
    it('验收1：监理员上传 1 个 pdf、2 张 jpg，详情回显且列表回复文件列出 pdf', async () => {
      await withAttachmentApp(database, 'upload', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const { eventId } = await insertEvent(ctx, {
          tenantId: ctx.fixture.tenantA.tenantId,
          projectId,
          status: 0,
        });

        const pdf = await upload(ctx, ctx.tokens.inspector, projectId, eventId, 'reply_file', {
          fileName: '演示回复（测试）.pdf',
          content: PDF_CONTENT,
        });
        expect(pdf.statusCode).toBe(201);
        expect(pdf.body).toMatchObject({
          kind: 'reply_file',
          fileName: '演示回复（测试）.pdf',
          sizeBytes: PDF_CONTENT.length,
          mimeType: 'application/pdf',
        });

        for (const [index, name] of ['演示图片甲（测试）.jpg', '演示图片乙（测试）.jpg'].entries()) {
          const image = await upload(ctx, ctx.tokens.inspector, projectId, eventId, 'image', {
            fileName: name,
            content: JPG_CONTENT,
            contentType: 'image/jpeg',
          });
          expect(image.statusCode).toBe(201);
          expect(image.body.kind).toBe('image');
          expect(image.body.mimeType).toBe('image/jpeg');
          expect(index).toBeLessThan(2);
        }

        const detail = await getDetail(ctx, ctx.tokens.inspector, projectId, eventId);
        expect(detail.statusCode).toBe(200);
        expect(detail.body.replyFiles.map((file) => file.fileName)).toEqual([
          '演示回复（测试）.pdf',
        ]);
        expect(detail.body.images.map((image) => image.fileName)).toEqual([
          '演示图片甲（测试）.jpg',
          '演示图片乙（测试）.jpg',
        ]);
        expect(detail.body.images[0]?.sizeBytes).toBe(JPG_CONTENT.length);

        const list = await listEvents(ctx, ctx.tokens.inspector, projectId);
        expect(list.statusCode).toBe(200);
        const row = list.body.items.find((item) => item.id === eventId);
        expect(row?.replyFiles.map((file) => file.fileName)).toEqual(['演示回复（测试）.pdf']);
      });
    });

    it('验收2：第 4 个回复文件、第 10 张图片返回明确错误码', async () => {
      await withAttachmentApp(database, 'limit', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const { eventId } = await insertEvent(ctx, {
          tenantId: ctx.fixture.tenantA.tenantId,
          projectId,
          status: 0,
        });

        for (let index = 1; index <= 3; index += 1) {
          const result = await upload(ctx, ctx.tokens.chief, projectId, eventId, 'reply_file', {
            fileName: `演示回复${index}（测试）.pdf`,
            content: PDF_CONTENT,
          });
          expect(result.statusCode).toBe(201);
        }
        const fourth = await upload(ctx, ctx.tokens.chief, projectId, eventId, 'reply_file', {
          fileName: '演示回复4（测试）.pdf',
          content: PDF_CONTENT,
        });
        expect(fourth.statusCode).toBe(409);
        expect(fourth.body.code).toBe('EVENT_ATTACHMENT_LIMIT_EXCEEDED');

        for (let index = 1; index <= 9; index += 1) {
          const result = await upload(ctx, ctx.tokens.chief, projectId, eventId, 'image', {
            fileName: `演示图片${index}（测试）.png`,
            content: PNG_CONTENT,
            contentType: 'image/png',
          });
          expect(result.statusCode).toBe(201);
        }
        const tenth = await upload(ctx, ctx.tokens.chief, projectId, eventId, 'image', {
          fileName: '演示图片10（测试）.png',
          content: PNG_CONTENT,
          contentType: 'image/png',
        });
        expect(tenth.statusCode).toBe(409);
        expect(tenth.body.code).toBe('EVENT_ATTACHMENT_LIMIT_EXCEEDED');
      });
    });

    it('验收3：扩展名对但文件头不对、超大文件都 400/413 且无残留文件', async () => {
      await withAttachmentApp(database, 'bad_header', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const { eventId } = await insertEvent(ctx, {
          tenantId: ctx.fixture.tenantA.tenantId,
          projectId,
          status: 0,
        });
        const wrongHeader = await upload(ctx, ctx.tokens.chief, projectId, eventId, 'reply_file', {
          fileName: '演示改名的可执行文件（测试）.pdf',
          content: EXE_CONTENT,
        });
        expect(wrongHeader.statusCode).toBe(400);
        expect(wrongHeader.body.code).toBe('FILE_TYPE_NOT_ALLOWED');

        const notImage = await upload(ctx, ctx.tokens.chief, projectId, eventId, 'image', {
          fileName: '演示文本（测试）.txt',
          content: Buffer.from('演示（测试）', 'utf8'),
        });
        expect(notImage.statusCode).toBe(400);
        expect(notImage.body.code).toBe('FILE_TYPE_NOT_ALLOWED');
        expect(await listFilesRecursive(ctx.storageDir)).toEqual([]);
      });

      await withAttachmentApp(
        database,
        'too_large',
        async (ctx) => {
          const projectId = ctx.fixture.tenantA.projectAId;
          const { eventId } = await insertEvent(ctx, {
            tenantId: ctx.fixture.tenantA.tenantId,
            projectId,
            status: 0,
          });
          const bigPdf = Buffer.concat([PDF_CONTENT, Buffer.alloc(2048, 0x20)]);
          const result = await upload(ctx, ctx.tokens.chief, projectId, eventId, 'reply_file', {
            fileName: '演示超大回复（测试）.pdf',
            content: bigPdf,
          });
          expect(result.statusCode).toBe(413);
          expect(result.body.code).toBe('FILE_TOO_LARGE');
          expect(await listFilesRecursive(ctx.storageDir)).toEqual([]);
        },
        { fileMaxBytes: 1024 },
      );
    });

    it('项目办结后未完成事件可查阅下载，不可改分类、增删附件', async () => {
      await withAttachmentApp(database, 'closed_project', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const { eventId } = await insertEvent(ctx, {
          tenantId: ctx.fixture.tenantA.tenantId, projectId, status: 0,
        });
        const headers = auth(ctx.tokens.chief);
        const file = { fileName: '测试-办结前回复.pdf', content: PDF_CONTENT };
        const uploaded = await upload(ctx, ctx.tokens.chief, projectId, eventId, 'reply_file', file);
        expect(uploaded.statusCode).toBe(201);
        const url = attachmentsPath(projectId, eventId, `/${uploaded.body.id}`);
        const typeUrl = eventPath(projectId, eventId, '/type');
        const payload = { isQuality: true, isSafety: false };
        const changed = await ctx.app.inject({ method: 'PATCH', url: typeUrl, headers, payload });
        expect(changed.statusCode).toBe(200);
        for (const status of ['closing', 'closed']) {
          await ctx.db.query('UPDATE projects SET status=$2 WHERE id=$1', [projectId, status]);
        }
        const edited = await ctx.app.inject({
          method: 'PATCH', url: typeUrl, headers, payload: { isQuality: false, isSafety: true },
        });
        expect(edited.statusCode).toBe(409);
        const rejected = await upload(ctx, ctx.tokens.chief, projectId, eventId, 'reply_file', file);
        expect(rejected.statusCode).toBe(409);
        const deleted = await ctx.app.inject({ method: 'DELETE', url, headers });
        expect(deleted.statusCode).toBe(409);
        const download = await ctx.app.inject({ method: 'GET', url: url + '/download', headers });
        expect(download.statusCode).toBe(200);
        expect(download.rawPayload).toEqual(PDF_CONTENT);
      });
    });

    it('验收4：已完成事件上传、删除附件一律 409 EVENT_ALREADY_COMPLETED', async () => {
      await withAttachmentApp(database, 'completed', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const { eventId } = await insertEvent(ctx, {
          tenantId: ctx.fixture.tenantA.tenantId,
          projectId,
          status: 0,
        });
        const uploaded = await upload(ctx, ctx.tokens.chief, projectId, eventId, 'reply_file', {
          fileName: '演示回复（测试）.pdf',
          content: PDF_CONTENT,
        });
        expect(uploaded.statusCode).toBe(201);

        const handled = await ctx.app.inject({
          method: 'POST',
          url: eventPath(projectId, eventId, '/handle'),
          headers: auth(ctx.tokens.chief),
          payload: { conclusion: '演示通过（测试）', passed: true, draft: false },
        });
        expect(handled.statusCode).toBe(200);

        const afterComplete = await upload(ctx, ctx.tokens.chief, projectId, eventId, 'reply_file', {
          fileName: '演示回复2（测试）.pdf',
          content: PDF_CONTENT,
        });
        expect(afterComplete.statusCode).toBe(409);
        expect(afterComplete.body.code).toBe('EVENT_ALREADY_COMPLETED');

        const deleted = await ctx.app.inject({
          method: 'DELETE',
          url: attachmentsPath(projectId, eventId, `/${uploaded.body.id}`),
          headers: auth(ctx.tokens.chief),
        });
        expect(deleted.statusCode).toBe(409);
        expect(deleted.json()).toMatchObject({ code: 'EVENT_ALREADY_COMPLETED' });
      });
    });

    it('验收5：删除附件后库记录与物理文件都删除，再下载 404', async () => {
      await withAttachmentApp(database, 'delete', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const { eventId } = await insertEvent(ctx, {
          tenantId: ctx.fixture.tenantA.tenantId,
          projectId,
          status: 0,
        });
        const uploaded = await upload(ctx, ctx.tokens.chief, projectId, eventId, 'reply_file', {
          fileName: '演示回复（测试）.pdf',
          content: PDF_CONTENT,
        });
        expect(uploaded.statusCode).toBe(201);
        const stored = await ctx.db.query<{ storage_key: string }>(
          `SELECT storage_key FROM project_event_attachments WHERE id = $1`,
          [uploaded.body.id],
        );
        const storageKey = stored.rows[0]?.storage_key;
        if (storageKey === undefined) throw new Error('附件库行不存在');
        expect((await stat(storageFile(ctx, storageKey))).size).toBe(PDF_CONTENT.length);

        const deleted = await ctx.app.inject({
          method: 'DELETE',
          url: attachmentsPath(projectId, eventId, `/${uploaded.body.id}`),
          headers: auth(ctx.tokens.chief),
        });
        expect(deleted.statusCode).toBe(204);
        const remaining = await ctx.db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM project_event_attachments WHERE id = $1`,
          [uploaded.body.id],
        );
        expect(remaining.rows[0]?.total).toBe(0);
        await expect(stat(storageFile(ctx, storageKey))).rejects.toMatchObject({ code: 'ENOENT' });

        const download = await ctx.app.inject({
          method: 'GET',
          url: attachmentsPath(projectId, eventId, `/${uploaded.body.id}/download`),
          headers: auth(ctx.tokens.chief),
        });
        expect(download.statusCode).toBe(404);
        expect(download.json()).toMatchObject({ code: 'EVENT_ATTACHMENT_NOT_FOUND' });
      });
    });

    it('验收6：下载/预览响应头符合文件安全口径', async () => {
      await withAttachmentApp(database, 'headers', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const { eventId } = await insertEvent(ctx, {
          tenantId: ctx.fixture.tenantA.tenantId,
          projectId,
          status: 0,
        });
        const pdf = await upload(ctx, ctx.tokens.chief, projectId, eventId, 'reply_file', {
          fileName: '演示回复（测试）.pdf',
          content: PDF_CONTENT,
        });
        expect(pdf.statusCode).toBe(201);
        const png = await upload(ctx, ctx.tokens.chief, projectId, eventId, 'image', {
          fileName: '演示图片（测试）.png',
          content: PNG_CONTENT,
          contentType: 'image/png',
        });
        expect(png.statusCode).toBe(201);
        const rar = await upload(ctx, ctx.tokens.chief, projectId, eventId, 'reply_file', {
          fileName: '演示压缩包（测试）.rar',
          content: RAR_CONTENT,
        });
        expect(rar.statusCode).toBe(201);

        const download = await ctx.app.inject({
          method: 'GET',
          url: attachmentsPath(projectId, eventId, `/${pdf.body.id}/download`),
          headers: auth(ctx.tokens.inspector),
        });
        expect(download.statusCode).toBe(200);
        expect(download.headers['content-type']).toBe('application/pdf');
        expect(download.headers['x-content-type-options']).toBe('nosniff');
        const disposition = String(download.headers['content-disposition']);
        expect(disposition.startsWith('attachment;')).toBe(true);
        expect(disposition).toContain("filename*=UTF-8''");
        expect(decodeURIComponent(disposition.split("filename*=UTF-8''")[1] ?? '')).toBe(
          '演示回复（测试）.pdf',
        );

        const preview = await ctx.app.inject({
          method: 'GET',
          url: attachmentsPath(projectId, eventId, `/${png.body.id}/preview`),
          headers: auth(ctx.tokens.inspector),
        });
        expect(preview.statusCode).toBe(200);
        expect(preview.headers['content-type']).toBe('image/png');
        expect(preview.headers['x-content-type-options']).toBe('nosniff');
        expect(preview.headers['content-security-policy']).toBe('sandbox');
        expect(String(preview.headers['content-disposition']).startsWith('inline;')).toBe(true);

        const unsupported = await ctx.app.inject({
          method: 'GET',
          url: attachmentsPath(projectId, eventId, `/${rar.body.id}/preview`),
          headers: auth(ctx.tokens.inspector),
        });
        expect(unsupported.statusCode).toBe(400);
        expect(unsupported.json()).toMatchObject({ code: 'PREVIEW_NOT_SUPPORTED' });
      });
    });

    it('验收7：只读角色能看能下载但不能上传/删除；跨项目、跨公司直链拿不到', async () => {
      await withAttachmentApp(database, 'permissions', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const { eventId } = await insertEvent(ctx, {
          tenantId: ctx.fixture.tenantA.tenantId,
          projectId,
          status: 0,
        });
        const uploaded = await upload(ctx, ctx.tokens.chief, projectId, eventId, 'reply_file', {
          fileName: '演示回复（测试）.pdf',
          content: PDF_CONTENT,
        });
        expect(uploaded.statusCode).toBe(201);

        // 仓储层自检：只换租户或只换项目，都必须查不到（去掉任一条件下面断言会变红）。
        const tenantAId = ctx.fixture.tenantA.tenantId;
        const tenantBId = ctx.fixture.tenantB.tenantId;
        expect(
          await findEventAttachmentById(
            ctx.db,
            pScope(tenantBId, projectId),
            eventId,
            uploaded.body.id,
          ),
        ).toBeNull();
        expect(
          await findEventAttachmentById(
            ctx.db,
            pScope(tenantAId, ctx.fixture.tenantA.projectBId),
            eventId,
            uploaded.body.id,
          ),
        ).toBeNull();
        expect(
          await findEventAttachmentById(
            ctx.db,
            pScope(tenantAId, projectId),
            eventId,
            uploaded.body.id,
          ),
        ).toMatchObject({ id: uploaded.body.id, fileName: '演示回复（测试）.pdf' });

        for (const token of [ctx.tokens.extAuthority, ctx.tokens.extOwner]) {
          const list = await listEvents(ctx, token, projectId);
          expect(list.statusCode).toBe(200);
          const download = await ctx.app.inject({
            method: 'GET',
            url: attachmentsPath(projectId, eventId, `/${uploaded.body.id}/download`),
            headers: auth(token),
          });
          expect(download.statusCode).toBe(200);
          const uploadDenied = await upload(ctx, token, projectId, eventId, 'reply_file', {
            fileName: '演示回复2（测试）.pdf',
            content: PDF_CONTENT,
          });
          expect(uploadDenied.statusCode).toBe(403);
          const deleteDenied = await ctx.app.inject({
            method: 'DELETE',
            url: attachmentsPath(projectId, eventId, `/${uploaded.body.id}`),
            headers: auth(token),
          });
          expect(deleteDenied.statusCode).toBe(403);
        }

        const contractorList = await listEvents(ctx, ctx.tokens.extContractor, projectId);
        expect(contractorList.statusCode).toBe(403);
        const contractorUpload = await upload(
          ctx,
          ctx.tokens.extContractor,
          projectId,
          eventId,
          'reply_file',
          { fileName: '演示回复3（测试）.pdf', content: PDF_CONTENT },
        );
        expect(contractorUpload.statusCode).toBe(403);

        // 同一总监同时是两个项目的总监：用项目乙 pid 访问项目甲事件的附件 → 404。
        const projectBId = ctx.fixture.tenantA.projectBId;
        const crossProjectPreview = await ctx.app.inject({
          method: 'GET',
          url: attachmentsPath(projectBId, eventId, `/${uploaded.body.id}/preview`),
          headers: auth(ctx.tokens.chief),
        });
        expect(crossProjectPreview.statusCode).toBe(404);
        expect(crossProjectPreview.json()).toMatchObject({ code: 'EVENT_ATTACHMENT_NOT_FOUND' });

        // 乙公司管理员用自己的项目 pid 访问甲公司事件附件 → 404；直接访问甲公司项目 → 403/404。
        const crossCompany = await ctx.app.inject({
          method: 'GET',
          url: attachmentsPath(
            ctx.fixture.tenantB.projectId,
            eventId,
            `/${uploaded.body.id}/download`,
          ),
          headers: auth(ctx.tokens.adminB),
        });
        expect([403, 404]).toContain(crossCompany.statusCode);
        const crossCompanyProject = await ctx.app.inject({
          method: 'GET',
          url: eventPath(projectId, eventId),
          headers: auth(ctx.tokens.adminB),
        });
        expect([403, 404]).toContain(crossCompanyProject.statusCode);
      });
    });

    it('验收8：并发上传第 3、4 个回复文件只有 1 个成功', async () => {
      await withAttachmentApp(database, 'concurrent', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const tenantId = ctx.fixture.tenantA.tenantId;
        const { eventId } = await insertEvent(ctx, { tenantId, projectId, status: 0 });
        await insertAttachmentRow(ctx, {
          tenantId,
          projectId,
          eventId,
          kind: 'reply_file',
          fileName: '演示既有回复甲（测试）.pdf',
        });
        await insertAttachmentRow(ctx, {
          tenantId,
          projectId,
          eventId,
          kind: 'reply_file',
          fileName: '演示既有回复乙（测试）.pdf',
        });

        const [first, second] = await Promise.all([
          upload(ctx, ctx.tokens.chief, projectId, eventId, 'reply_file', {
            fileName: '演示并发甲（测试）.pdf',
            content: PDF_CONTENT,
          }),
          upload(ctx, ctx.tokens.chief, projectId, eventId, 'reply_file', {
            fileName: '演示并发乙（测试）.pdf',
            content: PDF_CONTENT,
          }),
        ]);
        const statuses = [first.statusCode, second.statusCode].sort();
        expect(statuses).toEqual([201, 409]);
        const failed = first.statusCode === 409 ? first : second;
        expect(failed.body.code).toBe('EVENT_ATTACHMENT_LIMIT_EXCEEDED');

        const count = await ctx.db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM project_event_attachments
           WHERE tenant_id = $1 AND project_id = $2 AND event_id = $3 AND kind = 'reply_file'`,
          [tenantId, projectId, eventId],
        );
        expect(count.rows[0]?.total).toBe(3);
      });
    });

    it('验收9：来源单据删除级联删掉事件后，清理命令只删孤儿文件', async () => {
      await withAttachmentApp(database, 'cleanup', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const tenantId = ctx.fixture.tenantA.tenantId;
        const removedEvent = await insertEvent(ctx, { tenantId, projectId, status: 0 });
        const keptEvent = await insertEvent(ctx, { tenantId, projectId, status: 0 });

        const orphanUpload = await upload(
          ctx,
          ctx.tokens.chief,
          projectId,
          removedEvent.eventId,
          'reply_file',
          { fileName: '演示孤儿回复（测试）.pdf', content: PDF_CONTENT },
        );
        expect(orphanUpload.statusCode).toBe(201);
        const keptUpload = await upload(
          ctx,
          ctx.tokens.chief,
          projectId,
          keptEvent.eventId,
          'reply_file',
          { fileName: '演示保留回复（测试）.pdf', content: PDF_CONTENT },
        );
        expect(keptUpload.statusCode).toBe(201);

        const stored = await ctx.db.query<{ id: string; storage_key: string }>(
          `SELECT id, storage_key FROM project_event_attachments
           WHERE event_id = ANY($1::uuid[]) ORDER BY file_name`,
          [[removedEvent.eventId, keptEvent.eventId]],
        );
        expect(stored.rows).toHaveLength(2);
        const orphanKey = stored.rows.find((row) => row.id === orphanUpload.body.id)?.storage_key;
        const keptKey = stored.rows.find((row) => row.id === keptUpload.body.id)?.storage_key;
        if (orphanKey === undefined || keptKey === undefined) throw new Error('附件库行不存在');

        // 资料归档文件也放在同一存储根目录：命令不能误删仍有 document_files 记录的文件。
        const archiveKey = `${tenantId}/${projectId}/${randomUUID()}`;
        await mkdir(path.dirname(storageFile(ctx, archiveKey)), { recursive: true });
        await writeFile(storageFile(ctx, archiveKey), PDF_CONTENT);
        await ctx.db.query(
          `INSERT INTO document_files
             (tenant_id, project_id, folder_code, file_name, original_name, extension,
              mime_type, size_bytes, sha256, storage_key, publication, uploaded_by_user_id)
           VALUES ($1, $2, 'f44-leaf-01', '演示归档（测试）', '演示归档（测试）.pdf', 'pdf',
                   'application/pdf', $3, $4, $5, 'internal', $6)`,
          [
            tenantId,
            projectId,
            PDF_CONTENT.length,
            createHash('sha256').update(PDF_CONTENT).digest('hex'),
            archiveKey,
            ctx.fixture.users.chief.id,
          ],
        );

        await ctx.db.query(`DELETE FROM notice_contact_forms WHERE id = $1`, [removedEvent.formId]);
        const gone = await ctx.db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM project_event_attachments WHERE event_id = $1`,
          [removedEvent.eventId],
        );
        expect(gone.rows[0]?.total).toBe(0);
        expect((await stat(storageFile(ctx, orphanKey))).size).toBe(PDF_CONTENT.length);

        // F-67：孤儿清理默认有 60 分钟宽限，把这份孤儿文件的 mtime 调到 2 小时前，
        // 才进入可删范围；保留中的两份文件仍是刚写入的，同时验证宽限内不删。
        const orphanPath = storageFile(ctx, orphanKey);
        const twoHoursAgo = (Date.now() - 2 * 60 * 60 * 1000) / 1000;
        await utimes(orphanPath, twoHoursAgo, twoHoursAgo);

        const command = await runCli(['event:cleanup-attachments'], {
          DATABASE_URL: ctx.url,
          FILE_STORAGE_DIR: ctx.storageDir,
          APP_ENV: 'test',
        });
        expect(command.code).toBe(0);
        expect(command.output).toContain('已清理事件附件孤儿文件 1 个');
        await expect(stat(storageFile(ctx, orphanKey))).rejects.toMatchObject({ code: 'ENOENT' });
        expect((await stat(storageFile(ctx, keptKey))).size).toBe(PDF_CONTENT.length);
        expect((await stat(storageFile(ctx, archiveKey))).size).toBe(PDF_CONTENT.length);
        const kept = await ctx.db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM project_event_attachments WHERE id = $1`,
          [keptUpload.body.id],
        );
        expect(kept.rows[0]?.total).toBe(1);
      });
    });
  });
});