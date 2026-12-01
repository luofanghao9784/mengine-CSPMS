/**
 * F-71 每日记录「表单专用上传字段」底座与分部/单位工程验收集成用例（真实数据库）。
 *
 * 覆盖验收表 1～15：迁移重放与 CHECK、目录一致（另见 catalog 用例）、暂存不归档、
 * 提交按字段进 f29～f33 / f36～f40、重复提交与退回重提幂等、编辑替换字段、
 * 删除记录级联、非法字段键与超限、文件类型、他人暂存与槽位不符、双向权限与
 * 跨项目/跨公司隔离、公共尾部「上传文件」关闭、暂存清理。
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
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
import { listRecordFormUploads } from '../data/record-attachments.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import { findActiveTenantMemberForUser } from '../data/tenant-access.ts';
import { resolveStoragePath } from '../files/storage.ts';
import type { ProjectStatus } from '../data/types.ts';
import { MIGRATIONS_DIR } from '../db/commands.ts';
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
const PDF = Buffer.from('%PDF-1.4\n演示表单专用上传（测试）', 'utf8');
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const EXE = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
const FORM_MIGRATION = path.join(
  MIGRATIONS_DIR,
  '20261208000000_f71_record_form_uploads',
  'migration.sql',
);

const DIVISION_CONTENT = {
  workName: '演示分部工程（测试）',
  part: '演示验收部位（测试）',
  applicantUnit: '演示申请单位（测试）',
  acceptors: '测试-验收人（演示）',
  acceptedAt: '2026-04-03T10:00',
  result: 'pass',
};

const UNIT_CONTENT = {
  ...DIVISION_CONTENT,
  workName: '演示单位工程（测试）',
};

const DIVISION_FIELDS = [
  'engineering_quality_assessment_report',
  'inspection_report',
  'acceptance_record_form_of_the_supervisory_department',
  'meeting_minutes',
  'rectification_reply',
] as const;

const UNIT_FIELDS = [
  'engineering_quality_assessment_report',
  'acceptance_plan',
  'acceptance_reporting_material',
  'supervisory_department_acceptance_record',
  'meeting_minutes',
  'rectification_reply',
  'archiv',
] as const;

type FormSlot = 'form_file' | 'form_image';
type TailSlot = 'record_file' | 'record_image';

interface Context {
  readonly db: Db;
  readonly app: ReturnType<typeof buildApp>['app'];
  readonly fixture: AccessFixture;
  readonly storageDir: string;
  readonly url: string;
  readonly token: Record<
    | 'adminA'
    | 'adminB'
    | 'chief'
    | 'inspector'
    | 'readonly'
    | 'extOwner'
    | 'extContractor',
    string
  >;
}

interface AttachmentBody {
  readonly id: string;
  readonly fileName: string;
}

interface RecordBody {
  readonly id: string;
  readonly status: string;
  readonly formUploads: Record<string, AttachmentBody[]>;
  readonly code?: string;
  readonly message?: string;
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
  const boundary = `----mengine-f71-${randomUUID()}`;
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
  const entries = await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
    if (
      typeof error === 'object'
      && error !== null
      && 'code' in error
      && error.code === 'ENOENT'
    ) {
      return [];
    }
    throw error;
  });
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
  const storageDir = await mkdtemp(path.join(tmpdir(), `mengine-f71-${suffix}-`));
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
      url,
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
  slot: FormSlot | TailSlot,
  fileName: string,
  content: Buffer,
): Promise<AttachmentBody> {
  const projectId = ctx.fixture.tenantA.projectAId;
  const { payload, headers } = multipart({ fileName, content });
  const response = await ctx.app.inject({
    method: 'POST',
    url: `/projects/${projectId}/record-attachments?slot=${slot}`,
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

async function shaOf(root: string, storageKey: string): Promise<string> {
  return createHash('sha256').update(await readFile(resolveStoragePath(root, storageKey))).digest('hex');
}

async function countRecords(ctx: Context): Promise<number> {
  const result = await ctx.db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM daily_records WHERE project_id = $1`,
    [ctx.fixture.tenantA.projectAId],
  );
  return result.rows[0]?.total ?? 0;
}

async function uploadEachField(
  ctx: Context,
  token: string,
  fields: readonly string[],
  prefix: string,
): Promise<Record<string, readonly string[]>> {
  const formUploads: Record<string, string[]> = {};
  for (const field of fields) {
    const uploaded = await upload(ctx, token, 'form_file', `${prefix}-${field}.pdf`, PDF);
    formUploads[field] = [uploaded.id];
  }
  return formUploads;
}

function invalidFieldCodeInsertSql(): string {
  return `INSERT INTO record_attachments
      (tenant_id, project_id, slot, field_code, file_name, storage_key, size_bytes, sha256,
       mime_type, uploaded_by_user_id)
    VALUES ($1, $2, 'form_file', 'Bad-Code', '演示（测试）.pdf', $3, 1,
            'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            'application/pdf', $4)`;
}

describe('F-71 表单专用上传', () => {
  registerDatabaseSuite('表单专用上传底座', (database: DatabaseSuite) => {
    it('验收1：迁移可重放幂等；CHECK 拒绝非法 field_code 与已转正 form_* 缺 field_code', async () => {
      await withApp(database, 'migration', async (ctx) => {
        const again = await runCli(['migrate'], { DATABASE_URL: ctx.url });
        expect(again.code).toBe(0);
        expect(again.output).toContain('No pending migrations to apply');
        // 直接再执行一次迁移 SQL，验证 DROP/ADD 与 IF NOT EXISTS 的重复执行幂等。
        await ctx.db.query(await readFile(FORM_MIGRATION, 'utf8'));

        const projectId = ctx.fixture.tenantA.projectAId;
        const record = await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'acceptance',
          subType: 'division',
          recordDate: '2026-04-01',
          content: DIVISION_CONTENT,
          action: 'draft',
        });
        const userId = ctx.fixture.users.inspectorStaff.id;

        const invalidCode = await ctx.db
          .query(invalidFieldCodeInsertSql(), [
            ctx.fixture.tenantA.tenantId,
            projectId,
            randomUUID(),
            userId,
          ])
          .catch((error: unknown) => error);
        expect(invalidCode).toMatchObject({ code: '23514' });

        const claimedWithoutField = await ctx.db
          .query(
            `INSERT INTO record_attachments
               (tenant_id, project_id, daily_record_id, slot, file_name, storage_key,
                size_bytes, sha256, mime_type, uploaded_by_user_id, claimed_at)
             VALUES ($1, $2, $3, 'form_file', '演示（测试）.pdf', $4, 1,
                     'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                     'application/pdf', $5, NOW())`,
            [ctx.fixture.tenantA.tenantId, projectId, record.id, randomUUID(), userId],
          )
          .catch((error: unknown) => error);
        expect(claimedWithoutField).toMatchObject({ code: '23514' });

        const fieldOnTailSlot = await ctx.db
          .query(
            `INSERT INTO record_attachments
               (tenant_id, project_id, daily_record_id, slot, field_code, file_name, storage_key,
                size_bytes, sha256, mime_type, uploaded_by_user_id, claimed_at)
             VALUES ($1, $2, $3, 'record_file', 'meeting_minutes', '演示（测试）.pdf', $4, 1,
                     'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                     'application/pdf', $5, NOW())`,
            [ctx.fixture.tenantA.tenantId, projectId, record.id, randomUUID(), userId],
          )
          .catch((error: unknown) => error);
        expect(fieldOnTailSlot).toMatchObject({ code: '23514' });

        const valid = await ctx.db.query(
          `INSERT INTO record_attachments
             (tenant_id, project_id, daily_record_id, slot, field_code, file_name, storage_key,
              size_bytes, sha256, mime_type, uploaded_by_user_id, claimed_at)
           VALUES ($1, $2, $3, 'form_file', 'meeting_minutes', '演示（测试）.pdf', $4, 1,
                   'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                   'application/pdf', $5, NOW())`,
          [ctx.fixture.tenantA.tenantId, projectId, record.id, randomUUID(), userId],
        );
        expect(valid.rowCount).toBe(1);
      });
    });

    it('验收2/3/4：分部 5 个字段暂存不归档，提交后 f29～f33 各 1 条副本', async () => {
      await withApp(database, 'division', async (ctx) => {
        const formUploads = await uploadEachField(ctx, ctx.token.inspector, DIVISION_FIELDS, '演示分部');
        const draft = await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'acceptance',
          subType: 'division',
          recordDate: '2026-04-01',
          content: DIVISION_CONTENT,
          action: 'draft',
          formUploads,
        });
        expect(Object.keys(draft.formUploads)).toEqual([...DIVISION_FIELDS]);
        for (const field of DIVISION_FIELDS) {
          expect(draft.formUploads[field]).toHaveLength(1);
          expect(draft.formUploads[field]?.[0]?.fileName).toBe(`演示分部-${field}.pdf`);
        }
        expect(await archiveRows(ctx)).toEqual([]);

        await patchRecord(ctx, ctx.token.inspector, draft.id, {
          recordDate: '2026-04-01',
          content: DIVISION_CONTENT,
          action: 'submit',
          formUploads,
        });
        const rows = await archiveRows(ctx);
        expect(rows.map((row) => row.folder_code).sort()).toEqual(['f29', 'f30', 'f31', 'f32', 'f33']);
        const attachments = await ctx.db.query<{ id: string; field_code: string; storage_key: string }>(
          `SELECT id, field_code, storage_key FROM record_attachments
           WHERE daily_record_id = $1 AND slot = 'form_file'`,
          [draft.id],
        );
        expect(new Set(attachments.rows.map((row) => row.field_code))).toEqual(
          new Set(DIVISION_FIELDS),
        );
        const sourceById = new Map(attachments.rows.map((row) => [row.id, row.storage_key]));
        for (const row of rows) {
          const sourceKey = sourceById.get(row.source_record_attachment_id);
          expect(sourceKey).toBeDefined();
          expect(row.storage_key).not.toBe(sourceKey);
          expect(row.publication).toBe('internal');
          expect(row.extension).toBe('pdf');
          expect(row.file_name.endsWith('.pdf')).toBe(false);
          expect(row.sha256).toBe(await shaOf(ctx.storageDir, row.storage_key));
          expect(row.sha256).toBe(await shaOf(ctx.storageDir, sourceKey as string));
          expect(row.uploaded_by_user_id).toBe(ctx.fixture.users.inspectorStaff.id);
        }
      });
    });

    it('验收5：单位 7 个字段提交后只对 f36～f40 归档，两个不归档字段无副本', async () => {
      await withApp(database, 'unit', async (ctx) => {
        const formUploads = await uploadEachField(ctx, ctx.token.inspector, UNIT_FIELDS, '演示单位');
        await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'acceptance',
          subType: 'unit',
          recordDate: '2026-04-02',
          content: UNIT_CONTENT,
          action: 'submit',
          formUploads,
        });
        const rows = await archiveRows(ctx);
        expect(rows.map((row) => row.folder_code).sort()).toEqual([
          'f36',
          'f37',
          'f38',
          'f39',
          'f40',
        ]);
        const archivedSources = new Set(rows.map((row) => row.source_record_attachment_id));
        expect(archivedSources.has(formUploads['engineering_quality_assessment_report']?.[0] ?? '')).toBe(false);
        expect(archivedSources.has(formUploads['archiv']?.[0] ?? '')).toBe(false);
      });
    });

    it('验收6/7/8：重复提交与退回重提幂等；编辑只替换会议纪要；删除记录级联删副本', async () => {
      await withApp(database, 'edit', async (ctx) => {
        const oldMeeting = await upload(ctx, ctx.token.inspector, 'form_file', '演示旧会议（测试）.pdf', PDF);
        const oldMeeting2 = await upload(ctx, ctx.token.inspector, 'form_file', '演示旧会议二（测试）.pdf', PDF);
        const reply = await upload(ctx, ctx.token.inspector, 'form_file', '演示整改回复（测试）.pdf', PDF);
        const formUploads = {
          meeting_minutes: [oldMeeting.id, oldMeeting2.id],
          rectification_reply: [reply.id],
        };
        const record = await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'acceptance',
          subType: 'division',
          recordDate: '2026-04-03',
          content: DIVISION_CONTENT,
          action: 'submit',
          formUploads,
        });
        expect((await archiveRows(ctx)).map((row) => row.folder_code).sort()).toEqual([
          'f32',
          'f32',
          'f33',
        ]);

        await patchRecord(ctx, ctx.token.chief, record.id, {
          recordDate: '2026-04-03',
          content: DIVISION_CONTENT,
          action: 'submit',
          formUploads,
        });
        expect(await archiveRows(ctx)).toHaveLength(3);

        await ctx.db.query(`UPDATE daily_records SET status = 'returned' WHERE id = $1`, [record.id]);
        await patchRecord(ctx, ctx.token.chief, record.id, {
          recordDate: '2026-04-03',
          content: DIVISION_CONTENT,
          action: 'submit',
          formUploads,
        });
        expect(await archiveRows(ctx)).toHaveLength(3);

        const fresh = await upload(ctx, ctx.token.chief, 'form_file', '演示新会议（测试）.pdf', PDF);
        await patchRecord(ctx, ctx.token.chief, record.id, {
          recordDate: '2026-04-03',
          content: DIVISION_CONTENT,
          action: 'submit',
          formUploads: { meeting_minutes: [fresh.id] },
        });
        const rows = await archiveRows(ctx);
        expect(rows.map((row) => row.folder_code).sort()).toEqual(['f32', 'f33']);
        expect(new Set(rows.map((row) => row.original_name))).toEqual(
          new Set(['演示新会议（测试）.pdf', '演示整改回复（测试）.pdf']),
        );
        const oldRows = await ctx.db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM record_attachments
           WHERE id = ANY($1::uuid[]) AND project_id = $2`,
          [[oldMeeting.id, oldMeeting2.id], ctx.fixture.tenantA.projectAId],
        );
        expect(oldRows.rows[0]?.total).toBe(0);

        await ctx.db.query(`DELETE FROM daily_records WHERE tenant_id = $1 AND id = $2`, [
          ctx.fixture.tenantA.tenantId,
          record.id,
        ]);
        expect(await archiveRows(ctx)).toEqual([]);
      });
    });

    it('验收9/10/12：非法字段键、单字段 4 个、他人暂存、槽位不符与跨字段重复都 400 且库不变', async () => {
      await withApp(database, 'invalid', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const staged = await upload(ctx, ctx.token.inspector, 'form_file', '演示暂存（测试）.pdf', PDF);
        const notAllowed = await ctx.app.inject({
          method: 'POST',
          url: recordsPath(projectId),
          headers: auth(ctx.token.inspector),
          payload: {
            groupCode: 'inspection',
            subType: 'quality',
            recordDate: '2026-04-04',
            content: {
              inspectionPart: '演示部位（测试）',
              workName: '演示工作（测试）',
              inspectionContent: '演示内容（测试）',
              issues: '无问题（测试）',
              rectification: '无需整改（测试）',
            },
            action: 'draft',
            formUploads: { meeting_minutes: [staged.id] },
          },
        });
        expect(notAllowed.statusCode).toBe(400);
        expect(notAllowed.json<{ code: string }>().code).toBe('RECORD_FORM_UPLOAD_NOT_ALLOWED');

        const four = [];
        for (let index = 1; index <= 4; index += 1) {
          four.push((await upload(ctx, ctx.token.inspector, 'form_file', `演示上限${index}（测试）.pdf`, PDF)).id);
        }
        const tooMany = await ctx.app.inject({
          method: 'POST',
          url: recordsPath(projectId),
          headers: auth(ctx.token.inspector),
          payload: {
            groupCode: 'acceptance',
            subType: 'division',
            recordDate: '2026-04-04',
            content: DIVISION_CONTENT,
            action: 'draft',
            formUploads: { meeting_minutes: four },
          },
        });
        expect(tooMany.statusCode).toBe(400);
        expect(tooMany.json<{ code: string; message: string }>()).toMatchObject({
          code: 'RECORD_ATTACHMENT_LIMIT_EXCEEDED',
        });
        expect(tooMany.json<{ message: string }>().message).toContain('会议纪要最多 3 个');

        const othersStaged = await upload(ctx, ctx.token.chief, 'form_file', '演示他人暂存（测试）.pdf', PDF);
        const image = await upload(ctx, ctx.token.inspector, 'form_image', '演示图片（测试）.jpg', JPG);
        for (const formUploads of [
          { meeting_minutes: [othersStaged.id] },
          { meeting_minutes: [image.id] },
          { meeting_minutes: [staged.id], rectification_reply: [staged.id] },
        ]) {
          const response = await ctx.app.inject({
            method: 'POST',
            url: recordsPath(projectId),
            headers: auth(ctx.token.inspector),
            payload: {
              groupCode: 'acceptance',
              subType: 'division',
              recordDate: '2026-04-04',
              content: DIVISION_CONTENT,
              action: 'draft',
              formUploads,
            },
          });
          expect(response.statusCode).toBe(400);
          expect(response.json<{ code: string }>().code).toBe('RECORD_ATTACHMENT_INVALID');
        }
        expect(await countRecords(ctx)).toBe(0);
        const stagedRows = await ctx.db.query<{ claimed_at: Date | null }>(
          `SELECT claimed_at FROM record_attachments
           WHERE id = ANY($1::uuid[]) ORDER BY created_at`,
          [[staged.id, ...four, othersStaged.id, image.id]],
        );
        for (const row of stagedRows.rows) expect(row.claimed_at).toBeNull();
      });
    });

    it('验收11：form_file 槽位 exe 扩展名与文件头不符一律 400 FILE_TYPE_NOT_ALLOWED', async () => {
      await withApp(database, 'file_type', async (ctx) => {
        const before = await listFiles(ctx.storageDir);
        const exeParts = multipart({ fileName: '演示程序（测试）.exe', content: EXE });
        const exe = await ctx.app.inject({
          method: 'POST',
          url: `/projects/${ctx.fixture.tenantA.projectAId}/record-attachments?slot=form_file`,
          headers: { ...auth(ctx.token.inspector), ...exeParts.headers },
          payload: exeParts.payload,
        });
        expect(exe.statusCode).toBe(400);
        expect(exe.json<{ code: string }>().code).toBe('FILE_TYPE_NOT_ALLOWED');

        const renamedParts = multipart({ fileName: '演示改名（测试）.pdf', content: EXE });
        const renamed = await ctx.app.inject({
          method: 'POST',
          url: `/projects/${ctx.fixture.tenantA.projectAId}/record-attachments?slot=form_file`,
          headers: { ...auth(ctx.token.inspector), ...renamedParts.headers },
          payload: renamedParts.payload,
        });
        expect(renamed.statusCode).toBe(400);
        expect(renamed.json<{ code: string }>().code).toBe('FILE_TYPE_NOT_ALLOWED');
        expect((await listFiles(ctx.storageDir)).sort()).toEqual(before);
      });
    });

    it('验收14：分部/单位尾部传 fileIds 400；上传图片仍按 f34/f41 归档', async () => {
      await withApp(database, 'tail', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        for (const [subType, content, folder] of [
          ['division', DIVISION_CONTENT, 'f34'],
          ['unit', UNIT_CONTENT, 'f41'],
        ] as const) {
          const tailFile = await upload(ctx, ctx.token.inspector, 'record_file', '演示尾部文件（测试）.pdf', PDF);
          const image = await upload(ctx, ctx.token.inspector, 'record_image', '演示验收图片（测试）.jpg', JPG);
          const rejected = await ctx.app.inject({
            method: 'POST',
            url: recordsPath(projectId),
            headers: auth(ctx.token.inspector),
            payload: {
              groupCode: 'acceptance',
              subType,
              recordDate: '2026-04-05',
              content,
              action: 'draft',
              fileIds: [tailFile.id],
            },
          });
          expect(rejected.statusCode).toBe(400);
          expect(rejected.json<{ code: string }>().code).toBe('RECORD_TAIL_ITEM_NOT_ALLOWED');

          await createRecord(ctx, ctx.token.inspector, {
            groupCode: 'acceptance',
            subType,
            recordDate: '2026-04-05',
            content,
            action: 'submit',
            imageIds: [image.id],
          });
          const rows = await archiveRows(ctx);
          expect(rows).toHaveLength(1);
          expect(rows[0]?.folder_code).toBe(folder);
          await ctx.db.query(`DELETE FROM document_files WHERE source_record_attachment_id IS NOT NULL`);
        }
      });
    });

    it('验收15：超过 24 小时未转正的 form_* 暂存行与文件被清理，新暂存与已保存保留', async () => {
      await withApp(database, 'cleanup', async (ctx) => {
        const fresh = await upload(ctx, ctx.token.inspector, 'form_file', '演示新暂存（测试）.pdf', PDF);
        const expiredFile = await upload(ctx, ctx.token.inspector, 'form_file', '演示过期文件（测试）.pdf', PDF);
        const expiredImage = await upload(ctx, ctx.token.inspector, 'form_image', '演示过期图片（测试）.jpg', JPG);
        const kept = await upload(ctx, ctx.token.inspector, 'form_file', '演示已保存（测试）.pdf', PDF);
        await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'acceptance',
          subType: 'division',
          recordDate: '2026-04-06',
          content: DIVISION_CONTENT,
          action: 'draft',
          formUploads: { meeting_minutes: [kept.id] },
        });
        await ctx.db.query(
          `UPDATE record_attachments SET created_at = NOW() - INTERVAL '25 hours'
           WHERE id = ANY($1::uuid[])`,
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
        const cleanup = await runCli(['record:cleanup-uploads'], {
          DATABASE_URL: ctx.url,
          FILE_STORAGE_DIR: ctx.storageDir,
          APP_ENV: 'test',
        });
        expect(cleanup.code).toBe(0);
        expect(cleanup.output).toContain('已清理记录图片暂存 2 个');
        for (const id of [expiredFile.id, expiredImage.id]) {
          await expect(stat(path.join(ctx.storageDir, keyOf(id)))).rejects.toMatchObject({
            code: 'ENOENT',
          });
        }
        expect((await stat(path.join(ctx.storageDir, keyOf(fresh.id)))).size).toBe(PDF.length);
        expect((await stat(path.join(ctx.storageDir, keyOf(kept.id)))).size).toBe(PDF.length);
      });
    });

    it('验收13：双向权限与跨项目/跨公司隔离', async () => {
      await withApp(database, 'permissions', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const file = await upload(ctx, ctx.token.inspector, 'form_file', '演示权限（测试）.pdf', PDF);
        const record = await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'acceptance',
          subType: 'division',
          recordDate: '2026-04-07',
          content: DIVISION_CONTENT,
          action: 'submit',
          formUploads: { meeting_minutes: [file.id] },
        });
        const rows = await archiveRows(ctx);
        expect(rows).toHaveLength(1);
        const archiveFileId = rows[0]?.id as string;
        const attachmentId = rows[0]?.source_record_attachment_id as string;

        const internalDetail = await ctx.app.inject({
          method: 'GET',
          url: `${recordsPath(projectId)}/${record.id}`,
          headers: auth(ctx.token.chief),
        });
        expect(internalDetail.statusCode).toBe(200);
        expect(
          internalDetail.json<RecordBody>().formUploads['meeting_minutes']?.[0]?.fileName,
        ).toBe('演示权限（测试）.pdf');
        expect(
          internalDetail.json<RecordBody>().formUploads['meeting_minutes']?.[0],
        ).toMatchObject({ archiveFolderName: '编制类 / 分部工程验收资料 / 验收会议纪要' });

        const parts = multipart({ fileName: '演示只读（测试）.pdf', content: PDF });
        const readonlyUpload = await ctx.app.inject({
          method: 'POST',
          url: `/projects/${projectId}/record-attachments?slot=form_file`,
          headers: { ...auth(ctx.token.readonly), ...parts.headers },
          payload: parts.payload,
        });
        expect(readonlyUpload.statusCode).toBe(403);
        const readonlySave = await ctx.app.inject({
          method: 'POST',
          url: recordsPath(projectId),
          headers: auth(ctx.token.readonly),
          payload: {
            groupCode: 'acceptance',
            subType: 'division',
            recordDate: '2026-04-07',
            content: DIVISION_CONTENT,
            action: 'draft',
          },
        });
        expect(readonlySave.statusCode).toBe(403);
        expect(await countRecords(ctx)).toBe(1);

        const externalList = await ctx.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/archive/files?folder=f32`,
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
          url: `/projects/${projectId}/record-attachments?slot=form_file`,
          headers: { ...auth(ctx.token.extContractor), ...parts.headers },
          payload: parts.payload,
        });
        expect(externalContractorUpload.statusCode).toBe(403);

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

        const projectBScope = pScope(ctx.fixture.tenantA.tenantId, ctx.fixture.tenantA.projectBId);
        const tenantBScope = pScope(ctx.fixture.tenantB.tenantId, ctx.fixture.tenantB.projectId);
        for (const scope of [projectBScope, tenantBScope]) {
          const uploads = await listRecordFormUploads(
            ctx.db,
            scope,
            record.id,
            'acceptance',
            'division',
          );
          expect(Object.values(uploads).flat()).toEqual([]);
        }
        expect(
          await findDailyRecordById(ctx.db, projectBScope, record.id, ctx.fixture.users.chief.id),
        ).toBeNull();
      });
    });
  });
});