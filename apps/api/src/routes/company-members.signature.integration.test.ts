/**
 * F-95e 公司成员电子签名接口集成用例。
 *
 * 覆盖：任意扩展名/非图片内容可保存（无类型限制）、替换、删除、读取安全头、
 * 详情 hasSignature、仅受 FILE_MAX_BYTES 限制、租户隔离与双向权限。
 * 测试数据一律带「（测试）」前缀，只写入假库与本机临时目录。
 */

import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { STORAGE_CLEANUP_SCOPE, listKnownStorageKeys } from '../data/event-attachments.ts';
import { cleanupOrphanAttachments } from '../db/event-attachment-cleanup.ts';
import { createDb, type Db } from '../data/db.ts';
import { withSchema, dropSchema } from '../db/test-database.ts';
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
  FILE_STORAGE_DIR: '/tmp/opencode/f95e-未设置',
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

async function findMemberId(db: Db, tenantId: string, userId: string): Promise<string> {
  const result = await db.query<{ id: string }>(
    `SELECT id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
    [tenantId, userId],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) {
    throw new Error('测试成员不存在');
  }
  return id;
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
  const boundary = `----mengine-f95e-${randomUUID()}`;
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

async function uploadSignature(
  app: AppHandle['app'],
  tenantId: string,
  token: string,
  memberId: string,
  file: MultipartFile,
) {
  const multipartFile = buildMultipart(file);
  return app.inject({
    method: 'PUT',
    url: `/company/members/${memberId}/signature`,
    headers: { ...headersFor(tenantId, token), ...multipartFile.headers },
    payload: multipartFile.payload,
  });
}

interface SignatureMetaRow {
  readonly signature_storage_key: string | null;
  readonly signature_size_bytes: string | null;
  readonly signature_content_type: string | null;
}

async function readSignatureMeta(db: Db, memberId: string): Promise<SignatureMetaRow> {
  const result = await db.query<SignatureMetaRow>(
    `SELECT signature_storage_key, signature_size_bytes, signature_content_type
     FROM tenant_members WHERE id = $1`,
    [memberId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('测试成员不存在');
  }
  return row;
}

async function listSignatureFiles(storageDir: string, tenantId: string): Promise<string[]> {
  try {
    return await readdir(path.join(storageDir, tenantId, 'sig'));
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

describe('F-95e 公司成员电子签名接口', () => {
  registerDatabaseSuite('公司成员电子签名', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(
      tag: string,
      run: (harness: Harness) => Promise<void>,
      options: { readonly fileMaxBytes?: number } = {},
    ): Promise<void> {
      const schema = `${config.schema}_${tag}`;
      const url = withSchema(config.migrationUrl, schema);
      expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
      await mkdir('/tmp/opencode', { recursive: true });
      const storageDir = await mkdtemp(path.join('/tmp/opencode', 'f95e-signature-'));
      const db = createDb(url);
      const logs: string[] = [];
      const handle = buildApp({
        env: {
          ...BASE_ENV,
          FILE_STORAGE_DIR: storageDir,
          ...(options.fileMaxBytes === undefined ? {} : { FILE_MAX_BYTES: options.fileMaxBytes }),
        },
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
        await run({
          app: handle.app,
          database: handle.database,
          appDb: db,
          fixture,
          storageDir,
          url,
          logs,
        });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await dropSchema(config.migrationUrl, schema);
        await rm(storageDir, { recursive: true, force: true });
      }
    }

    it(
      '验收 F-95e 上传：任意扩展名与非图片内容都可保存；详情 hasSignature 且不泄存储键；读取安全头',
      async () => {
        await withHarness('signature_upload', async ({ app, appDb, fixture, storageDir }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const plainMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.plainUser.id,
          );
          const content = Buffer.from('测试-这不是图片，而是任意字节（测试）', 'utf8');

          const uploaded = await uploadSignature(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            plainMemberId,
            {
              fileName: '任意扩展名-非图片（测试）.txt',
              content,
              contentType: 'text/plain',
            },
          );
          expect(uploaded.statusCode).toBe(200);
          expect(uploaded.json<{ id: string; hasSignature: boolean }>()).toEqual({
            id: plainMemberId,
            hasSignature: true,
          });

          const meta = await readSignatureMeta(appDb, plainMemberId);
          expect(meta.signature_storage_key).toMatch(
            new RegExp(`^${fixture.tenantA.tenantId}/sig/[0-9a-f-]{36}$`, 'u'),
          );
          expect(meta.signature_storage_key).not.toContain('（测试）');
          expect(Number(meta.signature_size_bytes)).toBe(content.length);
          expect(meta.signature_content_type).toBe('text/plain');
          expect(await listSignatureFiles(storageDir, fixture.tenantA.tenantId)).toHaveLength(1);

          const detail = await app.inject({
            method: 'GET',
            url: `/company/members/${plainMemberId}`,
            headers,
          });
          expect(detail.statusCode).toBe(200);
          const detailBody = detail.json<Record<string, unknown>>();
          expect(detailBody.hasSignature).toBe(true);
          expect(detailBody.canEditProfile).toBe(true);
          expect(Object.keys(detailBody).sort()).toEqual(
            [
              'canDelete',
              'canEditProfile',
              'createdAt',
              'employeeCode',
              'hasSignature',
              'id',
              'idCardLast6',
              'isOwner',
              'isSelf',
              'name',
              'phoneMasked',
              'roleCode',
              'roleName',
              'status',
              'updatedAt',
            ].sort(),
          );
          expect(JSON.stringify(detailBody)).not.toContain(meta.signature_storage_key ?? '不应出现');
          expect(JSON.stringify(detailBody)).not.toMatch(/signature_storage_key|signatureStorageKey/iu);

          const list = await app.inject({ method: 'GET', url: '/company/members', headers });
          expect(list.statusCode).toBe(200);
          const listItem = list
            .json<{ items: Record<string, unknown>[] }>()
            .items.find((item) => item.id === plainMemberId);
          expect(listItem).toBeDefined();
          expect(Object.keys(listItem ?? {})).not.toContain('hasSignature');
          expect(Object.keys(listItem ?? {})).not.toContain('signatureStorageKey');

          const read = await app.inject({
            method: 'GET',
            url: `/company/members/${plainMemberId}/signature`,
            headers,
          });
          expect(read.statusCode).toBe(200);
          expect(read.rawPayload.equals(content)).toBe(true);
          expect(read.headers['x-content-type-options']).toBe('nosniff');
          expect(read.headers['content-type']).toBe('application/octet-stream');
          expect(read.headers['content-disposition']).toBe('attachment; filename="signature"');
          expect(read.headers['content-security-policy']).toBe('sandbox');
          expect(read.headers['cache-control']).toBe('private, no-store');
          expect(read.headers['content-length']).toBe(String(content.length));
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-95e 跨清理周期：超过宽限期的有效签名不被当孤儿删除，同目录无引用文件被清除',
      async () => {
        await withHarness('signature_cleanup', async ({ app, appDb, fixture, storageDir, url }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const plainMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.plainUser.id,
          );
          const content = Buffer.from('测试-清理后仍应可读的签名（测试）', 'utf8');
          const uploaded = await uploadSignature(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            plainMemberId,
            { fileName: '待清理签名（测试）.txt', content, contentType: 'text/plain' },
          );
          expect(uploaded.statusCode).toBe(200);

          const meta = await readSignatureMeta(appDb, plainMemberId);
          const signatureKey = meta.signature_storage_key;
          expect(signatureKey).not.toBeNull();
          const signaturePath = path.join(storageDir, signatureKey as string);
          const orphanKey = `${fixture.tenantA.tenantId}/sig/${randomUUID()}`;
          const orphanPath = path.join(storageDir, orphanKey);
          await writeFile(orphanPath, Buffer.from('测试-无引用孤儿（测试）', 'utf8'));

          const oldSeconds = (Date.now() - 2 * 60 * 60 * 1000) / 1000;
          await utimes(signaturePath, oldSeconds, oldSeconds);
          await utimes(orphanPath, oldSeconds, oldSeconds);

          const known = await listKnownStorageKeys(appDb, STORAGE_CLEANUP_SCOPE);
          expect(known).toContain(signatureKey as string);

          const outcome = await cleanupOrphanAttachments(appDb, {
            APP_ENV: 'test',
            DATABASE_URL: url,
            FILE_STORAGE_DIR: storageDir,
            FILE_ORPHAN_GRACE_MINUTES: '60',
          });
          expect(outcome.deletedCount).toBe(1);
          expect(outcome.failureCount).toBe(0);
          expect(await fileExists(orphanPath)).toBe(false);
          expect(await fileExists(signaturePath)).toBe(true);

          const read = await app.inject({
            method: 'GET',
            url: `/company/members/${plainMemberId}/signature`,
            headers,
          });
          expect(read.statusCode).toBe(200);
          expect(read.rawPayload.equals(content)).toBe(true);

          const detail = await app.inject({
            method: 'GET',
            url: `/company/members/${plainMemberId}`,
            headers,
          });
          expect(detail.statusCode).toBe(200);
          expect(detail.json<{ hasSignature: boolean }>().hasSignature).toBe(true);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-95e 替换：再传一张即替换，旧文件删除、只剩一条有效引用；安全位图声明类型原样输出',
      async () => {
        await withHarness('signature_replace', async ({ app, appDb, fixture, storageDir }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const plainMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.plainUser.id,
          );
          const firstContent = Buffer.from('测试-第一张签名（测试）', 'utf8');
          const first = await uploadSignature(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            plainMemberId,
            { fileName: '签名一（测试）.txt', content: firstContent, contentType: 'text/plain' },
          );
          expect(first.statusCode).toBe(200);
          const firstMeta = await readSignatureMeta(appDb, plainMemberId);
          const firstKey = firstMeta.signature_storage_key;
          expect(firstKey).not.toBeNull();
          const firstPath = path.join(storageDir, firstKey as string);
          expect(await fileExists(firstPath)).toBe(true);

          // 扩展名 .jpg、内容仍是文本、声明 image/png：不校验类型/文件头，照样保存。
          const secondContent = Buffer.from('测试-伪装图片的文本字节（测试）', 'utf8');
          const second = await uploadSignature(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            plainMemberId,
            {
              fileName: '签名二-伪装图片（测试）.jpg',
              content: secondContent,
              contentType: 'image/png',
            },
          );
          expect(second.statusCode).toBe(200);
          expect(second.json<{ hasSignature: boolean }>().hasSignature).toBe(true);

          const secondMeta = await readSignatureMeta(appDb, plainMemberId);
          expect(secondMeta.signature_storage_key).not.toBe(firstKey);
          expect(secondMeta.signature_storage_key).toMatch(
            new RegExp(`^${fixture.tenantA.tenantId}/sig/[0-9a-f-]{36}$`, 'u'),
          );
          expect(await fileExists(firstPath)).toBe(false);
          const files = await listSignatureFiles(storageDir, fixture.tenantA.tenantId);
          expect(files).toHaveLength(1);
          expect(files[0]).toBe(path.basename(secondMeta.signature_storage_key as string));

          const read = await app.inject({
            method: 'GET',
            url: `/company/members/${plainMemberId}/signature`,
            headers,
          });
          expect(read.statusCode).toBe(200);
          expect(read.rawPayload.equals(secondContent)).toBe(true);
          // 读取时按声明类型原样输出安全位图类型，并用 sandbox + nosniff 兜底。
          expect(read.headers['content-type']).toBe('image/png');
          expect(read.headers['content-disposition']).toBe('inline; filename="signature"');
          expect(read.headers['x-content-type-options']).toBe('nosniff');
          expect(read.headers['content-security-policy']).toBe('sandbox');
          expect(read.headers['cache-control']).toBe('private, no-store');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-95e 删除：清空签名并清理文件；详情 hasSignature 随上传/删除变化；无签名读取 404',
      async () => {
        await withHarness('signature_delete', async ({ app, appDb, fixture, storageDir }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const plainMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.plainUser.id,
          );
          const content = Buffer.from('测试-待删除签名（测试）', 'utf8');
          const uploaded = await uploadSignature(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            plainMemberId,
            { fileName: '待删除（测试）.txt', content, contentType: 'text/plain' },
          );
          expect(uploaded.statusCode).toBe(200);
          const meta = await readSignatureMeta(appDb, plainMemberId);
          const key = meta.signature_storage_key;
          expect(key).not.toBeNull();

          const deleted = await app.inject({
            method: 'DELETE',
            url: `/company/members/${plainMemberId}/signature`,
            headers,
          });
          expect(deleted.statusCode).toBe(200);
          expect(deleted.json<{ hasSignature: boolean }>().hasSignature).toBe(false);
          const cleared = await readSignatureMeta(appDb, plainMemberId);
          expect(cleared).toEqual({
            signature_storage_key: null,
            signature_size_bytes: null,
            signature_content_type: null,
          });
          expect(await fileExists(path.join(storageDir, key as string))).toBe(false);
          expect(await listSignatureFiles(storageDir, fixture.tenantA.tenantId)).toHaveLength(0);

          const read = await app.inject({
            method: 'GET',
            url: `/company/members/${plainMemberId}/signature`,
            headers,
          });
          expect(read.statusCode).toBe(404);
          expect(read.json<{ code: string }>().code).toBe('NOT_FOUND');

          const detail = await app.inject({
            method: 'GET',
            url: `/company/members/${plainMemberId}`,
            headers,
          });
          expect(detail.statusCode).toBe(200);
          expect(detail.json<{ hasSignature: boolean }>().hasSignature).toBe(false);

          // 幂等：没有签名时再删一次仍成功。
          const deletedAgain = await app.inject({
            method: 'DELETE',
            url: `/company/members/${plainMemberId}/signature`,
            headers,
          });
          expect(deletedAgain.statusCode).toBe(200);
          expect(deletedAgain.json<{ hasSignature: boolean }>().hasSignature).toBe(false);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-95e 基础设施上限：1.5 MiB 签名在默认 FILE_MAX_BYTES 下可保存，不被框架默认请求体阈值拦截',
      async () => {
        await withHarness('signature_over_one_mib', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const plainMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.plainUser.id,
          );
          const content = Buffer.alloc(1_500_000, 0x42);
          const uploaded = await uploadSignature(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            plainMemberId,
            { fileName: '大于一兆（测试）.bin', content, contentType: 'application/octet-stream' },
          );
          expect(uploaded.statusCode).toBe(200);
          expect(uploaded.json<{ hasSignature: boolean }>().hasSignature).toBe(true);

          const read = await app.inject({
            method: 'GET',
            url: `/company/members/${plainMemberId}/signature`,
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
      '验收 F-95e 大小：只受现有 FILE_MAX_BYTES 基础设施上限约束，超限 413 且不动已有签名',
      async () => {
        await withHarness(
          'signature_size',
          async ({ app, appDb, fixture, storageDir }) => {
            const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
            const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
            const plainMemberId = await findMemberId(
              appDb,
              fixture.tenantA.tenantId,
              fixture.users.plainUser.id,
            );
            const small = Buffer.from('测试-小于基础设施上限（测试）', 'utf8');
            expect(small.length).toBeLessThan(1024);
            const ok = await uploadSignature(
              app,
              fixture.tenantA.tenantId,
              ownerToken,
              plainMemberId,
              { fileName: '小文件（测试）.dat', content: small, contentType: 'text/plain' },
            );
            expect(ok.statusCode).toBe(200);
            const before = await readSignatureMeta(appDb, plainMemberId);
            const oldKey = before.signature_storage_key;
            const oldFiles = await listSignatureFiles(storageDir, fixture.tenantA.tenantId);
            expect(oldFiles).toHaveLength(1);

            const tooLarge = Buffer.alloc(2048, 0x41);
            const rejected = await uploadSignature(
              app,
              fixture.tenantA.tenantId,
              ownerToken,
              plainMemberId,
              {
                fileName: '超大文件（测试）.bin',
                content: tooLarge,
                contentType: 'application/octet-stream',
              },
            );
            expect(rejected.statusCode).toBe(413);
            expect(rejected.json<{ code: string }>().code).toBe('FILE_TOO_LARGE');

            const empty = await uploadSignature(
              app,
              fixture.tenantA.tenantId,
              ownerToken,
              plainMemberId,
              { fileName: '空文件（测试）.bin', content: Buffer.alloc(0), contentType: 'application/octet-stream' },
            );
            expect(empty.statusCode).toBe(400);
            expect(empty.json<{ code: string }>().code).toBe('INVALID_REQUEST');

            const after = await readSignatureMeta(appDb, plainMemberId);
            expect(after.signature_storage_key).toBe(oldKey);
            expect(await listSignatureFiles(storageDir, fixture.tenantA.tenantId)).toEqual(oldFiles);
            expect(await listTempFiles(storageDir)).toEqual([]);
            expect(await fileExists(path.join(storageDir, oldKey as string))).toBe(true);

            const read = await app.inject({
              method: 'GET',
              url: `/company/members/${plainMemberId}/signature`,
              headers,
            });
            expect(read.statusCode).toBe(200);
            expect(read.rawPayload.equals(small)).toBe(true);
          },
          { fileMaxBytes: 1024 },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-95e 并发替换：数据库行锁保证最终只留一条有效引用与一个文件',
      async () => {
        await withHarness('signature_concurrent', async ({ app, appDb, fixture, storageDir }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const plainMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.plainUser.id,
          );
          const firstContent = Buffer.from('测试-并发第一张（测试）', 'utf8');
          const secondContent = Buffer.from('测试-并发第二张（测试）', 'utf8');

          const [first, second] = await Promise.all([
            uploadSignature(app, fixture.tenantA.tenantId, ownerToken, plainMemberId, {
              fileName: '并发一（测试）.txt',
              content: firstContent,
              contentType: 'text/plain',
            }),
            uploadSignature(app, fixture.tenantA.tenantId, ownerToken, plainMemberId, {
              fileName: '并发二（测试）.txt',
              content: secondContent,
              contentType: 'text/plain',
            }),
          ]);
          expect(first.statusCode).toBe(200);
          expect(second.statusCode).toBe(200);

          const meta = await readSignatureMeta(appDb, plainMemberId);
          const key = meta.signature_storage_key;
          expect(key).not.toBeNull();
          const files = await listSignatureFiles(storageDir, fixture.tenantA.tenantId);
          expect(files).toEqual([path.basename(key as string)]);
          expect(await fileExists(path.join(storageDir, key as string))).toBe(true);

          const read = await app.inject({
            method: 'GET',
            url: `/company/members/${plainMemberId}/signature`,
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
      '验收 F-95e 权限：未登录 401；只读/普通/外部 403；跨公司读写 404；拒绝时零写入无遗留文件',
      async () => {
        await withHarness('signature_permissions', async ({ app, appDb, fixture, storageDir }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const plainMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.plainUser.id,
          );
          // 基线签名：被拒绝的上传/删除都不能改动它。
          const baseline = await uploadSignature(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            plainMemberId,
            { fileName: '基线（测试）.txt', content: Buffer.from('测试-基线（测试）'), contentType: 'text/plain' },
          );
          expect(baseline.statusCode).toBe(200);
          const baselineMeta = await readSignatureMeta(appDb, plainMemberId);
          const baselineFiles = await listSignatureFiles(storageDir, fixture.tenantA.tenantId);
          expect(baselineFiles).toHaveLength(1);

          for (const phone of [
            fixture.users.readonlyInspector.phone,
            fixture.users.inspectorStaff.phone,
            fixture.users.extOwner.phone,
          ]) {
            const token = await loginToken(app, phone);
            const deniedHeaders = headersFor(fixture.tenantA.tenantId, token);
            const deniedUpload = await uploadSignature(
              app,
              fixture.tenantA.tenantId,
              token,
              plainMemberId,
              { fileName: '越权（测试）.txt', content: Buffer.from('测试-越权（测试）'), contentType: 'text/plain' },
            );
            expect(deniedUpload.statusCode).toBe(403);
            expect(deniedUpload.json<{ code: string }>().code).toBe('FORBIDDEN');
            const deniedDelete = await app.inject({
              method: 'DELETE',
              url: `/company/members/${plainMemberId}/signature`,
              headers: deniedHeaders,
            });
            expect(deniedDelete.statusCode).toBe(403);
            expect(deniedDelete.json<{ code: string }>().code).toBe('FORBIDDEN');
            const deniedRead = await app.inject({
              method: 'GET',
              url: `/company/members/${plainMemberId}/signature`,
              headers: deniedHeaders,
            });
            expect(deniedRead.statusCode).toBe(403);
            expect(deniedRead.json<{ code: string }>().code).toBe('FORBIDDEN');
          }

          const anonymousHeaders = { 'x-tenant-id': fixture.tenantA.tenantId };
          const anonymousUploadMultipart = buildMultipart({
            fileName: '匿名（测试）.txt',
            content: Buffer.from('测试-匿名（测试）'),
            contentType: 'text/plain',
          });
          const anonymousUpload = await app.inject({
            method: 'PUT',
            url: `/company/members/${plainMemberId}/signature`,
            headers: { ...anonymousHeaders, ...anonymousUploadMultipart.headers },
            payload: anonymousUploadMultipart.payload,
          });
          expect(anonymousUpload.statusCode).toBe(401);
          const anonymousDelete = await app.inject({
            method: 'DELETE',
            url: `/company/members/${plainMemberId}/signature`,
            headers: anonymousHeaders,
          });
          expect(anonymousDelete.statusCode).toBe(401);
          const anonymousRead = await app.inject({
            method: 'GET',
            url: `/company/members/${plainMemberId}/signature`,
            headers: anonymousHeaders,
          });
          expect(anonymousRead.statusCode).toBe(401);

          // 他公司管理员：目标不属于本租户，读写都 404，不泄露他租户。
          const otherToken = await loginToken(app, fixture.users.otherTenantAdmin.phone);
          const otherHeaders = headersFor(fixture.tenantB.tenantId, otherToken);
          const crossRead = await app.inject({
            method: 'GET',
            url: `/company/members/${plainMemberId}/signature`,
            headers: otherHeaders,
          });
          expect(crossRead.statusCode).toBe(404);
          expect(crossRead.json<{ code: string }>().code).toBe('NOT_FOUND');
          const crossUpload = await uploadSignature(
            app,
            fixture.tenantB.tenantId,
            otherToken,
            plainMemberId,
            { fileName: '跨租户（测试）.txt', content: Buffer.from('测试-跨租户'), contentType: 'text/plain' },
          );
          expect(crossUpload.statusCode).toBe(404);
          expect(crossUpload.json<{ code: string }>().code).toBe('NOT_FOUND');
          const crossDelete = await app.inject({
            method: 'DELETE',
            url: `/company/members/${plainMemberId}/signature`,
            headers: otherHeaders,
          });
          expect(crossDelete.statusCode).toBe(404);

          // 他租户自己的成员无签名也一律 404。
          const otherMemberId = await findMemberId(
            appDb,
            fixture.tenantB.tenantId,
            fixture.users.otherTenantAdmin.id,
          );
          const otherOwnRead = await app.inject({
            method: 'GET',
            url: `/company/members/${otherMemberId}/signature`,
            headers: otherHeaders,
          });
          expect(otherOwnRead.statusCode).toBe(404);

          // 所有拒绝路径零写入、无新增文件。
          const afterMeta = await readSignatureMeta(appDb, plainMemberId);
          expect(afterMeta).toEqual(baselineMeta);
          expect(await listSignatureFiles(storageDir, fixture.tenantA.tenantId)).toEqual(baselineFiles);
          expect(await listTempFiles(storageDir)).toEqual([]);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-95e 锁定目标：与资料编辑同一套规则（主管理员/非主管理员改管理员/平台或跨公司账号）且无写入',
      async () => {
        await withHarness('signature_locked', async ({ app, appDb, fixture, storageDir }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const ownerMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.tenantA.ownerUserId,
          );
          const plainMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.plainUser.id,
          );
          const readonlyMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.readonlyInspector.id,
          );
          const multiMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.multi.id,
          );

          // 主管理员目标：即使操作者也是主管理员，也按既有规则 409 拒绝。
          const ownerDenied = await uploadSignature(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            ownerMemberId,
            { fileName: '主管理员（测试）.txt', content: Buffer.from('测试-主管理员'), contentType: 'text/plain' },
          );
          expect(ownerDenied.statusCode).toBe(409);
          expect(ownerDenied.json<{ code: string }>().code).toBe('CANNOT_MODIFY_OWNER');
          expect((await readSignatureMeta(appDb, ownerMemberId)).signature_storage_key).toBeNull();
          const ownerDetail = await app.inject({
            method: 'GET',
            url: `/company/members/${ownerMemberId}`,
            headers,
          });
          expect(ownerDetail.statusCode).toBe(200);
          expect(ownerDetail.json<{ canEditProfile: boolean }>().canEditProfile).toBe(false);

          // 目标已有签名：先由主管理员写入，随后非主管理员改管理员时不能替换/删除。
          const seeded = await uploadSignature(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            readonlyMemberId,
            { fileName: '管理员签名（测试）.txt', content: Buffer.from('测试-原签名'), contentType: 'text/plain' },
          );
          expect(seeded.statusCode).toBe(200);
          const seededMeta = await readSignatureMeta(appDb, readonlyMemberId);
          const seededKey = seededMeta.signature_storage_key;
          expect(seededKey).not.toBeNull();

          const roles = await appDb.query<{ code: string; id: string }>(
            `SELECT code, id FROM roles WHERE code IN ('company_admin', 'company_user')`,
          );
          const roleIdByCode = new Map(roles.rows.map((row) => [row.code, row.id]));
          await appDb.query(
            `UPDATE tenant_members SET role_id = $3 WHERE tenant_id = $1 AND id = $2`,
            [fixture.tenantA.tenantId, readonlyMemberId, roleIdByCode.get('company_admin')],
          );
          await appDb.query(
            `UPDATE tenant_members SET role_id = $3 WHERE tenant_id = $1 AND id = $2`,
            [fixture.tenantA.tenantId, plainMemberId, roleIdByCode.get('company_admin')],
          );
          const plainAdminToken = await loginToken(app, fixture.users.plainUser.phone);
          const plainAdminHeaders = headersFor(fixture.tenantA.tenantId, plainAdminToken);

          const nonOwnerUpload = await uploadSignature(
            app,
            fixture.tenantA.tenantId,
            plainAdminToken,
            readonlyMemberId,
            { fileName: '副管理员替换（测试）.txt', content: Buffer.from('测试-不该写入'), contentType: 'text/plain' },
          );
          expect(nonOwnerUpload.statusCode).toBe(403);
          expect(nonOwnerUpload.json<{ code: string; message: string }>()).toMatchObject({
            code: 'FORBIDDEN',
            message: '仅主管理员（首个公司管理员）可创建/修改公司管理员',
          });
          const nonOwnerDelete = await app.inject({
            method: 'DELETE',
            url: `/company/members/${readonlyMemberId}/signature`,
            headers: plainAdminHeaders,
          });
          expect(nonOwnerDelete.statusCode).toBe(403);
          expect(nonOwnerDelete.json<{ code: string }>().code).toBe('FORBIDDEN');
          const adminDetail = await app.inject({
            method: 'GET',
            url: `/company/members/${readonlyMemberId}`,
            headers: plainAdminHeaders,
          });
          expect(adminDetail.statusCode).toBe(200);
          expect(adminDetail.json<{ canEditProfile: boolean }>().canEditProfile).toBe(false);

          // 非主管理员编辑主管理员：与资料编辑相同的 409。
          const nonOwnerEditsOwner = await uploadSignature(
            app,
            fixture.tenantA.tenantId,
            plainAdminToken,
            ownerMemberId,
            { fileName: '副管理员改主管理员（测试）.txt', content: Buffer.from('测试-不该写入'), contentType: 'text/plain' },
          );
          expect(nonOwnerEditsOwner.statusCode).toBe(409);
          expect(nonOwnerEditsOwner.json<{ code: string }>().code).toBe('CANNOT_MODIFY_OWNER');

          // 平台/跨公司账号：与 #149 同口径 403，统一文案。
          const multiDenied = await uploadSignature(
            app,
            fixture.tenantA.tenantId,
            ownerToken,
            multiMemberId,
            { fileName: '跨公司账号（测试）.txt', content: Buffer.from('测试-不该写入'), contentType: 'text/plain' },
          );
          expect(multiDenied.statusCode).toBe(403);
          expect(multiDenied.json<{ code: string; message: string }>()).toMatchObject({
            code: 'FORBIDDEN',
            message: '该账号不能由公司管理员修改，请联系平台管理员',
          });
          expect((await readSignatureMeta(appDb, multiMemberId)).signature_storage_key).toBeNull();
          const multiDetail = await app.inject({
            method: 'GET',
            url: `/company/members/${multiMemberId}`,
            headers,
          });
          expect(multiDetail.statusCode).toBe(200);
          expect(multiDetail.json<{ canEditProfile: boolean }>().canEditProfile).toBe(false);

          // 被拒绝的替换与删除都没有改变已有签名。
          const after = await readSignatureMeta(appDb, readonlyMemberId);
          expect(after).toEqual(seededMeta);
          const files = await listSignatureFiles(storageDir, fixture.tenantA.tenantId);
          expect(files).toEqual([path.basename(seededKey as string)]);
          const read = await app.inject({
            method: 'GET',
            url: `/company/members/${readonlyMemberId}/signature`,
            headers,
          });
          expect(read.statusCode).toBe(200);
          expect(read.rawPayload.equals(Buffer.from('测试-原签名'))).toBe(true);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});