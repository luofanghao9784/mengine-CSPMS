/**
 * F-46 全域搜索（项目资料）+ 资料归档批量下载集成用例。
 *
 * 覆盖：按文件名/关键词、多词 AND、大小写、`%`/`_` 字面、分页、目录名；
 * 可见性与跨项目/跨公司隔离；双向权限；zip 打包内容/同名后缀/危险字符替换/下载量；
 * 整批 404、数量与总大小上限、外部账号 public/internal 可见性。
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it, vi } from 'vitest';
import { fromBuffer } from 'yauzl';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import { findProjectById } from '../data/projects.ts';
import { searchArchiveFiles } from '../data/archive-search.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import { type DatabaseSuite, registerDatabaseSuite, runCli } from '../db/test-support.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
import * as storage from '../files/storage.ts';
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

const PDF_A = Buffer.from('%PDF-1.4\n演示-甲文件内容（测试）\n%%EOF\n', 'utf8');
const PDF_B = Buffer.from('%PDF-1.4\n演示-乙文件内容（测试）\n%%EOF\n', 'utf8');
const PDF_C = Buffer.from('%PDF-1.4\n演示-丙文件内容（测试）\n%%EOF\n', 'utf8');

interface Harness {
  readonly app: AppHandle['app'];
  readonly db: Db;
  readonly fixture: AccessFixture;
  readonly storageDir: string;
}

interface HarnessOptions {
  readonly fileMaxBytes?: number;
  readonly batchMaxBytes?: number;
  readonly openReadStream?: (absolutePath: string) => Readable;
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function json<T>(response: { json: () => unknown }): T {
  return response.json() as T;
}

function errorCodeOf(body: Buffer): string {
  const payload: unknown = JSON.parse(body.toString('utf8'));
  if (typeof payload !== 'object' || payload === null || !('code' in payload)) {
    throw new Error('错误响应缺少 code');
  }
  return String((payload as { code?: unknown }).code);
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
        actorPermissions: [...TENANT_PERMISSION_CODES],
        expectedFromStatus: step.from,
      });
    }
  }
  const final = await findProjectById(db, tScope(tenantId), projectId);
  if (final?.status !== target) {
    throw new Error(`无法推进到 ${target}，当前 ${final?.status ?? 'missing'}`);
  }
}

interface InsertFileInput {
  readonly tenantId: string;
  readonly projectId: string;
  readonly uploaderUserId: string;
  readonly folderCode: string;
  readonly fileName: string;
  readonly publication?: 'public' | 'internal';
  readonly keywords?: readonly string[];
  readonly createdAt?: string;
  readonly sizeBytes?: number;
}

async function insertFile(db: Db, input: InsertFileInput): Promise<string> {
  const id = randomUUID();
  await db.query(
    `INSERT INTO document_files
       (id, tenant_id, scope_kind, project_id, folder_code, file_name, original_name,
        extension, mime_type, size_bytes, sha256, storage_key, publication, keywords,
        uploaded_by_user_id, created_at)
     VALUES ($1, $2, 'project', $3, $4, $5, $6, 'pdf', 'application/pdf', $7, $8, $9, $10, $11, $12, $13)`,
    [
      id,
      input.tenantId,
      input.projectId,
      input.folderCode,
      input.fileName,
      `${input.fileName}.pdf`,
      input.sizeBytes ?? 12,
      'a'.repeat(64),
      `${input.tenantId}/${input.projectId}/${id}`,
      input.publication ?? 'public',
      input.keywords ?? [],
      input.uploaderUserId,
      input.createdAt ?? '2026-03-01T02:00:00Z',
    ],
  );
  return id;
}

interface UploadInput {
  readonly token: string;
  readonly pid: string;
  readonly fileName: string;
  readonly content: Buffer;
  readonly publication?: 'public' | 'internal';
}

function buildMultipart(
  fields: readonly (readonly [string, string])[],
  file: { readonly name: string; readonly content: Buffer },
): { readonly payload: Buffer; readonly headers: Record<string, string> } {
  const boundary = `----mengine-f46-${randomUUID()}`;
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

async function upload(
  app: AppHandle['app'],
  input: UploadInput,
): Promise<{ readonly statusCode: number; readonly body: Record<string, unknown> }> {
  const multipart = buildMultipart(
    [
      ['fileName', input.fileName],
      ['folderCode', 'project_info'],
      ['publication', input.publication ?? 'public'],
    ],
    { name: '演示-原文件（测试）.pdf', content: input.content },
  );
  const response = await app.inject({
    method: 'POST',
    url: `/projects/${input.pid}/archive/files`,
    headers: { ...auth(input.token), ...multipart.headers },
    payload: multipart.payload,
  });
  return { statusCode: response.statusCode, body: json<Record<string, unknown>>(response) };
}

async function batchDownload(
  app: AppHandle['app'],
  token: string | null,
  pid: string,
  fileIds: readonly string[],
): Promise<{ readonly statusCode: number; readonly headers: Record<string, unknown>; readonly body: Buffer }> {
  const response = await app.inject({
    method: 'POST',
    url: `/projects/${pid}/archive/files/batch-download`,
    headers: { ...(token === null ? {} : auth(token)), 'content-type': 'application/json' },
    payload: { fileIds },
  });
  return {
    statusCode: response.statusCode,
    headers: response.headers,
    body: response.rawPayload,
  };
}

interface ZipEntry {
  readonly name: string;
  readonly content: Buffer;
}

function readZipEntries(buffer: Buffer): Promise<ZipEntry[]> {
  return new Promise((resolve, reject) => {
    fromBuffer(buffer, { lazyEntries: true }, (error, zipfile) => {
      if (error !== null) {
        reject(error);
        return;
      }
      const entries: ZipEntry[] = [];
      zipfile.on('error', reject);
      zipfile.on('end', () => resolve(entries));
      zipfile.on('entry', (entry) => {
        if (entry.fileName.endsWith('/')) {
          zipfile.readEntry();
          return;
        }
        zipfile.openReadStream(entry, (streamError, stream) => {
          if (streamError !== null) {
            reject(streamError);
            return;
          }
          const chunks: Buffer[] = [];
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('error', reject);
          stream.on('end', () => {
            entries.push({ name: entry.fileName, content: Buffer.concat(chunks) });
            zipfile.readEntry();
          });
        });
      });
      zipfile.readEntry();
    });
  });
}

function searchUrl(pid: string, query: string, page = 1, pageSize = 10): string {
  return `/projects/${pid}/search/files?q=${encodeURIComponent(query)}&page=${page}&pageSize=${pageSize}`;
}

interface SearchBody {
  readonly items: {
    id: string;
    fileName: string;
    folderCode: string;
    folderName: string;
    uploadedByName: string;
    uploadedAt: string;
    downloadCount: number;
    publication: string;
  }[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

async function downloadCounts(db: Db, ids: readonly string[]): Promise<Map<string, number>> {
  const result = await db.query<{ id: string; download_count: number }>(
    `SELECT id, download_count FROM document_files WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  return new Map(result.rows.map((row) => [row.id, row.download_count]));
}

describe('F-46 全域搜索与批量下载', () => {
  registerDatabaseSuite('全域搜索与批量下载', (database: DatabaseSuite) => {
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
      const storageDir = path.join(await mkdtemp(path.join(tmpdir(), `mengine-f46-${tag}-`)), 'files');
      await mkdir(storageDir, { recursive: true });
      const handle = buildApp({
        env: {
          ...BASE_ENV,
          FILE_STORAGE_DIR: storageDir,
          FILE_MAX_BYTES: options.fileMaxBytes ?? 1_048_576,
          FILE_BATCH_MAX_BYTES: options.batchMaxBytes ?? 524_288_000,
        },
        db,
        sink: { write: () => undefined },
        ...(options.openReadStream === undefined
          ? {}
          : { archiveBatchOpenReadStream: options.openReadStream }),
      });
      await handle.app.ready();
      try {
        const fixture = await seedAccessFixture(db);
        const ownerMemberId = await findMemberId(
          db,
          fixture.tenantA.tenantId,
          fixture.tenantA.ownerUserId,
        );
        await advanceTo(db, fixture.tenantA.tenantId, fixture.tenantA.projectAId, ownerMemberId, 'in_progress');
        await advanceTo(db, fixture.tenantA.tenantId, fixture.tenantA.projectBId, ownerMemberId, 'in_progress');
        const tenantBMemberId = await findMemberId(
          db,
          fixture.tenantB.tenantId,
          fixture.tenantB.adminUserId,
        );
        await advanceTo(db, fixture.tenantB.tenantId, fixture.tenantB.projectId, tenantBMemberId, 'in_progress');
        await run({ app: handle.app, db, fixture, storageDir });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await rm(path.dirname(storageDir), { recursive: true, force: true });
        await dropSchema(config.migrationUrl, schema);
      }
    }

    it('验收 1：按文件名/关键词、多词 AND、大小写、% 与 _ 字面、分页、目录名', async () => {
      await withHarness('search_match', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const tenantId = fixture.tenantA.tenantId;
        const uploader = fixture.users.plainUser.id;
        const token = await loginToken(app, fixture.users.chief.phone);

        const byName = await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: uploader,
          folderCode: 'records',
          fileName: '演示-旁站记录（测试）',
          createdAt: '2026-03-01T02:00:00Z',
        });
        const byKeyword = await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: uploader,
          folderCode: 'ledger.check',
          fileName: '演示-安全通知（测试）',
          keywords: ['旁站', '巡检'],
          createdAt: '2026-03-02T02:00:00Z',
        });
        const percent = await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: uploader,
          folderCode: 'project_info',
          fileName: '演示-100%_完成（测试）',
          createdAt: '2026-03-03T02:00:00Z',
        });
        const internal = await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: uploader,
          folderCode: 'review',
          fileName: '演示-内部旁站（测试）',
          keywords: ['abc'],
          publication: 'internal',
          createdAt: '2026-03-04T02:00:00Z',
        });
        await insertFile(db, {
          tenantId,
          projectId: fixture.tenantA.projectBId,
          uploaderUserId: uploader,
          folderCode: 'records',
          fileName: '演示-旁站-他项目（测试）',
          createdAt: '2026-03-05T02:00:00Z',
        });
        const backslash = await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: uploader,
          folderCode: 'project_info',
          fileName: '反斜杠\\字符（测试）',
          createdAt: '2026-03-06T02:00:00Z',
        });

        const byNameResult = await app.inject({
          method: 'GET',
          url: searchUrl(pid, '旁站'),
          headers: auth(token),
        });
        expect(byNameResult.statusCode).toBe(200);
        const byNameBody = json<SearchBody>(byNameResult);
        expect(byNameBody.total).toBe(3);
        expect(byNameBody.items.map((item) => item.id)).toEqual([internal, byKeyword, byName]);
        expect(byNameBody.items[0]?.folderName).toBe('审验类');
        expect(byNameBody.items[1]?.folderName).toBe('周检、专项、外部检查台账');
        expect(byNameBody.items[1]?.uploadedByName).toBe('测试-普通专监（演示）');
        expect(byNameBody.items[1]?.downloadCount).toBe(0);
        expect(byNameBody.items[1]?.uploadedAt).toBe('2026-03-02T02:00:00.000Z');
        expect(byNameBody.items[1]?.publication).toBe('public');

        const byKeywordResult = await app.inject({
          method: 'GET',
          url: searchUrl(pid, '巡检'),
          headers: auth(token),
        });
        expect(json<SearchBody>(byKeywordResult).items.map((item) => item.id)).toEqual([byKeyword]);

        const andResult = await app.inject({
          method: 'GET',
          url: searchUrl(pid, '旁站 记录'),
          headers: auth(token),
        });
        expect(json<SearchBody>(andResult).total).toBe(1);
        expect(json<SearchBody>(andResult).items[0]?.id).toBe(byName);

        const caseInsensitive = await app.inject({
          method: 'GET',
          url: searchUrl(pid, 'ABC'),
          headers: auth(token),
        });
        expect(json<SearchBody>(caseInsensitive).items.map((item) => item.id)).toEqual([internal]);

        const literalPercent = await app.inject({
          method: 'GET',
          url: searchUrl(pid, '%'),
          headers: auth(token),
        });
        expect(json<SearchBody>(literalPercent).total).toBe(1);
        expect(json<SearchBody>(literalPercent).items[0]?.id).toBe(percent);

        const literalUnderscore = await app.inject({
          method: 'GET',
          url: searchUrl(pid, '_'),
          headers: auth(token),
        });
        expect(json<SearchBody>(literalUnderscore).total).toBe(1);
        expect(json<SearchBody>(literalUnderscore).items[0]?.id).toBe(percent);

        const literalBoth = await app.inject({
          method: 'GET',
          url: searchUrl(pid, '100%_'),
          headers: auth(token),
        });
        expect(json<SearchBody>(literalBoth).items.map((item) => item.id)).toEqual([percent]);

        const literalBackslash = await app.inject({
          method: 'GET',
          url: searchUrl(pid, '\\'),
          headers: auth(token),
        });
        expect(json<SearchBody>(literalBackslash).total).toBe(1);
        expect(json<SearchBody>(literalBackslash).items[0]?.id).toBe(backslash);

        const noMatch = await app.inject({
          method: 'GET',
          url: searchUrl(pid, '不存在的资料（测试）'),
          headers: auth(token),
        });
        expect(json<SearchBody>(noMatch).total).toBe(0);
        expect(json<SearchBody>(noMatch).items).toEqual([]);

        const page1 = await app.inject({
          method: 'GET',
          url: searchUrl(pid, '演示', 1, 2),
          headers: auth(token),
        });
        expect(json<SearchBody>(page1).total).toBe(4);
        expect(json<SearchBody>(page1).items).toHaveLength(2);
        expect(json<SearchBody>(page1).page).toBe(1);
        expect(json<SearchBody>(page1).pageSize).toBe(2);
        const page2 = await app.inject({
          method: 'GET',
          url: searchUrl(pid, '演示', 2, 2),
          headers: auth(token),
        });
        expect(json<SearchBody>(page2).items).toHaveLength(2);
        const seen = new Set([
          ...json<SearchBody>(page1).items.map((item) => item.id),
          ...json<SearchBody>(page2).items.map((item) => item.id),
        ]);
        expect(seen.size).toBe(4);
      });
    });

    it('验收 1：q 为空/全空白/超长、词数超 5、pageSize 超 50 都 400', async () => {
      await withHarness('search_reject', async ({ app, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const token = await loginToken(app, fixture.users.chief.phone);
        const cases: readonly { readonly url: string }[] = [
          { url: `/projects/${pid}/search/files?q=&page=1&pageSize=10` },
          { url: `/projects/${pid}/search/files?q=%20%20&page=1&pageSize=10` },
          { url: searchUrl(pid, '测'.repeat(51)) },
          { url: searchUrl(pid, '甲 乙 丙 丁 戊 己') },
          { url: searchUrl(pid, '演示', 1, 51) },
          { url: searchUrl(pid, '演示', 0, 10) },
        ];
        for (const item of cases) {
          const response = await app.inject({ method: 'GET', url: item.url, headers: auth(token) });
          expect(response.statusCode).toBe(400);
          expect(json<{ code: string }>(response).code).toBe('INVALID_REQUEST');
        }
      });
    });

    it('验收 2：可见性用同一个判断，canSeeInternal=false 搜不到 internal；跨项目/跨公司不返回', async () => {
      await withHarness('search_visibility', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const tenantId = fixture.tenantA.tenantId;
        const uploader = fixture.users.plainUser.id;
        const publicId = await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: uploader,
          folderCode: 'project_info',
          fileName: '演示-公开旁站（测试）',
        });
        const internalId = await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: uploader,
          folderCode: 'project_info',
          fileName: '演示-内部旁站（测试）',
          publication: 'internal',
          createdAt: '2026-03-02T02:00:00Z',
        });
        const tenantBFile = await insertFile(db, {
          tenantId: fixture.tenantB.tenantId,
          projectId: fixture.tenantB.projectId,
          uploaderUserId: fixture.tenantB.adminUserId,
          folderCode: 'project_info',
          fileName: '演示-乙公司旁站（测试）',
        });

        const publicOnly = await searchArchiveFiles(
          db,
          pScope(tenantId, pid),
          { terms: ['旁站'], page: 1, pageSize: 10 },
          false,
        );
        expect(publicOnly.items.map((item) => item.id)).toEqual([publicId]);

        const withInternal = await searchArchiveFiles(
          db,
          pScope(tenantId, pid),
          { terms: ['旁站'], page: 1, pageSize: 10 },
          true,
        );
        expect(withInternal.items.map((item) => item.id)).toEqual([internalId, publicId]);

        const mismatchedTenant = await searchArchiveFiles(
          db,
          pScope(fixture.tenantB.tenantId, pid),
          { terms: ['旁站'], page: 1, pageSize: 10 },
          false,
        );
        expect(mismatchedTenant.total).toBe(0);

        const chiefToken = await loginToken(app, fixture.users.chief.phone);
        const chiefResult = await app.inject({
          method: 'GET',
          url: searchUrl(pid, '旁站'),
          headers: auth(chiefToken),
        });
        expect(json<SearchBody>(chiefResult).total).toBe(2);

        const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
        expect(
          json<SearchBody>(
            await app.inject({
              method: 'GET',
              url: searchUrl(pid, '旁站'),
              headers: auth(ownerToken),
            }),
          ).total,
        ).toBe(2);

        const tenantBToken = await loginToken(app, fixture.users.otherTenantAdmin.phone);
        const tenantBResult = await app.inject({
          method: 'GET',
          url: searchUrl(fixture.tenantB.projectId, '旁站'),
          headers: auth(tenantBToken),
        });
        expect(tenantBResult.statusCode).toBe(200);
        expect(json<SearchBody>(tenantBResult).items.map((item) => item.id)).toEqual([tenantBFile]);

        const tenantANotB = await app.inject({
          method: 'GET',
          url: searchUrl(pid, '旁站'),
          headers: auth(chiefToken),
        });
        expect(json<SearchBody>(tenantANotB).items.map((item) => item.id)).not.toContain(tenantBFile);

        const nonMemberProject = await app.inject({
          method: 'GET',
          url: searchUrl(fixture.tenantA.projectBId, '旁站'),
          headers: auth(chiefToken),
        });
        expect(nonMemberProject.statusCode).toBe(403);
      });
    });

    it('验收 3：搜索双向权限（有 search.use 的角色 200，外部与施工单位 403，未登录 401）', async () => {
      await withHarness('search_permissions', async ({ app, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const allowed = [
          fixture.users.chief,
          fixture.users.plainUser,
          fixture.users.safetySupervisor,
          fixture.users.inspectorStaff,
          fixture.users.readonlyInspector,
        ];
        for (const user of allowed) {
          const token = await loginToken(app, user.phone);
          const response = await app.inject({
            method: 'GET',
            url: searchUrl(pid, '演示'),
            headers: auth(token),
          });
          expect(response.statusCode).toBe(200);
        }

        const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
        expect(
          (
            await app.inject({
              method: 'GET',
              url: searchUrl(pid, '演示'),
              headers: auth(ownerToken),
            })
          ).statusCode,
        ).toBe(200);

        for (const user of [
          fixture.users.extAuthority,
          fixture.users.extOwner,
          fixture.users.extContractor,
        ]) {
          const token = await loginToken(app, user.phone);
          const response = await app.inject({
            method: 'GET',
            url: searchUrl(pid, '演示'),
            headers: auth(token),
          });
          expect(response.statusCode).toBe(403);
          expect(json<{ code: string }>(response).code).toBe('FORBIDDEN');
        }

        const plainToken = await loginToken(app, fixture.users.plainUser.phone);
        const nonMember = await app.inject({
          method: 'GET',
          url: searchUrl(fixture.tenantA.projectBId, '演示'),
          headers: auth(plainToken),
        });
        expect(nonMember.statusCode).toBe(403);

        const anonymous = await app.inject({ method: 'GET', url: searchUrl(pid, '演示') });
        expect(anonymous.statusCode).toBe(401);
        expect(json<{ code: string }>(anonymous).code).toBe('UNAUTHENTICATED');
      });
    });

    it('验收 4：两个文件打包，内容/同名后缀/危险字符正确，下载量各 +1', async () => {
      await withHarness('batch_zip', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const token = await loginToken(app, fixture.users.plainUser.phone);

        const first = await upload(app, {
          token,
          pid,
          fileName: '演示-通知（测试）',
          content: PDF_A,
        });
        const second = await upload(app, {
          token,
          pid,
          fileName: '演示-通知（测试）',
          content: PDF_B,
        });
        const dangerous = await upload(app, {
          token,
          pid,
          fileName: '..\\/演示 危险（测试）',
          content: PDF_C,
        });
        expect(first.statusCode).toBe(201);
        expect(second.statusCode).toBe(201);
        expect(dangerous.statusCode).toBe(201);

        const ids = [String(first.body.id), String(second.body.id), String(dangerous.body.id)];
        const response = await batchDownload(app, token, pid, ids);
        expect(response.statusCode).toBe(200);
        expect(response.headers['content-type']).toContain('application/zip');
        expect(response.headers['content-disposition']).toContain('attachment');
        expect(response.headers['content-disposition']).toContain("filename*=UTF-8''");
        expect(response.headers['content-disposition']).toContain(
          encodeURIComponent('资料归档-'),
        );
        expect(response.headers['content-disposition']).toContain('.zip');
        expect(response.headers['x-content-type-options']).toBe('nosniff');
        // F-47：批量 zip 流不让代理缓冲，否则大包会写代理临时文件。
        expect(response.headers['x-accel-buffering']).toBe('no');

        const entries = await readZipEntries(response.body);
        expect(entries).toHaveLength(3);
        const names = entries.map((entry) => entry.name);
        expect(names).toEqual(
          expect.arrayContaining(['演示-通知（测试）.pdf', '演示-通知（测试）（2）.pdf']),
        );
        for (const name of names) {
          expect(name).not.toContain('/');
          expect(name).not.toContain('\\');
          expect(name).not.toContain('..');
          expect(name).not.toContain('\n');
        }
        const dangerousEntry = names.find((name) => name.includes('演示 危险（测试）'));
        expect(dangerousEntry).toBeDefined();
        const byName = new Map(entries.map((entry) => [entry.name, entry.content]));
        const sameNameContents = [
          byName.get('演示-通知（测试）.pdf'),
          byName.get('演示-通知（测试）（2）.pdf'),
        ];
        // 两份同名文件的入库先后不固定，只校验两个条目内容分别与两次上传一致。
        expect(sameNameContents.some((content) => content?.equals(PDF_A))).toBe(true);
        expect(sameNameContents.some((content) => content?.equals(PDF_B))).toBe(true);
        const dangerousName = dangerousEntry ?? '';
        expect(byName.get(dangerousName)?.equals(PDF_C)).toBe(true);

        const counts = await downloadCounts(db, ids);
        expect(counts.get(ids[0] ?? '')).toBe(1);
        expect(counts.get(ids[1] ?? '')).toBe(1);
        expect(counts.get(ids[2] ?? '')).toBe(1);

        const deduped = await batchDownload(app, token, pid, [ids[0] ?? '', ids[0] ?? '']);
        expect(deduped.statusCode).toBe(200);
        expect(await readZipEntries(deduped.body)).toHaveLength(1);
        expect((await downloadCounts(db, ids)).get(ids[0] ?? '')).toBe(2);
      });
    });

    it('验收补充：批量下载调用注入的流式打开函数，不整读文件（readStoredFile 不被调用）', async () => {
      const opens: string[] = [];
      await withHarness(
        'batch_stream',
        async ({ app, db, fixture }) => {
          const pid = fixture.tenantA.projectAId;
          const token = await loginToken(app, fixture.users.plainUser.phone);
          const first = await upload(app, { token, pid, fileName: '演示-流式甲（测试）', content: PDF_A });
          const second = await upload(app, { token, pid, fileName: '演示-流式乙（测试）', content: PDF_B });
          const ids = [String(first.body.id), String(second.body.id)];

          const readStoredFile = vi.spyOn(storage, 'readStoredFile');
          try {
            const response = await batchDownload(app, token, pid, ids);
            expect(response.statusCode).toBe(200);
            const entries = await readZipEntries(response.body);
            expect(entries).toHaveLength(2);
            const byName = new Map(entries.map((entry) => [entry.name, entry.content]));
            expect(byName.get('演示-流式甲（测试）.pdf')?.equals(PDF_A)).toBe(true);
            expect(byName.get('演示-流式乙（测试）.pdf')?.equals(PDF_B)).toBe(true);

            // 文件内容只从注入的流式打开函数进入 zip，没有走整读内存的存储函数。
            expect(opens).toHaveLength(2);
            expect(new Set(opens).size).toBe(2);
            expect(readStoredFile).not.toHaveBeenCalled();

            const counts = await downloadCounts(db, ids);
            expect(counts.get(ids[0] ?? '')).toBe(1);
            expect(counts.get(ids[1] ?? '')).toBe(1);
          } finally {
            readStoredFile.mockRestore();
          }
        },
        {
          openReadStream: (absolutePath) => {
            opens.push(absolutePath);
            return createReadStream(absolutePath);
          },
        },
      );
    });

    it('验收补充：客户端中途断开时销毁已打开的读取流，未轮到的条目不再打开', async () => {
      const opened: Readable[] = [];
      await withHarness(
        'batch_abort',
        async ({ app, fixture }) => {
          const pid = fixture.tenantA.projectAId;
          const token = await loginToken(app, fixture.users.plainUser.phone);
          const ids: string[] = [];
          for (const marker of ['甲', '乙', '丙']) {
            // 4 MiB 随机内容让第 1 个条目在客户端收到首块数据时仍在读取；
            // 首尾保留 PDF 头尾以通过上传文件头校验。
            const largeContent = Buffer.concat([
              Buffer.from('%PDF-1.4\n', 'utf8'),
              randomBytes(4 * 1024 * 1024),
              Buffer.from('\n%%EOF\n', 'utf8'),
            ]);
            const uploaded = await upload(app, {
              token,
              pid,
              fileName: `演示-断开${marker}（测试）`,
              content: largeContent,
            });
            expect(uploaded.statusCode).toBe(201);
            ids.push(String(uploaded.body.id));
          }

          // 用真实 HTTP 触发 `reply.raw` 的 close；app.close() 在 withHarness 里统一关闭。
          const address = await app.listen({ host: '127.0.0.1', port: 0 });
          const port = Number(new URL(address).port);
          const payload = JSON.stringify({ fileIds: ids });

          await new Promise<void>((resolve, reject) => {
            let settled = false;
            const req = http.request(
              {
                host: '127.0.0.1',
                port,
                path: `/projects/${pid}/archive/files/batch-download`,
                method: 'POST',
                headers: {
                  ...auth(token),
                  'content-type': 'application/json',
                  'content-length': Buffer.byteLength(payload),
                },
              },
              (res) => {
                res.once('data', () => {
                  settled = true;
                  resolve();
                  // 收到第一块数据后立即断开，模拟浏览器取消下载。
                  req.destroy();
                });
                res.once('error', () => undefined);
              },
            );
            req.once('error', (error) => {
              if (!settled) reject(error);
            });
            req.end(payload);
          });

          await vi.waitFor(() => {
            // 第 2、3 个条目还没轮到就被断开，不能被打开。
            expect(opened).toHaveLength(1);
            for (const stream of opened) {
              expect(stream.destroyed).toBe(true);
            }
          });
        },
        {
          fileMaxBytes: 8 * 1024 * 1024,
          openReadStream: (absolutePath) => {
            const stream = createReadStream(absolutePath);
            opened.push(stream);
            return stream;
          },
        },
      );
    });

    it('验收 4：不可见/不存在/他项目任一命中整批 404，下载量都不变；数量与请求体非法 400', async () => {
      await withHarness('batch_reject', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const plainToken = await loginToken(app, fixture.users.plainUser.phone);
        const authorityToken = await loginToken(app, fixture.users.extAuthority.phone);

        const publicFile = await upload(app, {
          token: plainToken,
          pid,
          fileName: '演示-公开（测试）',
          content: PDF_A,
          publication: 'public',
        });
        const internalFile = await upload(app, {
          token: plainToken,
          pid,
          fileName: '演示-内部（测试）',
          content: PDF_B,
          publication: 'internal',
        });
        const publicId = String(publicFile.body.id);
        const internalId = String(internalFile.body.id);

        const projectBFile = await insertFile(db, {
          tenantId: fixture.tenantA.tenantId,
          projectId: fixture.tenantA.projectBId,
          uploaderUserId: fixture.users.plainUser.id,
          folderCode: 'project_info',
          fileName: '演示-他项目（测试）',
        });
        const tenantBFile = await insertFile(db, {
          tenantId: fixture.tenantB.tenantId,
          projectId: fixture.tenantB.projectId,
          uploaderUserId: fixture.tenantB.adminUserId,
          folderCode: 'project_info',
          fileName: '演示-乙公司（测试）',
        });

        const before = await downloadCounts(db, [publicId, internalId]);

        const invisible = await batchDownload(app, authorityToken, pid, [publicId, internalId]);
        expect(invisible.statusCode).toBe(404);
        expect(errorCodeOf(invisible.body)).toBe('FILE_NOT_FOUND');

        const missing = await batchDownload(app, plainToken, pid, [publicId, randomUUID()]);
        expect(missing.statusCode).toBe(404);

        const crossProject = await batchDownload(app, plainToken, pid, [publicId, projectBFile]);
        expect(crossProject.statusCode).toBe(404);

        const crossCompany = await batchDownload(app, plainToken, pid, [publicId, tenantBFile]);
        expect(crossCompany.statusCode).toBe(404);

        const after = await downloadCounts(db, [publicId, internalId]);
        expect(after.get(publicId)).toBe(before.get(publicId));
        expect(after.get(internalId)).toBe(before.get(internalId));

        const tooMany = await batchDownload(
          app,
          plainToken,
          pid,
          Array.from({ length: 51 }, () => randomUUID()),
        );
        expect(tooMany.statusCode).toBe(400);
        expect(errorCodeOf(tooMany.body)).toBe('INVALID_REQUEST');

        for (const body of [{ fileIds: [] }, { fileIds: ['not-a-uuid'] }, {}]) {
          const response = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/archive/files/batch-download`,
            headers: { ...auth(plainToken), 'content-type': 'application/json' },
            payload: body,
          });
          expect(response.statusCode).toBe(400);
          expect(json<{ code: string }>(response).code).toBe('INVALID_REQUEST');
        }

        const tenantBToken = await loginToken(app, fixture.users.otherTenantAdmin.phone);
        const crossTenantBatch = await batchDownload(
          app,
          tenantBToken,
          fixture.tenantB.projectId,
          [publicId],
        );
        expect(crossTenantBatch.statusCode).toBe(404);

        const tenantAAccessTenantB = await batchDownload(app, plainToken, fixture.tenantB.projectId, [
          tenantBFile,
        ]);
        expect(tenantAAccessTenantB.statusCode).toBe(403);

        const nonMember = await batchDownload(app, plainToken, fixture.tenantA.projectBId, [
          projectBFile,
        ]);
        expect(nonMember.statusCode).toBe(403);
      });
    });

    it('验收 4：批量下载总大小超过上限返回 413 BATCH_TOO_LARGE（测试里调小上限）', async () => {
      await withHarness(
        'batch_size',
        async ({ app, db, fixture }) => {
          const pid = fixture.tenantA.projectAId;
          const token = await loginToken(app, fixture.users.plainUser.phone);
          const first = await upload(app, { token, pid, fileName: '演示-甲（测试）', content: PDF_A });
          const second = await upload(app, { token, pid, fileName: '演示-乙（测试）', content: PDF_B });
          const ids = [String(first.body.id), String(second.body.id)];
          const response = await batchDownload(app, token, pid, ids);
          expect(response.statusCode).toBe(413);
          expect(errorCodeOf(response.body)).toBe('BATCH_TOO_LARGE');
          const counts = await downloadCounts(db, ids);
          expect(counts.get(ids[0] ?? '')).toBe(0);
          expect(counts.get(ids[1] ?? '')).toBe(0);
        },
        { batchMaxBytes: 60 },
      );
    });

    it('验收 5：批量下载双向权限（外部主管部门可下 public，internal 整批 404；施工单位 403；未登录 401）', async () => {
      await withHarness('batch_permissions', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const plainToken = await loginToken(app, fixture.users.plainUser.phone);
        const publicFile = await upload(app, {
          token: plainToken,
          pid,
          fileName: '演示-公开资料（测试）',
          content: PDF_A,
          publication: 'public',
        });
        const internalFile = await upload(app, {
          token: plainToken,
          pid,
          fileName: '演示-内部资料（测试）',
          content: PDF_B,
          publication: 'internal',
        });
        const publicId = String(publicFile.body.id);
        const internalId = String(internalFile.body.id);

        for (const user of [fixture.users.extAuthority, fixture.users.extOwner]) {
          const token = await loginToken(app, user.phone);
          const publicResult = await batchDownload(app, token, pid, [publicId]);
          expect(publicResult.statusCode).toBe(200);
          const entries = await readZipEntries(publicResult.body);
          expect(entries.map((entry) => entry.name)).toEqual(['演示-公开资料（测试）.pdf']);

          const mixed = await batchDownload(app, token, pid, [publicId, internalId]);
          expect(mixed.statusCode).toBe(404);
        }

        // 两次 public 下载各 +1；两次含 internal 的整批 404 都不加。
        const externalCounts = await downloadCounts(db, [publicId, internalId]);
        expect(externalCounts.get(publicId)).toBe(2);
        expect(externalCounts.get(internalId)).toBe(0);

        const contractorToken = await loginToken(app, fixture.users.extContractor.phone);
        const contractor = await batchDownload(app, contractorToken, pid, [publicId]);
        expect(contractor.statusCode).toBe(403);
        expect(errorCodeOf(contractor.body)).toBe('FORBIDDEN');

        const anonymous = await batchDownload(app, null, pid, [publicId]);
        expect(anonymous.statusCode).toBe(401);
        expect(errorCodeOf(anonymous.body)).toBe('UNAUTHENTICATED');

        const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
        expect((await batchDownload(app, ownerToken, pid, [publicId, internalId])).statusCode).toBe(200);

        const inspectorToken = await loginToken(app, fixture.users.inspectorStaff.phone);
        expect((await batchDownload(app, inspectorToken, pid, [internalId])).statusCode).toBe(200);
      });
    });
  });
});