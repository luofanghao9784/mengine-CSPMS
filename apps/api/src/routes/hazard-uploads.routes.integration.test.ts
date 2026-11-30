/**
 * F-52 危大表单未保存附件清理接口用例。
 *
 * 覆盖：取消删除、保存转正、修改替换、他人/已关联/归档直传一律 404、
 * 过期 24 小时的本项目清理与 CLI 全量清理、上传事务回滚、双向权限与跨项目/跨公司隔离。
 */

import { randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import pg from 'pg';
import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { addProjectMember } from '../data/project-members.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import { findProjectById } from '../data/projects.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import { type DatabaseSuite, registerDatabaseSuite, runCli } from '../db/test-support.ts';
import {
  DEFAULT_FILE_BATCH_MAX_BYTES,
  DEFAULT_FILE_MAX_BYTES,
  DEFAULT_FILE_STORAGE_DIR,
  type ApiEnv,
} from '../env.ts';
import { type AccessFixture, loginToken, seedAccessFixture } from './access-test-seed.ts';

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
  LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES: 50,
  LOGIN_RATE_LIMIT_PHONE_WINDOW_SECONDS: 900,
  LOGIN_RATE_LIMIT_PHONE_LOCK_SECONDS: 900,
  LOGIN_RATE_LIMIT_IP_MAX_FAILURES: 100,
  LOGIN_RATE_LIMIT_IP_WINDOW_SECONDS: 900,
  LOGIN_RATE_LIMIT_IP_LOCK_SECONDS: 900,
  TRUST_PROXY: '127.0.0.1',
  FILE_STORAGE_DIR: DEFAULT_FILE_STORAGE_DIR,
  FILE_MAX_BYTES: DEFAULT_FILE_MAX_BYTES,
  FILE_BATCH_MAX_BYTES: DEFAULT_FILE_BATCH_MAX_BYTES,
};

const ALL_TENANT_PERMISSIONS: readonly string[] = [...TENANT_PERMISSION_CODES];

const CATEGORY_0_ITEM_0 =
  '开挖深度超过 3m(含 3m)的基坑(槽)的土方开挖、支护、降水工程。';

const PDF_CONTENT = Buffer.from('%PDF-1.4\n演示-危大上传内容（测试）\n%%EOF\n', 'utf8');

interface Harness {
  readonly app: AppHandle['app'];
  readonly db: Db;
  readonly fixture: AccessFixture;
  readonly logs: readonly string[];
  readonly storageDir: string;
  readonly databaseUrl: string;
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function json<T>(response: { json: () => unknown }): T {
  return response.json() as T;
}

async function findMemberId(db: Db, tenantId: string, userId: string): Promise<string> {
  const result = await db.query<{ id: string }>(
    `SELECT id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
    [tenantId, userId],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('测试成员不存在');
  return id;
}

async function advanceTo(
  db: Db,
  tenantId: string,
  projectId: string,
  actorMemberId: string,
  target: 'in_progress',
): Promise<void> {
  const chain = [
    { from: 'pending_approval', to: 'negotiating' },
    { from: 'negotiating', to: 'in_progress' },
  ] as const;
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
    throw new Error(`无法推进到 ${target}，当前 ${final?.status ?? 'missing'}`);
  }
}

function hazardBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    category: 0,
    content: CATEGORY_0_ITEM_0,
    part: '演示-危大上传部位（测试）',
    isSuperDanger: false,
    description: null,
    constructionPlanName: null,
    approvalUnit: null,
    approvalTime: null,
    reviewer: null,
    auditConclusion: null,
    argumentSituation: null,
    reviewStatus: null,
    declarationDate: '2026-03-01',
    isPass: null,
    passingTime: null,
    status: 0,
    attachments: [],
    ...overrides,
  };
}

async function createHazard(
  app: AppHandle['app'],
  token: string,
  pid: string,
  body: Record<string, unknown>,
): Promise<{ readonly statusCode: number; readonly body: Record<string, unknown> }> {
  const response = await app.inject({
    method: 'POST',
    url: `/projects/${pid}/hazards`,
    headers: auth(token),
    payload: body,
  });
  return { statusCode: response.statusCode, body: json<Record<string, unknown>>(response) };
}

interface MultipartFile {
  readonly name: string;
  readonly content: Buffer;
}

function buildMultipart(
  fields: readonly (readonly [string, string])[],
  file: MultipartFile,
): { readonly payload: Buffer; readonly headers: Record<string, string> } {
  const boundary = `----mengine-f52-${randomUUID()}`;
  const chunks: Buffer[] = [];
  for (const [name, value] of fields) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        'utf8',
      ),
    );
  }
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\n` +
        'Content-Type: application/pdf\r\n\r\n',
      'utf8',
    ),
  );
  chunks.push(file.content);
  chunks.push(Buffer.from('\r\n'));
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    headers: {
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'content-length': String(chunks.reduce((sum, chunk) => sum + chunk.length, 0)),
    },
  };
}

