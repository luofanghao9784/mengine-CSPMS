/**
 * F-68 每日记录尾部附件按立达目录归档集成用例（真实数据库）。
 *
 * 覆盖验收表 1～12：暂存不归档、提交归档（内容与副本校验）、重复保存/审批不重复、
 * 文件与图片分别进目录、不归档子表单、f54 非末级目录、编辑移除/新增、删除记录级联
 * 与孤儿清理、手工删副本不补回、双向权限与跨项目/跨公司隔离、复制失败整体回滚。
 * 验收 13 由 record-tail-archive.test.ts 覆盖；14 见小结（无台账卡片映射这些目录）。
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { cleanupOrphanAttachments } from '../db/event-attachment-cleanup.ts';
import { createDb, type Db } from '../data/db.ts';
import { findProjectById } from '../data/projects.ts';
import { addProjectMember } from '../data/project-members.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import { updateDailyRecord } from '../data/daily-records.ts';
import { findArchiveFileById, listArchiveFiles } from '../data/archive-files.ts';
import { listRecordTailAttachments } from '../data/record-attachments.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import { findActiveTenantMemberForUser } from '../data/tenant-access.ts';
import { resolveStoragePath } from '../files/storage.ts';
import type { ProjectStatus } from '../data/types.ts';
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

const ALL_TENANT_PERMISSIONS: readonly string[] = [...TENANT_PERMISSION_CODES];
const PDF = Buffer.from('%PDF-1.4\n演示见证取样文件（测试）', 'utf8');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

interface Context {
  readonly db: Db;
  readonly app: ReturnType<typeof buildApp>['app'];
  readonly fixture: AccessFixture;
  readonly storageDir: string;
  readonly token: Record<'adminA' | 'adminB' | 'chief' | 'inspector' | 'extOwner' | 'special', string>;
}

interface ArchiveFileRow {
  id: string;
  scope_kind: string;
  folder_code: string;
  file_name: string;
  original_name: string;
  extension: string;
  publication: string;
  keywords: string[];
  storage_key: string;
  sha256: string;
  uploaded_by_user_id: string;
  source_record_attachment_id: string;
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

/** 从归档下载响应头取 RFC 5987 文件名（文件名只带一个扩展名）。 */
function dispositionFileName(header: string | undefined): string {
  expect(header).toBeDefined();
  const encoded = (header as string).split("filename*=UTF-8''")[1];
  expect(encoded).toBeDefined();
  return decodeURIComponent(encoded as string);
}

