/**
 * F-72 审查审核两张表（施工方案审查 6 项、人员资格审查 4 项）表单专用上传集成用例（真实数据库）。
 *
 * 覆盖验收表 2～7：暂存不归档、人员资格只对 f71/f72 归档、施工方案全部不归档、
 * 详情返回 4/6 个字段、单字段 4 个 400 并提示标签与上限、公共尾部「上传文件」关闭、
 * 双向权限与外部单位看不到副本、跨项目/跨公司隔离。
 */

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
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
const PDF = Buffer.from('%PDF-1.4\n演示审查表单上传（测试）', 'utf8');

const REVIEW_TAIL = {
  reviewer: '测试-审查人（演示）',
  approver: '测试-审核人（演示）',
  conclusion: '同意（测试）',
};

const PERSONNEL_CONTENT = {
  unit: '演示劳务分包-乙（测试）',
  personnel: [{ post: '木工', name: '测试-人员甲（演示）' }],
  ...REVIEW_TAIL,
};

const PLAN_CONTENT = {
  planName: '演示模板工程专项施工方案（测试）',
  applicantUnit: '演示施工单位-甲（测试）',
  reviewContent: '方案内容完整，同意按方案实施（测试）',
  ...REVIEW_TAIL,
};

const PERSONNEL_FIELDS = [
  'system_roster',
  'original_roster',
  'qualification_verification_of_unit_personnel',
  'statistics_of_construction_personnel',
] as const;

const PLAN_FIELDS = [
  'organization_design_review',
  'non_major_construction_plan_review',
  'project_start_review',
  'project_resume_review',
  'inspection_plan_review',
  'schedule_plan_review',
] as const;

type FormSlot = 'form_file';

