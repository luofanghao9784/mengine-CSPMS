/**
 * F-92 平台知识库集成用例。
 *
 * 覆盖：平台管理员七目录与上传/列表/详情/预览/下载/删除、文件类型白名单与文件头校验、
 * 非平台账号 401/403、公司端只读 kb270 并读到平台下发文件、公司管理员不能删平台文件、
 * 平台文件与公司文件分表存放、跨租户公司私有文件隔离不变。
 * 另含 F-88×F-92 联验：整家公司停用后旧会话不能读 kb270，仍启用的乙公司重新登录不受影响。
 */

import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { createDb, type Db } from '../data/db.ts';
import { addTenantMember, findRoleIdByCode } from '../data/tenant-members.ts';
import { tScope } from '../data/test-scope.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { createUser } from '../data/users.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import { type DatabaseSuite, registerDatabaseSuite, runCli } from '../db/test-support.ts';
import {
  DEFAULT_FILE_BATCH_MAX_BYTES,
  DEFAULT_FILE_MAX_BYTES,
  DEFAULT_FILE_STORAGE_DIR,
  type ApiEnv,
} from '../env.ts';
import {
  ACCESS_TEST_PASSWORD,
  type AccessFixture,
  loginToken,
  seedAccessFixture,
} from './access-test-seed.ts';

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

const PDF_CONTENT = Buffer.from('%PDF-1.4\n演示-平台知识库文件内容（测试）\n%%EOF\n', 'utf8');

const PLATFORM_FOLDERS = [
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
  files: readonly MultipartFileInput[],
): { readonly payload: Buffer; readonly headers: Record<string, string> } {
  const boundary = `----mengine-f92-${randomUUID()}`;
  const chunks: Buffer[] = [];
  for (const [name, value] of fields) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        'utf8',
      ),
    );
  }
  for (const file of files) {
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

interface UploadInput {
  readonly token: string;
  readonly url: string;
  readonly tenantId?: string;
  readonly fileName?: string;
  readonly folderCode?: string;
  readonly publication?: string;
  readonly file?: MultipartFileInput;
}

async function upload(
  app: AppHandle['app'],
  input: UploadInput,
): Promise<{ readonly statusCode: number; readonly body: Record<string, unknown> }> {
  const fields: (readonly [string, string])[] = [];
  if (input.folderCode !== undefined) fields.push(['folderCode', input.folderCode]);
  if (input.publication !== undefined) fields.push(['publication', input.publication]);
  fields.push(['fileName', input.fileName ?? '演示-平台知识库文件（测试）']);
  const multipart = buildMultipart(fields, [
    input.file ?? { name: '演示-平台知识库文件（测试）.pdf', content: PDF_CONTENT },
  ]);
  const response = await app.inject({
    method: 'POST',
    url: input.url,
    headers: { ...auth(input.token, input.tenantId), ...multipart.headers },
    payload: multipart.payload,
  });
  const body = response.statusCode === 204 ? {} : json<Record<string, unknown>>(response);
  return { statusCode: response.statusCode, body };
}

interface InsertPlatformFileInput {
  readonly uploaderUserId: string;
  readonly folderCode: string;
  readonly fileName?: string;
  readonly createdAt?: string;
}

/** 直接插入平台文件行，用于列表筛选与跨租户读取；storage 内容不参与这些断言。 */
async function insertPlatformFile(db: Db, input: InsertPlatformFileInput): Promise<string> {
  const id = randomUUID();
  await db.query(
    `INSERT INTO platform_knowledge_files
       (id, folder_code, file_name, original_name, extension, mime_type, size_bytes, sha256,
        storage_key, publication, keywords, uploaded_by_user_id, created_at)
     VALUES ($1, $2, $3, $4, 'pdf', 'application/pdf', 9, $5, $6, 'kb_normal', '{}', $7, $8)`,
    [
      id,
      input.folderCode,
      input.fileName ?? `演示-平台文件-${id.slice(0, 6)}（测试）`,
      `演示-平台原文件-${id.slice(0, 6)}（测试）.pdf`,
      'a'.repeat(64),
      `platform/kb/${id}`,
      input.uploaderUserId,
      input.createdAt ?? '2026-03-01T02:00:00Z',
    ],
  );
  return id;
}

async function countPlatformFiles(db: Db): Promise<number> {
  const result = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM platform_knowledge_files`,
  );
  return result.rows[0]?.count ?? 0;
}

async function countDocumentFiles(db: Db): Promise<number> {
  const result = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM document_files`,
  );
  return result.rows[0]?.count ?? 0;
}