function multipart(file: { readonly fileName: string; readonly content: Buffer }) {
  const boundary = `----mengine-f68-${randomUUID()}`;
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
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  const storageDir = await mkdtemp(path.join(tmpdir(), `mengine-f68-${suffix}-`));
  const db = createDb(url);
  const handle = buildApp({
    env: { ...BASE_ENV, FILE_STORAGE_DIR: storageDir },
    db,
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
      token: {
        adminA: await loginToken(handle.app, fixture.tenantA.ownerPhone),
        adminB: await loginToken(handle.app, fixture.users.otherTenantAdmin.phone),
        chief: await loginToken(handle.app, fixture.users.chief.phone),
        inspector: await loginToken(handle.app, fixture.users.inspectorStaff.phone),
        extOwner: await loginToken(handle.app, fixture.users.extOwner.phone),
        special: await loginToken(handle.app, fixture.users.specialUser.phone),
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
  slot: 'record_file' | 'record_image',
  fileName: string,
  content: Buffer,
): Promise<{ id: string; fileName: string }> {
  const projectId = ctx.fixture.tenantA.projectAId;
  const { payload, headers } = multipart({ fileName, content });
  const response = await ctx.app.inject({
    method: 'POST',
    url: `/projects/${projectId}/record-attachments?slot=${slot}`,
    headers: { ...auth(token), ...headers },
    payload,
  });
  expect(response.statusCode).toBe(201);
  return response.json();
}

const WITNESS_CONTENT = {
  sampleName: '演示钢筋（测试）',
  samplingPart: '演示取样部位（测试）',
  quantity: '10',
  unit: '组',
  witness: '测试-见证人（演示）',
  sampledAt: '2026-04-01T09:00',
};
const TOPIC_CONTENT = {
  meetingAt: '2026-04-02T09:00',
  location: '演示会议室（测试）',
  host: '测试-主持（演示）',
  recorder: '测试-记录（演示）',
  content: '演示专题会议内容（测试）',
  topic: '演示专题（测试）',
  category: 'quality',
};
const DIVISION_CONTENT = {
  workName: '演示分部工程（测试）',
  part: '演示验收部位（测试）',
  applicantUnit: '演示申请单位（测试）',
  acceptors: '测试-验收人（演示）',
  acceptedAt: '2026-04-03T10:00',
  result: 'pass',
};
const INSPECTION_CONTENT = {
  inspectionPart: '演示巡视部位（测试）',
  workName: '演示工作（测试）',
  inspectionContent: '演示巡视内容（测试）',
  issues: '无问题（测试）',
  rectification: '无需整改（测试）',
};
const DESIGN_CHANGE_CONTENT = {
  issuer: '测试-发文单位（演示）',
  recipient: '测试-收文单位（演示）',
  subject: '演示设计变更（测试）',
  content: '演示设计变更内容（测试）',
};

async function createRecord(
  ctx: Context,
  token: string,
  payload: Record<string, unknown>,
): Promise<{ id: string; status: string; files: Array<{ id: string; fileName: string; archiveFolderName: string | null }> }> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: `/projects/${ctx.fixture.tenantA.projectAId}/records`,
    headers: auth(token),
    payload,
  });
  expect(response.statusCode).toBe(201);
  return response.json();
}

async function submitRecord(
  ctx: Context,
  token: string,
  recordId: string,
  payload: Record<string, unknown>,
): Promise<{ id: string; status: string; files: Array<{ id: string; fileName: string; archiveFolderName: string | null }> }> {
  const response = await ctx.app.inject({
    method: 'PATCH',
    url: `/projects/${ctx.fixture.tenantA.projectAId}/records/${recordId}`,
    headers: auth(token),
    payload,
  });
  expect(response.statusCode).toBe(200);
  return response.json();
}

async function archiveRows(ctx: Context): Promise<readonly ArchiveFileRow[]> {
  const result = await ctx.db.query<ArchiveFileRow>(
    `SELECT id, scope_kind, folder_code, file_name, original_name, extension, publication, keywords,
            storage_key, sha256, uploaded_by_user_id, source_record_attachment_id
     FROM document_files
     WHERE project_id = $1 AND source_record_attachment_id IS NOT NULL
     ORDER BY folder_code, id`,
    [ctx.fixture.tenantA.projectAId],
  );
  return result.rows;
}

async function attachmentStorageKeys(ctx: Context, ids: readonly string[]): Promise<Map<string, string>> {
  const result = await ctx.db.query<{ id: string; storage_key: string }>(
    `SELECT id, storage_key FROM record_attachments
     WHERE project_id = $1 AND id = ANY($2::uuid[])`,
    [ctx.fixture.tenantA.projectAId, ids],
  );
  return new Map(result.rows.map((row) => [row.id, row.storage_key]));
}

async function shaOf(root: string, storageKey: string): Promise<string> {
  return createHash('sha256').update(await readFile(resolveStoragePath(root, storageKey))).digest('hex');
}

