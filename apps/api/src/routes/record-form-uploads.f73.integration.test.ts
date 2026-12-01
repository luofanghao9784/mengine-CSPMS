/**
 * F-73 农民工专项检查、外部检查专用上传集成用例（真实数据库）。
 *
 * 覆盖验收表 1～10 的接口部分：外部检查图片进 f99、签到照片不归档、暂存不归档、
 * 图片类型校验、单字段上限、农民工四字段不归档、农民工公共尾部上传文件关闭、
 * 双向权限与跨项目/跨公司隔离、外部单位看不到 f99 副本。
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { findDailyRecordById } from '../data/daily-records.ts';
import { findProjectById } from '../data/projects.ts';
import { addProjectMember } from '../data/project-members.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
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
const PDF = Buffer.from('%PDF-1.4\n演示检查专用上传（测试）', 'utf8');
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

const EXTERNAL_CONTENT = {
  reason: '演示外部检查事由（测试）',
  category: 'quality',
  checkUnit: '演示检查单位（测试）',
  checkDate: '2026-04-01',
  record: '演示外部检查记录（测试）',
};

const MIGRANT_CONTENT = {
  inspector: '测试-检查人（演示）',
  checkDate: '2026-04-01',
  content: '演示农民工检查内容（测试）',
  replied: true,
};

const MIGRANT_FIELDS = [
  'real_name_roster',
  'attendance_record',
  'spot_check_form',
  'other_check_record',
] as const;

interface Context {
  readonly db: Db;
  readonly app: ReturnType<typeof buildApp>['app'];
  readonly fixture: AccessFixture;
  readonly storageDir: string;
  readonly token: Record<
    'adminA' | 'adminB' | 'chief' | 'inspector' | 'readonly' | 'extOwner' | 'extContractor',
    string
  >;
}

interface AttachmentBody {
  readonly id: string;
  readonly fileName: string;
}

interface FormUploadBody extends AttachmentBody {
  readonly archiveFolderName: string | null;
}

interface RecordBody {
  readonly id: string;
  readonly formUploads: Record<string, FormUploadBody[]>;
}

interface ArchiveFileRow {
  id: string;
  folder_code: string;
  file_name: string;
  original_name: string;
  extension: string;
  publication: string;
  storage_key: string;
  sha256: string;
  uploaded_by_user_id: string;
  source_record_attachment_id: string;
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function recordsPath(projectId: string): string {
  return `/projects/${projectId}/records`;
}

function multipart(file: { readonly fileName: string; readonly content: Buffer }) {
  const boundary = `----mengine-f73-${randomUUID()}`;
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
  const storageDir = await mkdtemp(path.join(tmpdir(), `mengine-f73-${suffix}-`));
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
        readonly: await loginToken(handle.app, fixture.users.readonlyInspector.phone),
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
  slot: 'form_file' | 'form_image' | 'record_file',
  fileName: string,
  content: Buffer,
): Promise<AttachmentBody> {
  const { payload, headers } = multipart({ fileName, content });
  const response = await ctx.app.inject({
    method: 'POST',
    url: `/projects/${ctx.fixture.tenantA.projectAId}/record-attachments?slot=${slot}`,
    headers: { ...auth(token), ...headers },
    payload,
  });
  expect(response.statusCode).toBe(201);
  return response.json<AttachmentBody>();
}

async function createRecord(
  ctx: Context,
  token: string,
  payload: Record<string, unknown>,
): Promise<RecordBody> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: recordsPath(ctx.fixture.tenantA.projectAId),
    headers: auth(token),
    payload,
  });
  expect(response.statusCode).toBe(201);
  return response.json<RecordBody>();
}

async function patchRecord(
  ctx: Context,
  token: string,
  recordId: string,
  payload: Record<string, unknown>,
): Promise<RecordBody> {
  const response = await ctx.app.inject({
    method: 'PATCH',
    url: `${recordsPath(ctx.fixture.tenantA.projectAId)}/${recordId}`,
    headers: auth(token),
    payload,
  });
  expect(response.statusCode).toBe(200);
  return response.json<RecordBody>();
}

async function archiveRows(ctx: Context): Promise<readonly ArchiveFileRow[]> {
  const result = await ctx.db.query<ArchiveFileRow>(
    `SELECT id, folder_code, file_name, original_name, extension, publication, storage_key,
            sha256, uploaded_by_user_id, source_record_attachment_id
     FROM document_files
     WHERE project_id = $1 AND source_record_attachment_id IS NOT NULL
     ORDER BY folder_code, id`,
    [ctx.fixture.tenantA.projectAId],
  );
  return result.rows;
}

async function countRecords(ctx: Context): Promise<number> {
  const result = await ctx.db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM daily_records WHERE project_id = $1`,
    [ctx.fixture.tenantA.projectAId],
  );
  return result.rows[0]?.total ?? 0;
}

async function shaOf(root: string, storageKey: string): Promise<string> {
  return createHash('sha256').update(await readFile(resolveStoragePath(root, storageKey))).digest('hex');
}

describe('F-73 检查表单专用上传', () => {
  registerDatabaseSuite('农民工专项检查与外部检查上传', (database: DatabaseSuite) => {
    it('验收2/7：外部检查暂存不归档，提交后记录图片进 f99、签到照片不归档', async () => {
      await withApp(database, 'external', async (ctx) => {
        const recordImageJpg = await upload(ctx, ctx.token.inspector, 'form_image', '演示记录甲（测试）.jpg', JPG);
        const recordImageJpeg = await upload(ctx, ctx.token.inspector, 'form_image', '演示记录乙（测试）.jpeg', JPG);
        const signIn = await upload(ctx, ctx.token.inspector, 'form_image', '演示签到（测试）.png', PNG);
        const formUploads = {
          external_check_record: [recordImageJpg.id, recordImageJpeg.id],
          sign_in_photos: [signIn.id],
        };

        const draft = await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'check',
          subType: 'external',
          recordDate: '2026-04-01',
          content: EXTERNAL_CONTENT,
          action: 'draft',
          formUploads,
        });
        expect(Object.keys(draft.formUploads)).toEqual(['external_check_record', 'sign_in_photos']);
        expect(draft.formUploads['external_check_record']).toHaveLength(2);
        expect(draft.formUploads['sign_in_photos']).toHaveLength(1);
        // 验收7：暂存不归档。
        expect(await archiveRows(ctx)).toEqual([]);

        await patchRecord(ctx, ctx.token.inspector, draft.id, {
          recordDate: '2026-04-01',
          content: EXTERNAL_CONTENT,
          action: 'submit',
          formUploads,
        });
        const rows = await archiveRows(ctx);
        expect(rows).toHaveLength(2);
        expect(new Set(rows.map((row) => row.folder_code))).toEqual(new Set(['f99']));
        expect(new Set(rows.map((row) => row.extension))).toEqual(new Set(['jpg']));
        expect(new Set(rows.map((row) => row.original_name))).toEqual(
          new Set(['演示记录甲（测试）.jpg', '演示记录乙（测试）.jpeg']),
        );
        const archivedSources = new Set(rows.map((row) => row.source_record_attachment_id));
        expect(archivedSources.has(signIn.id)).toBe(false);
        for (const row of rows) {
          expect(row.publication).toBe('internal');
          expect(row.file_name.endsWith('.jpg')).toBe(false);
          expect(row.uploaded_by_user_id).toBe(ctx.fixture.users.inspectorStaff.id);
          expect(row.sha256).toBe(await shaOf(ctx.storageDir, row.storage_key));
        }

        const detail = await ctx.app.inject({
          method: 'GET',
          url: `${recordsPath(ctx.fixture.tenantA.projectAId)}/${draft.id}`,
          headers: auth(ctx.token.chief),
        });
        expect(detail.statusCode).toBe(200);
        const body = detail.json<RecordBody>();
        expect(body.formUploads['external_check_record']).toHaveLength(2);
        expect(body.formUploads['external_check_record']?.[0]?.archiveFolderName).toBe(
          '记录类 / 外部检查 / 外部检查记录',
        );
        expect(body.formUploads['sign_in_photos']).toHaveLength(1);
        expect(body.formUploads['sign_in_photos']?.[0]?.archiveFolderName).toBeNull();
      });
    });

    it('验收3：外部检查记录图片传 pdf 返回 400 FILE_TYPE_NOT_ALLOWED', async () => {
      await withApp(database, 'file_type', async (ctx) => {
        const { payload, headers } = multipart({
          fileName: '演示记录（测试）.pdf',
          content: PDF,
        });
        const response = await ctx.app.inject({
          method: 'POST',
          url: `/projects/${ctx.fixture.tenantA.projectAId}/record-attachments?slot=form_image`,
          headers: { ...auth(ctx.token.inspector), ...headers },
          payload,
        });
        expect(response.statusCode).toBe(400);
        expect(response.json<{ code: string }>().code).toBe('FILE_TYPE_NOT_ALLOWED');

        const renamed = multipart({ fileName: '演示改图（测试）.jpg', content: PDF });
        const mismatch = await ctx.app.inject({
          method: 'POST',
          url: `/projects/${ctx.fixture.tenantA.projectAId}/record-attachments?slot=form_image`,
          headers: { ...auth(ctx.token.inspector), ...renamed.headers },
          payload: renamed.payload,
        });
        expect(mismatch.statusCode).toBe(400);
        expect(mismatch.json<{ code: string }>().code).toBe('FILE_TYPE_NOT_ALLOWED');
      });
    });

    it('验收4：外部检查单字段 10 张 400，提示含标签与上限 9', async () => {
      await withApp(database, 'limit', async (ctx) => {
        const ids: string[] = [];
        for (let index = 1; index <= 10; index += 1) {
          const uploaded = await upload(
            ctx,
            ctx.token.inspector,
            'form_image',
            `演示图片${index}（测试）.jpg`,
            JPG,
          );
          ids.push(uploaded.id);
        }
        const response = await ctx.app.inject({
          method: 'POST',
          url: recordsPath(ctx.fixture.tenantA.projectAId),
          headers: auth(ctx.token.inspector),
          payload: {
            groupCode: 'check',
            subType: 'external',
            recordDate: '2026-04-02',
            content: EXTERNAL_CONTENT,
            action: 'draft',
            formUploads: { external_check_record: ids },
          },
        });
        expect(response.statusCode).toBe(400);
        expect(response.json<{ code: string; message: string }>()).toMatchObject({
          code: 'RECORD_ATTACHMENT_LIMIT_EXCEEDED',
        });
        const message = response.json<{ message: string }>().message;
        expect(message).toContain('上传外部检查记录');
        expect(message).toContain('9');
        expect(await countRecords(ctx)).toBe(0);
      });
    });

    it('验收5：农民工四个字段各 1 个，提交后无副本，详情逐字段返回', async () => {
      await withApp(database, 'migrant', async (ctx) => {
        const formUploads: Record<string, string[]> = {};
        for (const field of MIGRANT_FIELDS) {
          const uploaded = await upload(
            ctx,
            ctx.token.inspector,
            'form_file',
            `演示-${field}（测试）.pdf`,
            PDF,
          );
          formUploads[field] = [uploaded.id];
        }
        const record = await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'check',
          subType: 'migrant_worker',
          recordDate: '2026-04-01',
          content: MIGRANT_CONTENT,
          action: 'submit',
          formUploads,
        });
        expect(Object.keys(record.formUploads)).toEqual([...MIGRANT_FIELDS]);
        for (const field of MIGRANT_FIELDS) {
          expect(record.formUploads[field]).toHaveLength(1);
          expect(record.formUploads[field]?.[0]?.fileName).toBe(`演示-${field}（测试）.pdf`);
          expect(record.formUploads[field]?.[0]?.archiveFolderName).toBeNull();
        }
        expect(await archiveRows(ctx)).toEqual([]);
      });
    });

    it('验收6：农民工公共尾部传 fileIds 非空 400 RECORD_TAIL_ITEM_NOT_ALLOWED 且不落库', async () => {
      await withApp(database, 'tail', async (ctx) => {
        const tailFile = await upload(ctx, ctx.token.inspector, 'record_file', '演示尾部（测试）.pdf', PDF);
        const response = await ctx.app.inject({
          method: 'POST',
          url: recordsPath(ctx.fixture.tenantA.projectAId),
          headers: auth(ctx.token.inspector),
          payload: {
            groupCode: 'check',
            subType: 'migrant_worker',
            recordDate: '2026-04-01',
            content: MIGRANT_CONTENT,
            action: 'draft',
            fileIds: [tailFile.id],
          },
        });
        expect(response.statusCode).toBe(400);
        expect(response.json<{ code: string }>().code).toBe('RECORD_TAIL_ITEM_NOT_ALLOWED');
        expect(await countRecords(ctx)).toBe(0);
        expect(await archiveRows(ctx)).toEqual([]);
      });
    });

    it('验收8：双向权限、外部单位看不到 f99 副本、跨项目与跨公司隔离', async () => {
      await withApp(database, 'permissions', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const image = await upload(ctx, ctx.token.inspector, 'form_image', '演示权限（测试）.jpg', JPG);
        const record = await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'check',
          subType: 'external',
          recordDate: '2026-04-03',
          content: EXTERNAL_CONTENT,
          action: 'submit',
          formUploads: { external_check_record: [image.id] },
        });
        const rows = await archiveRows(ctx);
        expect(rows).toHaveLength(1);
        const archiveFileId = rows[0]?.id as string;
        const attachmentId = rows[0]?.source_record_attachment_id as string;

        const internalList = await ctx.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/archive/files?folder=f99`,
          headers: auth(ctx.token.adminA),
        });
        expect(internalList.statusCode).toBe(200);
        expect(internalList.json<{ total: number }>().total).toBe(1);

        const internalDetail = await ctx.app.inject({
          method: 'GET',
          url: `${recordsPath(projectId)}/${record.id}`,
          headers: auth(ctx.token.chief),
        });
        expect(internalDetail.statusCode).toBe(200);
        expect(
          internalDetail.json<RecordBody>().formUploads['external_check_record']?.[0],
        ).toMatchObject({
          fileName: '演示权限（测试）.jpg',
          archiveFolderName: '记录类 / 外部检查 / 外部检查记录',
        });

        // 只读成员：不能上传、不能保存，库不变。
        const readonlyParts = multipart({ fileName: '演示只读（测试）.jpg', content: JPG });
        const readonlyUpload = await ctx.app.inject({
          method: 'POST',
          url: `/projects/${projectId}/record-attachments?slot=form_image`,
          headers: { ...auth(ctx.token.readonly), ...readonlyParts.headers },
          payload: readonlyParts.payload,
        });
        expect(readonlyUpload.statusCode).toBe(403);
        const readonlySave = await ctx.app.inject({
          method: 'POST',
          url: recordsPath(projectId),
          headers: auth(ctx.token.readonly),
          payload: {
            groupCode: 'check',
            subType: 'external',
            recordDate: '2026-04-03',
            content: EXTERNAL_CONTENT,
            action: 'draft',
          },
        });
        expect(readonlySave.statusCode).toBe(403);
        expect(await countRecords(ctx)).toBe(1);

        // 外部单位：列表看不到 f99，直链/下载也拿不到。
        const externalList = await ctx.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/archive/files?folder=f99`,
          headers: auth(ctx.token.extOwner),
        });
        expect(externalList.statusCode).toBe(200);
        expect(externalList.json<{ total: number }>().total).toBe(0);
        const externalArchive = await ctx.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/archive/files/${archiveFileId}/download`,
          headers: auth(ctx.token.extOwner),
        });
        expect([403, 404]).toContain(externalArchive.statusCode);
        const externalAttachment = await ctx.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/record-attachments/${attachmentId}/download`,
          headers: auth(ctx.token.extOwner),
        });
        expect(externalAttachment.statusCode).toBe(403);
        const externalContractorUpload = await ctx.app.inject({
          method: 'POST',
          url: `/projects/${projectId}/record-attachments?slot=form_image`,
          headers: { ...auth(ctx.token.extContractor), ...readonlyParts.headers },
          payload: readonlyParts.payload,
        });
        expect(externalContractorUpload.statusCode).toBe(403);

        // 跨项目 / 跨公司：详情与直链都看不到。
        for (const token of [ctx.token.chief, ctx.token.adminB]) {
          const hidden = await ctx.app.inject({
            method: 'GET',
            url: `${recordsPath(ctx.fixture.tenantA.projectBId)}/${record.id}`,
            headers: auth(token),
          });
          expect([403, 404]).toContain(hidden.statusCode);
        }
        const crossTenant = await ctx.app.inject({
          method: 'GET',
          url: `${recordsPath(projectId)}/${record.id}`,
          headers: auth(ctx.token.adminB),
        });
        expect([403, 404]).toContain(crossTenant.statusCode);
        expect(
          await findDailyRecordById(
            ctx.db,
            pScope(ctx.fixture.tenantA.tenantId, ctx.fixture.tenantA.projectBId),
            record.id,
            ctx.fixture.users.chief.id,
          ),
        ).toBeNull();
        expect(
          await findDailyRecordById(
            ctx.db,
            pScope(ctx.fixture.tenantB.tenantId, ctx.fixture.tenantB.projectId),
            record.id,
            ctx.fixture.users.otherTenantAdmin.id,
          ),
        ).toBeNull();
      });
    });
  });
});