describe('F-92 平台知识库', () => {
  registerDatabaseSuite('平台知识库', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(tag: string, run: (harness: Harness) => Promise<void>): Promise<void> {
      const schema = `${config.schema}_${tag}`;
      const url = withSchema(config.migrationUrl, schema);
      expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
      const db = createDb(url);
      const storageDir = path.join(
        await mkdtemp(path.join(tmpdir(), `mengine-f92-${tag}-`)),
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

    it('定向发文按公司隔离，回执绑定版本，换版和撤回后旧链接失效', async () => {
      await withHarness('issue', async ({ app, db, fixture }) => {
        const a = fixture.tenantA.tenantId;
        const b = fixture.tenantB.tenantId;
        const platformToken = await loginToken(app, fixture.users.platformAdmin.phone);
        const platform = auth(platformToken);
        const admin = auth(await loginToken(app, fixture.tenantA.ownerPhone), a);
        const other = auth(await loginToken(app, fixture.users.otherTenantAdmin.phone), b);
        const plain = auth(await loginToken(app, fixture.users.plainUser.phone), a);
        const get = (url: string, headers = platform) => app.inject({ method: 'GET', url, headers });
        const post = (url: string, headers = platform, payload: Record<string, unknown> = {}) =>
          app.inject({ method: 'POST', url, headers, payload });
        const created = await upload(app, {
          token: platformToken, url: '/platform/knowledge/files', folderCode: 'kb276',
        });
        expect(created.statusCode).toBe(201);
        const file = `/platform/knowledge/files/${created.body.id}`;
        const issues = file + '/issues';
        const inbox = '/company/knowledge/files';
        const companyFiles = inbox + '?folder=platform-inbox';
        const pending = '/platform/knowledge/files?folder=pending';
        const overview = '/platform/home/overview';
        expect((await get(pending, admin)).statusCode).toBe(403);
        const revision = (await get(issues)).json().revision;
        const payload = { latestId: null, revision, tenantIds: [a], replace: false };
        expect((await get(issues, admin)).statusCode).toBe(403);
        expect((await post(issues, admin, payload)).statusCode).toBe(403);
        expect((await post(issues, platform, { ...payload, tenantIds: [] })).statusCode).toBe(400);
        expect((await post(issues, platform, { ...payload, tenantIds: [a, randomUUID()] })).statusCode).toBe(409);
        const racers = await Promise.all([post(issues, platform, payload), post(issues, platform, payload)]);
        expect(racers.map((r) => r.statusCode).sort()).toEqual([201, 409]);
        const first = racers.find((r) => r.statusCode === 201)!.json();
        expect(first.version).toBe(1);
        expect((await get(overview)).json().pending).toBe(1);
        expect((await get(pending)).json().items[0].id).toBe(created.body.id);
        const original = inbox + '/' + first.id;
        expect((await get(companyFiles, admin)).json()).toMatchObject({
          total: 1, items: [{ id: first.id, canDelete: false, receipt: { version: 1, readAt: null } }],
        });
        expect((await get(companyFiles, other)).json().total).toBe(0);
        expect((await get(inbox + '/' + created.body.id, admin)).statusCode).toBe(404);
        for (const suffix of ['', '/preview', '/download']) {
          expect((await get(original + suffix, other)).statusCode).toBe(404);
          expect((await get(`/projects/${fixture.tenantA.projectAId}/standards/files/${first.id}${suffix}`, admin)).statusCode).toBe(404);
        }
        expect((await get(original + '/preview', plain)).rawPayload).toEqual(PDF_CONTENT);
        expect((await get(original + '/download', admin)).rawPayload).toEqual(PDF_CONTENT);
        expect((await get(original, admin)).json().receipt.readAt).toBeNull();
        expect((await post(original + '/acknowledge', plain)).statusCode).toBe(403);
        expect((await post(original + '/acknowledge', other)).statusCode).toBe(404);
        const acknowledged = await post(original + '/acknowledge', admin);
        expect(acknowledged.statusCode).toBe(200);
        expect((await get(overview)).json().pending).toBe(0);
        expect((await get(pending)).json().total).toBe(0);
        const readAt = acknowledged.json().receipt.readAt;
        expect(new Date(readAt).toISOString()).toBe(readAt);
        expect((await post(original + '/acknowledge', admin)).json().receipt.readAt).toBe(readAt);
        expect((await get(issues)).json().versions[0].recipients).toMatchObject([{ tenantId: a, readAt }]);
        expect((await app.inject({ method: 'DELETE', url: file, headers: platform })).statusCode).toBe(409);
        const nextPdf = Buffer.from('%PDF-1.4\n测试-新版\n%%EOF\n');
        const replace = (content: Buffer, headers = platform) => {
          const body = buildMultipart([
            ['tenantId', a], ['tenantId', b], ['latestId', first.id], ['revision', revision], ['replace', 'true'],
          ], [{ name: '测试-新版.pdf', content }]);
          return app.inject({ method: 'POST', url: file + '/revisions', headers: { ...headers, ...body.headers }, payload: body.payload });
        };
        expect((await replace(nextPdf, admin)).statusCode).toBe(403);
        expect((await replace(Buffer.from('测试-无效文件'))).statusCode).toBe(400);
        expect((await replace(PDF_CONTENT)).statusCode).toBe(409);
        expect((await get(original + '/download', admin)).rawPayload).toEqual(PDF_CONTENT);
        const changed = await replace(nextPdf);
        expect(changed.statusCode).toBe(201);
        expect(changed.json().version).toBe(2);
        expect((await get(overview)).json().pending).toBe(1);
        expect((await get(pending)).json().total).toBe(1);
        const second = changed.json().id;
        expect((await replace(nextPdf)).statusCode).toBe(409);
        expect((await post(issues + '/' + first.id + '/withdraw')).statusCode).toBe(409);
        for (const suffix of ['', '/preview', '/download']) {
          expect((await get(original + suffix, admin)).statusCode).toBe(404);
        }
        expect((await post(original + '/acknowledge', admin)).statusCode).toBe(404);
        for (const headers of [admin, other]) {
          expect((await get(companyFiles, headers)).json()).toMatchObject({
            total: 1, items: [{ id: second, receipt: { version: 2, readAt: null } }],
          });
          expect((await get(inbox + '/' + second + '/download', headers)).rawPayload).toEqual(nextPdf);
        }
        const withdrawal = issues + '/' + second + '/withdraw';
        expect((await post(withdrawal, admin)).statusCode).toBe(403);
        expect((await post(withdrawal)).statusCode).toBe(200);
        expect((await get(companyFiles, admin)).json().total).toBe(0);
        expect((await get(inbox + '/' + second + '/preview', other)).statusCode).toBe(404);
        expect((await post(inbox + '/' + second + '/acknowledge', admin)).statusCode).toBe(404);
        const archive = '/platform/knowledge/issues/' + first.id + '/download';
        expect((await get(archive, admin)).statusCode).toBe(403);
        expect((await get(archive)).rawPayload).toEqual(PDF_CONTENT);
        const state = (await get(issues)).json();
        expect(state.versions).toMatchObject([
          { version: 2, endKind: 'withdrawn' },
          { version: 1, endKind: 'replaced', recipients: [{ tenantId: a, readAt }] },
        ]);
        await db.query('UPDATE tenants SET is_active=false WHERE id=$1', [b]);
        const resend = { ...payload, revision: state.revision, latestId: second };
        expect((await post(issues, platform, { ...resend, tenantIds: [a, b] })).statusCode).toBe(409);
        expect((await post(issues, platform, resend)).json().version).toBe(3);
        expect((await get(companyFiles, admin)).json().items[0].receipt.readAt).toBeNull();
      });
    });

    it('同版补发保留原回执，未确认公司按期跟进，确认、停用和撤回会移出待办', async () => {
      await withHarness('delivery', async ({ app, db, fixture }) => {
        const a = fixture.tenantA.tenantId;
        const b = fixture.tenantB.tenantId;
        const userId = fixture.users.platformAdmin.id;
        const token = await loginToken(app, fixture.users.platformAdmin.phone);
        const platform = auth(token);
        const first = auth(await loginToken(app, fixture.tenantA.ownerPhone), a);
        const second = auth(await loginToken(app, fixture.users.otherTenantAdmin.phone), b);
        const get = (url: string, headers = platform) => app.inject({ method: 'GET', url, headers });
        const post = (url: string, payload: Record<string,unknown>, headers = platform) =>
          app.inject({ method: 'POST', url, headers, payload });
        const root = '/platform/knowledge/files';
        const created = await upload(app, { token, url: root, folderCode: 'kb276' });
        const issues = root + '/' + created.body.id + '/issues';
        const { revision,today } = (await get(issues)).json();
        const publish = { latestId: null,revision,tenantIds: [a],replace: false };
        expect((await post(issues,{ ...publish,dueOn: '2001-01-01' })).statusCode).toBe(409);
        const { id } = (await post(issues,{ ...publish,dueOn: today })).json();
        const delivery = issues + '/' + id + '/delivery';
        const inbox = '/company/knowledge/files/' + id;
        const overview = '/platform/home/overview';
        expect((await get(inbox,first)).json().receipt).toMatchObject({ dueOn: today,overdue: false });
        const readAt = (await post(inbox+'/acknowledge',{},first)).json().receipt.readAt;
        expect(new Date(readAt).toISOString()).toBe(readAt);
        const add = { action: 'supplement', tenantIds: [b], dueOn: '2099-01-01' };
        const role = async (name: string) => db.query(
          'UPDATE users SET platform_role=$2,platform_revision=gen_random_uuid() WHERE id=$1',[userId,name]);
        await role('billing');
        expect((await post(delivery,add)).statusCode).toBe(403);
        expect((await get(root+'?folder=issued')).statusCode).toBe(403);
        await role('knowledge');
        expect((await post(delivery,add,first)).statusCode).toBe(403);
        expect((await post(delivery,{ ...add,tenantIds: [a,b] })).statusCode).toBe(409);
        expect((await get(inbox,second)).statusCode).toBe(404);
        const added = await Promise.all([post(delivery,add),post(delivery,add)]);
        expect(added.map((item) => item.statusCode).sort()).toEqual([200,409]);
        expect((await get(inbox,first)).json().receipt).toMatchObject({ readAt,dueOn: today });
        expect((await get(inbox,second)).json().receipt).toMatchObject({ readAt: null,version: 1,dueOn: add.dueOn });
        expect((await get(root+'?folder=issued&tenantId='+a)).json().items[0].issue.confirmed).toBe(true);
        expect((await get(root+'?folder=pending&tenantId='+a)).json().total).toBe(0);
        const pendingB = (await get(root+'?folder=pending&tenantId='+b)).json();
        expect(pendingB.total).toBe(1);
        expect(pendingB.items[0].issue).toMatchObject({ dueOn: add.dueOn,reviewOn: null,confirmed: false });
        const due = root+'?folder=follow';
        expect((await get(due)).json().total).toBe(0);
        await db.query("UPDATE platform_knowledge_recipients SET due_on=$2::date-1 WHERE issue_id=$1",[id,today]);
        expect((await get(overview)).json()).toMatchObject({ pending: 1,receiptDue: 1 });
        expect((await get(due)).json().total).toBe(1);
        const follow = { action: 'follow',tenantId: b,revision: null,note: '测试-联系确认',reviewOn: '2099-01-01' };
        expect((await post(delivery,{ ...follow,tenantId: a })).statusCode).toBe(409);
        expect((await post(delivery,{ ...follow,reviewOn: today })).statusCode).toBe(409);
        await db.query('UPDATE tenants SET is_active=false WHERE id=$1',[b]);
        expect((await get(overview)).json().pending).toBe(0);
        expect((await post(delivery,follow)).statusCode).toBe(409);
        await db.query('UPDATE tenants SET is_active=true WHERE id=$1',[b]);
        expect((await post(delivery,follow)).statusCode).toBe(200);
        expect((await post(delivery,follow)).statusCode).toBe(409);
        expect((await get(due)).json().total).toBe(0);
        expect((await get(overview)).json().pending).toBe(1);
        expect((await get(root+'?folder=pending')).json().items[0].issue.reviewOn).toBe(follow.reviewOn);
        const history = (await get(issues)).json().versions;
        expect(history).toHaveLength(1);
        const sent = history[0].recipients.find((row: {tenantId: string}) => row.tenantId===b);
        expect(sent.followups).toMatchObject([{ note: follow.note,reviewOn: follow.reviewOn }]);
        expect((await get(inbox,second)).json().receipt.followups).toBeUndefined();
        await db.query('UPDATE platform_knowledge_followups SET review_on=$1 WHERE id=$2',[today,sent.followups[0].id]);
        expect((await get(due)).json().total).toBe(1);
        expect((await post(inbox+'/acknowledge',{},second)).statusCode).toBe(200);
        expect((await get(due)).json().total).toBe(0);
        expect((await post(delivery,{ ...follow,revision: sent.followups[0].id })).statusCode).toBe(409);
        expect((await post(issues+'/'+id+'/withdraw',{})).statusCode).toBe(200);
        expect((await post(delivery,add)).statusCode).toBe(409);
        expect((await get(root+'?folder=issued')).json().total).toBe(0);
      });
    });

    it('验收 1：平台管理员七目录、上传/列表/详情/预览/下载内容一致、删除与分表存放', async () => {
      await withHarness('platform_crud', async ({ app, db, fixture }) => {
        const token = await loginToken(app, fixture.users.platformAdmin.phone);

        const folders = await app.inject({
          method: 'GET',
          url: '/platform/knowledge/folders',
          headers: auth(token),
        });
        expect(folders.statusCode).toBe(200);
        const folderBody = json<{
          folders: { code: string; name: string; count: number; readOnly: boolean }[];
        }>(folders);
        expect(folderBody.folders.map((item) => ({ code: item.code, name: item.name }))).toEqual([
          ...PLATFORM_FOLDERS,
        ]);
        expect(folderBody.folders.every((item) => item.readOnly === false)).toBe(true);
        expect(folderBody.folders.every((item) => item.count === 0)).toBe(true);

        const created = await upload(app, {
          token,
          url: '/platform/knowledge/files',
          folderCode: 'kb270',
          fileName: '演示-国标规范汇编（测试）',
        });
        expect(created.statusCode).toBe(201);
        expect(created.body.folderCode).toBe('kb270');
        expect(created.body.folderName).toBe('平台知识库（国标）');
        expect(created.body.fileName).toBe('演示-国标规范汇编（测试）');
        expect(created.body.publication).toBe('kb_normal');
        expect(created.body.canDelete).toBe(true);
        const fileId = String(created.body.id);

        const row = await db.query<{ folder_code: string; storage_key: string }>(
          `SELECT folder_code, storage_key FROM platform_knowledge_files WHERE id = $1`,
          [fileId],
        );
        expect(row.rows[0]?.folder_code).toBe('kb270');
        expect(row.rows[0]?.storage_key.startsWith('platform/kb/')).toBe(true);
        expect(await countPlatformFiles(db)).toBe(1);
        expect(await countDocumentFiles(db)).toBe(0);

        const listed = await app.inject({
          method: 'GET',
          url: '/platform/knowledge/files?folder=kb270&page=1&pageSize=10',
          headers: auth(token),
        });
        expect(listed.statusCode).toBe(200);
        expect(json<{ total: number; items: { id: string }[] }>(listed).total).toBe(1);
        expect(json<{ items: { id: string }[] }>(listed).items[0]?.id).toBe(fileId);

        const detail = await app.inject({
          method: 'GET',
          url: `/platform/knowledge/files/${fileId}`,
          headers: auth(token),
        });
        expect(detail.statusCode).toBe(200);
        expect(json<{ id: string; downloadCount: number; uploadedByName: string }>(detail)).toMatchObject({
          id: fileId,
          downloadCount: 0,
        });
        expect(json<{ uploadedByName: string }>(detail).uploadedByName).toContain('平台管理员');

        const downloaded = await app.inject({
          method: 'GET',
          url: `/platform/knowledge/files/${fileId}/download`,
          headers: auth(token),
        });
        expect(downloaded.statusCode).toBe(200);
        expect(downloaded.headers['content-disposition']).toContain('attachment');
        expect(downloaded.headers['content-disposition']).toContain("filename*=UTF-8''");
        expect(downloaded.headers['x-content-type-options']).toBe('nosniff');
        expect(downloaded.rawPayload.equals(PDF_CONTENT)).toBe(true);

        const previewed = await app.inject({
          method: 'GET',
          url: `/platform/knowledge/files/${fileId}/preview`,
          headers: auth(token),
        });
        expect(previewed.statusCode).toBe(200);
        expect(previewed.headers['content-disposition']).toContain('inline');
        expect(previewed.headers['content-security-policy']).toBe('sandbox');
        expect(previewed.rawPayload.equals(PDF_CONTENT)).toBe(true);

        const after = await app.inject({
          method: 'GET',
          url: `/platform/knowledge/files/${fileId}`,
          headers: auth(token),
        });
        expect(json<{ downloadCount: number }>(after).downloadCount).toBe(1);

        const second = await upload(app, {
          token,
          url: '/platform/knowledge/files',
          folderCode: 'kb276',
          fileName: '演示-平台规范库（测试）',
        });
        expect(second.statusCode).toBe(201);
        const secondId = String(second.body.id);
        const deleted = await app.inject({
          method: 'DELETE',
          url: `/platform/knowledge/files/${secondId}`,
          headers: auth(token),
        });
        expect(deleted.statusCode).toBe(204);
        const deletedDetail = await app.inject({
          method: 'GET',
          url: `/platform/knowledge/files/${secondId}`,
          headers: auth(token),
        });
        expect(deletedDetail.statusCode).toBe(404);
        expect(json<{ message: string }>(deletedDetail).message).toBe('文件不存在');
        expect(await countPlatformFiles(db)).toBe(1);
      });
    });

    it('验收 2：筛选按 UTC+8 日期、文件名 % 与 _ 按字面匹配、分页', async () => {
      await withHarness('filters', async ({ app, db, fixture }) => {
        const token = await loginToken(app, fixture.users.platformAdmin.phone);
        const percentId = await insertPlatformFile(db, {
          uploaderUserId: fixture.users.platformAdmin.id,
          folderCode: 'kb270',
          fileName: '演示-进度100%完成（测试）',
        });
        const underscoreId = await insertPlatformFile(db, {
          uploaderUserId: fixture.users.platformAdmin.id,
          folderCode: 'kb270',
          fileName: '演示-下划线_文件（测试）',
        });
        await insertPlatformFile(db, {
          uploaderUserId: fixture.users.platformAdmin.id,
          folderCode: 'kb270',
          fileName: '演示-旧日期文件（测试）',
          createdAt: '2026-01-01T02:00:00Z',
        });

        const percent = await app.inject({
          method: 'GET',
          url: '/platform/knowledge/files?folder=kb270&keyword=%25&page=1&pageSize=50',
          headers: auth(token),
        });
        expect(percent.statusCode).toBe(200);
        expect(json<{ total: number; items: { id: string }[] }>(percent).total).toBe(1);
        expect(json<{ items: { id: string }[] }>(percent).items[0]?.id).toBe(percentId);

        const underscore = await app.inject({
          method: 'GET',
          url: '/platform/knowledge/files?folder=kb270&keyword=_&page=1&pageSize=50',
          headers: auth(token),
        });
        expect(json<{ total: number; items: { id: string }[] }>(underscore).total).toBe(1);
        expect(json<{ items: { id: string }[] }>(underscore).items[0]?.id).toBe(underscoreId);

        const ranged = await app.inject({
          method: 'GET',
          url: '/platform/knowledge/files?folder=kb270&from=2026-03-01&to=2026-03-02&page=1&pageSize=50',
          headers: auth(token),
        });
        expect(json<{ total: number }>(ranged).total).toBe(2);

        const paged = await app.inject({
          method: 'GET',
          url: '/platform/knowledge/files?folder=kb270&page=2&pageSize=2',
          headers: auth(token),
        });
        expect(paged.statusCode).toBe(200);
        expect(json<{ total: number; items: unknown[] }>(paged).total).toBe(3);
        expect(json<{ items: unknown[] }>(paged).items).toHaveLength(1);

        const invalidPage = await app.inject({
          method: 'GET',
          url: '/platform/knowledge/files?folder=kb270&page=0',
          headers: auth(token),
        });
        expect(invalidPage.statusCode).toBe(400);
        expect(json<{ code: string; message: string }>(invalidPage)).toMatchObject({
          code: 'INVALID_REQUEST',
          message: '有字段未填写或格式错误！',
        });
      });
    });

    it('验收 3：双向权限——非平台 401/403，公司只读平台下发文件、不能删除平台文件', async () => {
      await withHarness('permissions', async ({ app, db, fixture }) => {
        const tenantId = fixture.tenantA.tenantId;
        const platformToken = await loginToken(app, fixture.users.platformAdmin.phone);
        const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
        const plainToken = await loginToken(app, fixture.users.plainUser.phone);
        const readonlyToken = await loginToken(app, fixture.users.readonlyInspector.phone);
        const specialToken = await loginToken(app, fixture.users.specialUser.phone);
        const externalToken = await loginToken(app, fixture.users.extContractor.phone);
        // 非主公司管理员：同一租户下把演示成员改为 company_admin，验证「主/非主」都不能写平台库。
        await db.query(
          `UPDATE tenant_members
           SET role_id = (SELECT id FROM roles WHERE code = 'company_admin')
           WHERE tenant_id = $1 AND user_id = $2`,
          [tenantId, fixture.users.multi.id],
        );
        const nonOwnerAdminToken = await loginToken(app, fixture.users.multi.phone);

        const created = await upload(app, {
          token: platformToken,
          url: '/platform/knowledge/files',
          folderCode: 'kb270',
          fileName: '演示-平台下发国标（测试）',
        });
        expect(created.statusCode).toBe(201);
        const platformFileId = String(created.body.id);

        const anonymous = await app.inject({
          method: 'GET',
          url: '/platform/knowledge/folders',
        });
        expect(anonymous.statusCode).toBe(401);

        for (const [label, token] of Object.entries({
          ownerAdmin: ownerToken,
          nonOwnerAdmin: nonOwnerAdminToken,
          special: specialToken,
          plain: plainToken,
          readonly: readonlyToken,
          external: externalToken,
        })) {
          const list = await app.inject({
            method: 'GET',
            url: '/platform/knowledge/files?folder=kb270&page=1&pageSize=10',
            headers: auth(token),
          });
          expect(list.statusCode, label).toBe(403);
          const write = await upload(app, {
            token,
            url: '/platform/knowledge/files',
            folderCode: 'kb270',
          });
          expect(write.statusCode, label).toBe(403);
          const remove = await app.inject({
            method: 'DELETE',
            url: `/platform/knowledge/files/${platformFileId}`,
            headers: auth(token),
          });
          expect(remove.statusCode, label).toBe(403);
        }

        const companyFolders = await app.inject({
          method: 'GET',
          url: '/company/knowledge/folders',
          headers: auth(ownerToken, tenantId),
        });
        expect(companyFolders.statusCode).toBe(200);
        const platformFolder = json<{ folders: { code: string; count: number; readOnly: boolean }[] }>(
          companyFolders,
        ).folders.find((item) => item.code === 'kb270');
        expect(platformFolder?.count).toBe(1);
        expect(platformFolder?.readOnly).toBe(true);

        for (const token of [ownerToken, nonOwnerAdminToken, specialToken, plainToken, readonlyToken]) {
          const listed = await app.inject({
            method: 'GET',
            url: '/company/knowledge/files?folder=kb270&page=1&pageSize=10',
            headers: auth(token, tenantId),
          });
          expect(listed.statusCode).toBe(200);
          const item = json<{ total: number; items: { id: string; canDelete: boolean }[] }>(
            listed,
          ).items.find((row) => row.id === platformFileId);
          expect(item?.canDelete).toBe(false);

          const detail = await app.inject({
            method: 'GET',
            url: `/company/knowledge/files/${platformFileId}`,
            headers: auth(token, tenantId),
          });
          expect(detail.statusCode).toBe(200);
          expect(json<{ canDelete: boolean; folderCode: string }>(detail)).toMatchObject({
            canDelete: false,
            folderCode: 'kb270',
          });

          const downloaded = await app.inject({
            method: 'GET',
            url: `/company/knowledge/files/${platformFileId}/download`,
            headers: auth(token, tenantId),
          });
          expect(downloaded.statusCode).toBe(200);
          expect(downloaded.rawPayload.equals(PDF_CONTENT)).toBe(true);

          const previewed = await app.inject({
            method: 'GET',
            url: `/company/knowledge/files/${platformFileId}/preview`,
            headers: auth(token, tenantId),
          });
          expect(previewed.statusCode).toBe(200);
          expect(previewed.rawPayload.equals(PDF_CONTENT)).toBe(true);
        }

        const companyDelete = await app.inject({
          method: 'DELETE',
          url: `/company/knowledge/files/${platformFileId}`,
          headers: auth(ownerToken, tenantId),
        });
        expect(companyDelete.statusCode).toBe(403);

        const platformStillThere = await app.inject({
          method: 'GET',
          url: `/platform/knowledge/files/${platformFileId}`,
          headers: auth(platformToken),
        });
        expect(platformStillThere.statusCode).toBe(200);
        expect(await countPlatformFiles(db)).toBe(1);

        const companyUploadPlatformFolder = await upload(app, {
          token: ownerToken,
          tenantId,
          url: '/company/knowledge/files',
          folderCode: 'kb270',
        });
        expect(companyUploadPlatformFolder.statusCode).toBe(400);
        expect(companyUploadPlatformFolder.body.code).toBe('INVALID_REQUEST');

        const platformWritesCompany = await upload(app, {
          token: platformToken,
          tenantId,
          url: '/company/knowledge/files',
          folderCode: 'kb274',
        });
        expect(platformWritesCompany.statusCode).toBe(403);
      });
    });

    it('验收 4：平台上传采用知识库白名单并保留文件头/包结构校验', async () => {
      await withHarness('file_types', async ({ app, fixture }) => {
        const token = await loginToken(app, fixture.users.platformAdmin.phone);
        const base = { token, url: '/platform/knowledge/files', folderCode: 'kb270' };

        const missingFile = buildMultipart(
          [
            ['folderCode', 'kb270'],
            ['fileName', '演示-平台未选择文件（测试）'],
          ],
          [],
        );
        const missingFileResponse = await app.inject({
          method: 'POST',
          url: base.url,
          headers: { ...auth(token), ...missingFile.headers },
          payload: missingFile.payload,
        });
        expect(missingFileResponse.statusCode).toBe(400);
        expect(json<{ code: string; message: string }>(missingFileResponse)).toMatchObject({
          code: 'INVALID_REQUEST',
          message: '请选择文件',
        });

        const script = await upload(app, {
          ...base,
          file: { name: '演示-页面脚本（测试）.js', content: Buffer.from('alert("演示（测试）")', 'utf8') },
        });
        expect(script.statusCode).toBe(400);
        expect(script.body.code).toBe('FILE_TYPE_NOT_ALLOWED');

        const html = await upload(app, {
          ...base,
          file: {
            name: '演示-网页（测试）.html',
            content: Buffer.from('<html><body>演示（测试）</body></html>', 'utf8'),
          },
        });
        expect(html.statusCode).toBe(400);
        expect(html.body.code).toBe('FILE_TYPE_NOT_ALLOWED');

        const executable = await upload(app, {
          ...base,
          file: { name: '演示-程序（测试）.exe', content: Buffer.from('MZ', 'ascii') },
        });
        expect(executable.statusCode).toBe(400);
        expect(executable.body.code).toBe('FILE_TYPE_NOT_ALLOWED');

        const fakePdf = await upload(app, {
          ...base,
          file: { name: '演示-伪造PDF（测试）.pdf', content: Buffer.from('not a pdf', 'utf8') },
        });
        expect(fakePdf.statusCode).toBe(400);
        expect(fakePdf.body.code).toBe('FILE_TYPE_NOT_ALLOWED');
        expect(fakePdf.body.message).toBe('文件内容与扩展名不符');

        const text = await upload(app, {
          ...base,
          file: { name: '演示-平台文本（测试）.txt', content: Buffer.from('演示文本（测试）', 'utf8') },
        });
        expect(text.statusCode).toBe(201);

        const empty = await upload(app, {
          ...base,
          file: { name: '演示-空文件（测试）.pdf', content: Buffer.alloc(0) },
        });
        expect(empty.statusCode).toBe(400);
        expect(empty.body.code).toBe('INVALID_REQUEST');
      });
    });

    it('验收 5：跨租户公司私有文件隔离不变；平台下发文件对所有公司只读可见', async () => {
      await withHarness('cross_tenant', async ({ app, db, fixture }) => {
        const tenantA = fixture.tenantA.tenantId;
        const tenantB = fixture.tenantB.tenantId;
        const tokenA = await loginToken(app, fixture.tenantA.ownerPhone);
        const tokenB = await loginToken(app, fixture.users.otherTenantAdmin.phone);
        const platformToken = await loginToken(app, fixture.users.platformAdmin.phone);

        const companyFileA = randomUUID();
        await db.query(
          `INSERT INTO document_files
             (id, tenant_id, scope_kind, project_id, folder_code, file_name, original_name,
              extension, mime_type, size_bytes, sha256, storage_key, publication, keywords,
              uploaded_by_user_id)
           VALUES ($1, $2, 'tenant', NULL, 'kb272', '演示-甲公司知识（测试）',
                   '演示-甲公司知识（测试）.pdf', 'pdf', 'application/pdf', 9, $3, $4,
                   'kb_normal', '{}', $5)`,
          [companyFileA, tenantA, 'b'.repeat(64), `${tenantA}/kb/${companyFileA}`, fixture.tenantA.ownerUserId],
        );

        const foreignDetail = await app.inject({
          method: 'GET',
          url: `/company/knowledge/files/${companyFileA}`,
          headers: auth(tokenB, tenantB),
        });
        expect(foreignDetail.statusCode).toBe(404);
        expect(json<{ message: string }>(foreignDetail).message).toBe('文件不存在');
        const foreignDownload = await app.inject({
          method: 'GET',
          url: `/company/knowledge/files/${companyFileA}/download`,
          headers: auth(tokenB, tenantB),
        });
        expect(foreignDownload.statusCode).toBe(404);

        const created = await upload(app, {
          token: platformToken,
          url: '/platform/knowledge/files',
          folderCode: 'kb270',
          fileName: '演示-全公司下发（测试）',
        });
        expect(created.statusCode).toBe(201);
        const platformFileId = String(created.body.id);

        for (const [token, tenantId] of [
          [tokenA, tenantA],
          [tokenB, tenantB],
        ] as const) {
          const detail = await app.inject({
            method: 'GET',
            url: `/company/knowledge/files/${platformFileId}`,
            headers: auth(token, tenantId),
          });
          expect(detail.statusCode).toBe(200);
          expect(json<{ folderCode: string }>(detail).folderCode).toBe('kb270');
        }
      });
    });

    it('验收 6：整家公司停用后旧令牌不能读 kb270；乙公司重新登录仍可读', async () => {
      await withHarness('tenant_deactivated_kb270', async ({ app, db, fixture }) => {
        const tenantA = fixture.tenantA.tenantId;
        const tenantB = fixture.tenantB.tenantId;
        const platformToken = await loginToken(app, fixture.users.platformAdmin.phone);

        // 造数：平台下发到 kb270 的文件（真实落盘，预览/下载校验内容）。
        const created = await upload(app, {
          token: platformToken,
          url: '/platform/knowledge/files',
          folderCode: 'kb270',
          fileName: '（测试）F-88 停用后不可读国标文件',
        });
        expect(created.statusCode).toBe(201);
        const platformFileId = String(created.body.id);

        // 造数：同属甲、乙两家公司的普通成员账号，用户与两条成员关系均启用。
        const sharedUser = await createUser(db, {
          phone: nextUniqueTestPhone(),
          displayName: '（测试）F-88 跨公司知识库成员',
          passwordHash: await hashPassword(ACCESS_TEST_PASSWORD),
        });
        const companyUserRoleId = await findRoleIdByCode(db, 'company_user');
        await addTenantMember(db, tScope(tenantA), {
          userId: sharedUser.id,
          kind: 'staff',
          roleId: companyUserRoleId,
        });
        await addTenantMember(db, tScope(tenantB), {
          userId: sharedUser.id,
          kind: 'staff',
          roleId: companyUserRoleId,
        });

        const readPaths = [
          { label: '列表', url: '/company/knowledge/files?folder=kb270&page=1&pageSize=10' },
          { label: '详情', url: `/company/knowledge/files/${platformFileId}` },
          { label: '预览', url: `/company/knowledge/files/${platformFileId}/preview` },
          { label: '下载', url: `/company/knowledge/files/${platformFileId}/download` },
        ] as const;

        async function expectKnowledgeReadable(
          token: string,
          tenantId: string,
          phase: string,
        ): Promise<void> {
          const list = await app.inject({
            method: 'GET',
            url: readPaths[0].url,
            headers: auth(token, tenantId),
          });
          expect(list.statusCode, `${phase}-列表`).toBe(200);
          const listBody = json<{
            total: number;
            items: { id: string; folderCode: string; canDelete: boolean }[];
          }>(list);
          expect(listBody.total, `${phase}-列表总数`).toBe(1);
          const listed = listBody.items.find((item) => item.id === platformFileId);
          expect(listed?.folderCode, `${phase}-列表目录`).toBe('kb270');
          expect(listed?.canDelete, `${phase}-列表不可删`).toBe(false);

          const detail = await app.inject({
            method: 'GET',
            url: readPaths[1].url,
            headers: auth(token, tenantId),
          });
          expect(detail.statusCode, `${phase}-详情`).toBe(200);
          expect(json<{ id: string; folderCode: string; canDelete: boolean }>(detail)).toMatchObject({
            id: platformFileId,
            folderCode: 'kb270',
            canDelete: false,
          });

          const preview = await app.inject({
            method: 'GET',
            url: readPaths[2].url,
            headers: auth(token, tenantId),
          });
          expect(preview.statusCode, `${phase}-预览`).toBe(200);
          expect(preview.headers['content-disposition'], `${phase}-预览内联`).toContain('inline');
          expect(preview.rawPayload.equals(PDF_CONTENT), `${phase}-预览内容`).toBe(true);

          const download = await app.inject({
            method: 'GET',
            url: readPaths[3].url,
            headers: auth(token, tenantId),
          });
          expect(download.statusCode, `${phase}-下载`).toBe(200);
          expect(download.headers['content-disposition'], `${phase}-下载附件`).toContain(
            'attachment',
          );
          expect(download.rawPayload.equals(PDF_CONTENT), `${phase}-下载内容`).toBe(true);
        }

        async function expectTenantState(input: {
          readonly tenantId: string;
          readonly userActive: boolean;
          readonly memberActive: boolean;
          readonly tenantActive: boolean;
        }): Promise<void> {
          const result = await db.query<{
            user_active: boolean;
            member_active: boolean;
            tenant_active: boolean;
          }>(
            `SELECT u.is_active AS user_active, m.is_active AS member_active,
                    t.is_active AS tenant_active
             FROM users u
             INNER JOIN tenant_members m ON m.user_id = u.id AND m.tenant_id = $2
             INNER JOIN tenants t ON t.id = m.tenant_id
             WHERE u.id = $1`,
            [sharedUser.id, input.tenantId],
          );
          expect(result.rows[0]).toEqual({
            user_active: input.userActive,
            member_active: input.memberActive,
            tenant_active: input.tenantActive,
          });
        }

        const oldToken = await loginToken(app, sharedUser.phone);

        // 停用前：旧会话持甲公司租户头，四条读路径全部 200。
        await expectTenantState({
          tenantId: tenantA,
          userActive: true,
          memberActive: true,
          tenantActive: true,
        });
        await expectKnowledgeReadable(oldToken, tenantA, '停用前甲公司');

        // 平台停用甲公司。
        const deactivated = await app.inject({
          method: 'POST',
          url: `/platform/tenants/${tenantA}/deactivate`,
          headers: auth(platformToken),
        });
        expect(deactivated.statusCode).toBe(200);
        expect(json<{ isActive: boolean }>(deactivated).isActive).toBe(false);

        // 停用只关公司，用户与甲公司成员关系仍启用，排除「成员被停用」造成的拒绝。
        await expectTenantState({
          tenantId: tenantA,
          userActive: true,
          memberActive: true,
          tenantActive: false,
        });

        // 停用前签发的旧令牌已被吊销：带甲公司租户头也不能读，四条路径统一 401。
        for (const { label, url } of readPaths) {
          const denied = await app.inject({
            method: 'GET',
            url,
            headers: auth(oldToken, tenantA),
          });
          expect(denied.statusCode, `停用后旧令牌-${label}`).toBe(401);
          expect(json<{ code: string }>(denied).code, `停用后旧令牌-${label}`).toBe(
            'UNAUTHENTICATED',
          );
        }

        // 仍启用的乙公司可重新登录，乙租户头下四条读路径仍 200。
        const reloginToken = await loginToken(app, sharedUser.phone);
        expect(reloginToken).not.toBe(oldToken);
        const me = await app.inject({
          method: 'GET',
          url: '/auth/me',
          headers: auth(reloginToken),
        });
        expect(me.statusCode).toBe(200);
        expect(
          json<{ tenants: { tenantId: string }[] }>(me).tenants.map((item) => item.tenantId),
        ).toEqual([tenantB]);
        await expectKnowledgeReadable(reloginToken, tenantB, '停用后乙公司');

        // 反向：即使新令牌带已停用甲公司的租户头，也必须 403，不能读平台下发文件。
        for (const { label, url } of readPaths) {
          const denied = await app.inject({
            method: 'GET',
            url,
            headers: auth(reloginToken, tenantA),
          });
          expect(denied.statusCode, `停用后甲公司租户头-${label}`).toBe(403);
          expect(json<{ code: string }>(denied).code, `停用后甲公司租户头-${label}`).toBe(
            'FORBIDDEN',
          );
        }

        // 清理平台下发文件；用户与成员关系由 withHarness 的 schema 回滚统一清理。
        const cleaned = await app.inject({
          method: 'DELETE',
          url: `/platform/knowledge/files/${platformFileId}`,
          headers: auth(platformToken),
        });
        expect(cleaned.statusCode).toBe(204);
        expect(await countPlatformFiles(db)).toBe(0);
      });
    });
  });
});