describe('F-68 记录尾部附件归档', () => {
  registerDatabaseSuite('记录尾部归档', (database: DatabaseSuite) => {
    it('验收1/2/3：暂存不归档；提交进 f92；重复保存与审批不重复归档', async () => {
      await withApp(database, 'basic', async (ctx) => {
        const file1 = await upload(ctx, ctx.token.inspector, 'record_file', '演示取样甲（测试）.pdf', PDF);
        const file2 = await upload(ctx, ctx.token.inspector, 'record_file', '演示取样乙（测试）.pdf', PDF);
        const draft = await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'sampling',
          subType: 'witness',
          recordDate: '2026-04-01',
          content: WITNESS_CONTENT,
          action: 'draft',
          fileIds: [file1.id, file2.id],
        });
        expect(draft.status).toBe('draft');
        expect(await archiveRows(ctx)).toEqual([]);

        const submitted = await submitRecord(ctx, ctx.token.inspector, draft.id, {
          recordDate: '2026-04-01',
          content: WITNESS_CONTENT,
          action: 'submit',
          fileIds: [file1.id, file2.id],
        });
        expect(submitted.status).toBe('submitted');
        const rows = await archiveRows(ctx);
        expect(rows.map((row) => row.folder_code)).toEqual(['f92', 'f92']);
        // file_name 与归档页手工上传一致：不含扩展名；extension 单独存；original_name 保留原名。
        expect(rows.map((row) => row.file_name).sort()).toEqual([
          '演示取样甲（测试）',
          '演示取样乙（测试）',
        ].sort());
        expect(rows.map((row) => row.extension)).toEqual(['pdf', 'pdf']);
        expect(rows.map((row) => row.original_name).sort()).toEqual([
          '演示取样甲（测试）.pdf',
          '演示取样乙（测试）.pdf',
        ].sort());
        const sources = await attachmentStorageKeys(ctx, [file1.id, file2.id]);
        for (const row of rows) {
          const sourceKey = sources.get(row.source_record_attachment_id);
          expect(sourceKey).toBeDefined();
          expect(row.storage_key).not.toBe(sourceKey);
          expect(row.publication).toBe('internal');
          expect(row.scope_kind).toBe('project');
          expect(row.keywords).toEqual([]);
          expect(row.uploaded_by_user_id).toBe(ctx.fixture.users.inspectorStaff.id);
          expect(await shaOf(ctx.storageDir, row.storage_key)).toBe(
            await shaOf(ctx.storageDir, sourceKey as string),
          );
          expect(row.sha256).toBe(await shaOf(ctx.storageDir, row.storage_key));
        }
        const downloadedRow = rows.find((row) => row.file_name === '演示取样甲（测试）');
        expect(downloadedRow).toBeDefined();
        const downloaded = await ctx.app.inject({
          method: 'GET',
          url: `/projects/${ctx.fixture.tenantA.projectAId}/archive/files/${downloadedRow?.id}/download`,
          headers: auth(ctx.token.chief),
        });
        expect(downloaded.statusCode).toBe(200);
        const downloadName = dispositionFileName(downloaded.headers['content-disposition']);
        expect(downloadName).toBe('演示取样甲（测试）.pdf');
        expect(downloadName.match(/\./gu)).toHaveLength(1);
        expect(submitted.files.map((file) => file.archiveFolderName)).toEqual([
          '记录类 / 见证取样资料 / 见证取样和见证送检记录及资料',
          '记录类 / 见证取样资料 / 见证取样和见证送检记录及资料',
        ]);

        await submitRecord(ctx, ctx.token.chief, draft.id, {
          recordDate: '2026-04-01',
          content: WITNESS_CONTENT,
          action: 'submit',
          fileIds: [file1.id, file2.id],
        });
        expect(await archiveRows(ctx)).toHaveLength(2);

        const approved = await ctx.app.inject({
          method: 'POST',
          url: `/projects/${ctx.fixture.tenantA.projectAId}/approvals/approve`,
          headers: auth(ctx.token.chief),
          payload: { targetType: 'daily_record', ids: [draft.id], expectedStatus: 'submitted' },
        });
        expect(approved.statusCode).toBe(200);
        expect(await archiveRows(ctx)).toHaveLength(2);
      });
    });

    it('验收4/5/6：专题会议文件 f111、图片 f112；分部验收只归档图片 f34；巡视检查不归档', async () => {
      await withApp(database, 'targets', async (ctx) => {
        const topicFile = await upload(ctx, ctx.token.inspector, 'record_file', '演示专题文件（测试）.pdf', PDF);
        const topicImage = await upload(ctx, ctx.token.inspector, 'record_image', '演示专题照片（测试）.png', PNG);
        await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'meeting',
          subType: 'topic',
          recordDate: '2026-04-02',
          content: TOPIC_CONTENT,
          action: 'submit',
          fileIds: [topicFile.id],
          imageIds: [topicImage.id],
        });
        let rows = await archiveRows(ctx);
        expect(rows.map((row) => row.folder_code).sort()).toEqual(['f111', 'f112']);
        const topicFileRow = rows.find((row) => row.folder_code === 'f111');
        expect(topicFileRow?.file_name).toBe('演示专题文件（测试）');
        expect(topicFileRow?.original_name).toBe('演示专题文件（测试）.pdf');
        expect(topicFileRow?.extension).toBe('pdf');
        const topicImageRow = rows.find((row) => row.folder_code === 'f112');
        expect(topicImageRow?.file_name).toBe('演示专题照片（测试）');
        expect(topicImageRow?.original_name).toBe('演示专题照片（测试）.png');
        expect(topicImageRow?.extension).toBe('png');

        await ctx.db.query(`DELETE FROM document_files WHERE source_record_attachment_id IS NOT NULL`);
        const divisionFile = await upload(ctx, ctx.token.inspector, 'record_file', '演示分部文件（测试）.pdf', PDF);
        const divisionImage = await upload(ctx, ctx.token.inspector, 'record_image', '演示分部图片（测试）.jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
        // F-71：立达分部/单位工程验收没有公共尾部「上传文件」，传非空 fileIds 整笔 400。
        const rejectedTailFiles = await ctx.app.inject({
          method: 'POST',
          url: `/projects/${ctx.fixture.tenantA.projectAId}/records`,
          headers: auth(ctx.token.inspector),
          payload: {
            groupCode: 'acceptance',
            subType: 'division',
            recordDate: '2026-04-03',
            content: DIVISION_CONTENT,
            action: 'submit',
            fileIds: [divisionFile.id],
            imageIds: [divisionImage.id],
          },
        });
        expect(rejectedTailFiles.statusCode).toBe(400);
        expect(rejectedTailFiles.json<{ code: string }>().code).toBe('RECORD_TAIL_ITEM_NOT_ALLOWED');
        expect(await archiveRows(ctx)).toEqual([]);
        await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'acceptance',
          subType: 'division',
          recordDate: '2026-04-03',
          content: DIVISION_CONTENT,
          action: 'submit',
          imageIds: [divisionImage.id],
        });
        rows = await archiveRows(ctx);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.folder_code).toBe('f34');
        expect(rows[0]?.file_name).toBe('演示分部图片（测试）');
        expect(rows[0]?.original_name).toBe('演示分部图片（测试）.jpeg');
        // 源文件 .jpeg 归一为归档页已有的 jpg，预览与下载都只有一个扩展名。
        expect(rows[0]?.extension).toBe('jpg');
        const divisionDownload = await ctx.app.inject({
          method: 'GET',
          url: `/projects/${ctx.fixture.tenantA.projectAId}/archive/files/${rows[0]?.id}/download`,
          headers: auth(ctx.token.chief),
        });
        expect(divisionDownload.statusCode).toBe(200);
        const divisionDownloadName = dispositionFileName(
          divisionDownload.headers['content-disposition'],
        );
        expect(divisionDownloadName).toBe('演示分部图片（测试）.jpeg');
        expect(divisionDownloadName.match(/\./gu)).toHaveLength(1);

        await ctx.db.query(`DELETE FROM document_files WHERE source_record_attachment_id IS NOT NULL`);
        const inspectionFile = await upload(ctx, ctx.token.inspector, 'record_file', '演示巡视文件（测试）.pdf', PDF);
        await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'inspection',
          subType: 'quality',
          recordDate: '2026-04-04',
          content: INSPECTION_CONTENT,
          action: 'submit',
          fileIds: [inspectionFile.id],
        });
        expect(await archiveRows(ctx)).toEqual([]);
      });
    });

    it('验收7：设计变更进 f54，归档页能按 f54 查到；手工上传 f54 仍被拒', async () => {
      await withApp(database, 'f54', async (ctx) => {
        const file = await upload(ctx, ctx.token.inspector, 'record_file', '演示变更文件（测试）.pdf', PDF);
        await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'document',
          subType: 'design_change',
          recordDate: '2026-04-05',
          content: DESIGN_CHANGE_CONTENT,
          action: 'submit',
          fileIds: [file.id],
        });
        const rows = await archiveRows(ctx);
        expect(rows.map((row) => row.folder_code)).toEqual(['f54']);

        const listed = await ctx.app.inject({
          method: 'GET',
          url: `/projects/${ctx.fixture.tenantA.projectAId}/archive/files?folder=f54`,
          headers: auth(ctx.token.inspector),
        });
        expect(listed.statusCode).toBe(200);
        const body = listed.json<{ items: Array<{ id: string; fileName: string; extension: string }> }>();
        expect(body.items.map((item) => item.fileName)).toContain('演示变更文件（测试）');
        expect(body.items.find((item) => item.id === rows[0]?.id)?.extension).toBe('pdf');

        const boundary = `----mengine-f68-upload-${randomUUID()}`;
        const payload = Buffer.concat([
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="演示手工（测试）.pdf"\r\nContent-Type: application/pdf\r\n\r\n`,
            'utf8',
          ),
          PDF,
          Buffer.from(
            `\r\n--${boundary}\r\nContent-Disposition: form-data; name="folderCode"\r\n\r\nf54\r\n--${boundary}--\r\n`,
            'utf8',
          ),
        ]);
        const rejected = await ctx.app.inject({
          method: 'POST',
          url: `/projects/${ctx.fixture.tenantA.projectAId}/archive/files`,
          headers: { ...auth(ctx.token.inspector), 'content-type': `multipart/form-data; boundary=${boundary}` },
          payload,
        });
        expect(rejected.statusCode).toBe(400);
      });
    });

    it('验收8/10：编辑移除的副本删除、新增的归档；手工删副本后再次保存不补回', async () => {
      await withApp(database, 'edit', async (ctx) => {
        const keep = await upload(ctx, ctx.token.chief, 'record_file', '演示保留（测试）.pdf', PDF);
        const drop = await upload(ctx, ctx.token.chief, 'record_file', '演示移除（测试）.pdf', PDF);
        const record = await createRecord(ctx, ctx.token.chief, {
          groupCode: 'sampling',
          subType: 'witness',
          recordDate: '2026-04-06',
          content: WITNESS_CONTENT,
          action: 'submit',
          fileIds: [keep.id, drop.id],
        });
        expect(await archiveRows(ctx)).toHaveLength(2);

        const added = await upload(ctx, ctx.token.chief, 'record_file', '演示新增（测试）.pdf', PDF);
        await submitRecord(ctx, ctx.token.chief, record.id, {
          recordDate: '2026-04-06',
          content: WITNESS_CONTENT,
          action: 'submit',
          fileIds: [keep.id, added.id],
        });
        let rows = await archiveRows(ctx);
        expect(rows.map((row) => row.file_name).sort()).toEqual([
          '演示保留（测试）',
          '演示新增（测试）',
        ]);

        const keptRow = rows.find((row) => row.file_name === '演示保留（测试）');
        expect(keptRow).toBeDefined();
        const deleted = await ctx.app.inject({
          method: 'DELETE',
          url: `/projects/${ctx.fixture.tenantA.projectAId}/archive/files/${keptRow?.id}`,
          headers: auth(ctx.token.chief),
        });
        expect(deleted.statusCode).toBe(204);
        const remainingAttachments = await ctx.db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM record_attachments WHERE daily_record_id = $1`,
          [record.id],
        );
        expect(remainingAttachments.rows[0]?.total).toBe(2);

        await submitRecord(ctx, ctx.token.chief, record.id, {
          recordDate: '2026-04-06',
          content: WITNESS_CONTENT,
          action: 'submit',
          fileIds: [keep.id, added.id],
        });
        rows = await archiveRows(ctx);
        expect(rows.map((row) => row.file_name)).toEqual(['演示新增（测试）']);
      });
    });

    it('验收9：删除记录随外键级联删副本行，宽限过后孤儿清理删物理副本', async () => {
      await withApp(database, 'delete', async (ctx) => {
        const file = await upload(ctx, ctx.token.inspector, 'record_file', '演示删除（测试）.pdf', PDF);
        const record = await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'sampling',
          subType: 'witness',
          recordDate: '2026-04-07',
          content: WITNESS_CONTENT,
          action: 'submit',
          fileIds: [file.id],
        });
        const rows = await archiveRows(ctx);
        expect(rows).toHaveLength(1);
        const archiveKey = rows[0]?.storage_key as string;

        await ctx.db.query(`DELETE FROM daily_records WHERE tenant_id = $1 AND id = $2`, [
          ctx.fixture.tenantA.tenantId,
          record.id,
        ]);
        expect(await archiveRows(ctx)).toEqual([]);

        const old = new Date(Date.now() - 120 * 60 * 1000);
        await utimes(resolveStoragePath(ctx.storageDir, archiveKey), old, old);
        const outcome = await cleanupOrphanAttachments(ctx.db, {
          FILE_STORAGE_DIR: ctx.storageDir,
          FILE_ORPHAN_GRACE_MINUTES: '5',
        });
        expect(outcome.failureCount).toBe(0);
        await expect(stat(resolveStoragePath(ctx.storageDir, archiveKey))).rejects.toMatchObject({
          code: 'ENOENT',
        });
      });
    });

    it('验收11：内部人员可看可下载；外部/跨项目/跨公司看不到也直链拿不到', async () => {
      await withApp(database, 'permissions', async (ctx) => {
        const file = await upload(ctx, ctx.token.inspector, 'record_file', '演示权限（测试）.pdf', PDF);
        const record = await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'sampling',
          subType: 'witness',
          recordDate: '2026-04-08',
          content: WITNESS_CONTENT,
          action: 'submit',
          fileIds: [file.id],
        });
        const rows = await archiveRows(ctx);
        expect(rows).toHaveLength(1);
        const archiveId = rows[0]?.id as string;
        const archivePath = `/projects/${ctx.fixture.tenantA.projectAId}/archive/files`;
        const attachmentPath = `/projects/${ctx.fixture.tenantA.projectAId}/record-attachments`;

        const internalList = await ctx.app.inject({
          method: 'GET',
          url: `${archivePath}?folder=f92`,
          headers: auth(ctx.token.chief),
        });
        expect(internalList.statusCode).toBe(200);
        expect(internalList.json<{ total: number }>().total).toBe(1);
        const internalDownload = await ctx.app.inject({
          method: 'GET',
          url: `${archivePath}/${archiveId}/download`,
          headers: auth(ctx.token.chief),
        });
        expect(internalDownload.statusCode).toBe(200);
        expect(internalDownload.body).toBe(PDF.toString('utf8'));

        const externalList = await ctx.app.inject({
          method: 'GET',
          url: `${archivePath}?folder=f92`,
          headers: auth(ctx.token.extOwner),
        });
        expect(externalList.statusCode).toBe(200);
        expect(externalList.json<{ total: number }>().total).toBe(0);
        const externalDownload = await ctx.app.inject({
          method: 'GET',
          url: `${archivePath}/${archiveId}/download`,
          headers: auth(ctx.token.extOwner),
        });
        expect(externalDownload.statusCode).toBe(404);

        const externalRecord = await ctx.app.inject({
          method: 'GET',
          url: `${attachmentPath}/${file.id}/download`,
          headers: auth(ctx.token.extOwner),
        });
        expect(externalRecord.statusCode).toBe(403);

        const internalRecord = await ctx.app.inject({
          method: 'GET',
          url: `${attachmentPath}/${file.id}/download`,
          headers: auth(ctx.token.chief),
        });
        expect(internalRecord.statusCode).toBe(200);
        expect(internalRecord.body).toBe(PDF.toString('utf8'));

        const crossProject = await ctx.app.inject({
          method: 'GET',
          url: `${archivePath}/${archiveId}/download`,
          headers: auth(ctx.token.special),
        });
        expect([403, 404]).toContain(crossProject.statusCode);
        const crossTenant = await ctx.app.inject({
          method: 'GET',
          url: `${archivePath}/${archiveId}/download`,
          headers: auth(ctx.token.adminB),
        });
        expect([403, 404]).toContain(crossTenant.statusCode);

        // 仓储层也必须带 tenant_id + project_id：同公司另一个项目、另一家公司都查不到。
        const projectBScope = pScope(ctx.fixture.tenantA.tenantId, ctx.fixture.tenantA.projectBId);
        const tenantBScope = pScope(ctx.fixture.tenantB.tenantId, ctx.fixture.tenantB.projectId);
        expect(await findArchiveFileById(ctx.db, projectBScope, archiveId, true)).toBeNull();
        expect(await findArchiveFileById(ctx.db, tenantBScope, archiveId, true)).toBeNull();
        expect(
          (await listArchiveFiles(
            ctx.db,
            projectBScope,
            { folderCodes: ['f92'], page: 1, pageSize: 10 },
            true,
          )).total,
        ).toBe(0);
        expect((await listRecordTailAttachments(ctx.db, projectBScope, record.id)).files).toEqual([]);
        expect((await listRecordTailAttachments(ctx.db, tenantBScope, record.id)).files).toEqual([]);
        expect(record.status).toBe('submitted');
      });
    });

    it('验收12：复制失败时记录状态不变、无归档行、无残留文件', async () => {
      await withApp(database, 'rollback', async (ctx) => {
        const file = await upload(ctx, ctx.token.inspector, 'record_file', '演示回滚（测试）.pdf', PDF);
        const draft = await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'sampling',
          subType: 'witness',
          recordDate: '2026-04-09',
          content: WITNESS_CONTENT,
          action: 'draft',
          fileIds: [file.id],
        });
        const before = (await listFiles(ctx.storageDir)).sort();
        await expect(
          updateDailyRecord(ctx.db, pScope(ctx.fixture.tenantA.tenantId, ctx.fixture.tenantA.projectAId), draft.id, {
            recordDate: '2026-04-09',
            content: WITNESS_CONTENT,
            summary: '演示见证取样（测试）',
            action: 'submit',
            actorUserId: ctx.fixture.users.inspectorStaff.id,
            actorPermissions: ['project.record.update_own'],
            fileIds: [file.id],
            recordTailArchive: {
              storageDir: ctx.storageDir,
              copyFile: async () => {
                throw new Error('演示-复制失败（测试）');
              },
            },
          }),
        ).rejects.toThrow('演示-复制失败（测试）');

        const status = await ctx.db.query<{ status: string }>(
          `SELECT status FROM daily_records WHERE id = $1`,
          [draft.id],
        );
        expect(status.rows[0]?.status).toBe('draft');
        expect(await archiveRows(ctx)).toEqual([]);
        expect((await listFiles(ctx.storageDir)).sort()).toEqual(before);
      });
    });
  });
});