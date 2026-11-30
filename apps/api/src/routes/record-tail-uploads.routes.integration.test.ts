/**
 * F-65 每日记录公共尾部「上传文件 / 上传图片 / 水印内容」集成用例（真实数据库）。
 *
 * 覆盖验收表 1～10：保存回显、编辑增删、数量上限、文件类型与大小、无编辑权限拒绝、
 * 他人/别项目/槽位不符 id 回滚、双向权限与跨项目跨公司隔离、删除记录级联、
 * 水印长度与空串、暂存清理与孤儿清理。验收 11 由 F-56/F-61/F-64 原有用例保证。
 */

import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { findProjectById } from '../data/projects.ts';
import { addProjectMember } from '../data/project-members.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import { findRecordAttachmentById } from '../data/record-attachments.ts';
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

const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PDF = Buffer.from('%PDF-1.4\n演示文件（测试）', 'utf8');
const DOC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const EXE = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
const WATERMARK = '演示水印（测试）';

type Slot = 'contact_form_image' | 'notice_image' | 'record_file' | 'record_image';

interface AttachmentBody {
  readonly id: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly code?: string;
}

interface RecordBody {
  readonly id: string;
  readonly files: AttachmentBody[];
  readonly images: AttachmentBody[];
  readonly watermark: string | null;
  readonly notice: { readonly images: AttachmentBody[] } | null;
  readonly code?: string;
}

interface Context {
  readonly db: Db;
  readonly app: ReturnType<typeof buildApp>['app'];
  readonly fixture: AccessFixture;
  readonly storageDir: string;
  readonly url: string;
  readonly token: {
    readonly adminA: string;
    readonly adminB: string;
    readonly chief: string;
    readonly inspector: string;
    readonly extAuthority: string;
    readonly extOwner: string;
    readonly extContractor: string;
  };
}

const RECORD_PAYLOAD = {
  groupCode: 'construction',
  subType: 'environment',
  recordDate: '2026-04-01',
  content: { weatherOk: true },
  action: 'draft',
};

function recordsPath(projectId: string): string {
  return `/projects/${projectId}/records`;
}

function attachmentsPath(projectId: string, suffix = ''): string {
  return `/projects/${projectId}/record-attachments${suffix}`;
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function multipart(file: { readonly fileName: string; readonly content: Buffer }) {
  const boundary = `----mengine-f65-${randomUUID()}`;
  return {
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.fileName}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
        'utf8',
      ),
      file.content,
      Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
    ]),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}

async function listFiles(dir: string): Promise<string[]> {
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
    if (entry.isDirectory()) files.push(...(await listFiles(child)));
    else files.push(child);
  }
  return files;
}