async function uploadHazardAttachment(
  app: AppHandle['app'],
  token: string,
  pid: string,
  file: MultipartFile = { name: '演示-危大上传（测试）.pdf', content: PDF_CONTENT },
): Promise<{ readonly statusCode: number; readonly body: Record<string, unknown> }> {
  const multipart = buildMultipart([['uploadItem', 'construction_plan']], file);
  const response = await app.inject({
    method: 'POST',
    url: `/projects/${pid}/hazards/attachments`,
    headers: { ...auth(token), ...multipart.headers },
    payload: multipart.payload,
  });
  return { statusCode: response.statusCode, body: json<Record<string, unknown>>(response) };
}

async function uploadArchiveFile(
  app: AppHandle['app'],
  token: string,
  pid: string,
  folderCode: string,
  file: MultipartFile = { name: '演示-归档直传（测试）.pdf', content: PDF_CONTENT },
): Promise<{ readonly statusCode: number; readonly body: Record<string, unknown> }> {
  const multipart = buildMultipart(
    [
      ['folderCode', folderCode],
      ['publication', 'internal'],
    ],
    file,
  );
  const response = await app.inject({
    method: 'POST',
    url: `/projects/${pid}/archive/files`,
    headers: { ...auth(token), ...multipart.headers },
    payload: multipart.payload,
  });
  return { statusCode: response.statusCode, body: json<Record<string, unknown>>(response) };
}

async function deleteUpload(
  app: AppHandle['app'],
  token: string,
  pid: string,
  fileId: string,
): Promise<{ readonly statusCode: number; readonly body: Record<string, unknown> }> {
  const response = await app.inject({
    method: 'DELETE',
    url: `/projects/${pid}/hazards/uploads/${fileId}`,
    headers: auth(token),
  });
  return {
    statusCode: response.statusCode,
    body: response.statusCode === 204 ? {} : json<Record<string, unknown>>(response),
  };
}