interface Context {
  readonly db: Db;
  readonly app: ReturnType<typeof buildApp>['app'];
  readonly fixture: AccessFixture;
  readonly storageDir: string;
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
  readonly archiveFolderName?: string | null;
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
  publication: string;
  source_record_attachment_id: string;
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function recordsPath(projectId: string): string {
  return `/projects/${projectId}/records`;
}

function multipart(file: { readonly fileName: string; readonly content: Buffer }) {
  const boundary = `----mengine-f72-${randomUUID()}`;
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
  const storageDir = await mkdtemp(path.join(tmpdir(), `mengine-f72-${suffix}-`));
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
  slot: FormSlot,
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
    `SELECT id, folder_code, publication, source_record_attachment_id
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

describe('F-72 审查审核表单专用上传', () => {
  registerDatabaseSuite('审查审核表单专用上传', (database: DatabaseSuite) => {
    it('验收2/4：人员资格 4 个字段暂存不归档，提交后 f71、f72 各 1 条副本，花名册无副本', async () => {
      await withApp(database, 'personnel', async (ctx) => {
        const formUploads = await uploadEachField(
          ctx,
          ctx.token.inspector,
          PERSONNEL_FIELDS,
          '演示人员资格',
        );
        const draft = await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'review',
          subType: 'personnel_qualification',
          recordDate: '2026-05-01',
          content: PERSONNEL_CONTENT,
          action: 'draft',
          formUploads,
        });
        expect(Object.keys(draft.formUploads)).toEqual([...PERSONNEL_FIELDS]);
        for (const field of PERSONNEL_FIELDS) {
          expect(draft.formUploads[field]).toHaveLength(1);
          expect(draft.formUploads[field]?.[0]?.fileName).toBe(`演示人员资格-${field}.pdf`);
        }
        expect(await archiveRows(ctx)).toEqual([]);

        const submitted = await patchRecord(ctx, ctx.token.inspector, draft.id, {
          recordDate: '2026-05-01',
          content: PERSONNEL_CONTENT,
          action: 'submit',
          formUploads,
        });
        expect(submitted.status).toBe('submitted');
        expect(submitted.formUploads['qualification_verification_of_unit_personnel']?.[0])
          .toMatchObject({
            archiveFolderName: '审验类 / 总、分包单位人员资格审验记录表及报审资料',
          });
        expect(submitted.formUploads['statistics_of_construction_personnel']?.[0]).toMatchObject({
          archiveFolderName: '审验类 / 施工单位人员统计表',
        });
        expect(submitted.formUploads['system_roster']?.[0]?.archiveFolderName ?? null).toBeNull();
        expect(submitted.formUploads['original_roster']?.[0]?.archiveFolderName ?? null).toBeNull();

        const rows = await archiveRows(ctx);
        expect(rows.map((row) => row.folder_code).sort()).toEqual(['f71', 'f72']);
        for (const row of rows) expect(row.publication).toBe('internal');
        const archivedSources = new Set(rows.map((row) => row.source_record_attachment_id));
        expect(archivedSources.has(formUploads['system_roster']?.[0] ?? '')).toBe(false);
        expect(archivedSources.has(formUploads['original_roster']?.[0] ?? '')).toBe(false);
        expect(archivedSources.has(formUploads['qualification_verification_of_unit_personnel']?.[0] ?? ''))
          .toBe(true);
        expect(archivedSources.has(formUploads['statistics_of_construction_personnel']?.[0] ?? ''))
          .toBe(true);
      });
    });

    it('验收3：施工方案 6 个字段各 1 个提交后无任何副本，详情 formUploads 6 个字段各 1 个', async () => {
      await withApp(database, 'construction_plan', async (ctx) => {
        const formUploads = await uploadEachField(
          ctx,
          ctx.token.inspector,
          PLAN_FIELDS,
          '演示施工方案',
        );
        const record = await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'review',
          subType: 'construction_plan',
          recordDate: '2026-05-02',
          content: PLAN_CONTENT,
          action: 'submit',
          formUploads,
        });
        expect(Object.keys(record.formUploads)).toEqual([...PLAN_FIELDS]);
        for (const field of PLAN_FIELDS) {
          expect(record.formUploads[field]).toHaveLength(1);
          expect(record.formUploads[field]?.[0]?.fileName).toBe(`演示施工方案-${field}.pdf`);
          expect(record.formUploads[field]?.[0]?.archiveFolderName ?? null).toBeNull();
        }
        expect(await archiveRows(ctx)).toEqual([]);
      });
    });

    it('验收5：单字段 4 个返回 400，提示含标签与上限且不落库', async () => {
      await withApp(database, 'limit', async (ctx) => {
        for (const [subType, content, field, label] of [
          ['personnel_qualification', PERSONNEL_CONTENT, 'statistics_of_construction_personnel', '施工人员统计表'],
          ['construction_plan', PLAN_CONTENT, 'schedule_plan_review', '施工进度计划报审表及报审资料'],
        ] as const) {
          const ids: string[] = [];
          for (let index = 1; index <= 4; index += 1) {
            ids.push(
              (await upload(ctx, ctx.token.inspector, 'form_file', `演示超限${index}（测试）.pdf`, PDF))
                .id,
            );
          }
          const response = await ctx.app.inject({
            method: 'POST',
            url: recordsPath(ctx.fixture.tenantA.projectAId),
            headers: auth(ctx.token.inspector),
            payload: {
              groupCode: 'review',
              subType,
              recordDate: '2026-05-03',
              content,
              action: 'draft',
              formUploads: { [field]: ids },
            },
          });
          expect(response.statusCode).toBe(400);
          expect(response.json<{ code: string; message: string }>()).toMatchObject({
            code: 'RECORD_ATTACHMENT_LIMIT_EXCEEDED',
          });
          expect(response.json<{ message: string }>().message).toContain(`${label}最多 3 个`);
        }
        expect(await countRecords(ctx)).toBe(0);
      });
    });

    it('验收6：两张表尾部传 fileIds 非空都 400 RECORD_TAIL_ITEM_NOT_ALLOWED', async () => {
      await withApp(database, 'tail', async (ctx) => {
        for (const [subType, content] of [
          ['personnel_qualification', PERSONNEL_CONTENT],
          ['construction_plan', PLAN_CONTENT],
        ] as const) {
          const tailFile = await upload(
            ctx,
            ctx.token.inspector,
            'form_file',
            '演示尾部文件（测试）.pdf',
            PDF,
          );
          const response = await ctx.app.inject({
            method: 'POST',
            url: recordsPath(ctx.fixture.tenantA.projectAId),
            headers: auth(ctx.token.inspector),
            payload: {
              groupCode: 'review',
              subType,
              recordDate: '2026-05-04',
              content,
              action: 'draft',
              fileIds: [tailFile.id],
            },
          });
          expect(response.statusCode).toBe(400);
          expect(response.json<{ code: string }>().code).toBe('RECORD_TAIL_ITEM_NOT_ALLOWED');
        }
        expect(await countRecords(ctx)).toBe(0);
      });
    });

    it('验收7：监理员可存；只读成员 403 不落库；外部单位列表 0、直链 404、附件 403', async () => {
      await withApp(database, 'permissions', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const file = await upload(
          ctx,
          ctx.token.inspector,
          'form_file',
          '演示权限统计表（测试）.pdf',
          PDF,
        );
        const record = await createRecord(ctx, ctx.token.inspector, {
          groupCode: 'review',
          subType: 'personnel_qualification',
          recordDate: '2026-05-05',
          content: PERSONNEL_CONTENT,
          action: 'submit',
          formUploads: { statistics_of_construction_personnel: [file.id] },
        });
        const rows = await archiveRows(ctx);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.folder_code).toBe('f72');
        const archiveFileId = rows[0]?.id as string;
        const attachmentId = rows[0]?.source_record_attachment_id as string;

        const internalDetail = await ctx.app.inject({
          method: 'GET',
          url: `${recordsPath(projectId)}/${record.id}`,
          headers: auth(ctx.token.chief),
        });
        expect(internalDetail.statusCode).toBe(200);
        expect(
          internalDetail.json<RecordBody>().formUploads['statistics_of_construction_personnel']?.[0],
        ).toMatchObject({
          fileName: '演示权限统计表（测试）.pdf',
          archiveFolderName: '审验类 / 施工单位人员统计表',
        });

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
            groupCode: 'review',
            subType: 'personnel_qualification',
            recordDate: '2026-05-05',
            content: PERSONNEL_CONTENT,
            action: 'draft',
          },
        });
        expect(readonlySave.statusCode).toBe(403);
        expect(await countRecords(ctx)).toBe(1);

        for (const folder of ['f71', 'f72']) {
          const externalList = await ctx.app.inject({
            method: 'GET',
            url: `/projects/${projectId}/archive/files?folder=${folder}`,
            headers: auth(ctx.token.extOwner),
          });
          expect(externalList.statusCode).toBe(200);
          expect(externalList.json<{ total: number }>().total).toBe(0);
        }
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
            'review',
            'personnel_qualification',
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