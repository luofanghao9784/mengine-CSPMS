/**
 * F-96e 项目电子章接口集成用例。
 *
 * 覆盖：任意扩展名/非图片内容可保存（无类型限制）、替换、删除、读取安全头、
 * 列表/详情 hasSeal、仅受 FILE_MAX_BYTES 限制、并发替换、落库失败清理、
 * 孤儿清理保护、已结束项目沿用编辑规则、租户隔离与双向权限。
 * 测试数据一律带「（测试）」前缀，只写入假库与本机临时目录。
 */

import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { TENANT_ROLE_PERMISSIONS } from '@mengine/shared';
import type { QueryResultRow } from 'pg';
import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { listKnownStorageKeys, STORAGE_CLEANUP_SCOPE } from '../data/event-attachments.ts';
import { createDb, type Db } from '../data/db.ts';
import { cleanupOrphanAttachments } from '../db/event-attachment-cleanup.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  DATABASE_INTEGRATION_TIMEOUT_MS,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import {
  DEFAULT_FILE_BATCH_MAX_BYTES,
  DEFAULT_FILE_MAX_BYTES,
  type ApiEnv,
} from '../env.ts';
import { isProjectVisible } from '../data/projects.ts';
import { tScope } from '../data/test-scope.ts';
import { setUserActive } from '../data/users.ts';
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
  FILE_STORAGE_DIR: '/tmp/opencode/f96e-未设置',
  FILE_MAX_BYTES: DEFAULT_FILE_MAX_BYTES,
  FILE_BATCH_MAX_BYTES: DEFAULT_FILE_BATCH_MAX_BYTES,
};

interface Harness {
  readonly app: AppHandle['app'];
  readonly database: AppHandle['database'];
  readonly appDb: Db;
  readonly fixture: AccessFixture;
  readonly storageDir: string;
  readonly url: string;
  readonly logs: readonly string[];
}

function headersFor(tenantId: string, token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId };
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
  const boundary = `----mengine-f96e-${randomUUID()}`;
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.fileName}"\r\n` +
        `Content-Type: ${file.contentType ?? 'application/octet-stream'}\r\n\r\n`,
      'utf8',
    ),
    file.content,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ]);
  return {
    payload,
    headers: {
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'content-length': String(payload.length),
    },
  };
}

function uploadSeal(
  app: AppHandle['app'],
  tenantId: string,
  token: string,
  projectId: string,
  file: MultipartFile,
) {
  const multipartFile = buildMultipart(file);
  return app.inject({
    method: 'PUT',
    url: `/company/projects/${projectId}/seal`,
    headers: { ...headersFor(tenantId, token), ...multipartFile.headers },
    payload: multipartFile.payload,
  });
}

interface SealMetaRow {
  readonly seal_storage_key: string | null;
  readonly seal_size_bytes: string | null;
  readonly seal_content_type: string | null;
}

async function readSealMeta(db: Db, projectId: string): Promise<SealMetaRow> {
  const result = await db.query<SealMetaRow>(
    `SELECT seal_storage_key, seal_size_bytes, seal_content_type
     FROM projects WHERE id = $1`,
    [projectId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('测试项目不存在');
  }
  return row;
}

async function listSealFiles(storageDir: string, tenantId: string): Promise<string[]> {
  try {
    return await readdir(path.join(storageDir, tenantId, 'seal'));
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'ENOENT'
    ) {
      return [];
    }
    throw error;
  }
}

async function listTempFiles(storageDir: string): Promise<string[]> {
  try {
    return await readdir(path.join(storageDir, 'tmp'));
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'ENOENT'
    ) {
      return [];
    }
    throw error;
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'ENOENT'
    ) {
      return false;
    }
    throw error;
  }
}

/** 注入「电子章落库失败」：只拦截 UPDATE projects 写 seal_storage_key，其余查询照常。 */
function wrapDbWithFailingSealWrite(real: Db): Db {
  const shouldFail = (sql: string): boolean =>
    /UPDATE\s+projects\b/iu.test(sql) && /seal_storage_key/iu.test(sql);

  const wrap = (base: Db): Db => ({
    query: async <Row extends QueryResultRow = QueryResultRow>(
      sql: string,
      params?: readonly unknown[],
    ) => {
      if (shouldFail(sql)) {
        throw new Error('注入-项目电子章落库失败（测试）');
      }
      return base.query<Row>(sql, params);
    },
    transaction: <T>(fn: (tx: Db) => Promise<T>) =>
      base.transaction(async (tx) => fn(wrap(tx))),
    close: () => base.close(),
  });

  return wrap(real);
}

