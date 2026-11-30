/**
 * F-49 公司知识库与项目「规范查询」集成用例。
 *
 * 覆盖：目录/列表/时间范围/文件名转义搜索/分页、上传规则、下载计数与响应头、
 * 详情、项目上传固定归档路径与来源项目、双向权限、外部联系人 403、跨公司隔离、
 * 平台知识库只读、项目删除他人文件 403。
 */

import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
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

const PDF_CONTENT = Buffer.from('%PDF-1.4\n演示-知识库文件内容（测试）\n%%EOF\n', 'utf8');
const JPG_CONTENT = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

const COMPANY_FOLDERS = [
  { code: 'kb270', name: '平台知识库（国标）' },
  { code: 'kb272', name: '主管部门下发文件' },
  { code: 'kb273', name: '建设单位下发文件' },
  { code: 'kb274', name: '公司下发文件' },
  { code: 'kb275', name: '项目上报文件' },
  { code: 'kb276', name: '规范标准' },
  { code: 'kb277', name: '公司标准' },
] as const;

interface Harness {
  readonly app: AppHandle['app'];
  readonly db: Db;
  readonly fixture: AccessFixture;
  readonly storageDir: string;
}

function auth(token: string, tenantId?: string): Record<string, string> {
  return tenantId === undefined
    ? { authorization: `Bearer ${token}` }
    : { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId };
}

function json<T>(response: { json: () => unknown }): T {
  return response.json() as T;
}

interface MultipartFileInput {
  readonly name: string;
  readonly content: Buffer;
  readonly contentType?: string;
}