async function countRows(
  db: Db,
  table: 'document_files' | 'hazard_upload_staging' | 'hazard_attachments',
  column: 'id' | 'document_file_id',
  id: string,
): Promise<number> {
  const result = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM ${table} WHERE ${column} = $1`,
    [id],
  );
  return result.rows[0]?.count ?? 0;
}

async function storageKeyOf(db: Db, fileId: string): Promise<string> {
  const result = await db.query<{ storage_key: string }>(
    `SELECT storage_key FROM document_files WHERE id = $1`,
    [fileId],
  );
  const key = result.rows[0]?.storage_key;
  if (key === undefined) throw new Error('测试文件不存在');
  return key;
}

describe('F-52 危大表单未保存附件清理', () => {
  registerDatabaseSuite('危大未保存附件清理', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(tag: string, run: (harness: Harness) => Promise<void>): Promise<void> {
      const schema = `${config.schema}_${tag}`;
      const url = withSchema(config.migrationUrl, schema);
      expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
      if (config.appUrl !== null) {
        // 正式环境 public schema 已对应用角色默认授权；测试独立 schema 补同样前提，
        // 让「用应用连接执行清理命令」这条路径真实跑到。
        const admin = new pg.Client({ connectionString: config.migrationUrl });
        await admin.connect();
        try {
          await admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO mengine_app`);
          await admin.query(
            `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${schema}" TO mengine_app`,
          );
          await admin.query(
            `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "${schema}" TO mengine_app`,
          );
        } finally {
          await admin.end();
        }
      }
      const db = createDb(url);
      const storageDir = path.join(
        await mkdtemp(path.join(tmpdir(), `mengine-f52-${tag}-`)),
        'files',
      );
      await mkdir(storageDir, { recursive: true });
      const logs: string[] = [];
      const handle = buildApp({
        env: { ...BASE_ENV, FILE_STORAGE_DIR: storageDir, FILE_MAX_BYTES: 1_048_576 },
        db,
        sink: {
          write: (chunk) => {
            logs.push(chunk);
          },
        },
      });
      await handle.app.ready();
      try {
        const fixture = await seedAccessFixture(db);
        const ownerMemberId = await findMemberId(db, fixture.tenantA.tenantId, fixture.tenantA.ownerUserId);
        await advanceTo(db, fixture.tenantA.tenantId, fixture.tenantA.projectAId, ownerMemberId, 'in_progress');
        await advanceTo(db, fixture.tenantA.tenantId, fixture.tenantA.projectBId, ownerMemberId, 'in_progress');
        const tenantBMemberId = await findMemberId(db, fixture.tenantB.tenantId, fixture.tenantB.adminUserId);
        await advanceTo(db, fixture.tenantB.tenantId, fixture.tenantB.projectId, tenantBMemberId, 'in_progress');
        const chiefMemberId = await findMemberId(db, fixture.tenantA.tenantId, fixture.users.chief.id);
        await addProjectMember(db, pScope(fixture.tenantA.tenantId, fixture.tenantA.projectBId), {
          tenantMemberId: chiefMemberId,
          position: 'chief_supervisor',
        });
        await addProjectMember(db, pScope(fixture.tenantB.tenantId, fixture.tenantB.projectId), {
          tenantMemberId: tenantBMemberId,
          position: 'chief_supervisor',
        });
        await run({
          app: handle.app,
          db,
          fixture,
          logs,
          storageDir,
          databaseUrl: withSchema(config.appUrl ?? config.migrationUrl, schema),
        });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await rm(path.dirname(storageDir), { recursive: true, force: true });
        await dropSchema(config.migrationUrl, schema);
      }
    }

    it('验收 1：上传后取消删除本人暂存文件，库行、存储与归档列表都消失', async () => {
      await withHarness('cancel', async ({ app, db, fixture, storageDir }) => {
        const pid = fixture.tenantA.projectAId;
        const chief = await loginToken(app, fixture.users.chief.phone);
        const uploaded = await uploadHazardAttachment(app, chief, pid);
        expect(uploaded.statusCode).toBe(201);
        const fileId = String(uploaded.body.id);
        expect(await countRows(db, 'hazard_upload_staging', 'document_file_id', fileId)).toBe(1);

        const key = await storageKeyOf(db, fileId);
        await expect(access(path.resolve(storageDir, key))).resolves.toBeUndefined();

        const deleted = await deleteUpload(app, chief, pid, fileId);
        expect(deleted.statusCode).toBe(204);
        expect(await countRows(db, 'document_files', 'id', fileId)).toBe(0);
        expect(await countRows(db, 'hazard_upload_staging', 'document_file_id', fileId)).toBe(0);
        await expect(access(path.resolve(storageDir, key))).rejects.toMatchObject({ code: 'ENOENT' });

        const archive = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files?folder=f209&page=1&pageSize=10`,
          headers: auth(chief),
        });
        expect(archive.statusCode).toBe(200);
        expect(json<{ total: number }>(archive).total).toBe(0);
      });
    });

    it('验收 2：上传后保存，staging 行删除、文件保留并正常关联；已关联文件删除接口 404', async () => {
      await withHarness('promote', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const chief = await loginToken(app, fixture.users.chief.phone);
        const uploaded = await uploadHazardAttachment(app, chief, pid);
        expect(uploaded.statusCode).toBe(201);
        const fileId = String(uploaded.body.id);

        const created = await createHazard(
          app,
          chief,
          pid,
          hazardBody({
            attachments: [{ uploadItem: 'construction_plan', documentFileId: fileId }],
          }),
        );
        expect(created.statusCode).toBe(201);
        expect(await countRows(db, 'hazard_upload_staging', 'document_file_id', fileId)).toBe(0);
        expect(await countRows(db, 'document_files', 'id', fileId)).toBe(1);
        expect(await countRows(db, 'hazard_attachments', 'document_file_id', fileId)).toBe(1);

        const deleted = await deleteUpload(app, chief, pid, fileId);
        expect(deleted.statusCode).toBe(404);
        expect(deleted.body.code).toBe('FILE_NOT_FOUND');
        expect(await countRows(db, 'document_files', 'id', fileId)).toBe(1);
        expect(await countRows(db, 'hazard_attachments', 'document_file_id', fileId)).toBe(1);
      });
    });

    it('验收 3：修改时替换附件，旧附件保留在归档，新上传文件转正', async () => {
      await withHarness('replace', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const chief = await loginToken(app, fixture.users.chief.phone);
        const first = await uploadHazardAttachment(app, chief, pid);
        expect(first.statusCode).toBe(201);
        const firstId = String(first.body.id);
        const created = await createHazard(
          app,
          chief,
          pid,
          hazardBody({
            attachments: [{ uploadItem: 'construction_plan', documentFileId: firstId }],
          }),
        );
        expect(created.statusCode).toBe(201);
        const hazardId = String(created.body.id);

        const second = await uploadHazardAttachment(app, chief, pid);
        expect(second.statusCode).toBe(201);
        const secondId = String(second.body.id);
        expect(await countRows(db, 'hazard_upload_staging', 'document_file_id', secondId)).toBe(1);

        const updated = await app.inject({
          method: 'PUT',
          url: `/projects/${pid}/hazards/${hazardId}`,
          headers: auth(chief),
          payload: hazardBody({
            attachments: [{ uploadItem: 'construction_plan', documentFileId: secondId }],
          }),
        });
        expect(updated.statusCode).toBe(200);
        expect(await countRows(db, 'hazard_upload_staging', 'document_file_id', secondId)).toBe(0);
        expect(await countRows(db, 'document_files', 'id', firstId)).toBe(1);
        expect(await countRows(db, 'hazard_attachments', 'document_file_id', firstId)).toBe(0);
        expect(await countRows(db, 'hazard_attachments', 'document_file_id', secondId)).toBe(1);

        const archive = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files?folder=f209&page=1&pageSize=10`,
          headers: auth(chief),
        });
        const items = json<{ items: { id: string }[]; total: number }>(archive);
        expect(items.total).toBe(2);
        expect(items.items.map((item) => item.id).sort()).toEqual([firstId, secondId].sort());
      });
    });

    it('验收 4/5/6：他人上传、已关联、归档页直传文件删除一律 404 且文件保留', async () => {
      await withHarness('protected', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const chief = await loginToken(app, fixture.users.chief.phone);
        const plain = await loginToken(app, fixture.users.plainUser.phone);

        const others = await uploadHazardAttachment(app, chief, pid);
        expect(others.statusCode).toBe(201);
        const otherUserDelete = await deleteUpload(app, plain, pid, String(others.body.id));
        expect(otherUserDelete.statusCode).toBe(404);
        expect(await countRows(db, 'document_files', 'id', String(others.body.id))).toBe(1);

        const archiveDirect = await uploadArchiveFile(app, chief, pid, 'f209');
        expect(archiveDirect.statusCode).toBe(201);
        const archiveId = String(archiveDirect.body.id);
        expect(await countRows(db, 'hazard_upload_staging', 'document_file_id', archiveId)).toBe(0);
        const archiveDelete = await deleteUpload(app, chief, pid, archiveId);
        expect(archiveDelete.statusCode).toBe(404);
        expect(await countRows(db, 'document_files', 'id', archiveId)).toBe(1);

        await db.query(
          `UPDATE document_files SET created_at = NOW() - INTERVAL '25 hours' WHERE id = $1`,
          [archiveId],
        );
        const renewed = await uploadHazardAttachment(app, chief, pid);
        expect(renewed.statusCode).toBe(201);
        expect(await countRows(db, 'document_files', 'id', archiveId)).toBe(1);
        expect(await countRows(db, 'hazard_upload_staging', 'document_file_id', archiveId)).toBe(0);
      });
    });

    it('验收 7：本项目上传只清理本项目过期孤儿；CLI 清理全部', async () => {
      await withHarness('expired', async ({ app, db, fixture, storageDir, databaseUrl }) => {
        const projectA = fixture.tenantA.projectAId;
        const projectB = fixture.tenantA.projectBId;
        const chief = await loginToken(app, fixture.users.chief.phone);

        const expiredA = await uploadHazardAttachment(app, chief, projectA);
        const expiredB = await uploadHazardAttachment(app, chief, projectB);
        expect(expiredA.statusCode).toBe(201);
        expect(expiredB.statusCode).toBe(201);
        const expiredAId = String(expiredA.body.id);
        const expiredBId = String(expiredB.body.id);
        const expiredAKey = await storageKeyOf(db, expiredAId);
        const expiredBKey = await storageKeyOf(db, expiredBId);
        for (const id of [expiredAId, expiredBId]) {
          await db.query(
            `UPDATE hazard_upload_staging
             SET created_at = NOW() - INTERVAL '25 hours'
             WHERE document_file_id = $1`,
            [id],
          );
        }

        const trigger = await uploadHazardAttachment(app, chief, projectA);
        expect(trigger.statusCode).toBe(201);
        expect(await countRows(db, 'document_files', 'id', expiredAId)).toBe(0);
        expect(await countRows(db, 'hazard_upload_staging', 'document_file_id', expiredAId)).toBe(0);
        await expect(access(path.resolve(storageDir, expiredAKey))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await countRows(db, 'document_files', 'id', expiredBId)).toBe(1);
        expect(await countRows(db, 'hazard_upload_staging', 'document_file_id', expiredBId)).toBe(1);

        const cli = await runCli(['hazard:cleanup-uploads'], {
          DATABASE_URL: databaseUrl,
          FILE_STORAGE_DIR: storageDir,
          APP_ENV: 'test',
        });
        expect(cli.code).toBe(0);
        expect(cli.output).toContain('已清理危大未保存附件 1 个');
        expect(cli.output).not.toContain(storageDir);
        expect(await countRows(db, 'document_files', 'id', expiredBId)).toBe(0);
        expect(await countRows(db, 'hazard_upload_staging', 'document_file_id', expiredBId)).toBe(0);
        await expect(access(path.resolve(storageDir, expiredBKey))).rejects.toMatchObject({ code: 'ENOENT' });
      });
    });

    it('验收 8：staging 写入注入失败时 document_files 与 staging 都不留残留', async () => {
      await withHarness('rollback', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const chief = await loginToken(app, fixture.users.chief.phone);
        await db.query(`
          CREATE OR REPLACE FUNCTION f52_fail_staging() RETURNS trigger AS $$
          BEGIN
            RAISE EXCEPTION '测试-注入 staging 写入失败';
          END;
          $$ LANGUAGE plpgsql`);
        await db.query(`
          CREATE TRIGGER f52_fail_staging_trigger
          BEFORE INSERT ON hazard_upload_staging
          FOR EACH ROW EXECUTE FUNCTION f52_fail_staging()`);
        try {
          const failed = await uploadHazardAttachment(app, chief, pid);
          expect(failed.statusCode).toBe(500);
          expect(failed.body.code).toBe('INTERNAL_ERROR');
          const files = await db.query<{ count: number }>(
            `SELECT count(*)::int AS count FROM document_files
             WHERE tenant_id = $1 AND project_id = $2`,
            [fixture.tenantA.tenantId, pid],
          );
          expect(files.rows[0]?.count).toBe(0);
          const staging = await db.query<{ count: number }>(
            `SELECT count(*)::int AS count FROM hazard_upload_staging
             WHERE tenant_id = $1 AND project_id = $2`,
            [fixture.tenantA.tenantId, pid],
          );
          expect(staging.rows[0]?.count).toBe(0);
        } finally {
          await db.query('DROP TRIGGER IF EXISTS f52_fail_staging_trigger ON hazard_upload_staging');
          await db.query('DROP FUNCTION IF EXISTS f52_fail_staging()');
        }
      });
    });

    it('验收 9：双向权限——manage 能删本人暂存；只有 view、外部单位 403；跨项目/跨公司文件 404', async () => {
      await withHarness('permissions', async ({ app, db, fixture }) => {
        const projectA = fixture.tenantA.projectAId;
        const projectB = fixture.tenantA.projectBId;
        const chief = await loginToken(app, fixture.users.chief.phone);
        const uploaded = await uploadHazardAttachment(app, chief, projectA);
        expect(uploaded.statusCode).toBe(201);
        const fileId = String(uploaded.body.id);

        const inspector = await loginToken(app, fixture.users.inspectorStaff.phone);
        const viewOnlyDelete = await deleteUpload(app, inspector, projectA, fileId);
        expect(viewOnlyDelete.statusCode).toBe(403);
        expect(viewOnlyDelete.body.code).toBe('FORBIDDEN');
        expect(await countRows(db, 'document_files', 'id', fileId)).toBe(1);

        for (const external of [fixture.users.extOwner, fixture.users.extContractor]) {
          const token = await loginToken(app, external.phone);
          const denied = await deleteUpload(app, token, projectA, fileId);
          expect(denied.statusCode).toBe(403);
        }

        const crossProject = await deleteUpload(app, chief, projectB, fileId);
        expect(crossProject.statusCode).toBe(404);
        expect(await countRows(db, 'document_files', 'id', fileId)).toBe(1);

        const tenantBAdmin = await loginToken(app, fixture.users.otherTenantAdmin.phone);
        const crossCompanyFile = await deleteUpload(app, tenantBAdmin, fixture.tenantB.projectId, fileId);
        expect(crossCompanyFile.statusCode).toBe(404);
        expect(await countRows(db, 'document_files', 'id', fileId)).toBe(1);

        const anonymous = await app.inject({
          method: 'DELETE',
          url: `/projects/${projectA}/hazards/uploads/${fileId}`,
        });
        expect(anonymous.statusCode).toBe(401);

        const ownDelete = await deleteUpload(app, chief, projectA, fileId);
        expect(ownDelete.statusCode).toBe(204);
        expect(await countRows(db, 'document_files', 'id', fileId)).toBe(0);
      });
    });
  });
});