describe('F-96e 项目电子章接口', () => {
  registerDatabaseSuite('项目电子章', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(
      tag: string,
      run: (harness: Harness) => Promise<void>,
      options: {
        readonly fileMaxBytes?: number;
        readonly wrapDb?: (db: Db) => Db;
      } = {},
    ): Promise<void> {
      const schema = `${config.schema}_${tag}`;
      const url = withSchema(config.migrationUrl, schema);
      expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
      await mkdir('/tmp/opencode', { recursive: true });
      const storageDir = await mkdtemp(path.join('/tmp/opencode', 'f96e-project-seal-'));
      const realDb = createDb(url);
      const appDb = options.wrapDb?.(realDb) ?? realDb;
      const logs: string[] = [];
      const handle = buildApp({
        env: {
          ...BASE_ENV,
          FILE_STORAGE_DIR: storageDir,
          ...(options.fileMaxBytes === undefined ? {} : { FILE_MAX_BYTES: options.fileMaxBytes }),
        },
        db: appDb,
        sink: {
          write: (chunk) => {
            logs.push(chunk);
          },
        },
      });
      await handle.app.ready();
      try {
        const fixture = await seedAccessFixture(realDb);
        await run({
          app: handle.app,
          database: handle.database,
          appDb: realDb,
          fixture,
          storageDir,
          url,
          logs,
        });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await realDb.close();
        await dropSchema(config.migrationUrl, schema);
        await rm(storageDir, { recursive: true, force: true });
      }
    }

    it(
      '验收 F-96e 上传：任意扩展名与非图片内容可保存；列表/详情 hasSeal 且不泄存储键；读取安全头',
      async () => {
        await withHarness('seal_upload', async ({ app, appDb, fixture, storageDir }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const projectId = fixture.tenantA.projectAId;
          const content = Buffer.from('测试-这不是图片，而是任意字节（测试）', 'utf8');

          const uploaded = await uploadSeal(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            projectId,
            {
              fileName: '任意扩展名-非图片（测试）.txt',
              content,
              contentType: 'text/plain',
            },
          );
          expect(uploaded.statusCode).toBe(200);
          expect(uploaded.json<{ id: string; hasSeal: boolean }>()).toEqual({
            id: projectId,
            hasSeal: true,
          });

          const meta = await readSealMeta(appDb, projectId);
          expect(meta.seal_storage_key).toMatch(
            new RegExp(`^${fixture.tenantA.tenantId}/seal/[0-9a-f-]{36}$`, 'u'),
          );
          expect(meta.seal_storage_key).not.toContain('（测试）');
          expect(Number(meta.seal_size_bytes)).toBe(content.length);
          expect(meta.seal_content_type).toBe('text/plain');
          expect(await listSealFiles(storageDir, fixture.tenantA.tenantId)).toHaveLength(1);

          const detail = await app.inject({
            method: 'GET',
            url: `/company/projects/${projectId}`,
            headers,
          });
          expect(detail.statusCode).toBe(200);
          const detailBody = detail.json<Record<string, unknown>>();
          expect(detailBody.hasSeal).toBe(true);
          expect(JSON.stringify(detailBody)).not.toContain(meta.seal_storage_key ?? '不应出现');
          expect(JSON.stringify(detailBody)).not.toMatch(
            /seal_storage_key|sealStorageKey|seal_size_bytes|sealSizeBytes|seal_content_type|sealContentType|storageKey/iu,
          );

          const list = await app.inject({
            method: 'GET',
            url: '/company/projects?page=1&pageSize=50',
            headers,
          });
          expect(list.statusCode).toBe(200);
          const listBody = list.json<{ items: Record<string, unknown>[] }>();
          const listItem = listBody.items.find((item) => item.id === projectId);
          expect(listItem).toBeDefined();
          expect(listItem?.hasSeal).toBe(true);
          expect(JSON.stringify(listBody)).not.toContain(meta.seal_storage_key ?? '不应出现');
          expect(JSON.stringify(listBody)).not.toMatch(/seal_storage_key|sealStorageKey|storageKey/iu);

          const read = await app.inject({
            method: 'GET',
            url: `/company/projects/${projectId}/seal`,
            headers,
          });
          expect(read.statusCode).toBe(200);
          expect(read.rawPayload.equals(content)).toBe(true);
          expect(read.headers['x-content-type-options']).toBe('nosniff');
          expect(read.headers['content-type']).toBe('application/octet-stream');
          expect(read.headers['content-disposition']).toBe('attachment; filename="seal"');
          expect(read.headers['content-security-policy']).toBe('sandbox');
          expect(read.headers['cache-control']).toBe('private, no-store');
          expect(read.headers['content-length']).toBe(String(content.length));
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-96e 跨清理周期：超过宽限期的有效电子章不被当孤儿删除，无引用文件照常清除',
      async () => {
        await withHarness('seal_cleanup', async ({ app, appDb, fixture, storageDir, url }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const projectId = fixture.tenantA.projectAId;
          const content = Buffer.from('测试-清理后仍应可读的电子章（测试）', 'utf8');
          const uploaded = await uploadSeal(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            projectId,
            { fileName: '待清理电子章（测试）.txt', content, contentType: 'text/plain' },
          );
          expect(uploaded.statusCode).toBe(200);

          const meta = await readSealMeta(appDb, projectId);
          const sealKey = meta.seal_storage_key;
          expect(sealKey).not.toBeNull();
          const sealPath = path.join(storageDir, sealKey as string);
          const orphanKey = `${fixture.tenantA.tenantId}/seal/${randomUUID()}`;
          const orphanPath = path.join(storageDir, orphanKey);
          await mkdir(path.dirname(orphanPath), { recursive: true });
          await writeFile(orphanPath, Buffer.from('测试-无引用孤儿（测试）', 'utf8'));

          const oldSeconds = (Date.now() - 2 * 60 * 60 * 1000) / 1000;
          await utimes(sealPath, oldSeconds, oldSeconds);
          await utimes(orphanPath, oldSeconds, oldSeconds);

          const known = await listKnownStorageKeys(appDb, STORAGE_CLEANUP_SCOPE);
          expect(known).toContain(sealKey as string);

          const outcome = await cleanupOrphanAttachments(appDb, {
            APP_ENV: 'test',
            DATABASE_URL: url,
            FILE_STORAGE_DIR: storageDir,
            FILE_ORPHAN_GRACE_MINUTES: '60',
          });
          expect(outcome.deletedCount).toBe(1);
          expect(outcome.failureCount).toBe(0);
          expect(await fileExists(orphanPath)).toBe(false);
          expect(await fileExists(sealPath)).toBe(true);

          const read = await app.inject({
            method: 'GET',
            url: `/company/projects/${projectId}/seal`,
            headers,
          });
          expect(read.statusCode).toBe(200);
          expect(read.rawPayload.equals(content)).toBe(true);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-96e 替换与安全头：再传一张即替换，旧文件删除；png/jpeg/gif/webp inline，其余 attachment',
      async () => {
        await withHarness('seal_replace', async ({ app, appDb, fixture, storageDir }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const projectId = fixture.tenantA.projectAId;
          const firstContent = Buffer.from('测试-第一张电子章（测试）', 'utf8');
          const first = await uploadSeal(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            projectId,
            { fileName: '电子章一（测试）.txt', content: firstContent, contentType: 'text/plain' },
          );
          expect(first.statusCode).toBe(200);
          const firstMeta = await readSealMeta(appDb, projectId);
          const firstKey = firstMeta.seal_storage_key;
          expect(firstKey).not.toBeNull();
          const firstPath = path.join(storageDir, firstKey as string);
          expect(await fileExists(firstPath)).toBe(true);

          // 扩展名 .jpg、内容仍是文本、声明 image/png：不校验类型/文件头，照样保存。
          const secondContent = Buffer.from('测试-伪装图片的文本字节（测试）', 'utf8');
          const second = await uploadSeal(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            projectId,
            {
              fileName: '电子章二-伪装图片（测试）.jpg',
              content: secondContent,
              contentType: 'image/png',
            },
          );
          expect(second.statusCode).toBe(200);
          expect(second.json<{ hasSeal: boolean }>().hasSeal).toBe(true);

          const secondMeta = await readSealMeta(appDb, projectId);
          expect(secondMeta.seal_storage_key).not.toBe(firstKey);
          expect(secondMeta.seal_storage_key).toMatch(
            new RegExp(`^${fixture.tenantA.tenantId}/seal/[0-9a-f-]{36}$`, 'u'),
          );
          expect(await fileExists(firstPath)).toBe(false);
          const files = await listSealFiles(storageDir, fixture.tenantA.tenantId);
          expect(files).toHaveLength(1);
          expect(files[0]).toBe(path.basename(secondMeta.seal_storage_key as string));

          for (const contentType of ['image/png', 'image/jpeg', 'image/gif', 'image/webp']) {
            const replaced = await uploadSeal(
              app,
              fixture.tenantA.tenantId,
              ownerToken,
              projectId,
              {
                fileName: `安全位图-${contentType}（测试）.bin`,
                content: Buffer.from(`测试-声明 ${contentType}（测试）`, 'utf8'),
                contentType,
              },
            );
            expect(replaced.statusCode).toBe(200);
            const read = await app.inject({
              method: 'GET',
              url: `/company/projects/${projectId}/seal`,
              headers,
            });
            expect(read.statusCode).toBe(200);
            expect(read.headers['content-type']).toBe(contentType);
            expect(read.headers['content-disposition']).toBe('inline; filename="seal"');
            expect(read.headers['x-content-type-options']).toBe('nosniff');
            expect(read.headers['content-security-policy']).toBe('sandbox');
            expect(read.headers['cache-control']).toBe('private, no-store');
          }

          const textUpload = await uploadSeal(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            projectId,
            { fileName: '普通文本（测试）.txt', content: Buffer.from('测试-文本（测试）'), contentType: 'text/plain' },
          );
          expect(textUpload.statusCode).toBe(200);
          const textRead = await app.inject({
            method: 'GET',
            url: `/company/projects/${projectId}/seal`,
            headers,
          });
          expect(textRead.headers['content-type']).toBe('application/octet-stream');
          expect(textRead.headers['content-disposition']).toBe('attachment; filename="seal"');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-96e 删除：清空电子章并清理文件；列表/详情 hasSeal 随上传/删除变化；无章读取 404',
      async () => {
        await withHarness('seal_delete', async ({ app, appDb, fixture, storageDir }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const projectId = fixture.tenantA.projectAId;
          const content = Buffer.from('测试-待删除电子章（测试）', 'utf8');
          const uploaded = await uploadSeal(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            projectId,
            { fileName: '待删除（测试）.txt', content, contentType: 'text/plain' },
          );
          expect(uploaded.statusCode).toBe(200);
          const meta = await readSealMeta(appDb, projectId);
          const key = meta.seal_storage_key;
          expect(key).not.toBeNull();

          const deleted = await app.inject({
            method: 'DELETE',
            url: `/company/projects/${projectId}/seal`,
            headers,
          });
          expect(deleted.statusCode).toBe(200);
          expect(deleted.json<{ id: string; hasSeal: boolean }>()).toEqual({
            id: projectId,
            hasSeal: false,
          });
          const cleared = await readSealMeta(appDb, projectId);
          expect(cleared).toEqual({
            seal_storage_key: null,
            seal_size_bytes: null,
            seal_content_type: null,
          });
          expect(await fileExists(path.join(storageDir, key as string))).toBe(false);
          expect(await listSealFiles(storageDir, fixture.tenantA.tenantId)).toHaveLength(0);

          const read = await app.inject({
            method: 'GET',
            url: `/company/projects/${projectId}/seal`,
            headers,
          });
          expect(read.statusCode).toBe(404);
          expect(read.json<{ code: string }>().code).toBe('PROJECT_NOT_FOUND');

          const detail = await app.inject({
            method: 'GET',
            url: `/company/projects/${projectId}`,
            headers,
          });
          expect(detail.statusCode).toBe(200);
          expect(detail.json<{ hasSeal: boolean }>().hasSeal).toBe(false);

          const list = await app.inject({
            method: 'GET',
            url: '/company/projects?page=1&pageSize=50',
            headers,
          });
          const listItem = list
            .json<{ items: Record<string, unknown>[] }>()
            .items.find((item) => item.id === projectId);
          expect(listItem?.hasSeal).toBe(false);

          // 幂等：没有电子章时再删一次仍成功。
          const deletedAgain = await app.inject({
            method: 'DELETE',
            url: `/company/projects/${projectId}/seal`,
            headers,
          });
          expect(deletedAgain.statusCode).toBe(200);
          expect(deletedAgain.json<{ hasSeal: boolean }>().hasSeal).toBe(false);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-96e 基础设施上限：1.5 MiB 电子章可保存；只受 FILE_MAX_BYTES 约束，超限 413、空文件 400 且不动已有章',
      async () => {
        await withHarness(
          'seal_size',
          async ({ app, appDb, fixture, storageDir }) => {
            const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
            const projectId = fixture.tenantA.projectAId;
            const small = Buffer.from('测试-小于基础设施上限（测试）', 'utf8');
            const ok = await uploadSeal(
              app,
              fixture.tenantA.tenantId,
              ownerToken,
              projectId,
              { fileName: '小文件（测试）.dat', content: small, contentType: 'text/plain' },
            );
            expect(ok.statusCode).toBe(200);
            const before = await readSealMeta(appDb, projectId);
            const oldKey = before.seal_storage_key;
            const oldFiles = await listSealFiles(storageDir, fixture.tenantA.tenantId);
            expect(oldFiles).toHaveLength(1);

            const tooLarge = Buffer.alloc(2048, 0x41);
            const rejected = await uploadSeal(
              app,
              fixture.tenantA.tenantId,
              ownerToken,
              projectId,
              {
                fileName: '超大文件（测试）.bin',
                content: tooLarge,
                contentType: 'application/octet-stream',
              },
            );
            expect(rejected.statusCode).toBe(413);
            expect(rejected.json<{ code: string }>().code).toBe('FILE_TOO_LARGE');

            const empty = await uploadSeal(
              app,
              fixture.tenantA.tenantId,
              ownerToken,
              projectId,
              {
                fileName: '空文件（测试）.bin',
                content: Buffer.alloc(0),
                contentType: 'application/octet-stream',
              },
            );
            expect(empty.statusCode).toBe(400);
            expect(empty.json<{ code: string }>().code).toBe('INVALID_REQUEST');

            const after = await readSealMeta(appDb, projectId);
            expect(after.seal_storage_key).toBe(oldKey);
            expect(await listSealFiles(storageDir, fixture.tenantA.tenantId)).toEqual(oldFiles);
            expect(await listTempFiles(storageDir)).toEqual([]);
            expect(await fileExists(path.join(storageDir, oldKey as string))).toBe(true);
          },
          { fileMaxBytes: 1024 },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-96e 大小上限只来自基础设施：默认 FILE_MAX_BYTES 下 1.5 MiB 电子章可保存',
      async () => {
        await withHarness('seal_over_one_mib', async ({ app, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const projectId = fixture.tenantA.projectAId;
          const content = Buffer.alloc(1_500_000, 0x42);
          const uploaded = await uploadSeal(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            projectId,
            { fileName: '大于一兆（测试）.bin', content, contentType: 'application/octet-stream' },
          );
          expect(uploaded.statusCode).toBe(200);
          expect(uploaded.json<{ hasSeal: boolean }>().hasSeal).toBe(true);

          const read = await app.inject({
            method: 'GET',
            url: `/company/projects/${projectId}/seal`,
            headers,
          });
          expect(read.statusCode).toBe(200);
          expect(read.rawPayload.length).toBe(content.length);
          expect(read.headers['content-length']).toBe(String(content.length));
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-96e 并发替换：数据库行锁保证最终只留一条有效引用与一个文件',
      async () => {
        await withHarness('seal_concurrent', async ({ app, appDb, fixture, storageDir }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const projectId = fixture.tenantA.projectAId;
          const firstContent = Buffer.from('测试-并发第一张（测试）', 'utf8');
          const secondContent = Buffer.from('测试-并发第二张（测试）', 'utf8');

          const [first, second] = await Promise.all([
            uploadSeal(app, fixture.tenantA.tenantId, ownerToken, projectId, {
              fileName: '并发一（测试）.txt',
              content: firstContent,
              contentType: 'text/plain',
            }),
            uploadSeal(app, fixture.tenantA.tenantId, ownerToken, projectId, {
              fileName: '并发二（测试）.txt',
              content: secondContent,
              contentType: 'text/plain',
            }),
          ]);
          expect(first.statusCode).toBe(200);
          expect(second.statusCode).toBe(200);

          const meta = await readSealMeta(appDb, projectId);
          const key = meta.seal_storage_key;
          expect(key).not.toBeNull();
          const files = await listSealFiles(storageDir, fixture.tenantA.tenantId);
          expect(files).toEqual([path.basename(key as string)]);
          expect(await fileExists(path.join(storageDir, key as string))).toBe(true);

          const read = await app.inject({
            method: 'GET',
            url: `/company/projects/${projectId}/seal`,
            headers,
          });
          expect(read.statusCode).toBe(200);
          const isFirst = read.rawPayload.equals(firstContent);
          const isSecond = read.rawPayload.equals(secondContent);
          expect(isFirst !== isSecond).toBe(true);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-96e 落库失败：数据库写入失败时删除刚落盘的新文件，不留孤儿、不改旧章',
      async () => {
        await withHarness(
          'seal_write_failure',
          async ({ app, appDb, fixture, storageDir }) => {
            const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
            const projectId = fixture.tenantA.projectAId;
            const uploaded = await uploadSeal(
              app,
              fixture.tenantA.tenantId,
              ownerToken,
              projectId,
              { fileName: '落库失败（测试）.txt', content: Buffer.from('测试-落库失败（测试）'), contentType: 'text/plain' },
            );
            expect(uploaded.statusCode).toBe(500);

            const meta = await readSealMeta(appDb, projectId);
            expect(meta.seal_storage_key).toBeNull();
            expect(await listSealFiles(storageDir, fixture.tenantA.tenantId)).toEqual([]);
            expect(await listTempFiles(storageDir)).toEqual([]);
          },
          { wrapDb: wrapDbWithFailingSealWrite },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-96e 权限与租户隔离：view 可读不可写；未登录 401；外部账号 403；跨公司/不存在/非法 id 404/400；停用用户 401',
      async () => {
        await withHarness('seal_permissions', async ({ app, appDb, fixture, storageDir }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const projectId = fixture.tenantA.projectAId;
          const baseline = await uploadSeal(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            projectId,
            { fileName: '基线（测试）.txt', content: Buffer.from('测试-基线（测试）'), contentType: 'text/plain' },
          );
          expect(baseline.statusCode).toBe(200);
          const baselineMeta = await readSealMeta(appDb, projectId);
          const baselineFiles = await listSealFiles(storageDir, fixture.tenantA.tenantId);
          expect(baselineFiles).toHaveLength(1);

          // 只读角色有 company.project.view：可读，不能写/删。
          const readonlyToken = await loginToken(app, fixture.users.readonlyInspector.phone);
          const readonlyHeaders = headersFor(fixture.tenantA.tenantId, readonlyToken);
          const readonlyRead = await app.inject({
            method: 'GET',
            url: `/company/projects/${projectId}/seal`,
            headers: readonlyHeaders,
          });
          expect(readonlyRead.statusCode).toBe(200);
          const readonlyUpload = await uploadSeal(
            app,
            fixture.tenantA.tenantId,
            readonlyToken,
            projectId,
            { fileName: '只读越权（测试）.txt', content: Buffer.from('测试-只读越权（测试）'), contentType: 'text/plain' },
          );
          expect(readonlyUpload.statusCode).toBe(403);
          expect(readonlyUpload.json<{ code: string }>().code).toBe('FORBIDDEN');
          const readonlyDelete = await app.inject({
            method: 'DELETE',
            url: `/company/projects/${projectId}/seal`,
            headers: readonlyHeaders,
          });
          expect(readonlyDelete.statusCode).toBe(403);

          // 外部单位账号没有公司项目权限。
          const externalToken = await loginToken(app, fixture.users.extOwner.phone);
          const externalHeaders = headersFor(fixture.tenantA.tenantId, externalToken);
          const externalRead = await app.inject({
            method: 'GET',
            url: `/company/projects/${projectId}/seal`,
            headers: externalHeaders,
          });
          expect(externalRead.statusCode).toBe(403);
          const externalUpload = await uploadSeal(
            app,
            fixture.tenantA.tenantId,
            externalToken,
            projectId,
            { fileName: '外部越权（测试）.txt', content: Buffer.from('测试-外部越权（测试）'), contentType: 'text/plain' },
          );
          expect(externalUpload.statusCode).toBe(403);
          const externalDelete = await app.inject({
            method: 'DELETE',
            url: `/company/projects/${projectId}/seal`,
            headers: externalHeaders,
          });
          expect(externalDelete.statusCode).toBe(403);

          // 未登录：401。
          const anonymousHeaders = { 'x-tenant-id': fixture.tenantA.tenantId };
          const anonymousRead = await app.inject({
            method: 'GET',
            url: `/company/projects/${projectId}/seal`,
            headers: anonymousHeaders,
          });
          expect(anonymousRead.statusCode).toBe(401);
          const anonymousMultipart = buildMultipart({
            fileName: '匿名（测试）.txt',
            content: Buffer.from('测试-匿名（测试）'),
            contentType: 'text/plain',
          });
          const anonymousUpload = await app.inject({
            method: 'PUT',
            url: `/company/projects/${projectId}/seal`,
            headers: { ...anonymousHeaders, ...anonymousMultipart.headers },
            payload: anonymousMultipart.payload,
          });
          expect(anonymousUpload.statusCode).toBe(401);
          const anonymousDelete = await app.inject({
            method: 'DELETE',
            url: `/company/projects/${projectId}/seal`,
            headers: anonymousHeaders,
          });
          expect(anonymousDelete.statusCode).toBe(401);

          // 他公司管理员：目标不属于本租户，读写都 404，不泄露他租户。
          const otherToken = await loginToken(app, fixture.users.otherTenantAdmin.phone);
          const otherHeaders = headersFor(fixture.tenantB.tenantId, otherToken);
          const crossRead = await app.inject({
            method: 'GET',
            url: `/company/projects/${projectId}/seal`,
            headers: otherHeaders,
          });
          expect(crossRead.statusCode).toBe(404);
          expect(crossRead.json<{ code: string }>().code).toBe('PROJECT_NOT_FOUND');
          const crossUpload = await uploadSeal(
            app,
            fixture.tenantB.tenantId,
            otherToken,
            projectId,
            { fileName: '跨租户（测试）.txt', content: Buffer.from('测试-跨租户'), contentType: 'text/plain' },
          );
          expect(crossUpload.statusCode).toBe(404);
          const crossDelete = await app.inject({
            method: 'DELETE',
            url: `/company/projects/${projectId}/seal`,
            headers: otherHeaders,
          });
          expect(crossDelete.statusCode).toBe(404);

          // 不存在项目：404；非法 UUID：400（PUT 在解析 multipart 之前就拒绝）。
          const missingId = randomUUID();
          const missingRead = await app.inject({
            method: 'GET',
            url: `/company/projects/${missingId}/seal`,
            headers: headersFor(fixture.tenantA.tenantId, ownerToken),
          });
          expect(missingRead.statusCode).toBe(404);
          const missingUpload = await uploadSeal(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            missingId,
            { fileName: '不存在（测试）.txt', content: Buffer.from('测试-不存在'), contentType: 'text/plain' },
          );
          expect(missingUpload.statusCode).toBe(404);
          const missingDelete = await app.inject({
            method: 'DELETE',
            url: `/company/projects/${missingId}/seal`,
            headers: headersFor(fixture.tenantA.tenantId, ownerToken),
          });
          expect(missingDelete.statusCode).toBe(404);

          const invalidRead = await app.inject({
            method: 'GET',
            url: '/company/projects/not-a-uuid/seal',
            headers: headersFor(fixture.tenantA.tenantId, ownerToken),
          });
          expect(invalidRead.statusCode).toBe(400);
          const invalidUpload = await uploadSeal(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            'not-a-uuid',
            { fileName: '非法（测试）.txt', content: Buffer.from('测试-非法'), contentType: 'text/plain' },
          );
          expect(invalidUpload.statusCode).toBe(400);
          const invalidDelete = await app.inject({
            method: 'DELETE',
            url: '/company/projects/not-a-uuid/seal',
            headers: headersFor(fixture.tenantA.tenantId, ownerToken),
          });
          expect(invalidDelete.statusCode).toBe(400);

          // 停用用户令牌：401。
          await setUserActive(appDb, fixture.users.readonlyInspector.id, false);
          const inactiveRead = await app.inject({
            method: 'GET',
            url: `/company/projects/${projectId}/seal`,
            headers: readonlyHeaders,
          });
          expect(inactiveRead.statusCode).toBe(401);

          // 所有拒绝路径零写入、无新增文件。
          const afterMeta = await readSealMeta(appDb, projectId);
          expect(afterMeta).toEqual(baselineMeta);
          expect(await listSealFiles(storageDir, fixture.tenantA.tenantId)).toEqual(baselineFiles);
          expect(await listTempFiles(storageDir)).toEqual([]);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-96e 电子章可见性：普通/只读只能读写本人在册项目；管理员可读本公司全部；非在册/他公司 404',
      async () => {
        await withHarness('seal_visibility', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const ownerHeaders = headersFor(fixture.tenantA.tenantId, ownerToken);
          const memberProjectId = fixture.tenantA.projectAId;
          const otherProjectId = fixture.tenantA.projectBId;

          // 两个项目都放上电子章，才能证明「非在册 404」不是因为没有章。
          for (const projectId of [memberProjectId, otherProjectId]) {
            const uploaded = await uploadSeal(
              app,
              fixture.tenantA.tenantId,
              ownerToken,
              projectId,
              {
                fileName: '可见性基线（测试）.txt',
                content: Buffer.from(`测试-可见性基线-${projectId}（测试）`),
                contentType: 'text/plain',
              },
            );
            expect(uploaded.statusCode).toBe(200);
          }

          const readSeal = (headers: Record<string, string>, projectId: string) =>
            app.inject({
              method: 'GET',
              url: `/company/projects/${projectId}/seal`,
              headers,
            });

          // 只读成员在册项目甲可读；项目乙仅有章但本人不在册，按不存在处理。
          const readonlyToken = await loginToken(app, fixture.users.readonlyInspector.phone);
          const readonlyHeaders = headersFor(fixture.tenantA.tenantId, readonlyToken);
          expect((await readSeal(readonlyHeaders, memberProjectId)).statusCode).toBe(200);
          const readonlyNonMember = await readSeal(readonlyHeaders, otherProjectId);
          expect(readonlyNonMember.statusCode).toBe(404);
          expect(readonlyNonMember.json<{ code: string }>().code).toBe('PROJECT_NOT_FOUND');

          // 普通成员同样：在册项目可读，非在册项目 404。
          const plainToken = await loginToken(app, fixture.users.plainUser.phone);
          const plainHeaders = headersFor(fixture.tenantA.tenantId, plainToken);
          expect((await readSeal(plainHeaders, memberProjectId)).statusCode).toBe(200);
          const plainNonMember = await readSeal(plainHeaders, otherProjectId);
          expect(plainNonMember.statusCode).toBe(404);
          expect(plainNonMember.json<{ code: string }>().code).toBe('PROJECT_NOT_FOUND');

          // 公司管理员可读本公司两个项目。
          expect((await readSeal(ownerHeaders, memberProjectId)).statusCode).toBe(200);
          expect((await readSeal(ownerHeaders, otherProjectId)).statusCode).toBe(200);

          // 当前权限目录里只有 company_admin 有 manage；普通/只读不会进入写路由（403）。
          // 写路由在通过 manage 守卫后仍先走同一可见条件，这里直接断言该条件：
          // 非在册为 false（路由按 404），在册为 true，管理员对本公司两个项目均为 true。
          const tenantScope = tScope(fixture.tenantA.tenantId);
          const readonlyVisibility = {
            userId: fixture.users.readonlyInspector.id,
            kind: 'staff' as const,
            roleCode: 'company_readonly',
          };
          expect(await isProjectVisible(appDb, tenantScope, memberProjectId, readonlyVisibility)).toBe(
            true,
          );
          expect(await isProjectVisible(appDb, tenantScope, otherProjectId, readonlyVisibility)).toBe(
            false,
          );

          const plainVisibility = {
            userId: fixture.users.plainUser.id,
            kind: 'staff' as const,
            roleCode: 'company_user',
          };
          expect(await isProjectVisible(appDb, tenantScope, memberProjectId, plainVisibility)).toBe(
            true,
          );
          expect(await isProjectVisible(appDb, tenantScope, otherProjectId, plainVisibility)).toBe(
            false,
          );

          const adminVisibility = {
            userId: fixture.tenantA.ownerUserId,
            kind: 'staff' as const,
            roleCode: 'company_admin',
          };
          expect(await isProjectVisible(appDb, tenantScope, memberProjectId, adminVisibility)).toBe(
            true,
          );
          expect(await isProjectVisible(appDb, tenantScope, otherProjectId, adminVisibility)).toBe(
            true,
          );

          // 当前权限目录只有公司管理员有 manage。这里仅在测试进程内临时给普通用户角色补上
          // manage，模拟「非管理员但拥有 manage」的调用者，验证 PUT/DELETE 也先做可见性判断：
          // 非在册项目 404，在册项目可写可删。断言结束立即还原，不写入任何共享源码。
          const mutableRolePermissions = TENANT_ROLE_PERMISSIONS as unknown as Record<
            string,
            readonly string[]
          >;
          const originalUserPermissions = mutableRolePermissions.company_user ?? [];
          try {
            mutableRolePermissions.company_user = [
              ...originalUserPermissions,
              'company.project.manage',
            ];
            const managerToken = await loginToken(app, fixture.users.plainUser.phone);
            const managerHeaders = headersFor(fixture.tenantA.tenantId, managerToken);

            const nonMemberUpload = await uploadSeal(
              app,
              fixture.tenantA.tenantId,
              managerToken,
              otherProjectId,
              {
                fileName: '非在册上传（测试）.txt',
                content: Buffer.from('测试-非在册上传（测试）'),
                contentType: 'text/plain',
              },
            );
            expect(nonMemberUpload.statusCode).toBe(404);
            expect(nonMemberUpload.json<{ code: string }>().code).toBe('PROJECT_NOT_FOUND');
            const nonMemberDelete = await app.inject({
              method: 'DELETE',
              url: `/company/projects/${otherProjectId}/seal`,
              headers: managerHeaders,
            });
            expect(nonMemberDelete.statusCode).toBe(404);
            expect(nonMemberDelete.json<{ code: string }>().code).toBe('PROJECT_NOT_FOUND');

            const memberUpload = await uploadSeal(
              app,
              fixture.tenantA.tenantId,
              managerToken,
              memberProjectId,
              {
                fileName: '在册替换（测试）.txt',
                content: Buffer.from('测试-在册替换（测试）'),
                contentType: 'text/plain',
              },
            );
            expect(memberUpload.statusCode).toBe(200);
            expect(memberUpload.json<{ hasSeal: boolean }>().hasSeal).toBe(true);
            const memberDelete = await app.inject({
              method: 'DELETE',
              url: `/company/projects/${memberProjectId}/seal`,
              headers: managerHeaders,
            });
            expect(memberDelete.statusCode).toBe(200);
          } finally {
            mutableRolePermissions.company_user = originalUserPermissions;
          }

          // 非在册项目的电子章没有被写路径改动，管理员仍可读。
          expect((await readSeal(ownerHeaders, otherProjectId)).statusCode).toBe(200);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-96e 状态规则：已结束项目沿用编辑项目规则，读写章被 409 拒绝；读取仍可预览',
      async () => {
        await withHarness('seal_closed', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const projectId = fixture.tenantA.projectAId;
          const baseline = await uploadSeal(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            projectId,
            { fileName: '结束前电子章（测试）.txt', content: Buffer.from('测试-结束前（测试）'), contentType: 'text/plain' },
          );
          expect(baseline.statusCode).toBe(200);
          // 直接按转换表逐步推进到已结束，避免绕过数据库状态触发器。
          for (const status of ['negotiating', 'in_progress', 'closing', 'closed']) {
            await appDb.query(`UPDATE projects SET status = $2 WHERE id = $1`, [projectId, status]);
          }

          const deniedUpload = await uploadSeal(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            projectId,
            { fileName: '结束后上传（测试）.txt', content: Buffer.from('测试-结束后（测试）'), contentType: 'text/plain' },
          );
          expect(deniedUpload.statusCode).toBe(409);
          expect(deniedUpload.json<{ code: string }>().code).toBe('PROJECT_NOT_EDITABLE');
          const deniedDelete = await app.inject({
            method: 'DELETE',
            url: `/company/projects/${projectId}/seal`,
            headers,
          });
          expect(deniedDelete.statusCode).toBe(409);
          expect(deniedDelete.json<{ code: string }>().code).toBe('PROJECT_NOT_EDITABLE');

          // 读取不受状态限制，已有章仍可预览。
          const read = await app.inject({
            method: 'GET',
            url: `/company/projects/${projectId}/seal`,
            headers,
          });
          expect(read.statusCode).toBe(200);
          expect(read.rawPayload.equals(Buffer.from('测试-结束前（测试）'))).toBe(true);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});