function buildMultipart(
  fields: readonly (readonly [string, string])[],
  file: MultipartFileInput,
): { readonly payload: Buffer; readonly headers: Record<string, string> } {
  const boundary = `----mengine-f49-${randomUUID()}`;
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
        `Content-Type: ${file.contentType ?? 'application/octet-stream'}\r\n\r\n`,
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

interface UploadInput {
  readonly token: string;
  readonly url: string;
  readonly tenantId?: string;
  readonly fileName?: string;
  readonly folderCode?: string;
  readonly publication?: string;
  readonly file?: MultipartFileInput;
  readonly extraFields?: readonly (readonly [string, string])[];
}

async function upload(
  app: AppHandle['app'],
  input: UploadInput,
): Promise<{ readonly statusCode: number; readonly body: Record<string, unknown> }> {
  const fields: (readonly [string, string])[] = [];
  if (input.folderCode !== undefined) fields.push(['folderCode', input.folderCode]);
  if (input.publication !== undefined) fields.push(['publication', input.publication]);
  fields.push(['fileName', input.fileName ?? '演示-知识库文件（测试）']);
  for (const field of input.extraFields ?? []) fields.push(field);
  const multipart = buildMultipart(
    fields,
    input.file ?? { name: '演示-知识库文件（测试）.pdf', content: PDF_CONTENT },
  );
  const response = await app.inject({
    method: 'POST',
    url: input.url,
    headers: { ...auth(input.token, input.tenantId), ...multipart.headers },
    payload: multipart.payload,
  });
  const body = response.statusCode === 204 ? {} : json<Record<string, unknown>>(response);
  return { statusCode: response.statusCode, body };
}

interface InsertKnowledgeInput {
  readonly tenantId: string;
  readonly uploaderUserId: string;
  readonly folderCode: string;
  readonly fileName?: string;
  readonly publication?: string;
  readonly sourceProjectId?: string | null;
  readonly createdAt?: string;
}

async function insertKnowledgeFile(
  db: Db,
  input: InsertKnowledgeInput,
  storageDir?: string,
): Promise<string> {
  const id = randomUUID();
  await db.query(
    `INSERT INTO document_files
       (id, tenant_id, scope_kind, project_id, source_project_id, folder_code, file_name,
        original_name, extension, mime_type, size_bytes, sha256, storage_key, publication,
        keywords, uploaded_by_user_id, created_at)
     VALUES ($1, $2, 'tenant', NULL, $3, $4, $5, $6, 'pdf', 'application/pdf', 9, $7, $8, $9,
             '{}', $10, $11)`,
    [
      id,
      input.tenantId,
      input.sourceProjectId ?? null,
      input.folderCode,
      input.fileName ?? `演示-知识库文件-${id.slice(0, 6)}（测试）`,
      `演示-知识库原文件-${id.slice(0, 6)}（测试）.pdf`,
      'a'.repeat(64),
      `${input.tenantId}/kb/${id}`,
      input.publication ?? 'kb_normal',
      input.uploaderUserId,
      input.createdAt ?? '2026-03-01T02:00:00Z',
    ],
  );
  if (storageDir !== undefined) {
    await mkdir(path.join(storageDir, input.tenantId, 'kb'), { recursive: true });
    await writeFile(path.join(storageDir, input.tenantId, 'kb', id), PDF_CONTENT);
  }
  return id;
}

async function countKnowledgeFiles(db: Db, tenantId: string): Promise<number> {
  const result = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM document_files
     WHERE tenant_id = $1 AND scope_kind = 'tenant'`,
    [tenantId],
  );
  return result.rows[0]?.count ?? 0;
}

describe('F-49 公司知识库与规范查询', () => {
  registerDatabaseSuite('公司知识库与规范查询', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(tag: string, run: (harness: Harness) => Promise<void>): Promise<void> {
      const schema = `${config.schema}_${tag}`;
      const url = withSchema(config.migrationUrl, schema);
      expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
      const db = createDb(url);
      const storageDir = path.join(
        await mkdtemp(path.join(tmpdir(), `mengine-f49-${tag}-`)),
        'files',
      );
      await mkdir(storageDir, { recursive: true });
      const handle = buildApp({
        env: { ...BASE_ENV, FILE_STORAGE_DIR: storageDir },
        db,
        sink: { write: () => undefined },
      });
      await handle.app.ready();
      try {
        const fixture = await seedAccessFixture(db);
        await run({ app: handle.app, db, fixture, storageDir });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await rm(path.dirname(storageDir), { recursive: true, force: true });
        await dropSchema(config.migrationUrl, schema);
      }
    }

    it('验收 1：7 个平级目录与计数、列表分页、时间范围、文件名 % 与 _ 按字面匹配、下载量与预览', async () => {
      await withHarness('list_search', async ({ app, db, fixture, storageDir }) => {
        const tenantId = fixture.tenantA.tenantId;
        const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
        const percentId = await insertKnowledgeFile(db, {
          tenantId,
          uploaderUserId: fixture.tenantA.ownerUserId,
          folderCode: 'kb272',
          fileName: '演示-进度100%完成（测试）',
        }, storageDir);
        await insertKnowledgeFile(db, {
          tenantId,
          uploaderUserId: fixture.tenantA.ownerUserId,
          folderCode: 'kb272',
          fileName: '演示-进度100X完成（测试）',
        });
        const underscoreId = await insertKnowledgeFile(db, {
          tenantId,
          uploaderUserId: fixture.tenantA.ownerUserId,
          folderCode: 'kb272',
          fileName: '演示-下划线_文件（测试）',
        });
        await insertKnowledgeFile(db, {
          tenantId,
          uploaderUserId: fixture.tenantA.ownerUserId,
          folderCode: 'kb276',
          fileName: '演示-旧日期文件（测试）',
          createdAt: '2026-01-01T02:00:00Z',
        });

        const folders = await app.inject({
          method: 'GET',
          url: '/company/knowledge/folders',
          headers: auth(ownerToken, tenantId),
        });
        expect(folders.statusCode).toBe(200);
        expect(json<{ folders: { code: string; name: string; count: number }[] }>(folders).folders.map((item) => ({
          code: item.code,
          name: item.name,
        }))).toEqual([...COMPANY_FOLDERS]);
        const folderCounts = json<{ folders: { code: string; count: number }[] }>(folders).folders;
        expect(folderCounts.find((item) => item.code === 'kb272')?.count).toBe(3);
        expect(folderCounts.find((item) => item.code === 'kb276')?.count).toBe(1);
        expect(folderCounts.find((item) => item.code === 'kb270')?.count).toBe(0);

        const percent = await app.inject({
          method: 'GET',
          url: '/company/knowledge/files?folder=kb272&keyword=%25&page=1&pageSize=50',
          headers: auth(ownerToken, tenantId),
        });
        expect(percent.statusCode).toBe(200);
        const percentItems = json<{ items: { id: string; fileName: string }[]; total: number }>(percent);
        expect(percentItems.total).toBe(1);
        expect(percentItems.items[0]?.id).toBe(percentId);
        expect(percentItems.items[0]?.fileName).toBe('演示-进度100%完成（测试）');

        const underscore = await app.inject({
          method: 'GET',
          url: '/company/knowledge/files?folder=kb272&keyword=_&page=1&pageSize=50',
          headers: auth(ownerToken, tenantId),
        });
        expect(underscore.statusCode).toBe(200);
        expect(json<{ total: number; items: { id: string }[] }>(underscore).total).toBe(1);
        expect(json<{ items: { id: string }[] }>(underscore).items[0]?.id).toBe(underscoreId);

        const ranged = await app.inject({
          method: 'GET',
          url: '/company/knowledge/files?folder=kb276&from=2026-03-01&to=2026-03-02&page=1&pageSize=50',
          headers: auth(ownerToken, tenantId),
        });
        expect(ranged.statusCode).toBe(200);
        expect(json<{ total: number }>(ranged).total).toBe(0);

        const paged = await app.inject({
          method: 'GET',
          url: '/company/knowledge/files?folder=kb272&page=2&pageSize=2',
          headers: auth(ownerToken, tenantId),
        });
        expect(paged.statusCode).toBe(200);
        expect(json<{ total: number; page: number; items: unknown[] }>(paged).total).toBe(3);
        expect(json<{ items: unknown[] }>(paged).items).toHaveLength(1);

        const beforeDownload = await app.inject({
          method: 'GET',
          url: `/company/knowledge/files/${percentId}`,
          headers: auth(ownerToken, tenantId),
        });
        expect(beforeDownload.statusCode).toBe(200);
        expect(json<{ downloadCount: number; publication: string }>(beforeDownload).downloadCount).toBe(0);
        expect(json<{ publication: string }>(beforeDownload).publication).toBe('kb_normal');

        for (let index = 0; index < 2; index += 1) {
          const downloaded = await app.inject({
            method: 'GET',
            url: `/company/knowledge/files/${percentId}/download`,
            headers: auth(ownerToken, tenantId),
          });
          expect(downloaded.statusCode).toBe(200);
          expect(downloaded.headers['content-disposition']).toContain('attachment');
          expect(downloaded.headers['content-disposition']).toContain("filename*=UTF-8''");
          expect(downloaded.headers['x-content-type-options']).toBe('nosniff');
          expect(downloaded.rawPayload.equals(PDF_CONTENT)).toBe(true);
        }

        const previewed = await app.inject({
          method: 'GET',
          url: `/company/knowledge/files/${percentId}/preview`,
          headers: auth(ownerToken, tenantId),
        });
        expect(previewed.statusCode).toBe(200);
        expect(previewed.headers['content-disposition']).toContain('inline');
        expect(previewed.headers['content-security-policy']).toBe('sandbox');

        const after = await app.inject({
          method: 'GET',
          url: `/company/knowledge/files/${percentId}`,
          headers: auth(ownerToken, tenantId),
        });
        expect(json<{ downloadCount: number }>(after).downloadCount).toBe(2);

        const jpgUpload = await upload(app, {
          token: ownerToken,
          tenantId,
          url: '/company/knowledge/files',
          folderCode: 'kb273',
          publication: 'kb_public',
          file: { name: '演示-现场照片（测试）.jpg', content: JPG_CONTENT, contentType: 'image/jpeg' },
        });
        expect(jpgUpload.statusCode).toBe(201);
        const jpgPreview = await app.inject({
          method: 'GET',
          url: `/company/knowledge/files/${String(jpgUpload.body.id)}/preview`,
          headers: auth(ownerToken, tenantId),
        });
        expect(jpgPreview.statusCode).toBe(200);
      });
    });

    it('验收 2：平台知识库与非法目录不能上传；项目上传固定进入项目上报文件并记录来源项目', async () => {
      await withHarness('upload_rules', async ({ app, db, fixture }) => {
        const tenantId = fixture.tenantA.tenantId;
        const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
        const base = { token: ownerToken, url: '/company/knowledge/files', tenantId };

        const platform = await upload(app, { ...base, folderCode: 'kb270', publication: 'kb_normal' });
        expect(platform.statusCode).toBe(400);
        expect(platform.body.code).toBe('INVALID_REQUEST');
        expect(await countKnowledgeFiles(db, tenantId)).toBe(0);

        const unknown = await upload(app, { ...base, folderCode: 'kb999', publication: 'kb_normal' });
        expect(unknown.statusCode).toBe(400);

        const badPublication = await upload(app, { ...base, folderCode: 'kb272', publication: 'public' });
        expect(badPublication.statusCode).toBe(400);
        expect(await countKnowledgeFiles(db, tenantId)).toBe(0);

        const inspectorToken = await loginToken(app, fixture.users.inspectorStaff.phone);
        const projectUpload = await upload(app, {
          token: inspectorToken,
          url: `/projects/${fixture.tenantA.projectAId}/standards/files`,
          folderCode: 'kb276',
          publication: 'kb_company',
          extraFields: [['keywords', '演示']],
          fileName: '演示-项目上报文件（测试）',
        });
        expect(projectUpload.statusCode).toBe(201);
        expect(projectUpload.body.folderCode).toBe('kb275');
        expect(projectUpload.body.publication).toBe('kb_normal');
        expect(projectUpload.body.sourceProjectId).toBe(fixture.tenantA.projectAId);
        expect(projectUpload.body.canDelete).toBe(true);

        const row = await db.query<{
          scope_kind: string;
          project_id: string | null;
          source_project_id: string | null;
          folder_code: string;
          publication: string;
          storage_key: string;
        }>(
          `SELECT scope_kind, project_id, source_project_id, folder_code, publication, storage_key
           FROM document_files WHERE id = $1`,
          [String(projectUpload.body.id)],
        );
        expect(row.rows[0]?.scope_kind).toBe('tenant');
        expect(row.rows[0]?.project_id).toBeNull();
        expect(row.rows[0]?.source_project_id).toBe(fixture.tenantA.projectAId);
        expect(row.rows[0]?.folder_code).toBe('kb275');
        expect(row.rows[0]?.publication).toBe('kb_normal');
        expect(row.rows[0]?.storage_key.startsWith(`${tenantId}/kb/`)).toBe(true);
      });
    });

    it('验收 3：双向权限——公司只读不能上传/删除，项目成员可上传本人文件，删除他人文件 403', async () => {
      await withHarness('permissions', async ({ app, db, fixture, storageDir }) => {
        const tenantId = fixture.tenantA.tenantId;
        const pid = fixture.tenantA.projectAId;
        const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
        const readonlyToken = await loginToken(app, fixture.users.readonlyInspector.phone);
        const inspectorToken = await loginToken(app, fixture.users.inspectorStaff.phone);
        const plainToken = await loginToken(app, fixture.users.plainUser.phone);

        const seeded = await insertKnowledgeFile(db, {
          tenantId,
          uploaderUserId: fixture.users.plainUser.id,
          folderCode: 'kb274',
          fileName: '演示-公司下发文件（测试）',
          publication: 'kb_internal',
        }, storageDir);

        const readonlyList = await app.inject({
          method: 'GET',
          url: '/company/knowledge/files?folder=kb274&page=1&pageSize=10',
          headers: auth(readonlyToken, tenantId),
        });
        expect(readonlyList.statusCode).toBe(200);
        expect(json<{ total: number; items: { canDelete: boolean }[] }>(readonlyList).total).toBe(1);
        expect(json<{ items: { canDelete: boolean }[] }>(readonlyList).items[0]?.canDelete).toBe(false);

        const readonlyDetail = await app.inject({
          method: 'GET',
          url: `/company/knowledge/files/${seeded}`,
          headers: auth(readonlyToken, tenantId),
        });
        expect(readonlyDetail.statusCode).toBe(200);
        const readonlyDownload = await app.inject({
          method: 'GET',
          url: `/company/knowledge/files/${seeded}/download`,
          headers: auth(readonlyToken, tenantId),
        });
        expect(readonlyDownload.statusCode).toBe(200);

        const readonlyUpload = await upload(app, {
          token: readonlyToken,
          tenantId,
          url: '/company/knowledge/files',
          folderCode: 'kb274',
          publication: 'kb_normal',
        });
        expect(readonlyUpload.statusCode).toBe(403);
        const readonlyDelete = await app.inject({
          method: 'DELETE',
          url: `/company/knowledge/files/${seeded}`,
          headers: auth(readonlyToken, tenantId),
        });
        expect(readonlyDelete.statusCode).toBe(403);

        const plainCompanyUpload = await upload(app, {
          token: plainToken,
          tenantId,
          url: '/company/knowledge/files',
          folderCode: 'kb274',
          publication: 'kb_normal',
        });
        expect(plainCompanyUpload.statusCode).toBe(403);

        const ownUpload = await upload(app, {
          token: inspectorToken,
          url: `/projects/${pid}/standards/files`,
          fileName: '演示-监理员上报（测试）',
        });
        expect(ownUpload.statusCode).toBe(201);
        const ownId = String(ownUpload.body.id);

        const inspectorList = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/standards/files?folder=kb275&page=1&pageSize=10`,
          headers: auth(inspectorToken),
        });
        expect(inspectorList.statusCode).toBe(200);
        const listItems = json<{ items: { id: string; canDelete: boolean }[] }>(inspectorList).items;
        expect(listItems.find((item) => item.id === ownId)?.canDelete).toBe(true);
        const inspectorOtherList = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/standards/files?folder=kb274&page=1&pageSize=10`,
          headers: auth(inspectorToken),
        });
        expect(inspectorOtherList.statusCode).toBe(200);
        const otherItems = json<{ items: { id: string; canDelete: boolean }[] }>(inspectorOtherList).items;
        expect(otherItems.find((item) => item.id === seeded)?.canDelete).toBe(false);

        const deleteOther = await app.inject({
          method: 'DELETE',
          url: `/projects/${pid}/standards/files/${seeded}`,
          headers: auth(inspectorToken),
        });
        expect(deleteOther.statusCode).toBe(403);
        expect(deleteOther.json()).toMatchObject({ code: 'FORBIDDEN' });

        const deleteOwn = await app.inject({
          method: 'DELETE',
          url: `/projects/${pid}/standards/files/${ownId}`,
          headers: auth(inspectorToken),
        });
        expect(deleteOwn.statusCode).toBe(204);

        const adminDeleteOther = await app.inject({
          method: 'DELETE',
          url: `/projects/${pid}/standards/files/${seeded}`,
          headers: auth(ownerToken),
        });
        expect(adminDeleteOther.statusCode).toBe(204);

        const readonlyOwnFile = await insertKnowledgeFile(db, {
          tenantId,
          uploaderUserId: fixture.users.readonlyInspector.id,
          folderCode: 'kb275',
          fileName: '演示-只读成员旧上传（测试）',
        });
        const readonlyOwnDelete = await app.inject({
          method: 'DELETE',
          url: `/projects/${pid}/standards/files/${readonlyOwnFile}`,
          headers: auth(readonlyToken),
        });
        expect(readonlyOwnDelete.statusCode).toBe(403);
        const readonlyProjectList = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/standards/files?folder=kb275&page=1&pageSize=10`,
          headers: auth(readonlyToken),
        });
        expect(readonlyProjectList.statusCode).toBe(200);
        expect(
          json<{ items: { id: string; canDelete: boolean }[] }>(readonlyProjectList).items.find(
            (item) => item.id === readonlyOwnFile,
          )?.canDelete,
        ).toBe(false);
      });
    });

    it('验收 4：外部联系人访问公司知识库与规范查询一律 403', async () => {
      await withHarness('external', async ({ app, db, fixture }) => {
        const tenantId = fixture.tenantA.tenantId;
        const pid = fixture.tenantA.projectAId;
        const seeded = await insertKnowledgeFile(db, {
          tenantId,
          uploaderUserId: fixture.tenantA.ownerUserId,
          folderCode: 'kb272',
        });
        const tokens = await Promise.all([
          loginToken(app, fixture.users.extOwner.phone),
          loginToken(app, fixture.users.extAuthority.phone),
          loginToken(app, fixture.users.extContractor.phone),
        ]);
        for (const token of tokens) {
          const companyList = await app.inject({
            method: 'GET',
            url: '/company/knowledge/files?folder=kb272&page=1&pageSize=10',
            headers: auth(token, tenantId),
          });
          expect(companyList.statusCode).toBe(403);
          const projectList = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/standards/files?folder=kb272&page=1&pageSize=10`,
            headers: auth(token),
          });
          expect(projectList.statusCode).toBe(403);
          const projectDownload = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/standards/files/${seeded}/download`,
            headers: auth(token),
          });
          expect(projectDownload.statusCode).toBe(403);
        }
      });
    });

    it('验收 5：跨公司隔离——甲乙各看各的，直链详情/下载/删除跨公司拿不到', async () => {
      await withHarness('cross_company', async ({ app, db, fixture }) => {
        const tenantA = fixture.tenantA.tenantId;
        const tenantB = fixture.tenantB.tenantId;
        const tokenA = await loginToken(app, fixture.tenantA.ownerPhone);
        const tokenB = await loginToken(app, fixture.users.otherTenantAdmin.phone);
        const fileA = await insertKnowledgeFile(db, {
          tenantId: tenantA,
          uploaderUserId: fixture.tenantA.ownerUserId,
          folderCode: 'kb272',
          fileName: '演示-甲公司知识（测试）',
        });
        const fileB = await insertKnowledgeFile(db, {
          tenantId: tenantB,
          uploaderUserId: fixture.tenantB.adminUserId,
          folderCode: 'kb272',
          fileName: '演示-乙公司知识（测试）',
        });

        const listA = await app.inject({
          method: 'GET',
          url: '/company/knowledge/files?folder=kb272&page=1&pageSize=10',
          headers: auth(tokenA, tenantA),
        });
        const listB = await app.inject({
          method: 'GET',
          url: '/company/knowledge/files?folder=kb272&page=1&pageSize=10',
          headers: auth(tokenB, tenantB),
        });
        expect(listA.statusCode).toBe(200);
        expect(listB.statusCode).toBe(200);
        expect(json<{ items: { id: string }[] }>(listA).items.map((item) => item.id)).toEqual([fileA]);
        expect(json<{ items: { id: string }[] }>(listB).items.map((item) => item.id)).toEqual([fileB]);

        for (const [token, tenantId, foreignId] of [
          [tokenA, tenantA, fileB],
          [tokenB, tenantB, fileA],
        ] as const) {
          const detail = await app.inject({
            method: 'GET',
            url: `/company/knowledge/files/${foreignId}`,
            headers: auth(token, tenantId),
          });
          expect(detail.statusCode).toBe(404);
          const download = await app.inject({
            method: 'GET',
            url: `/company/knowledge/files/${foreignId}/download`,
            headers: auth(token, tenantId),
          });
          expect(download.statusCode).toBe(404);
          const deleted = await app.inject({
            method: 'DELETE',
            url: `/company/knowledge/files/${foreignId}`,
            headers: auth(token, tenantId),
          });
          expect(deleted.statusCode).toBe(404);
        }

        const projectListA = await app.inject({
          method: 'GET',
          url: `/projects/${fixture.tenantA.projectAId}/standards/files?folder=kb272&page=1&pageSize=10`,
          headers: auth(tokenA),
        });
        expect(projectListA.statusCode).toBe(200);
        expect(json<{ items: { id: string }[] }>(projectListA).items.map((item) => item.id)).toEqual([
          fileA,
        ]);
        const projectListB = await app.inject({
          method: 'GET',
          url: `/projects/${fixture.tenantB.projectId}/standards/files?folder=kb272&page=1&pageSize=10`,
          headers: auth(tokenB),
        });
        expect(projectListB.statusCode).toBe(200);
        expect(json<{ items: { id: string }[] }>(projectListB).items.map((item) => item.id)).toEqual([
          fileB,
        ]);

        const crossProject = await app.inject({
          method: 'GET',
          url: `/projects/${fixture.tenantB.projectId}/standards/files/${fileA}`,
          headers: auth(tokenA),
        });
        expect(crossProject.statusCode).toBe(403);
      });
    });
  });
});