async function advanceTo(
  db: Db,
  tenantId: string,
  projectId: string,
  actorMemberId: string,
): Promise<void> {
  const chain: ReadonlyArray<{ readonly from: ProjectStatus; readonly to: ProjectStatus }> = [
    { from: 'pending_approval', to: 'negotiating' },
    { from: 'negotiating', to: 'in_progress' },
  ];
  for (const step of chain) {
    const loaded = await findProjectById(db, tScope(tenantId), projectId);
    if (loaded === null) throw new Error('项目不存在');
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
}

async function withApp(
  database: DatabaseSuite,
  suffix: string,
  fn: (context: Context) => Promise<void>,
  options: { readonly fileMaxBytes?: number; readonly wrapDb?: (db: Db) => Db } = {},
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  const storageDir = await mkdtemp(path.join(tmpdir(), `mengine-f65-${suffix}-`));
  const db = createDb(url);
  const handle = buildApp({
    env: {
      ...BASE_ENV,
      FILE_STORAGE_DIR: storageDir,
      ...(options.fileMaxBytes === undefined ? {} : { FILE_MAX_BYTES: options.fileMaxBytes }),
    },
    db: options.wrapDb?.(db) ?? db,
    sink: { write: () => {} },
  });
  await handle.app.ready();
  try {
    const fixture = await seedAccessFixture(db);
    const tenantAId = fixture.tenantA.tenantId;
    const adminA = await findActiveTenantMemberForUser(db, fixture.tenantA.ownerUserId, tenantAId);
    const adminB = await findActiveTenantMemberForUser(
      db,
      fixture.users.otherTenantAdmin.id,
      fixture.tenantB.tenantId,
    );
    const chief = await findActiveTenantMemberForUser(db, fixture.users.chief.id, tenantAId);
    if (adminA === null || adminB === null || chief === null) {
      throw new Error('测试夹具缺少公司成员');
    }
    await advanceTo(db, tenantAId, fixture.tenantA.projectAId, adminA.id);
    await advanceTo(db, tenantAId, fixture.tenantA.projectBId, adminA.id);
    await advanceTo(db, fixture.tenantB.tenantId, fixture.tenantB.projectId, adminB.id);
    await addProjectMember(db, pScope(tenantAId, fixture.tenantA.projectBId), {
      tenantMemberId: chief.id,
      position: 'chief_supervisor',
    });
    await addProjectMember(db, pScope(fixture.tenantB.tenantId, fixture.tenantB.projectId), {
      tenantMemberId: adminB.id,
      position: 'chief_supervisor',
    });
    await fn({
      db,
      app: handle.app,
      fixture,
      storageDir,
      url,
      token: {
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
  ctx: Context,
  token: string,
  projectId: string,
  slot: Slot,
  fileName: string,
  content: Buffer,
): Promise<AttachmentBody> {
  const { payload, headers } = multipart({ fileName, content });
  const response = await ctx.app.inject({
    method: 'POST',
    url: `${attachmentsPath(projectId)}?slot=${slot}`,
    headers: { ...auth(token), ...headers },
    payload,
  });
  expect(response.statusCode).toBe(201);
  return response.json<AttachmentBody>();
}

async function createRecord(
  ctx: Context,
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
  return response.json<RecordBody>();
}

async function getRecord(
  ctx: Context,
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
  return response.json<RecordBody>();
}

async function countAttachments(db: Db, projectId: string): Promise<number> {
  const result = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM record_attachments WHERE project_id = $1`,
    [projectId],
  );
  return result.rows[0]?.total ?? 0;
}

describe('F-65 每日记录尾部附件', () => {
  registerDatabaseSuite('记录尾部上传与保存', (database: DatabaseSuite) => {
    it('验收1：2 个 pdf、3 张 jpg 与水印保存后详情回显且库里转正', async () => {
      await withApp(database, 'create', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const file1 = await upload(ctx, ctx.token.inspector, projectId, 'record_file', '演示文件甲（测试）.pdf', PDF);
        const file2 = await upload(ctx, ctx.token.inspector, projectId, 'record_file', '演示文件乙（测试）.pdf', PDF);
        const images = [];
        for (const name of ['甲', '乙', '丙']) {
          images.push(await upload(ctx, ctx.token.inspector, projectId, 'record_image', `演示图片${name}（测试）.jpg`, JPG));
        }
        const created = await createRecord(ctx, ctx.token.inspector, projectId, {
          groupCode: 'inspection',
          subType: 'quality',
          recordDate: '2026-04-01',
          content: {
            inspectionPart: '演示巡视部位（测试）',
            workName: '演示工作（测试）',
            inspectionContent: '演示巡视内容（测试）',
            issues: '无问题（测试）',
            rectification: '无需整改（测试）',
          },
          action: 'draft',
          fileIds: [file1.id, file2.id],
          imageIds: images.map((image) => image.id),
          watermark: WATERMARK,
        });
        expect(created.files.map((file) => file.fileName)).toEqual([
          '演示文件甲（测试）.pdf',
          '演示文件乙（测试）.pdf',
        ]);
        expect(created.images).toHaveLength(3);
        expect(created.watermark).toBe(WATERMARK);

        const detail = await getRecord(ctx, ctx.token.inspector, projectId, created.id);
        expect(detail.files).toHaveLength(2);
        expect(detail.images.map((image) => image.fileName)).toEqual([
          '演示图片甲（测试）.jpg',
          '演示图片乙（测试）.jpg',
          '演示图片丙（测试）.jpg',
        ]);
        expect(detail.watermark).toBe(WATERMARK);

        const rows = await ctx.db.query<{
          slot: string; claimed_at: Date | null; daily_record_id: string | null; notice_contact_form_id: string | null;
        }>(`SELECT slot, claimed_at, daily_record_id, notice_contact_form_id
            FROM record_attachments WHERE project_id = $1 ORDER BY slot`, [projectId]);
        expect(rows.rows).toHaveLength(5);
        for (const row of rows.rows) {
          expect(row.claimed_at).not.toBeNull();
          expect(row.daily_record_id).toBe(created.id);
          expect(row.notice_contact_form_id).toBeNull();
        }
        expect(new Set(rows.rows.map((row) => row.slot))).toEqual(new Set(['record_file', 'record_image']));
      });
    });

    it('验收2：编辑删 1 个加 1 个文件；不传 imageIds 时图片不变', async () => {
      await withApp(database, 'edit', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const keep = await upload(ctx, ctx.token.chief, projectId, 'record_file', '演示保留（测试）.pdf', PDF);
        const drop = await upload(ctx, ctx.token.chief, projectId, 'record_file', '演示移除（测试）.pdf', PDF);
        const image = await upload(ctx, ctx.token.chief, projectId, 'record_image', '演示图片（测试）.jpg', JPG);
        const created = await createRecord(ctx, ctx.token.chief, projectId, {
          ...RECORD_PAYLOAD,
          fileIds: [keep.id, drop.id],
          imageIds: [image.id],
        });
        const added = await upload(ctx, ctx.token.chief, projectId, 'record_file', '演示新增（测试）.pdf', PDF);
        const response = await ctx.app.inject({
          method: 'PATCH',
          url: `${recordsPath(projectId)}/${created.id}`,
          headers: auth(ctx.token.chief),
          payload: {
            recordDate: RECORD_PAYLOAD.recordDate,
            content: RECORD_PAYLOAD.content,
            action: 'draft',
            fileIds: [keep.id, added.id],
          },
        });
        expect(response.statusCode).toBe(200);
        const body = response.json<RecordBody>();
        expect(body.files.map((file) => file.fileName)).toEqual([
          '演示保留（测试）.pdf',
          '演示新增（测试）.pdf',
        ]);
        expect(body.images.map((item) => item.id)).toEqual([image.id]);
        const dropped = await ctx.db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM record_attachments WHERE id = $1`, [drop.id]);
        expect(dropped.rows[0]?.total).toBe(0);
        expect(await countAttachments(ctx.db, projectId)).toBe(3);
      });
    });

    it('验收3/4：第 4 个文件、第 10 张图片 400；改名 exe、超大、空文件 400/413 且无残留', async () => {
      await withApp(database, 'limits', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const fileIds: string[] = [];
        for (let index = 1; index <= 4; index += 1) {
          fileIds.push((await upload(ctx, ctx.token.chief, projectId, 'record_file', `演示文件${index}（测试）.pdf`, PDF)).id);
        }
        const tooManyFiles = await ctx.app.inject({
          method: 'POST', url: recordsPath(projectId), headers: auth(ctx.token.chief),
          payload: { ...RECORD_PAYLOAD, fileIds },
        });
        expect(tooManyFiles.statusCode).toBe(400);
        expect(tooManyFiles.json<{ code: string }>().code).toBe('RECORD_ATTACHMENT_LIMIT_EXCEEDED');

        const imageIds: string[] = [];
        for (let index = 1; index <= 10; index += 1) {
          imageIds.push((await upload(ctx, ctx.token.chief, projectId, 'record_image', `演示图片${index}（测试）.jpg`, JPG)).id);
        }
        const tooManyImages = await ctx.app.inject({
          method: 'POST', url: recordsPath(projectId), headers: auth(ctx.token.chief),
          payload: { ...RECORD_PAYLOAD, imageIds },
        });
        expect(tooManyImages.statusCode).toBe(400);
        expect(tooManyImages.json<{ code: string }>().code).toBe('RECORD_ATTACHMENT_LIMIT_EXCEEDED');

        const beforeRetries = (await listFiles(ctx.storageDir)).length;
        const renamedParts = multipart({ fileName: '演示改名（测试）.pdf', content: EXE });
        const renamed = await ctx.app.inject({
          method: 'POST',
          url: `${attachmentsPath(projectId)}?slot=record_file`,
          headers: { ...auth(ctx.token.chief), ...renamedParts.headers },
          payload: renamedParts.payload,
        });
        expect(renamed.statusCode).toBe(400);
        expect(renamed.json<{ code: string }>().code).toBe('FILE_TYPE_NOT_ALLOWED');
        const emptyParts = multipart({ fileName: '演示空文件（测试）.pdf', content: Buffer.alloc(0) });
        const empty = await ctx.app.inject({
          method: 'POST',
          url: `${attachmentsPath(projectId)}?slot=record_file`,
          headers: { ...auth(ctx.token.chief), ...emptyParts.headers },
          payload: emptyParts.payload,
        });
        expect(empty.statusCode).toBe(400);
        expect((await listFiles(ctx.storageDir)).length).toBe(beforeRetries);
      });
      await withApp(database, 'large', async (ctx) => {
        const { payload, headers } = multipart({ fileName: '演示超大（测试）.pdf', content: Buffer.concat([PDF, Buffer.alloc(2048, 0x20)]) });
        const oversized = await ctx.app.inject({
          method: 'POST',
          url: `${attachmentsPath(ctx.fixture.tenantA.projectAId)}?slot=record_file`,
          headers: { ...auth(ctx.token.chief), ...headers },
          payload,
        });
        expect(oversized.statusCode).toBe(413);
        expect(oversized.json<{ code: string }>().code).toBe('FILE_TOO_LARGE');
        expect(await listFiles(ctx.storageDir)).toEqual([]);
      }, { fileMaxBytes: 1024 });
    });

    it('验收5：无权修改他人已提交记录的人提交附件变化 403，附件不变', async () => {
      await withApp(database, 'permissions_edit', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const kept = await upload(ctx, ctx.token.chief, projectId, 'record_file', '演示保留（测试）.pdf', PDF);
        const created = await createRecord(ctx, ctx.token.chief, projectId, {
          ...RECORD_PAYLOAD,
          action: 'submit',
          fileIds: [kept.id],
        });
        const replacement = await upload(ctx, ctx.token.inspector, projectId, 'record_file', '演示替换（测试）.pdf', PDF);
        for (const [token, payload] of [
          [ctx.token.inspector, { fileIds: [replacement.id] }],
          [ctx.token.extAuthority, { fileIds: [replacement.id] }],
        ] as const) {
          const response = await ctx.app.inject({
            method: 'PATCH',
            url: `${recordsPath(projectId)}/${created.id}`,
            headers: auth(token),
            payload: {
              recordDate: RECORD_PAYLOAD.recordDate,
              content: RECORD_PAYLOAD.content,
              action: 'submit',
              ...payload,
            },
          });
          expect(response.statusCode).toBe(403);
        }
        const files = await ctx.db.query<{ file_name: string; claimed_at: Date | null }>(
          `SELECT file_name, claimed_at FROM record_attachments
           WHERE daily_record_id = $1 AND slot = 'record_file'`, [created.id]);
        expect(files.rows).toHaveLength(1);
        expect(files.rows[0]?.file_name).toBe('演示保留（测试）.pdf');
        const staged = await ctx.db.query<{ claimed_at: Date | null }>(
          `SELECT claimed_at FROM record_attachments WHERE id = $1`, [replacement.id]);
        expect(staged.rows[0]?.claimed_at).toBeNull();
      });
    });

    it('验收6：别人的暂存、别项目、槽位不符、别记录的 id 一律 400 且整笔回滚', async () => {
      await withApp(database, 'invalid_ids', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const projectB = ctx.fixture.tenantA.projectBId;
        const othersStaged = await upload(ctx, ctx.token.inspector, projectA, 'record_file', '演示他人暂存（测试）.pdf', PDF);
        const projectBFile = await upload(ctx, ctx.token.chief, projectB, 'record_file', '演示别项目（测试）.pdf', PDF);
        const noticeImage = await upload(ctx, ctx.token.chief, projectA, 'notice_image', '演示通知图片（测试）.jpg', JPG);
        const saved = await upload(ctx, ctx.token.chief, projectA, 'record_file', '演示别记录（测试）.pdf', PDF);
        const other = await createRecord(ctx, ctx.token.chief, projectA, { ...RECORD_PAYLOAD, fileIds: [saved.id] });
        expect(other.files).toHaveLength(1);

        for (const fileIds of [[othersStaged.id], [projectBFile.id], [saved.id]]) {
          const response = await ctx.app.inject({
            method: 'POST', url: recordsPath(projectA), headers: auth(ctx.token.chief),
            payload: { ...RECORD_PAYLOAD, fileIds },
          });
          expect(response.statusCode).toBe(400);
          expect(response.json<{ code: string }>().code).toBe('RECORD_ATTACHMENT_INVALID');
        }
        const wrongSlot = await ctx.app.inject({
          method: 'POST', url: recordsPath(projectA), headers: auth(ctx.token.chief),
          payload: { ...RECORD_PAYLOAD, imageIds: [noticeImage.id] },
        });
        expect(wrongSlot.statusCode).toBe(400);
        expect(wrongSlot.json<{ code: string }>().code).toBe('RECORD_ATTACHMENT_INVALID');
        const records = await ctx.db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM daily_records WHERE project_id = $1`, [projectA]);
        expect(records.rows[0]?.total).toBe(1);
        const staged = await ctx.db.query<{ claimed_at: Date | null }>(
          `SELECT claimed_at FROM record_attachments WHERE id = ANY($1::uuid[])`,
          [[othersStaged.id, projectBFile.id, noticeImage.id]]);
        for (const row of staged.rows) expect(row.claimed_at).toBeNull();
      });
    });

    it('验收7：有权限能看能下载，跨项目/跨公司直链 404，外部角色上传 403', async () => {
      await withApp(database, 'visibility', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const file = await upload(ctx, ctx.token.chief, projectA, 'record_file', '演示下载（测试）.pdf', PDF);
        const created = await createRecord(ctx, ctx.token.chief, projectA, { ...RECORD_PAYLOAD, fileIds: [file.id] });
        for (const token of [ctx.token.inspector, ctx.token.chief]) {
          expect((await getRecord(ctx, token, projectA, created.id)).files[0]?.fileName).toBe('演示下载（测试）.pdf');
          const download = await ctx.app.inject({
            method: 'GET', url: attachmentsPath(projectA, `/${file.id}/download`), headers: auth(token),
          });
          expect(download.statusCode).toBe(200);
          expect(download.headers['content-type']).toBe('application/pdf');
          expect(download.headers['x-content-type-options']).toBe('nosniff');
          expect(String(download.headers['content-disposition']).startsWith('attachment;')).toBe(true);
        }
        const preview = await ctx.app.inject({
          method: 'GET', url: attachmentsPath(projectA, `/${file.id}/preview`), headers: auth(ctx.token.chief),
        });
        expect(preview.statusCode).toBe(200);
        expect(preview.headers['content-security-policy']).toBe('sandbox');

        // record_file 预览只开放 pdf/jpg：doc 只能下载。
        const doc = await upload(ctx, ctx.token.chief, projectA, 'record_file', '演示文档（测试）.doc', DOC);
        const docPreview = await ctx.app.inject({
          method: 'GET', url: attachmentsPath(projectA, `/${doc.id}/preview`), headers: auth(ctx.token.chief),
        });
        expect(docPreview.statusCode).toBe(400);
        expect(docPreview.json<{ code: string }>().code).toBe('PREVIEW_NOT_SUPPORTED');

        for (const [projectId, token] of [
          [ctx.fixture.tenantA.projectBId, ctx.token.chief],
          [ctx.fixture.tenantB.projectId, ctx.token.adminB],
        ] as const) {
          const hidden = await ctx.app.inject({
            method: 'GET', url: attachmentsPath(projectId, `/${file.id}/download`), headers: auth(token),
          });
          expect(hidden.statusCode).toBe(404);
          expect(hidden.json<{ code: string }>().code).toBe('RECORD_ATTACHMENT_NOT_FOUND');
        }
        expect(await findRecordAttachmentById(ctx.db, pScope(ctx.fixture.tenantB.tenantId, projectA), file.id)).toBeNull();
        expect(await findRecordAttachmentById(ctx.db, pScope(ctx.fixture.tenantA.tenantId, ctx.fixture.tenantA.projectBId), file.id)).toBeNull();
        expect(await findRecordAttachmentById(ctx.db, pScope(ctx.fixture.tenantA.tenantId, projectA), file.id)).toMatchObject({ id: file.id });

        for (const token of [ctx.token.extAuthority, ctx.token.extOwner, ctx.token.extContractor]) {
          const { payload, headers } = multipart({ fileName: '演示无权（测试）.pdf', content: PDF });
          const denied = await ctx.app.inject({
            method: 'POST',
            url: `${attachmentsPath(projectA)}?slot=record_file`,
            headers: { ...auth(token), ...headers },
            payload,
          });
          expect(denied.statusCode).toBe(403);
        }
      });
    });

    it('验收8：删除记录时尾部附件与 F-64 通知单图片一起级联删除', async () => {
      await withApp(database, 'cascade', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const file = await upload(ctx, ctx.token.chief, projectId, 'record_file', '演示文件（测试）.pdf', PDF);
        const image = await upload(ctx, ctx.token.chief, projectId, 'record_image', '演示图片（测试）.jpg', JPG);
        const noticeImage = await upload(ctx, ctx.token.chief, projectId, 'notice_image', '演示通知图片（测试）.jpg', JPG);
        const created = await createRecord(ctx, ctx.token.chief, projectId, {
          ...RECORD_PAYLOAD,
          fileIds: [file.id],
          imageIds: [image.id],
          notice: {
            processingTime: '2026-04-02',
            recipient: '演示施工单位（测试）',
            cc: null,
            reason: '演示通知事由（测试）',
            content: '演示通知内容（测试）',
            archive: false,
            isQuality: true,
            isSafety: false,
            imageIds: [noticeImage.id],
          },
        });
        expect(await countAttachments(ctx.db, projectId)).toBe(3);
        const deleted = await ctx.app.inject({
          method: 'POST', url: `${recordsPath(projectId)}/batch-delete`, headers: auth(ctx.token.chief),
          payload: { ids: [created.id] },
        });
        expect(deleted.statusCode).toBe(204);
        expect(await countAttachments(ctx.db, projectId)).toBe(0);
      });
    });

    it('验收9：水印 101 字 400；空串存 NULL；编辑不传时保持不变', async () => {
      await withApp(database, 'watermark', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const tooLong = await ctx.app.inject({
          method: 'POST', url: recordsPath(projectId), headers: auth(ctx.token.chief),
          payload: { ...RECORD_PAYLOAD, watermark: '演'.repeat(101) },
        });
        expect(tooLong.statusCode).toBe(400);
        expect(tooLong.json<{ code: string }>().code).toBe('INVALID_REQUEST');

        const blank = await createRecord(ctx, ctx.token.chief, projectId, { ...RECORD_PAYLOAD, watermark: '   ' });
        expect(blank.watermark).toBeNull();
        const stored = await ctx.db.query<{ watermark: string | null }>(
          `SELECT watermark FROM daily_records WHERE id = $1`, [blank.id]);
        expect(stored.rows[0]?.watermark).toBeNull();

        const withMark = await createRecord(ctx, ctx.token.chief, projectId, {
          ...RECORD_PAYLOAD, recordDate: '2026-04-05', watermark: WATERMARK,
        });
        const patch = await ctx.app.inject({
          method: 'PATCH', url: `${recordsPath(projectId)}/${withMark.id}`, headers: auth(ctx.token.chief),
          payload: { recordDate: '2026-04-05', content: RECORD_PAYLOAD.content, action: 'draft' },
        });
        expect(patch.statusCode).toBe(200);
        expect(patch.json<RecordBody>().watermark).toBe(WATERMARK);
      });
    });

    it('验收10：清理命令清掉过期的 record_file/record_image 暂存；孤儿清理不删已保存附件', async () => {
      await withApp(database, 'cleanup', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const fresh = await upload(ctx, ctx.token.chief, projectId, 'record_file', '演示新暂存（测试）.pdf', PDF);
        const expiredFile = await upload(ctx, ctx.token.chief, projectId, 'record_file', '演示过期文件（测试）.pdf', PDF);
        const expiredImage = await upload(ctx, ctx.token.chief, projectId, 'record_image', '演示过期图片（测试）.jpg', JPG);
        const kept = await upload(ctx, ctx.token.chief, projectId, 'record_file', '演示已保存（测试）.pdf', PDF);
        await createRecord(ctx, ctx.token.chief, projectId, { ...RECORD_PAYLOAD, fileIds: [kept.id] });
        await ctx.db.query(
          `UPDATE record_attachments SET created_at = NOW() - INTERVAL '25 hours' WHERE id = ANY($1::uuid[])`,
          [[expiredFile.id, expiredImage.id]],
        );
        const keys = await ctx.db.query<{ id: string; storage_key: string }>(
          `SELECT id, storage_key FROM record_attachments WHERE id = ANY($1::uuid[])`,
          [[fresh.id, expiredFile.id, expiredImage.id, kept.id]],
        );
        const keyOf = (id: string): string => {
          const key = keys.rows.find((row) => row.id === id)?.storage_key;
          if (key === undefined) throw new Error('存储键不存在');
          return key;
        };
        const orphan = await runCli(['event:cleanup-attachments'], {
          DATABASE_URL: ctx.url, FILE_STORAGE_DIR: ctx.storageDir, APP_ENV: 'test',
        });
        expect(orphan.code).toBe(0);
        expect((await stat(path.join(ctx.storageDir, keyOf(kept.id)))).size).toBe(PDF.length);

        const cleanup = await runCli(['record:cleanup-uploads'], {
          DATABASE_URL: ctx.url, FILE_STORAGE_DIR: ctx.storageDir, APP_ENV: 'test',
        });
        expect(cleanup.code).toBe(0);
        expect(cleanup.output).toContain('已清理记录图片暂存 2 个');
        for (const id of [expiredFile.id, expiredImage.id]) {
          await expect(stat(path.join(ctx.storageDir, keyOf(id)))).rejects.toMatchObject({ code: 'ENOENT' });
        }
        expect((await stat(path.join(ctx.storageDir, keyOf(fresh.id)))).size).toBe(PDF.length);
        expect((await stat(path.join(ctx.storageDir, keyOf(kept.id)))).size).toBe(PDF.length);
      });
    });

    it('验收11：附件转正写入失败时整条记录回滚，暂存行保持未转正', async () => {
      let failed = false;
      const wrapDb = (base: Db): Db => {
        const wrap = (target: Db): Db => ({
          query: async (sql, params) => {
            if (!failed && sql.includes('UPDATE record_attachments')) {
              failed = true;
              throw new Error('测试注入：附件转正失败');
            }
            return target.query(sql, params);
          },
          transaction: (fn) => target.transaction((tx) => fn(wrap(tx))),
          close: () => target.close(),
        });
        return wrap(base);
      };
      await withApp(database, 'rollback', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const file = await upload(ctx, ctx.token.chief, projectId, 'record_file', '演示回滚（测试）.pdf', PDF);
        const response = await ctx.app.inject({
          method: 'POST', url: recordsPath(projectId), headers: auth(ctx.token.chief),
          payload: { ...RECORD_PAYLOAD, fileIds: [file.id] },
        });
        expect(response.statusCode).toBe(500);
        expect(failed).toBe(true);
        const records = await ctx.db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM daily_records WHERE project_id = $1`, [projectId]);
        expect(records.rows[0]?.total).toBe(0);
        const staged = await ctx.db.query<{ claimed_at: Date | null }>(
          `SELECT claimed_at FROM record_attachments WHERE id = $1`, [file.id]);
        expect(staged.rows[0]?.claimed_at).toBeNull();
      }, { wrapDb });
    });
  });
});