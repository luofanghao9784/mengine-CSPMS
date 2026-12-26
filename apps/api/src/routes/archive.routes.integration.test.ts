/**
 * F-44 资料归档接口集成用例。
 *
 * 覆盖：上传元数据与存储路径、拒绝路径、插入失败回滚、列表/日期/分页/目录计数、
 * 下载与预览响应头、本人删除、公开/内部可见性、双向权限、跨项目/跨公司隔离。
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import { findProjectById } from '../data/projects.ts';
import { tScope } from '../data/test-scope.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import { type DatabaseSuite, registerDatabaseSuite, runCli } from '../db/test-support.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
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

const PDF_CONTENT = Buffer.from('%PDF-1.4\n演示-监理通知内容（测试）\n%%EOF\n', 'utf8');
const JPG_CONTENT = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const ZIP_CONTENT = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);

interface Harness {
  readonly app: AppHandle['app'];
  readonly db: Db;
  readonly fixture: AccessFixture;
  readonly logs: readonly string[];
  readonly storageDir: string;
  readonly ownerMemberId: string;
  readonly tenantBMemberId: string;
}

interface HarnessOptions {
  readonly fileMaxBytes?: number;
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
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
  target: 'in_progress' | 'closing' | 'closed',
): Promise<void> {
  const chain = [
    { from: 'in_progress', to: 'closing' },
    { from: 'closing', to: 'closed' },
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

function json<T>(response: { json: () => unknown }): T {
  return response.json() as T;
}

interface MultipartFileInput {
  readonly name: string;
  readonly content: Buffer;
  readonly contentType?: string;
}

interface UploadInput {
  readonly token: string;
  readonly pid: string;
  readonly file?: MultipartFileInput;
  readonly fileName?: string | null;
  readonly folderCode?: string;
  readonly publication?: string;
  readonly keywords?: readonly string[];
}

function buildMultipart(
  fields: readonly (readonly [string, string])[],
  file: MultipartFileInput | undefined,
): { readonly payload: Buffer; readonly headers: Record<string, string> } {
  const boundary = `----mengine-f44-${randomUUID()}`;
  const chunks: Buffer[] = [];
  for (const [name, value] of fields) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        'utf8',
      ),
    );
  }
  if (file !== undefined) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\n` +
          `Content-Type: ${file.contentType ?? 'application/octet-stream'}\r\n\r\n`,
        'utf8',
      ),
    );
    chunks.push(file.content);
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    headers: {
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'content-length': String(chunks.reduce((sum, chunk) => sum + chunk.length, 0)),
    },
  };
}

async function upload(
  app: AppHandle['app'],
  input: UploadInput,
): Promise<{ readonly statusCode: number; readonly body: Record<string, unknown> }> {
  const fields: (readonly [string, string])[] = [];
  if (input.fileName !== null) {
    fields.push(['fileName', input.fileName ?? '演示-资料名称（测试）']);
  }
  fields.push(['folderCode', input.folderCode ?? 'f8']);
  fields.push(['publication', input.publication ?? 'internal']);
  for (const keyword of input.keywords ?? []) {
    fields.push(['keywords', keyword]);
  }
  const multipart = buildMultipart(
    fields,
    input.file ?? { name: '演示-监理通知（测试）.pdf', content: PDF_CONTENT },
  );
  const response = await app.inject({
    method: 'POST',
    url: `/projects/${input.pid}/archive/files`,
    headers: { ...auth(input.token), ...multipart.headers },
    payload: multipart.payload,
  });
  return { statusCode: response.statusCode, body: json<Record<string, unknown>>(response) };
}

interface InsertFileInput {
  readonly tenantId: string;
  readonly projectId: string;
  readonly uploaderUserId: string;
  readonly folderCode: string;
  readonly publication?: 'public' | 'internal';
  readonly fileName?: string;
  readonly extension?: 'pdf' | 'jpg' | 'zip';
  readonly createdAt?: string;
}

async function insertFile(db: Db, input: InsertFileInput): Promise<string> {
  const id = randomUUID();
  const extension = input.extension ?? 'pdf';
  const mimeType =
    extension === 'zip'
      ? 'application/zip'
      : extension === 'jpg'
        ? 'image/jpeg'
        : 'application/pdf';
  await db.query(
    `INSERT INTO document_files
       (id, tenant_id, scope_kind, project_id, folder_code, file_name, original_name,
        extension, mime_type, size_bytes, sha256, storage_key, publication, keywords,
        uploaded_by_user_id, created_at)
     VALUES ($1, $2, 'project', $3, $4, $5, $6, $7, $8, 9, $9, $10, $11, $12, $13, $14)`,
    [
      id,
      input.tenantId,
      input.projectId,
      input.folderCode,
      input.fileName ?? `演示-资料-${id.slice(0, 6)}（测试）`,
      `演示-原文件-${id.slice(0, 6)}.${extension}（测试）`,
      extension,
      mimeType,
      'a'.repeat(64),
      `${input.tenantId}/${input.projectId}/${id}`,
      input.publication ?? 'public',
      [],
      input.uploaderUserId,
      input.createdAt ?? '2026-03-01T02:00:00Z',
    ],
  );
  return id;
}

async function countFiles(db: Db, tenantId: string, projectId: string): Promise<number> {
  const result = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM document_files WHERE tenant_id = $1 AND project_id = $2`,
    [tenantId, projectId],
  );
  return result.rows[0]?.count ?? 0;
}

describe('F-44 资料归档接口', () => {
  registerDatabaseSuite('资料归档接口', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(
      tag: string,
      run: (harness: Harness) => Promise<void>,
      options: HarnessOptions = {},
    ): Promise<void> {
      const schema = `${config.schema}_${tag}`;
      const url = withSchema(config.migrationUrl, schema);
      expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
      const db = createDb(url);
      const storageDir = path.join(
        await mkdtemp(path.join(tmpdir(), `mengine-f44-${tag}-`)),
        'files',
      );
      await mkdir(storageDir, { recursive: true });
      const logs: string[] = [];
      const handle = buildApp({
        env: { ...BASE_ENV, FILE_STORAGE_DIR: storageDir, FILE_MAX_BYTES: options.fileMaxBytes ?? 1_048_576 },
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
        await run({ app: handle.app, db, fixture, logs, storageDir, ownerMemberId, tenantBMemberId });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await rm(path.dirname(storageDir), { recursive: true, force: true });
        await dropSchema(config.migrationUrl, schema);
      }
    }

    it('现场照片支持 PNG 和 GIF，保留内容验证、可见性和其他目录限制', async () => {
      await withHarness('progress_photo', async ({ app, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const token = await loginToken(app, fixture.users.chief.phone);
        const external = await loginToken(app, fixture.users.extAuthority.phone);
        const contractor = await loginToken(app, fixture.users.extContractor.phone);
        const images = [
          ['png', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='],
          ['gif', 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='],
        ] as const;
        const ids = [];
        for (const [extension, data] of images) {
          const file = { name: `测试-照片.${extension}`, content: Buffer.from(data, 'base64') };
          const result = await upload(app, { token, pid, folderCode: 'f21', file });
          expect(result.statusCode).toBe(201);
          expect(result.body.extension).toBe(extension);
          ids.push(result.body.id);
          const url = `/projects/${pid}/archive/files/${String(result.body.id)}/preview`;
          const preview = await app.inject({ method: 'GET', url, headers: auth(token) });
          expect(preview.statusCode).toBe(200);
          expect(preview.headers['content-type']).toBe(`image/${extension}`);
          expect(preview.rawPayload).toEqual(file.content);
          expect((await app.inject({ method: 'GET', url, headers: auth(external) })).statusCode).toBe(404);
          expect((await app.inject({ method: 'GET', url, headers: auth(contractor) })).statusCode).toBe(403);
          expect((await upload(app, { token, pid, folderCode: 'f8', file })).statusCode).toBe(400);
          const fake = { ...file, content: PDF_CONTENT };
          expect((await upload(app, { token, pid, folderCode: 'f21', file: fake })).statusCode).toBe(400);
        }
        const home = await app.inject({ method: 'GET', url: `/projects/${pid}/home`, headers: auth(token) });
        expect(json<{ photos: { id: string }[] }>(home).photos.map(photo => photo.id).sort()).toEqual(ids.sort());
      });
    });

    it('验收 2：总监/专监/监理员各上传 pdf 成功，元数据、sha256 与存储路径正确；jpeg 存为 jpg', async () => {
      await withHarness('upload_ok', async ({ app, db, fixture, storageDir }) => {
        const pid = fixture.tenantA.projectAId;
        const cases = [
          { user: fixture.users.chief, fileName: '演示-总监上传（测试）' },
          { user: fixture.users.plainUser, fileName: '演示-专监上传（测试）' },
          { user: fixture.users.safetySupervisor, fileName: '演示-安监上传（测试）' },
          { user: fixture.users.inspectorStaff, fileName: '演示-监理员上传（测试）' },
        ];
        for (const item of cases) {
          const token = await loginToken(app, item.user.phone);
          const result = await upload(app, {
            token,
            pid,
            fileName: item.fileName,
            publication: 'public',
            keywords: ['演示', '通知'],
          });
          expect(result.statusCode).toBe(201);
          expect(result.body.extension).toBe('pdf');
          expect(result.body.mimeType).toBe('application/pdf');
          expect(result.body.fileName).toBe(item.fileName);
          expect(result.body.sizeBytes).toBe(PDF_CONTENT.length);
          expect(result.body.downloadCount).toBe(0);
          expect(result.body.canDelete).toBe(true);

          const row = await db.query<{
            tenant_id: string;
            project_id: string;
            file_name: string;
            original_name: string;
            extension: string;
            mime_type: string;
            size_bytes: string;
            sha256: string;
            storage_key: string;
            publication: string;
            keywords: string[];
            uploaded_by_user_id: string;
          }>(
            `SELECT tenant_id, project_id, file_name, original_name, extension, mime_type,
                    size_bytes, sha256, storage_key, publication, keywords, uploaded_by_user_id
             FROM document_files WHERE id = $1`,
            [String(result.body.id)],
          );
          const saved = row.rows[0];
          expect(saved).not.toBeUndefined();
          expect(saved?.tenant_id).toBe(fixture.tenantA.tenantId);
          expect(saved?.project_id).toBe(pid);
          expect(saved?.extension).toBe('pdf');
          expect(saved?.mime_type).toBe('application/pdf');
          expect(Number(saved?.size_bytes)).toBe(PDF_CONTENT.length);
          expect(saved?.publication).toBe('public');
          expect(saved?.keywords).toEqual(['演示', '通知']);
          expect(saved?.uploaded_by_user_id).toBe(item.user.id);
          expect(saved?.storage_key.split('/')).toHaveLength(3);
          expect(saved?.storage_key.startsWith(`${fixture.tenantA.tenantId}/${pid}/`)).toBe(true);
          expect(saved?.storage_key).not.toContain('演示');
          expect(saved?.storage_key).not.toContain('pdf');

          const diskContent = await readFile(path.join(storageDir, saved?.storage_key ?? ''));
          expect(createHash('sha256').update(diskContent).digest('hex')).toBe(saved?.sha256);
          expect(diskContent.equals(PDF_CONTENT)).toBe(true);

          const listed = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/archive/files?folder=f8&page=1&pageSize=50`,
            headers: auth(token),
          });
          expect(listed.statusCode).toBe(200);
          expect(json<{ total: number }>(listed).total).toBe(cases.indexOf(item) + 1);
        }

        const plainToken = await loginToken(app, fixture.users.plainUser.phone);
        const jpeg = await upload(app, {
          token: plainToken,
          pid,
          fileName: '演示-照片（测试）',
          file: { name: '演示-现场照片（测试）.jpeg', content: JPG_CONTENT, contentType: 'image/jpeg' },
          publication: 'public',
        });
        expect(jpeg.statusCode).toBe(201);
        expect(jpeg.body.extension).toBe('jpg');
        expect(jpeg.body.mimeType).toBe('image/jpeg');
        const jpgRow = await db.query<{ extension: string; original_name: string }>(
          `SELECT extension, original_name FROM document_files WHERE id = $1`,
          [String(jpeg.body.id)],
        );
        expect(jpgRow.rows[0]?.extension).toBe('jpg');
        expect(jpgRow.rows[0]?.original_name).toBe('演示-现场照片（测试）.jpeg');
      });
    });

    it('验收 3：扩展名/文件头/文件名/目录/关键词非法均拒绝且不落库', async () => {
      await withHarness('upload_reject', async ({ app, db, fixture }) => {
        const token = await loginToken(app, fixture.users.plainUser.phone);
        const pid = fixture.tenantA.projectAId;

        const badExtension = await upload(app, {
          token,
          pid,
          file: { name: '演示-说明（测试）.txt', content: Buffer.from('演示-文本（测试）') },
        });
        expect(badExtension.statusCode).toBe(400);
        expect(badExtension.body.code).toBe('FILE_TYPE_NOT_ALLOWED');

        const badHeader = await upload(app, {
          token,
          pid,
          file: { name: '演示-假PDF（测试）.pdf', content: JPG_CONTENT },
        });
        expect(badHeader.statusCode).toBe(400);
        expect(badHeader.body.code).toBe('FILE_TYPE_NOT_ALLOWED');

        const emptyName = await upload(app, { token, pid, fileName: '' });
        expect(emptyName.statusCode).toBe(400);
        expect(emptyName.body.code).toBe('INVALID_REQUEST');

        const longName = await upload(app, { token, pid, fileName: '测'.repeat(121) });
        expect(longName.statusCode).toBe(400);
        expect(longName.body.code).toBe('INVALID_REQUEST');

        const badFolder = await upload(app, { token, pid, folderCode: 'no_such_folder' });
        expect(badFolder.statusCode).toBe(400);
        expect(badFolder.body.code).toBe('INVALID_REQUEST');

        const nonLeafRoot = await upload(app, { token, pid, folderCode: 'f1' });
        expect(nonLeafRoot.statusCode).toBe(400);
        expect(nonLeafRoot.body.code).toBe('INVALID_REQUEST');

        const nonLeafSecond = await upload(app, { token, pid, folderCode: 'f28' });
        expect(nonLeafSecond.statusCode).toBe(400);
        expect(nonLeafSecond.body.code).toBe('INVALID_REQUEST');

        const ledgerTop = await upload(app, { token, pid, folderCode: 'f6' });
        expect(ledgerTop.statusCode).toBe(400);
        expect(ledgerTop.body.code).toBe('INVALID_REQUEST');

        const tooManyKeywords = await upload(app, {
          token,
          pid,
          keywords: Array.from({ length: 11 }, (_, index) => `演示关键词${index + 1}`),
        });
        expect(tooManyKeywords.statusCode).toBe(400);
        expect(tooManyKeywords.body.code).toBe('INVALID_REQUEST');

        expect(await countFiles(db, fixture.tenantA.tenantId, pid)).toBe(0);
      });
    });

    it('验收 3：超过 FILE_MAX_BYTES 返回 413，磁盘无残留临时文件且不落库', async () => {
      await withHarness(
        'upload_too_large',
        async ({ app, db, fixture, storageDir }) => {
          const token = await loginToken(app, fixture.users.plainUser.phone);
          const pid = fixture.tenantA.projectAId;
          const result = await upload(app, {
            token,
            pid,
            file: {
              name: '演示-超大文件（测试）.pdf',
              content: Buffer.concat([PDF_CONTENT, Buffer.alloc(4096, 0x41)]),
            },
          });
          expect(result.statusCode).toBe(413);
          expect(result.body.code).toBe('FILE_TOO_LARGE');
          expect(await countFiles(db, fixture.tenantA.tenantId, pid)).toBe(0);
          expect(await listFilesRecursive(storageDir)).toEqual([]);
        },
        { fileMaxBytes: 512 },
      );
    });

    it('验收 4：注入数据库写入失败时整体回滚，磁盘上不留文件', async () => {
      await withHarness('insert_failure', async ({ app, db, fixture, storageDir }) => {
        const token = await loginToken(app, fixture.users.plainUser.phone);
        const pid = fixture.tenantA.projectAId;
        const failingDb: Db = {
          query: (sql, params) => db.query(sql, params),
          transaction: async (fn) =>
            db.transaction(async (tx) => {
              const wrapped: Db = {
                query: async (sql, params) => {
                  if (sql.includes('INSERT INTO document_files')) {
                    throw new Error('注入-数据库写入失败（测试）');
                  }
                  return tx.query(sql, params);
                },
                transaction: tx.transaction,
                close: tx.close,
              };
              return fn(wrapped);
            }),
          close: async () => undefined,
        };
        const failing = buildApp({
          env: { ...BASE_ENV, FILE_STORAGE_DIR: storageDir },
          db: failingDb,
        });
        await failing.app.ready();
        try {
          const result = await upload(failing.app, { token, pid });
          expect(result.statusCode).toBe(500);
          expect(result.body.code).toBe('INTERNAL_ERROR');
          expect(await countFiles(db, fixture.tenantA.tenantId, pid)).toBe(0);
          expect(await listFilesRecursive(storageDir)).toEqual([]);
        } finally {
          await failing.app.close();
          await failing.database.close();
        }
      });
    });

    it('验收 5：列表按目录/日期/分页正确，一级目录含子目录，canDelete 只对本人，计数与列表一致', async () => {
      await withHarness('list', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const tenantId = fixture.tenantA.tenantId;
        const plain = fixture.users.plainUser;
        const chief = fixture.users.chief;
        const plainToken = await loginToken(app, plain.phone);
        const chiefToken = await loginToken(app, chief.phone);

        await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: plain.id,
          folderCode: 'f8',
          fileName: '演示-早（测试）',
          createdAt: '2026-03-01T10:00:00Z',
        });
        await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: plain.id,
          folderCode: 'f8',
          fileName: '演示-中（测试）',
          createdAt: '2026-03-01T16:30:00Z',
        });
        await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: chief.id,
          folderCode: 'f8',
          fileName: '演示-晚（测试）',
          createdAt: '2026-03-03T10:00:00Z',
        });
        await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: plain.id,
          folderCode: 'f119',
          fileName: '演示-台账材料（测试）',
        });
        await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: plain.id,
          folderCode: 'f120',
          fileName: '演示-台账取样（测试）',
        });
        await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: plain.id,
          folderCode: 'f255',
          fileName: '演示-台账检查（测试）',
        });

        const page1 = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files?folder=f1&page=1&pageSize=2`,
          headers: auth(plainToken),
        });
        expect(page1.statusCode).toBe(200);
        const page1Body = json<{ items: { id: string; fileName: string; canDelete: boolean }[]; total: number }>(page1);
        expect(page1Body.total).toBe(3);
        expect(page1Body.items).toHaveLength(2);
        expect(page1Body.items.map((item) => item.fileName)).toEqual(['演示-晚（测试）', '演示-中（测试）']);
        expect(page1Body.items.map((item) => item.canDelete)).toEqual([false, true]);

        const page2 = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files?folder=f1&page=2&pageSize=2`,
          headers: auth(plainToken),
        });
        expect(json<{ items: { fileName: string }[]; total: number }>(page2).total).toBe(3);
        expect(json<{ items: { fileName: string }[] }>(page2).items.map((item) => item.fileName)).toEqual([
          '演示-早（测试）',
        ]);

        const byDate = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files?folder=f1&from=2026-03-02&to=2026-03-02&page=1&pageSize=10`,
          headers: auth(plainToken),
        });
        expect(json<{ items: { fileName: string }[] }>(byDate).items.map((item) => item.fileName)).toEqual([
          '演示-中（测试）',
        ]);

        const ledger = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files?folder=f6&page=1&pageSize=10`,
          headers: auth(plainToken),
        });
        expect(json<{ total: number }>(ledger).total).toBe(2);

        const ledgerCheck = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files?folder=f255&page=1&pageSize=10`,
          headers: auth(plainToken),
        });
        expect(json<{ total: number }>(ledgerCheck).total).toBe(1);

        const chiefOwn = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files?folder=f1&page=1&pageSize=10`,
          headers: auth(chiefToken),
        });
        expect(
          json<{ items: { fileName: string; canDelete: boolean }[] }>(chiefOwn).items.find(
            (item) => item.fileName === '演示-晚（测试）',
          )?.canDelete,
        ).toBe(true);

        const folders = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/folders`,
          headers: auth(plainToken),
        });
        expect(folders.statusCode).toBe(200);
        const tree = json<{
          folders: { code: string; count: number; children?: { code: string; count: number }[] }[];
        }>(folders).folders;
        expect(tree.find((folder) => folder.code === 'f1')?.count).toBe(3);
        const ledgerFolder = tree.find((folder) => folder.code === 'f6');
        expect(ledgerFolder?.count).toBe(2);
        expect(ledgerFolder?.children?.find((child) => child.code === 'f119')?.count).toBe(1);
        expect(ledgerFolder?.children?.find((child) => child.code === 'f128')?.count).toBe(0);

        const badPageSize = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files?folder=f1&page=1&pageSize=51`,
          headers: auth(plainToken),
        });
        expect(badPageSize.statusCode).toBe(400);
        expect(json<{ code: string }>(badPageSize).code).toBe('INVALID_REQUEST');

        const badRange = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files?folder=f1&from=2026-03-02&to=2026-03-01`,
          headers: auth(plainToken),
        });
        expect(badRange.statusCode).toBe(400);
        expect(json<{ code: string }>(badRange).code).toBe('INVALID_REQUEST');

        const missingFolder = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files?page=1&pageSize=10`,
          headers: auth(plainToken),
        });
        expect(missingFolder.statusCode).toBe(400);
      });
    });

    it('验收 6/7：下载与预览响应头、内容一致，下载加计数、预览不加；zip 不支持预览', async () => {
      await withHarness('download', async ({ app, db, fixture }) => {
        const token = await loginToken(app, fixture.users.plainUser.phone);
        const pid = fixture.tenantA.projectAId;

        const pdf = await upload(app, {
          token,
          pid,
          fileName: '演示-下载通知（测试）',
          file: { name: '演示-中文文件名（测试）.pdf', content: PDF_CONTENT },
          publication: 'public',
        });
        expect(pdf.statusCode).toBe(201);
        const pdfId = String(pdf.body.id);

        const download = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files/${pdfId}/download`,
          headers: auth(token),
        });
        expect(download.statusCode).toBe(200);
        expect(download.headers['content-disposition']).toContain('attachment');
        expect(download.headers['content-disposition']).toContain("filename*=UTF-8''");
        expect(download.headers['content-disposition']).toContain(encodeURIComponent('演示-中文文件名（测试）.pdf'));
        expect(download.headers['x-content-type-options']).toBe('nosniff');
        expect(download.headers['content-type']).toBe('application/pdf');
        expect(download.rawPayload.equals(PDF_CONTENT)).toBe(true);

        const afterDownload = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files?folder=f8&page=1&pageSize=10`,
          headers: auth(token),
        });
        expect(
          json<{ items: { id: string; downloadCount: number }[] }>(afterDownload).items.find(
            (item) => item.id === pdfId,
          )?.downloadCount,
        ).toBe(1);

        const preview = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files/${pdfId}/preview`,
          headers: auth(token),
        });
        expect(preview.statusCode).toBe(200);
        expect(preview.headers['content-disposition']).toContain('inline');
        expect(preview.headers['content-security-policy']).toBe('sandbox');
        expect(preview.headers['x-content-type-options']).toBe('nosniff');
        expect(preview.rawPayload.equals(PDF_CONTENT)).toBe(true);

        const jpg = await upload(app, {
          token,
          pid,
          fileName: '演示-预览照片（测试）',
          file: { name: '演示-照片（测试）.jpg', content: JPG_CONTENT },
          publication: 'public',
        });
        const jpgPreview = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files/${String(jpg.body.id)}/preview`,
          headers: auth(token),
        });
        expect(jpgPreview.statusCode).toBe(200);
        expect(jpgPreview.headers['content-disposition']).toContain('inline');
        expect(jpgPreview.headers['content-security-policy']).toBe('sandbox');

        const zip = await upload(app, {
          token,
          pid,
          fileName: '演示-压缩包（测试）',
          file: { name: '演示-压缩包（测试）.zip', content: ZIP_CONTENT },
          publication: 'public',
        });
        expect(zip.statusCode).toBe(201);
        const zipId = String(zip.body.id);
        const zipPreview = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files/${zipId}/preview`,
          headers: auth(token),
        });
        expect(zipPreview.statusCode).toBe(400);
        expect(json<{ code: string }>(zipPreview).code).toBe('PREVIEW_NOT_SUPPORTED');

        const zipDownload = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files/${zipId}/download`,
          headers: auth(token),
        });
        expect(zipDownload.statusCode).toBe(200);
        expect(zipDownload.headers['content-disposition']).toContain('attachment');
        expect(zipDownload.rawPayload.equals(ZIP_CONTENT)).toBe(true);

        const rows = await db.query<{ id: string; download_count: number }>(
          `SELECT id, download_count FROM document_files WHERE tenant_id = $1 AND project_id = $2`,
          [fixture.tenantA.tenantId, pid],
        );
        const counts = new Map(rows.rows.map((row) => [row.id, row.download_count]));
        expect(counts.get(pdfId)).toBe(1);
        expect(counts.get(zipId)).toBe(1);
        expect(counts.get(String(jpg.body.id))).toBe(0);
      });
    });

    it('验收 8：本人删除库行与磁盘文件都消失，他人 403，删除后下载 404；closed 状态拒绝写', async () => {
      await withHarness('delete', async ({ app, db, fixture, storageDir, ownerMemberId }) => {
        const plainToken = await loginToken(app, fixture.users.plainUser.phone);
        const chiefToken = await loginToken(app, fixture.users.chief.phone);
        const pid = fixture.tenantA.projectAId;

        const own = await upload(app, { token: plainToken, pid, publication: 'public' });
        const other = await upload(app, {
          token: chiefToken,
          pid,
          fileName: '演示-总监文件（测试）',
          publication: 'public',
        });
        expect(own.statusCode).toBe(201);
        expect(other.statusCode).toBe(201);

        const denied = await app.inject({
          method: 'DELETE',
          url: `/projects/${pid}/archive/files/${String(other.body.id)}`,
          headers: auth(plainToken),
        });
        expect(denied.statusCode).toBe(403);
        expect(json<{ code: string }>(denied).code).toBe('FORBIDDEN');
        expect(await countFiles(db, fixture.tenantA.tenantId, pid)).toBe(2);

        const chiefDeleted = await app.inject({
          method: 'DELETE',
          url: `/projects/${pid}/archive/files/${String(other.body.id)}`,
          headers: auth(chiefToken),
        });
        expect(chiefDeleted.statusCode).toBe(204);
        expect(await countFiles(db, fixture.tenantA.tenantId, pid)).toBe(1);

        const ownRow = await db.query<{ storage_key: string }>(
          `SELECT storage_key FROM document_files WHERE id = $1`,
          [String(own.body.id)],
        );
        const ownPath = path.join(storageDir, ownRow.rows[0]?.storage_key ?? '');

        const deleted = await app.inject({
          method: 'DELETE',
          url: `/projects/${pid}/archive/files/${String(own.body.id)}`,
          headers: auth(plainToken),
        });
        expect(deleted.statusCode).toBe(204);
        expect(await countFiles(db, fixture.tenantA.tenantId, pid)).toBe(0);
        await expect(stat(ownPath)).rejects.toMatchObject({ code: 'ENOENT' });

        const afterDelete = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files/${String(own.body.id)}/download`,
          headers: auth(plainToken),
        });
        expect(afterDelete.statusCode).toBe(404);
        expect(json<{ code: string }>(afterDelete).code).toBe('FILE_NOT_FOUND');

        await advanceTo(
          db,
          fixture.tenantA.tenantId,
          pid,
          ownerMemberId,
          'closing',
        );
        const closingUpload = await upload(app, { token: plainToken, pid, publication: 'public' });
        expect(closingUpload.statusCode).toBe(201);

        await advanceTo(db, fixture.tenantA.tenantId, pid, ownerMemberId, 'closed');
        const closedUpload = await upload(app, { token: plainToken, pid, publication: 'public' });
        expect(closedUpload.statusCode).toBe(409);
        expect(closedUpload.body.code).toBe('PROJECT_NOT_WRITABLE');

        const closedDelete = await app.inject({
          method: 'DELETE',
          url: `/projects/${pid}/archive/files/${String(closingUpload.body.id)}`,
          headers: auth(plainToken),
        });
        expect(closedDelete.statusCode).toBe(409);
        expect(json<{ code: string }>(closedDelete).code).toBe('PROJECT_NOT_WRITABLE');
      });
    });

    it('验收 9：外部主管部门/建设单位只看 public，内部文件直链下载/预览 404；公司管理员能看 internal', async () => {
      await withHarness('visibility', async ({ app, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const plainToken = await loginToken(app, fixture.users.plainUser.phone);
        const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
        const authorityToken = await loginToken(app, fixture.users.extAuthority.phone);
        const extOwnerToken = await loginToken(app, fixture.users.extOwner.phone);

        const publicFile = await upload(app, {
          token: plainToken,
          pid,
          fileName: '演示-公开资料（测试）',
          publication: 'public',
        });
        const internalFile = await upload(app, {
          token: plainToken,
          pid,
          fileName: '演示-内部资料（测试）',
          publication: 'internal',
        });
        expect(publicFile.statusCode).toBe(201);
        expect(internalFile.statusCode).toBe(201);
        expect(publicFile.body.canDelete).toBe(true);

        for (const token of [authorityToken, extOwnerToken]) {
          const listed = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/archive/files?folder=f8&page=1&pageSize=10`,
            headers: auth(token),
          });
          expect(listed.statusCode).toBe(200);
          const body = json<{ items: { fileName: string }[]; total: number }>(listed);
          expect(body.total).toBe(1);
          expect(body.items.map((item) => item.fileName)).toEqual(['演示-公开资料（测试）']);

          const folders = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/archive/folders`,
            headers: auth(token),
          });
          expect(folders.statusCode).toBe(200);
          expect(
            json<{ folders: { code: string; count: number }[] }>(folders).folders.find(
              (folder) => folder.code === 'f1',
            )?.count,
          ).toBe(1);

          const internalDownload = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/archive/files/${String(internalFile.body.id)}/download`,
            headers: auth(token),
          });
          expect(internalDownload.statusCode).toBe(404);
          expect(json<{ code: string }>(internalDownload).code).toBe('FILE_NOT_FOUND');

          const internalPreview = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/archive/files/${String(internalFile.body.id)}/preview`,
            headers: auth(token),
          });
          expect(internalPreview.statusCode).toBe(404);

          const publicDownload = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/archive/files/${String(publicFile.body.id)}/download`,
            headers: auth(token),
          });
          expect(publicDownload.statusCode).toBe(200);
        }

        const adminList = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files?folder=f8&page=1&pageSize=10`,
          headers: auth(ownerToken),
        });
        expect(json<{ total: number }>(adminList).total).toBe(2);
      });
    });

    it('指定单位可读，其他单位、混合打包和撤销后的旧链接均不能读取', async () => {
      await withHarness('specific', async ({ app, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const uploader = await loginToken(app, fixture.users.plainUser.phone);
        const owner = await loginToken(app, fixture.users.extOwner.phone);
        const authority = await loginToken(app, fixture.users.extAuthority.phone);
        const contractor = await loginToken(app, fixture.users.extContractor.phone);
        const base = `/projects/${pid}`;
        const recipients = await app.inject({
          method: 'GET', url: `${base}/archive/recipients`, headers: auth(uploader),
        });
        expect(recipients.statusCode).toBe(200);
        const { items } = json<{ items: { id: string; type: string }[] }>(recipients);
        expect(items.map((item) => item.type)).toEqual(['authority', 'contractor', 'owner']);
        const targetIds = items.filter((item) => item.type !== 'authority').map((item) => item.id);
        const file = await upload(app, { token: uploader, pid, fileName: '测试-定向资料' });
        const hidden = await upload(app, { token: uploader, pid, fileName: '测试-仅内部' });
        expect(file.statusCode).toBe(201);
        expect(hidden.statusCode).toBe(201);
        const archiveUrl = `${base}/archive/files/${String(file.body.id)}`;
        const inboxUrl = `${base}/received-files/${String(file.body.id)}`;
        const change = (token: string, publication: string, sharedPartyIds: string[]) => app.inject({
          method: 'PATCH', url: `${archiveUrl}/publication`, headers: auth(token),
          payload: { publication, sharedPartyIds },
        });
        const read = (token: string, url: string) => app.inject({ method: 'GET', url, headers: auth(token) });

        expect((await change(uploader, 'specific', [])).statusCode).toBe(400);
        expect((await change(uploader, 'specific', [randomUUID()])).statusCode).toBe(400);
        expect((await change(uploader, 'specific', targetIds)).statusCode).toBe(200);
        expect((await change(owner, 'public', [])).statusCode).toBe(403);
        expect((await read(owner, `${archiveUrl}/preview`)).rawPayload).toEqual(PDF_CONTENT);
        expect((await read(authority, `${archiveUrl}/preview`)).statusCode).toBe(404);
        expect((await read(contractor, `${archiveUrl}/download`)).statusCode).toBe(403);
        expect((await read(contractor, `${inboxUrl}/download`)).rawPayload).toEqual(PDF_CONTENT);
        const listed = await read(owner, `${base}/archive/files?folder=f8`);
        expect(json<{ items: { id: string; sharedPartyIds: string[] }[] }>(listed).items)
          .toMatchObject([{ id: file.body.id, sharedPartyIds: [] }]);
        const mixed = await app.inject({
          method: 'POST', url: `${base}/archive/files/batch-download`, headers: auth(owner),
          payload: { fileIds: [file.body.id, hidden.body.id] },
        });
        expect(mixed.statusCode).toBe(404);
        expect((await change(uploader, 'internal', [])).statusCode).toBe(200);
        expect((await read(owner, `${archiveUrl}/download`)).statusCode).toBe(404);
        expect((await read(contractor, `${inboxUrl}/preview`)).statusCode).toBe(404);
      });
    });

    it('验收 10/11：双向权限、跨项目与跨公司隔离', async () => {
      await withHarness('permissions', async ({ app, db, fixture }) => {
        const pidA = fixture.tenantA.projectAId;
        const pidB = fixture.tenantA.projectBId;
        const tenantB = fixture.tenantB.tenantId;

        const plainToken = await loginToken(app, fixture.users.plainUser.phone);
        const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
        const contractorToken = await loginToken(app, fixture.users.extContractor.phone);
        const extOwnerToken = await loginToken(app, fixture.users.extOwner.phone);
        const readonlyToken = await loginToken(app, fixture.users.readonlyInspector.phone);
        const tenantBToken = await loginToken(app, fixture.users.otherTenantAdmin.phone);
        const specialToken = await loginToken(app, fixture.users.specialUser.phone);

        const fileA = await upload(app, { token: plainToken, pid: pidA, publication: 'public' });
        expect(fileA.statusCode).toBe(201);

        const contractorList = await app.inject({
          method: 'GET',
          url: `/projects/${pidA}/archive/files?folder=f8&page=1&pageSize=10`,
          headers: auth(contractorToken),
        });
        expect(contractorList.statusCode).toBe(403);
        expect(json<{ code: string }>(contractorList).code).toBe('FORBIDDEN');

        const contractorUpload = await upload(app, { token: contractorToken, pid: pidA });
        expect(contractorUpload.statusCode).toBe(403);

        const extOwnerUpload = await upload(app, {
          token: extOwnerToken,
          pid: pidA,
          publication: 'public',
        });
        expect(extOwnerUpload.statusCode).toBe(403);

        const adminUpload = await upload(app, { token: ownerToken, pid: pidA, publication: 'public' });
        expect(adminUpload.statusCode).toBe(403);

        const nonMemberList = await app.inject({
          method: 'GET',
          url: `/projects/${pidB}/archive/files?folder=f8&page=1&pageSize=10`,
          headers: auth(plainToken),
        });
        expect(nonMemberList.statusCode).toBe(403);

        const readonlyList = await app.inject({
          method: 'GET',
          url: `/projects/${pidA}/archive/files?folder=f8&page=1&pageSize=10`,
          headers: auth(readonlyToken),
        });
        expect(readonlyList.statusCode).toBe(200);
        const readonlyUpload = await upload(app, { token: readonlyToken, pid: pidA });
        expect(readonlyUpload.statusCode).toBe(403);

        const anonymousList = await app.inject({
          method: 'GET',
          url: `/projects/${pidA}/archive/files?folder=f8`,
        });
        expect(anonymousList.statusCode).toBe(401);
        expect(json<{ code: string }>(anonymousList).code).toBe('UNAUTHENTICATED');
        const anonymousDownload = await app.inject({
          method: 'GET',
          url: `/projects/${pidA}/archive/files/${String(fileA.body.id)}/download`,
        });
        expect(anonymousDownload.statusCode).toBe(401);

        const projectBUpload = await upload(app, {
          token: specialToken,
          pid: pidB,
          fileName: '演示-项目乙资料（测试）',
          publication: 'public',
        });
        expect(projectBUpload.statusCode).toBe(201);
        const projectBFile = String(projectBUpload.body.id);
        const listA = await app.inject({
          method: 'GET',
          url: `/projects/${pidA}/archive/files?folder=f8&page=1&pageSize=10`,
          headers: auth(plainToken),
        });
        expect(json<{ items: { id: string }[] }>(listA).items.map((item) => item.id)).not.toContain(projectBFile);
        const crossProject = await app.inject({
          method: 'GET',
          url: `/projects/${pidA}/archive/files/${projectBFile}/download`,
          headers: auth(plainToken),
        });
        expect(crossProject.statusCode).toBe(404);
        expect(json<{ code: string }>(crossProject).code).toBe('FILE_NOT_FOUND');

        const tenantBFile = await insertFile(db, {
          tenantId: tenantB,
          projectId: fixture.tenantB.projectId,
          uploaderUserId: fixture.tenantB.adminUserId,
          folderCode: 'f8',
          fileName: '演示-乙公司资料（测试）',
        });
        const listB = await app.inject({
          method: 'GET',
          url: `/projects/${fixture.tenantB.projectId}/archive/files?folder=f8&page=1&pageSize=10`,
          headers: auth(tenantBToken),
        });
        expect(listB.statusCode).toBe(200);
        expect(json<{ items: { id: string }[] }>(listB).items.map((item) => item.id)).toEqual([tenantBFile]);

        const crossCompanyProject = await app.inject({
          method: 'GET',
          url: `/projects/${fixture.tenantB.projectId}/archive/files?folder=f8`,
          headers: auth(plainToken),
        });
        expect(crossCompanyProject.statusCode).toBe(403);
        const crossCompanyFile = await app.inject({
          method: 'GET',
          url: `/projects/${fixture.tenantB.projectId}/archive/files/${String(fileA.body.id)}/download`,
          headers: auth(tenantBToken),
        });
        expect(crossCompanyFile.statusCode).toBe(404);
        expect(json<{ code: string }>(crossCompanyFile).code).toBe('FILE_NOT_FOUND');

        const aList = await app.inject({
          method: 'GET',
          url: `/projects/${pidA}/archive/files?folder=f8&page=1&pageSize=10`,
          headers: auth(plainToken),
        });
        expect(json<{ items: { id: string }[] }>(aList).items.map((item) => item.id)).not.toContain(tenantBFile);
      });
    });

    it('验收 1：document_files 的 CHECK 约束生效（项目范围、扩展名、公开方式）', async () => {
      await withHarness('checks', async ({ db, fixture }) => {
        const tenantId = fixture.tenantA.tenantId;
        const pid = fixture.tenantA.projectAId;
        const userId = fixture.users.plainUser.id;
        const sha = 'b'.repeat(64);
        const insert = (overrides: Record<string, unknown>) =>
          db.query(
            `INSERT INTO document_files
               (id, tenant_id, scope_kind, project_id, folder_code, file_name, original_name,
                extension, mime_type, size_bytes, sha256, storage_key, publication, keywords,
                uploaded_by_user_id)
             VALUES ($1, $2, $3, $4, 'f8', '演示-约束（测试）', '演示-约束（测试）.pdf',
                     $5, 'application/pdf', 1, $6, $7, $8, '{}', $9)`,
            [
              overrides.id ?? randomUUID(),
              tenantId,
              overrides.scopeKind ?? 'project',
              overrides.projectId === undefined ? pid : overrides.projectId,
              overrides.extension ?? 'pdf',
              sha,
              overrides.storageKey ?? `${tenantId}/${pid}/${randomUUID()}`,
              overrides.publication ?? 'public',
              userId,
            ],
          );

        const duplicateKey = `${tenantId}/${pid}/${randomUUID()}`;
        await expect(insert({})).resolves.toBeDefined();
        await expect(insert({ storageKey: duplicateKey })).resolves.toBeDefined();
        await expect(insert({ storageKey: duplicateKey })).rejects.toMatchObject({ code: '23505' });
        await expect(
          db.query(
            `INSERT INTO document_files
               (id, tenant_id, scope_kind, project_id, folder_code, file_name, original_name,
                extension, mime_type, size_bytes, sha256, storage_key, publication, keywords,
                uploaded_by_user_id)
             VALUES ($1, $2, 'project', NULL, 'f8', '演示-空项目（测试）', '演示-空项目.pdf',
                     'pdf', 'application/pdf', 1, $3, $4, 'public', '{}', $5)`,
            [randomUUID(), tenantId, sha, `${tenantId}/${pid}/${randomUUID()}`, userId],
          ),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(insert({ id: randomUUID(), storageKey: `${tenantId}/${pid}/${randomUUID()}`, extension: 'exe' })).rejects.toMatchObject({ code: '23514' });
        await expect(insert({ id: randomUUID(), storageKey: `${tenantId}/${pid}/${randomUUID()}`, publication: 'secret' })).rejects.toMatchObject({ code: '23514' });
        await expect(insert({ id: randomUUID(), storageKey: `${tenantId}/${pid}/${randomUUID()}`, scopeKind: 'tenant' })).rejects.toMatchObject({ code: '23514' });
      });
    });
    it('验收 4：旧目录与台账代码迁移后落在立达新代码，重复执行幂等', async () => {
      await withHarness('migration_align', async ({ db, fixture }) => {
        const tenantId = fixture.tenantA.tenantId;
        const pid = fixture.tenantA.projectAId;
        const userId = fixture.users.plainUser.id;

        await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: userId,
          folderCode: 'project_info',
          fileName: '演示-旧一级（测试）',
        });
        await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: userId,
          folderCode: 'ledger.check',
          fileName: '演示-旧台账（测试）',
        });
        await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: userId,
          folderCode: 'ledger.quality_nonconformity',
          fileName: '演示-旧质量不合格（测试）',
        });
        await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: userId,
          folderCode: 'ledger.safety_nonconformity',
          fileName: '演示-旧安全不合格（测试）',
        });
        await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: userId,
          folderCode: 'ledger.division_unit_acceptance',
          fileName: '演示-旧分部单位（测试）',
        });

        for (const code of [
          'quality_nonconformity',
          'safety_nonconformity',
          'division_unit_acceptance',
          'check',
        ]) {
          await db.query(
            `INSERT INTO ledger_exports (tenant_id, project_id, ledger_code, exported_by_user_id)
             VALUES ($1, $2, $3, $4)`,
            [tenantId, pid, code, userId],
          );
        }

        const migrationSql = await readFile(
          new URL(
            '../../prisma/migrations/20261202000000_f48_archive_tree_align/migration.sql',
            import.meta.url,
          ),
          'utf8',
        );
        await db.query(migrationSql);
        await db.query(migrationSql);

        const files = await db.query<{ file_name: string; folder_code: string }>(
          `SELECT file_name, folder_code FROM document_files
           WHERE tenant_id = $1 ORDER BY file_name`,
          [tenantId],
        );
        expect(
          Object.fromEntries(files.rows.map((row) => [row.file_name, row.folder_code])),
        ).toEqual({
          '演示-旧一级（测试）': 'f1',
          '演示-旧分部单位（测试）': 'f264',
          '演示-旧安全不合格（测试）': 'f121',
          '演示-旧台账（测试）': 'f255',
          '演示-旧质量不合格（测试）': 'f121',
        });

        const exports = await db.query<{ ledger_code: string }>(
          `SELECT ledger_code FROM ledger_exports WHERE tenant_id = $1 ORDER BY ledger_code`,
          [tenantId],
        );
        expect(exports.rows.map((row) => row.ledger_code)).toEqual([
          'check',
          'division_acceptance',
          'nonconformity',
          'nonconformity',
        ]);
      });
    });

  });
});