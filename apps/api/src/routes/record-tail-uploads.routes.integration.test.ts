/**
 * F-65 每日记录公共尾部「上传文件 / 上传图片 / 水印内容」集成用例（真实数据库）。
 *
 * 覆盖验收表 1～10：保存回显、编辑增删、数量上限、文件类型与大小、无编辑权限拒绝、
 * 他人/别项目/槽位不符 id 回滚、双向权限与跨项目跨公司隔离、删除记录级联、
 * 水印长度与空串、暂存清理与孤儿清理。验收 11 由 F-56/F-61/F-64 原有用例保证。
 */

import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { findProjectById } from '../data/projects.ts';
import { addProjectMember } from '../data/project-members.ts';
import { findRecordAttachmentById } from '../data/record-attachments.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import { findActiveTenantMemberForUser } from '../data/tenant-access.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import { type DatabaseSuite, registerDatabaseSuite, runCli } from '../db/test-support.ts';
import {
  DEFAULT_FILE_BATCH_MAX_BYTES,
  DEFAULT_FILE_MAX_BYTES,
  type ApiEnv,
} from '../env.ts';
import { readStoredFile } from '../files/storage.ts';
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


const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PDF = Buffer.from('%PDF-1.4\n演示文件（测试）', 'utf8');
const DOC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const EXE = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
const WATERMARK = '演示水印（测试）';

type Slot = 'contact_form_image' | 'notice_image' | 'record_file' | 'record_image';

interface AttachmentBody {
  readonly id: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly code?: string;
}

interface RecordBody {
  readonly id: string;
  readonly files: AttachmentBody[];
  readonly images: AttachmentBody[];
  readonly watermark: string | null;
  readonly notice: { readonly images: AttachmentBody[] } | null;
  readonly code?: string;
}

interface Context {
  readonly db: Db;
  readonly app: ReturnType<typeof buildApp>['app'];
  readonly fixture: AccessFixture;
  readonly storageDir: string;
  readonly url: string;
  readonly token: {
    readonly adminA: string;
    readonly adminB: string;
    readonly chief: string;
    readonly inspector: string;
    readonly extAuthority: string;
    readonly extOwner: string;
    readonly extContractor: string;
  };
}

const RECORD_PAYLOAD = {
  groupCode: 'construction',
  subType: 'environment',
  recordDate: '2026-04-01',
  content: { weatherOk: true },
  action: 'draft',
};

function recordsPath(projectId: string): string {
  return `/projects/${projectId}/records`;
}

function attachmentsPath(projectId: string, suffix = ''): string {
  return `/projects/${projectId}/record-attachments${suffix}`;
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function multipart(file: { readonly fileName: string; readonly content: Buffer }) {
  const boundary = `----mengine-f65-${randomUUID()}`;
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
    if (entry.isDirectory()) files.push(...(await listFiles(child)));
    else files.push(child);
  }
  return files;
}

async function withApp(
  database: DatabaseSuite,
  suffix: string,
  fn: (context: Context) => Promise<void>,
  options: { readonly fileMaxBytes?: number; readonly wrapDb?: (db: Db) => Db } = {},
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  const storageDir = await mkdtemp(path.join(tmpdir(), `mengine-f65-${suffix}-`));
  const db = createDb(url);
  const handle = buildApp({
    env: {
      ...BASE_ENV,
      FILE_STORAGE_DIR: storageDir,
      ...(options.fileMaxBytes === undefined ? {} : { FILE_MAX_BYTES: options.fileMaxBytes }),
    },
    db: options.wrapDb?.(db) ?? db,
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
    expect((await findProjectById(db, tScope(tenantAId), fixture.tenantA.projectAId))?.status).toBe('in_progress');
    expect((await findProjectById(db, tScope(tenantAId), fixture.tenantA.projectBId))?.status).toBe('in_progress');
    expect((await findProjectById(db, tScope(fixture.tenantB.tenantId), fixture.tenantB.projectId))?.status).toBe('in_progress');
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
        extAuthority: await loginToken(handle.app, fixture.users.extAuthority.phone),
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
  projectId: string,
  slot: Slot,
  fileName: string,
  content: Buffer,
): Promise<AttachmentBody> {
  const { payload, headers } = multipart({ fileName, content });
  const response = await ctx.app.inject({
    method: 'POST',
    url: `${attachmentsPath(projectId)}?slot=${slot}`,
    headers: { ...auth(token), ...headers },
    payload,
  });
  expect(response.statusCode).toBe(201);
  return response.json<AttachmentBody>();
}

async function createRecord(
  ctx: Context,
  token: string,
  projectId: string,
  payload: Record<string, unknown>,
): Promise<RecordBody> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: recordsPath(projectId),
    headers: auth(token),
    payload,
  });
  expect(response.statusCode).toBe(201);
  return response.json<RecordBody>();
}

async function getRecord(
  ctx: Context,
  token: string,
  projectId: string,
  recordId: string,
): Promise<RecordBody> {
  const response = await ctx.app.inject({
    method: 'GET',
    url: `${recordsPath(projectId)}/${recordId}`,
    headers: auth(token),
  });
  expect(response.statusCode).toBe(200);
  return response.json<RecordBody>();
}

async function countAttachments(db: Db, projectId: string): Promise<number> {
  const result = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM record_attachments WHERE project_id = $1`,
    [projectId],
  );
  return result.rows[0]?.total ?? 0;
}

describe('F-65 每日记录尾部附件', () => {
  registerDatabaseSuite('记录尾部上传与保存', (database: DatabaseSuite) => {
    it('微信相机逐张上传保留原图，同批次同序号只保存一次，预览只返回水印图', async () => {
      await withApp(database, 'mobile_photo', async (ctx) => {
        const { inspector, chief, extContractor } = ctx.token;
        const { projectAId } = ctx.fixture.tenantA;
        const url = `/projects/${projectAId}/site-photos`;
        const id = randomUUID();
        const { createCanvas } = await import('@napi-rs/canvas');
        const image = createCanvas(360, 240);
        const original = await image.encode('png');
        const uploadOne = async (token: string, position: number, bytes: Buffer, capturedAt?: string) => {
          const form = new FormData();
          form.append('metadata', JSON.stringify({
            id, position, category: 'photo', part: '测试部位', subject: '',
            ...(capturedAt ? { source: 'camera', capturedAt, location: '测试-部位' } : { source: 'album' }),
          }));
          form.append('original', new Blob([new Uint8Array(bytes)]), 'sample.png');
          const body = new Response(form);
          return ctx.app.inject({
            method: 'POST', url: url + '/single', payload: Buffer.from(await body.arrayBuffer()),
            headers: { ...auth(token), 'content-type': body.headers.get('content-type')! },
          });
        };
        expect((await uploadOne(extContractor, 0, original)).statusCode).toBe(403);
        const saved = await uploadOne(inspector, 0, original);
        expect(saved.statusCode).toBe(201);
        const photoId = saved.json<{ id: string }>().id;
        expect((await uploadOne(inspector, 0, original)).json().id).toBe(photoId);
        image.getContext('2d').fillRect(0, 0, 100, 100);
        const different = await image.encode('png');
        expect((await uploadOne(inspector, 0, different)).statusCode).toBe(409);
        expect((await uploadOne(inspector, 1, different)).statusCode).toBe(201);
        const read = (token: string, suffix: string) => ctx.app.inject({
          method: 'GET', url: url + suffix, headers: auth(token),
        });
        const photos = await ctx.db.query<{
          id: string; position: number; source: string; location: string; weather: string; original_storage_key: string;
        }>(
          `SELECT id,position,source,location,weather,original_storage_key FROM site_photos
           WHERE project_id=$1 AND batch_id=$2 ORDER BY position`,
          [projectAId, id],
        );
        expect(photos.rows.map((item) => item.position)).toEqual([0, 1]);
        expect(photos.rows[0]).toMatchObject({ id: photoId, source: 'album', weather: '', location: '' });
        await ctx.db.query(
          `INSERT INTO project_weather
             (tenant_id, project_id, record_date, weather, wind_power, maximum_temperature,
              minimum_temperature, created_by_user_id)
           VALUES ($1, $2, '2025-01-02', '阴', 1, 10, 5, $3)`,
          [ctx.fixture.tenantA.tenantId, projectAId, ctx.fixture.users.chief.id],
        );
        expect((await uploadOne(inspector, 2, original, '2025-01-01T17:00:00Z')).statusCode).toBe(201);
        expect((await uploadOne(inspector, 3, original, '2025-01-01T15:00:00Z')).statusCode).toBe(201);
        const resumed = await ctx.db.query<{ weather: string }>(
          'SELECT weather FROM site_photos WHERE project_id=$1 AND batch_id=$2 AND position >= 2 ORDER BY position',
          [projectAId, id],
        );
        expect(resumed.rows.map(row => row.weather)).toEqual(['阴 5～10℃ 风力1级', '']);
        expect(await readStoredFile(ctx.storageDir, photos.rows[0]!.original_storage_key)).toEqual(original);
        for (const token of [inspector, chief]) {
          expect((await read(token, '')).statusCode).toBe(404);
          expect((await read(token, '?forRecord=construction.environment')).statusCode).toBe(404);
          expect((await read(token, '/' + photoId + '?original=1')).statusCode).toBe(400);
        }
        expect((await read(chief, '/' + photoId)).statusCode).toBe(404);
        const marked = await read(inspector, '/' + photoId);
        expect(marked.headers['content-type']).toBe('image/jpeg');
        expect(marked.rawPayload.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
        const attach = (token: string) => ctx.app.inject({
          method: 'POST', url: url + '/selection', headers: auth(token),
          payload: { ids: [photoId], action: 'attach' },
        });
        expect((await attach(extContractor)).statusCode).toBe(403);
        expect((await attach(chief)).statusCode).toBe(409);
        const attached = await attach(inspector);
        expect(attached.statusCode).toBe(200);
        const stagedId = attached.json().images[0].id;
        expect((await attach(inspector)).json().images[0].id).toBe(stagedId);
        expect((await read(inspector, '/' + photoId)).rawPayload).toEqual(marked.rawPayload);
        expect(await readStoredFile(ctx.storageDir, photos.rows[0]!.original_storage_key)).toEqual(original);
      });
    });

    it('相机重复上传和取消填表后可重新带入，提交前后按项目和角色限制水印图预览', async () => {
      await withApp(database, 'site_photos', async (ctx) => {
        const { inspector, chief, extContractor } = ctx.token;
        const { projectAId, projectBId } = ctx.fixture.tenantA;
        const url = `/projects/${projectAId}/site-photos`;
        const form = new FormData();
        form.append('metadata', JSON.stringify({
          id: randomUUID(), category: 'inspection.safety', part: '测试-一层', subject: '测试-巡查',
          photos: [{ source: 'camera', capturedAt: '2026-04-01T02:00:00Z', location: '' }],
        }));
        form.append('original', new Blob([JPG]), 'original.jpg');
        form.append('marked', new Blob([JPG, '测试-水印']), 'marked.jpg');
        const body = new Response(form);
        const payload = Buffer.from(await body.arrayBuffer());
        const save = (token: string) => ctx.app.inject({
          method: 'POST', url, payload,
          headers: { ...auth(token), 'content-type': body.headers.get('content-type')! },
        });
        expect((await save(extContractor)).statusCode).toBe(403);
        const saved = await save(inspector);
        expect(saved.statusCode).toBe(201);
        const { ids } = saved.json<{ ids: string[] }>();
        expect(ids).toHaveLength(1);
        expect((await save(inspector)).json().ids).toEqual(ids);

        const read = (token: string, path: string) => ctx.app.inject({ method: 'GET', url: path, headers: auth(token) });
        const preview = `${url}/${ids[0]}`;
        const marked = Buffer.concat([JPG, Buffer.from('测试-水印')]);
        expect((await read(inspector, preview)).rawPayload).toEqual(marked);
        expect((await read(chief, preview)).statusCode).toBe(404);
        expect((await read(chief, `/projects/${projectBId}/site-photos/${ids[0]}`)).statusCode).toBe(404);
        const attach = (token: string) => ctx.app.inject({
          method: 'POST', url: url + '/selection', headers: auth(token), payload: { ids, action: 'attach' },
        });
        expect((await attach(chief)).statusCode).toBe(409);
        const first = (await attach(inspector)).json().images[0].id;
        expect((await attach(inspector)).json().images[0].id).toBe(first);
        const cancel = await ctx.app.inject({
          method: 'DELETE', url: attachmentsPath(projectAId, '/' + first), headers: auth(inspector),
        });
        expect(cancel.statusCode).toBe(204);
        expect((await read(inspector, preview)).rawPayload).toEqual(marked);
        const second = (await attach(inspector)).json().images[0].id;
        expect(second).not.toBe(first);
        const record = await createRecord(ctx, inspector, projectAId, {
          groupCode: 'inspection', subType: 'safety', recordDate: '2026-04-01', action: 'submit', imageIds: [second],
          content: {
            inspectionPart: '测试-一层', workName: '测试-巡查', inspectionContent: '测试-内容',
            issues: '测试-情况', rectification: '测试-整改',
          },
        });
        const submitted = await getRecord(ctx, chief, projectAId, record.id);
        expect(submitted.images.map((image) => image.id)).toEqual([second]);
        const overview = await ctx.app.inject({
          method: 'GET', url: '/projects/' + projectAId + '/records/overview', headers: auth(chief),
        });
        expect(overview.json().items).toContainEqual(expect.objectContaining({ id: record.id, coverId: second }));
        expect((await attach(inspector)).statusCode).toBe(409);
        expect((await read(chief, preview)).rawPayload).toEqual(marked);
      });
    });

    it('进度照片只按拍摄人确认上传至当前项目，旧操作不能改写或删除照片', async () => {
      await withApp(database, 'progress_photo', async (ctx) => {
        const { inspector, chief, extContractor } = ctx.token;
        const { projectAId } = ctx.fixture.tenantA;
        const url = `/projects/${projectAId}/site-photos`;
        const selection = url + '/selection';
        const read = (path: string) => ctx.app.inject({ method: 'GET', url: path, headers: auth(inspector) });
        const previous = { category: 'photo', part: '', subject: '' };
        const scene = { category: 'inspection.safety', part: '测试-一层', subject: '测试-巡查' };
        const capture = { source: 'camera', capturedAt: '2026-04-01T02:00:00Z', location: '测试-原位置' };
        const form = new FormData();
        form.append('metadata', JSON.stringify({ id: randomUUID(), ...previous, photos: [capture, capture] }));
        const marked = Buffer.concat([JPG, Buffer.from('测试-进度水印')]);
        for (let i = 0; i < 2; i++) {
          form.append('original', new Blob([JPG]), 'original.jpg');
          form.append('marked', new Blob([marked]), 'marked.jpg');
        }
        const body = new Response(form);
        const saved = await ctx.app.inject({
          method: 'POST', url, payload: Buffer.from(await body.arrayBuffer()),
          headers: { ...auth(inspector), 'content-type': body.headers.get('content-type')! },
        });
        expect(saved.statusCode).toBe(201);
        const [first, other] = saved.json().ids;
        const edit = { ids: [first], action: 'attach', previous, scene };
        for (const payload of [edit, { ids: [first], action: 'discard' }]) {
          const res = await ctx.app.inject({ method: 'POST', url: selection, headers: auth(inspector), payload });
          expect(res.statusCode).toBe(400);
        }
        const changes = new FormData();
        changes.append('metadata', JSON.stringify(edit));
        changes.append(first, new Blob([JPG]), 'marked.jpg');
        const replacement = new Response(changes);
        const rejected = await ctx.app.inject({
          method: 'POST', url: selection, payload: Buffer.from(await replacement.arrayBuffer()),
          headers: { ...auth(inspector), 'content-type': replacement.headers.get('content-type')! },
        });
        expect(rejected.statusCode).toBe(400);
        expect((await read(url + '/' + first)).rawPayload).toEqual(marked);
        expect((await read(url + '/' + other)).rawPayload).toEqual(marked);
        const homePhotos = async (token: string, pid = projectAId) => {
          const home = await ctx.app.inject({ method: 'GET', url: `/projects/${pid}/home`, headers: auth(token) });
          expect(home.statusCode).toBe(200);
          return home.json().photos;
        };
        const archive = (token: string) => ctx.app.inject({
          method: 'POST', url: selection, headers: auth(token), payload: { ids: [other], action: 'archive' },
        });
        expect((await archive(extContractor)).statusCode).toBe(403);
        expect((await archive(chief)).statusCode).toBe(409);
        expect(await homePhotos(chief)).toEqual([]);
        expect((await archive(inspector)).statusCode).toBe(200);
        expect((await archive(inspector)).statusCode).toBe(200);
        const archived = await ctx.db.query<{ id: string; archive_id: string; folder_code: string }>(
          `SELECT p.id, p.archive_id, f.folder_code FROM site_photos p
           JOIN document_files f ON f.id=p.archive_id AND f.tenant_id=p.tenant_id AND f.project_id=p.project_id
           WHERE p.project_id=$1`,
          [projectAId],
        );
        expect(archived.rows).toHaveLength(1);
        expect(archived.rows[0]).toMatchObject({ id: other, folder_code: 'f21' });
        const archiveId = archived.rows[0]!.archive_id;
        expect(await homePhotos(chief)).toEqual([expect.objectContaining({ id: archiveId })]);
        expect((await read(`/projects/${projectAId}/archive/files/${archiveId}/preview`)).rawPayload).toEqual(marked);
        expect(await homePhotos(ctx.token.extOwner)).toEqual([]);
        expect(await homePhotos(chief, ctx.fixture.tenantA.projectBId)).toEqual([]);
      });
    });

    it('水印照片按报验和检查的实际附件栏保存，只有指定栏目产生归档副本', async () => {
      await withApp(database, 'site_photo_fields', async (ctx) => {
        const { inspector, chief, extContractor } = ctx.token;
        const { projectAId } = ctx.fixture.tenantA;
        const url = `/projects/${projectAId}/site-photos`;
        const uploadBatch = async (category: string, fieldCode = '', count = 1) => {
          const form = new FormData();
          const capture = { source: 'camera', capturedAt: '2026-04-01T02:00:00Z', location: '' };
          form.append('metadata', JSON.stringify({
            id: randomUUID(), category, fieldCode, part: '测试-桥面', subject: '测试-检查',
            extra: '测试-附加项', photos: Array(count).fill(capture),
          }));
          for (let index = 0; index < count; index++) {
            form.append('original', new Blob([JPG]), 'original.jpg');
            form.append('marked', new Blob([JPG, '测试-现场-' + index]), 'marked.jpg');
          }
          const body = new Response(form);
          return ctx.app.inject({
            method: 'POST', url, payload: Buffer.from(await body.arrayBuffer()),
            headers: { ...auth(inspector), 'content-type': body.headers.get('content-type')! },
          });
        };
        const attach = (ids: string[], token = inspector) => ctx.app.inject({
          method: 'POST', url: url + '/selection', payload: { ids, action: 'attach' }, headers: auth(token),
        });
        const linkedPhotos = async (category: string) => {
          const result = await ctx.db.query<{
            field_code: string; daily_record_id: string; folder_code: string | null;
          }>(
            `SELECT p.field_code,a.daily_record_id,f.folder_code FROM site_photos p
             JOIN record_attachments a ON a.id=p.attachment_id AND a.project_id=p.project_id AND a.tenant_id=p.tenant_id
             LEFT JOIN document_files f ON f.source_record_attachment_id=a.id AND f.project_id=p.project_id AND f.tenant_id=p.tenant_id
             WHERE p.project_id=$1 AND p.category=$2 AND a.daily_record_id IS NOT NULL
             ORDER BY p.position`,
            [projectAId, category],
          );
          return result.rows;
        };

        const material = await uploadBatch('material_inspection.component', '', 5);
        expect(material.statusCode).toBe(201);
        const ids = material.json().ids;
        expect((await attach(ids, extContractor)).statusCode).toBe(403);
        expect((await attach(ids, chief)).statusCode).toBe(409);
        expect((await attach(ids)).statusCode).toBe(409);
        const selected = (await attach(ids.slice(0, 2))).json().images;
        const other = await upload(ctx, inspector, projectAId, 'record_file', '测试-原报验.pdf', PDF);
        const report = await createRecord(ctx, inspector, projectAId, {
          groupCode: 'material_inspection', subType: 'entry', recordDate: '2026-04-01', action: 'submit',
          fileIds: [other.id, selected[0].id, selected[1].id],
          content: {
            category: 'component', name: '测试-构件', usagePart: '测试-桥面', specification: '测试-型号',
            quantity: '2', unit: '件', meetsDesign: true, entryApproved: true,
            acceptor: '测试-验收人员', acceptedAt: '2026-04-01T11:00',
          },
        });
        expect(report.files).toHaveLength(3);
        expect(report.images).toEqual([]);
        const linked = await linkedPhotos('material_inspection.component');
        expect(linked).toHaveLength(2);
        expect(linked.map((row) => row.folder_code)).toEqual(['f75', 'f75']);
        expect(linked.map((row) => row.daily_record_id)).toEqual([report.id, report.id]);
        const unused = await ctx.db.query<{ id: string }>(
          'SELECT id FROM site_photos WHERE project_id=$1 AND attachment_id IS NULL ORDER BY position',
          [projectAId],
        );
        expect(unused.rows.map((row) => row.id)).toEqual(ids.slice(2));
        const invalidUpload = await ctx.app.inject({
          method: 'POST', url: url + '/selection', headers: auth(inspector),
          payload: { ids: [ids[2]], action: 'archive' },
        });
        expect(invalidUpload.statusCode).toBe(409);

        expect((await uploadBatch('check.external', 'spot_check_form')).statusCode).toBe(409);
        expect((await uploadBatch('check.migrant_worker', 'real_name_roster')).statusCode).toBe(400);
        const fieldImage = async (category: string, fieldCode: string) => {
          const batch = await uploadBatch(category, fieldCode);
          const result = await attach(batch.json().ids);
          expect(result.statusCode).toBe(200);
          return result.json().images[0].id;
        };
        const evidence = await fieldImage('check.external', 'external_check_record');
        const attendance = await fieldImage('check.external', 'sign_in_photos');
        await createRecord(ctx, inspector, projectAId, {
          groupCode: 'check', subType: 'external', action: 'submit', recordDate: '2026-04-01',
          content: {
            reason: '测试-检查', category: 'safety', checkUnit: '测试-单位', checkDate: '2026-04-01',
            record: '测试-外部检查记录', handling: '测试-处理情况',
          },
          formUploads: { external_check_record: [evidence], sign_in_photos: [attendance] },
        });
        const ledgerPhotos = (token: string, pid = projectAId) => ctx.app.inject({
          method: 'GET', url: `/projects/${pid}/ledgers/check/records?subType=external`, headers: auth(token),
        });
        const ledger = await ledgerPhotos(chief);
        expect(ledger.statusCode).toBe(200);
        expect(ledger.json().items[0].photos).toEqual([
          { id: evidence, field: 'external_check_record', eventId: null },
          { id: attendance, field: 'sign_in_photos', eventId: null },
        ]);
        expect((await ledgerPhotos(extContractor)).statusCode).toBe(403);
        const another = await ledgerPhotos(chief, ctx.fixture.tenantA.projectBId);
        expect(another.statusCode).toBe(200);
        expect(another.json().items).toEqual([]);

        const checks = await linkedPhotos('check.external');
        expect(checks).toHaveLength(2);
        expect(checks.find((row) => row.field_code === 'external_check_record')?.folder_code).toBe('f99');
        expect(checks.find((row) => row.field_code === 'sign_in_photos')?.folder_code).toBeNull();

        const spot = await fieldImage('check.migrant_worker', 'spot_check_form');
        await createRecord(ctx, inspector, projectAId, {
          groupCode: 'check', subType: 'migrant_worker', action: 'submit', recordDate: '2026-04-01',
          content: {
            inspector: '测试-检查人', checkDate: '2026-04-01', content: '测试-抽查',
            issues: '测试-问题', replied: false,
          },
          formUploads: { spot_check_form: [spot] },
        });
        const worker = await linkedPhotos('check.migrant_worker');
        expect(worker).toHaveLength(1);
        expect(worker[0]).toMatchObject({ field_code: 'spot_check_form', folder_code: null });
      });
    });

    it('月报栏目与整份附件分别保存，禁止混用期报栏目或认领其他成员的暂存件', async () => {
      await withApp(database, 'monthly_files', async (ctx) => {
        const pid = ctx.fixture.tenantA.projectAId;
        const { chief, inspector } = ctx.token;
        const first = await upload(ctx, chief, pid, 'record_file', '测试-进度.pdf', PDF);
        const tail = await upload(ctx, chief, pid, 'record_file', '测试-整份.pdf', PDF);
        const other = await upload(ctx, inspector, pid, 'record_file', '测试-他人.pdf', PDF);
        const url = `/projects/${pid}/monthly-reports`;
        const headers = auth(chief);
        const create = (fileSections: Record<string, string[]>) => ctx.app.inject({
          method: 'POST', url, headers,
          payload: {
            periodStart: '2026-12-01', periodEnd: '2026-12-31', action: 'draft',
            fileSections, fileIds: [tail.id],
          },
        });
        expect((await create({ periodQuality: [first.id] })).statusCode).toBe(400);
        expect((await create({ finishedProgress: [tail.id] })).statusCode).toBe(400);
        expect((await create({ finishedProgress: [other.id] })).statusCode).toBe(400);
        const fileSections = { finishedProgress: [first.id] };
        const draft = await create(fileSections);
        expect(draft.statusCode).toBe(201);
        const update = await ctx.app.inject({
          method: 'PATCH', url: `${url}/${draft.json().id}`, headers, payload: { fileIds: [] },
        });
        expect(update.statusCode).toBe(200);
        expect(update.json().fileSections).toEqual(fileSections);
        expect(update.json().files.map((file: { id: string }) => file.id)).toEqual([first.id]);
        const submit = await ctx.app.inject({
          method: 'PATCH', url: `${url}/${draft.json().id}`, headers,
          payload: { action: 'submit', supervisionEmphasis: '测试-进度工作' },
        });
        expect(submit.statusCode).toBe(200);
        const pending = await ctx.app.inject({
          method: 'GET', url: `/projects/${pid}/approvals/pending?targetType=monthly_report`, headers,
        });
        expect(pending.statusCode).toBe(200);
        expect(pending.json().items[0].fileSections).toEqual(fileSections);
        expect(pending.json().items[0].attachments[0].id).toBe(first.id);
      });
    });

    it('退回后换附件，审批人仍能下载旧版，普通成员不能下载旧版', async () => {
      await withApp(database, 'return_files', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const { chief, inspector } = ctx.token;
        const first = await upload(ctx, inspector, projectId, 'record_file', '测试-初稿.pdf', PDF);
        const payload = { ...RECORD_PAYLOAD, action: 'submit', fileIds: [first.id] };
        const record = await createRecord(ctx, inspector, projectId, payload);
        const returned = await ctx.app.inject({
          method: 'POST',
          url: `/projects/${projectId}/approvals/return`,
          headers: auth(chief),
          payload: { targetType: 'daily_record', id: record.id, reason: '测试-换附件', expectedStatus: 'submitted' },
        });
        expect(returned.statusCode).toBe(200);
        const revised = Buffer.concat([PDF, Buffer.from('测试-修改')]);
        const second = await upload(ctx, inspector, projectId, 'record_file', '测试-修正.pdf', revised);
        const submitted = await ctx.app.inject({
          method: 'PATCH',
          url: `${recordsPath(projectId)}/${record.id}`,
          headers: auth(inspector),
          payload: { ...payload, fileIds: [second.id] },
        });
        expect(submitted.statusCode).toBe(200);
        const download = (token: string, id: string) => ctx.app.inject({
          method: 'GET',
          url: attachmentsPath(projectId, `/${id}/download`),
          headers: auth(token),
        });
        expect((await download(chief, first.id)).rawPayload).toEqual(PDF);
        expect((await download(chief, second.id)).rawPayload).toEqual(revised);
        expect((await download(inspector, first.id)).statusCode).toBe(404);
      });
    });

    it('验收1：2 个 pdf、3 张 jpg 与水印保存后详情回显且库里转正', async () => {
      await withApp(database, 'create', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const file1 = await upload(ctx, ctx.token.inspector, projectId, 'record_file', '演示文件甲（测试）.pdf', PDF);
        const file2 = await upload(ctx, ctx.token.inspector, projectId, 'record_file', '演示文件乙（测试）.pdf', PDF);
        const images = [];
        for (const name of ['甲', '乙', '丙']) {
          images.push(await upload(ctx, ctx.token.inspector, projectId, 'record_image', `演示图片${name}（测试）.jpg`, JPG));
        }
        const created = await createRecord(ctx, ctx.token.inspector, projectId, {
          groupCode: 'inspection',
          subType: 'quality',
          recordDate: '2026-04-01',
          content: {
            inspectionPart: '演示巡视部位（测试）',
            workName: '演示工作（测试）',
            inspectionContent: '演示巡视内容（测试）',
            issues: '无问题（测试）',
            rectification: '无需整改（测试）',
          },
          action: 'draft',
          fileIds: [file1.id, file2.id],
          imageIds: images.map((image) => image.id),
          watermark: WATERMARK,
        });
        expect(created.files.map((file) => file.fileName)).toEqual([
          '演示文件甲（测试）.pdf',
          '演示文件乙（测试）.pdf',
        ]);
        expect(created.images).toHaveLength(3);
        expect(created.watermark).toBe(WATERMARK);

        const detail = await getRecord(ctx, ctx.token.inspector, projectId, created.id);
        expect(detail.files).toHaveLength(2);
        expect(detail.images.map((image) => image.fileName)).toEqual([
          '演示图片甲（测试）.jpg',
          '演示图片乙（测试）.jpg',
          '演示图片丙（测试）.jpg',
        ]);
        expect(detail.watermark).toBe(WATERMARK);

        const rows = await ctx.db.query<{
          slot: string; claimed_at: Date | null; daily_record_id: string | null; notice_contact_form_id: string | null;
        }>(`SELECT slot, claimed_at, daily_record_id, notice_contact_form_id
            FROM record_attachments WHERE project_id = $1 ORDER BY slot`, [projectId]);
        expect(rows.rows).toHaveLength(5);
        for (const row of rows.rows) {
          expect(row.claimed_at).not.toBeNull();
          expect(row.daily_record_id).toBe(created.id);
          expect(row.notice_contact_form_id).toBeNull();
        }
        expect(new Set(rows.rows.map((row) => row.slot))).toEqual(new Set(['record_file', 'record_image']));
      });
    });

    it('验收2：编辑删 1 个加 1 个文件；不传 imageIds 时图片不变', async () => {
      await withApp(database, 'edit', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const keep = await upload(ctx, ctx.token.chief, projectId, 'record_file', '演示保留（测试）.pdf', PDF);
        const drop = await upload(ctx, ctx.token.chief, projectId, 'record_file', '演示移除（测试）.pdf', PDF);
        const image = await upload(ctx, ctx.token.chief, projectId, 'record_image', '演示图片（测试）.jpg', JPG);
        const created = await createRecord(ctx, ctx.token.chief, projectId, {
          ...RECORD_PAYLOAD,
          fileIds: [keep.id, drop.id],
          imageIds: [image.id],
        });
        const added = await upload(ctx, ctx.token.chief, projectId, 'record_file', '演示新增（测试）.pdf', PDF);
        const response = await ctx.app.inject({
          method: 'PATCH',
          url: `${recordsPath(projectId)}/${created.id}`,
          headers: auth(ctx.token.chief),
          payload: {
            recordDate: RECORD_PAYLOAD.recordDate,
            content: RECORD_PAYLOAD.content,
            action: 'draft',
            fileIds: [keep.id, added.id],
          },
        });
        expect(response.statusCode).toBe(200);
        const body = response.json<RecordBody>();
        expect(body.files.map((file) => file.fileName)).toEqual([
          '演示保留（测试）.pdf',
          '演示新增（测试）.pdf',
        ]);
        expect(body.images.map((item) => item.id)).toEqual([image.id]);
        const dropped = await ctx.db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM record_attachments WHERE id = $1`, [drop.id]);
        expect(dropped.rows[0]?.total).toBe(0);
        expect(await countAttachments(ctx.db, projectId)).toBe(3);
      });
    });

    it('验收3/4：第 4 个文件被拒，10 张图片全部保存；改名 exe、超大、空文件 400/413 且无残留', async () => {
      await withApp(database, 'limits', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const fileIds: string[] = [];
        for (let index = 1; index <= 4; index += 1) {
          fileIds.push((await upload(ctx, ctx.token.chief, projectId, 'record_file', `演示文件${index}（测试）.pdf`, PDF)).id);
        }
        const tooManyFiles = await ctx.app.inject({
          method: 'POST', url: recordsPath(projectId), headers: auth(ctx.token.chief),
          payload: { ...RECORD_PAYLOAD, fileIds },
        });
        expect(tooManyFiles.statusCode).toBe(400);
        expect(tooManyFiles.json<{ code: string }>().code).toBe('RECORD_ATTACHMENT_LIMIT_EXCEEDED');

        const imageIds: string[] = [];
        for (let index = 1; index <= 10; index += 1) {
          imageIds.push((await upload(ctx, ctx.token.chief, projectId, 'record_image', `演示图片${index}（测试）.jpg`, JPG)).id);
        }
        const savedImages = await ctx.app.inject({
          method: 'POST', url: recordsPath(projectId), headers: auth(ctx.token.chief),
          payload: { ...RECORD_PAYLOAD, imageIds },
        });
        expect(savedImages.statusCode).toBe(201);
        expect(savedImages.json().images.map((image: { id: string }) => image.id)).toEqual(imageIds);

        const beforeRetries = (await listFiles(ctx.storageDir)).length;
        const renamedParts = multipart({ fileName: '演示改名（测试）.pdf', content: EXE });
        const renamed = await ctx.app.inject({
          method: 'POST',
          url: `${attachmentsPath(projectId)}?slot=record_file`,
          headers: { ...auth(ctx.token.chief), ...renamedParts.headers },
          payload: renamedParts.payload,
        });
        expect(renamed.statusCode).toBe(400);
        expect(renamed.json<{ code: string }>().code).toBe('FILE_TYPE_NOT_ALLOWED');
        const emptyParts = multipart({ fileName: '演示空文件（测试）.pdf', content: Buffer.alloc(0) });
        const empty = await ctx.app.inject({
          method: 'POST',
          url: `${attachmentsPath(projectId)}?slot=record_file`,
          headers: { ...auth(ctx.token.chief), ...emptyParts.headers },
          payload: emptyParts.payload,
        });
        expect(empty.statusCode).toBe(400);
        expect((await listFiles(ctx.storageDir)).length).toBe(beforeRetries);
      });
      await withApp(database, 'large', async (ctx) => {
        const { payload, headers } = multipart({ fileName: '演示超大（测试）.pdf', content: Buffer.concat([PDF, Buffer.alloc(2048, 0x20)]) });
        const oversized = await ctx.app.inject({
          method: 'POST',
          url: `${attachmentsPath(ctx.fixture.tenantA.projectAId)}?slot=record_file`,
          headers: { ...auth(ctx.token.chief), ...headers },
          payload,
        });
        expect(oversized.statusCode).toBe(413);
        expect(oversized.json<{ code: string }>().code).toBe('FILE_TOO_LARGE');
        expect(await listFiles(ctx.storageDir)).toEqual([]);
      }, { fileMaxBytes: 1024 });
    });

    it('验收5：无权修改他人已提交记录的人提交附件变化 403，附件不变', async () => {
      await withApp(database, 'permissions_edit', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const kept = await upload(ctx, ctx.token.inspector, projectId, 'record_file', '演示保留（测试）.pdf', PDF);
        const created = await createRecord(ctx, ctx.token.inspector, projectId, {
          ...RECORD_PAYLOAD,
          action: 'submit',
          fileIds: [kept.id],
        });
        const replacement = await upload(ctx, ctx.token.inspector, projectId, 'record_file', '演示替换（测试）.pdf', PDF);
        for (const [token, payload] of [
          [ctx.token.adminA, { fileIds: [replacement.id] }],
          [ctx.token.inspector, { fileIds: [replacement.id] }],
          [ctx.token.extAuthority, { fileIds: [replacement.id] }],
        ] as const) {
          const response = await ctx.app.inject({
            method: 'PATCH',
            url: `${recordsPath(projectId)}/${created.id}`,
            headers: auth(token),
            payload: {
              recordDate: RECORD_PAYLOAD.recordDate,
              content: RECORD_PAYLOAD.content,
              action: 'submit',
              ...payload,
            },
          });
          expect(response.statusCode).toBe(403);
        }
        const files = await ctx.db.query<{ file_name: string; claimed_at: Date | null }>(
          `SELECT file_name, claimed_at FROM record_attachments
           WHERE daily_record_id = $1 AND slot = 'record_file'`, [created.id]);
        expect(files.rows).toHaveLength(1);
        expect(files.rows[0]?.file_name).toBe('演示保留（测试）.pdf');
        const staged = await ctx.db.query<{ claimed_at: Date | null }>(
          `SELECT claimed_at FROM record_attachments WHERE id = $1`, [replacement.id]);
        expect(staged.rows[0]?.claimed_at).toBeNull();
      });
    });

    it('验收6：别人的暂存、别项目、槽位不符、别记录的 id 一律 400 且整笔回滚', async () => {
      await withApp(database, 'invalid_ids', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const projectB = ctx.fixture.tenantA.projectBId;
        const othersStaged = await upload(ctx, ctx.token.inspector, projectA, 'record_file', '演示他人暂存（测试）.pdf', PDF);
        const projectBFile = await upload(ctx, ctx.token.chief, projectB, 'record_file', '演示别项目（测试）.pdf', PDF);
        const noticeImage = await upload(ctx, ctx.token.chief, projectA, 'notice_image', '演示通知图片（测试）.jpg', JPG);
        const saved = await upload(ctx, ctx.token.chief, projectA, 'record_file', '演示别记录（测试）.pdf', PDF);
        const other = await createRecord(ctx, ctx.token.chief, projectA, { ...RECORD_PAYLOAD, fileIds: [saved.id] });
        expect(other.files).toHaveLength(1);

        for (const fileIds of [[othersStaged.id], [projectBFile.id], [saved.id]]) {
          const response = await ctx.app.inject({
            method: 'POST', url: recordsPath(projectA), headers: auth(ctx.token.chief),
            payload: { ...RECORD_PAYLOAD, fileIds },
          });
          expect(response.statusCode).toBe(400);
          expect(response.json<{ code: string }>().code).toBe('RECORD_ATTACHMENT_INVALID');
        }
        const wrongSlot = await ctx.app.inject({
          method: 'POST', url: recordsPath(projectA), headers: auth(ctx.token.chief),
          payload: { ...RECORD_PAYLOAD, imageIds: [noticeImage.id] },
        });
        expect(wrongSlot.statusCode).toBe(400);
        expect(wrongSlot.json<{ code: string }>().code).toBe('RECORD_ATTACHMENT_INVALID');
        const records = await ctx.db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM daily_records WHERE project_id = $1`, [projectA]);
        expect(records.rows[0]?.total).toBe(1);
        const staged = await ctx.db.query<{ claimed_at: Date | null }>(
          `SELECT claimed_at FROM record_attachments WHERE id = ANY($1::uuid[])`,
          [[othersStaged.id, projectBFile.id, noticeImage.id]]);
        for (const row of staged.rows) expect(row.claimed_at).toBeNull();
      });
    });

    it('验收7：有权限能看能下载，跨项目/跨公司直链 404，外部角色上传 403', async () => {
      await withApp(database, 'visibility', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const file = await upload(ctx, ctx.token.chief, projectA, 'record_file', '演示下载（测试）.pdf', PDF);
        const created = await createRecord(ctx, ctx.token.chief, projectA, { ...RECORD_PAYLOAD, action: 'submit', fileIds: [file.id] });
        for (const token of [ctx.token.inspector, ctx.token.chief]) {
          expect((await getRecord(ctx, token, projectA, created.id)).files[0]?.fileName).toBe('演示下载（测试）.pdf');
          const download = await ctx.app.inject({
            method: 'GET', url: attachmentsPath(projectA, `/${file.id}/download`), headers: auth(token),
          });
          expect(download.statusCode).toBe(200);
          expect(download.headers['content-type']).toBe('application/pdf');
          expect(download.headers['x-content-type-options']).toBe('nosniff');
          expect(String(download.headers['content-disposition']).startsWith('attachment;')).toBe(true);
        }
        const preview = await ctx.app.inject({
          method: 'GET', url: attachmentsPath(projectA, `/${file.id}/preview`), headers: auth(ctx.token.chief),
        });
        expect(preview.statusCode).toBe(200);
        expect(preview.headers['content-security-policy']).toBe('sandbox');

        // record_file 预览只开放 pdf/jpg：doc 只能下载。
        const doc = await upload(ctx, ctx.token.chief, projectA, 'record_file', '演示文档（测试）.doc', DOC);
        const docPreview = await ctx.app.inject({
          method: 'GET', url: attachmentsPath(projectA, `/${doc.id}/preview`), headers: auth(ctx.token.chief),
        });
        expect(docPreview.statusCode).toBe(400);
        expect(docPreview.json<{ code: string }>().code).toBe('PREVIEW_NOT_SUPPORTED');

        for (const [projectId, token] of [
          [ctx.fixture.tenantA.projectBId, ctx.token.chief],
          [ctx.fixture.tenantB.projectId, ctx.token.adminB],
        ] as const) {
          const hidden = await ctx.app.inject({
            method: 'GET', url: attachmentsPath(projectId, `/${file.id}/download`), headers: auth(token),
          });
          expect(hidden.statusCode).toBe(404);
          expect(hidden.json<{ code: string }>().code).toBe('RECORD_ATTACHMENT_NOT_FOUND');
        }
        expect(await findRecordAttachmentById(ctx.db, pScope(ctx.fixture.tenantB.tenantId, projectA), file.id)).toBeNull();
        expect(await findRecordAttachmentById(ctx.db, pScope(ctx.fixture.tenantA.tenantId, ctx.fixture.tenantA.projectBId), file.id)).toBeNull();
        expect(await findRecordAttachmentById(ctx.db, pScope(ctx.fixture.tenantA.tenantId, projectA), file.id)).toMatchObject({ id: file.id });

        for (const token of [ctx.token.extAuthority, ctx.token.extOwner, ctx.token.extContractor]) {
          const { payload, headers } = multipart({ fileName: '演示无权（测试）.pdf', content: PDF });
          const denied = await ctx.app.inject({
            method: 'POST',
            url: `${attachmentsPath(projectA)}?slot=record_file`,
            headers: { ...auth(token), ...headers },
            payload,
          });
          expect(denied.statusCode).toBe(403);
        }
      });
    });

    it('验收8：删除记录时尾部附件与 F-64 通知单图片一起级联删除', async () => {
      await withApp(database, 'cascade', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const file = await upload(ctx, ctx.token.chief, projectId, 'record_file', '演示文件（测试）.pdf', PDF);
        const image = await upload(ctx, ctx.token.chief, projectId, 'record_image', '演示图片（测试）.jpg', JPG);
        const noticeImage = await upload(ctx, ctx.token.chief, projectId, 'notice_image', '演示通知图片（测试）.jpg', JPG);
        const created = await createRecord(ctx, ctx.token.chief, projectId, {
          ...RECORD_PAYLOAD,
          fileIds: [file.id],
          imageIds: [image.id],
          notice: {
            processingTime: '2026-04-02',
            recipient: '演示施工单位（测试）',
            cc: null,
            reason: '演示通知事由（测试）',
            content: '演示通知内容（测试）',
            archive: false,
            isQuality: true,
            isSafety: false,
            imageIds: [noticeImage.id],
          },
        });
        expect(await countAttachments(ctx.db, projectId)).toBe(3);
        const deleted = await ctx.app.inject({
          method: 'POST', url: `${recordsPath(projectId)}/batch-delete`, headers: auth(ctx.token.chief),
          payload: { ids: [created.id] },
        });
        expect(deleted.statusCode).toBe(204);
        expect(await countAttachments(ctx.db, projectId)).toBe(0);
      });
    });

    it('验收9：水印 101 字 400；空串存 NULL；编辑不传时保持不变', async () => {
      await withApp(database, 'watermark', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const tooLong = await ctx.app.inject({
          method: 'POST', url: recordsPath(projectId), headers: auth(ctx.token.chief),
          payload: { ...RECORD_PAYLOAD, watermark: '演'.repeat(101) },
        });
        expect(tooLong.statusCode).toBe(400);
        expect(tooLong.json<{ code: string }>().code).toBe('INVALID_REQUEST');

        const blank = await createRecord(ctx, ctx.token.chief, projectId, { ...RECORD_PAYLOAD, watermark: '   ' });
        expect(blank.watermark).toBeNull();
        const stored = await ctx.db.query<{ watermark: string | null }>(
          `SELECT watermark FROM daily_records WHERE id = $1`, [blank.id]);
        expect(stored.rows[0]?.watermark).toBeNull();

        const withMark = await createRecord(ctx, ctx.token.chief, projectId, {
          ...RECORD_PAYLOAD, recordDate: '2026-04-05', watermark: WATERMARK,
        });
        const patch = await ctx.app.inject({
          method: 'PATCH', url: `${recordsPath(projectId)}/${withMark.id}`, headers: auth(ctx.token.chief),
          payload: { recordDate: '2026-04-05', content: RECORD_PAYLOAD.content, action: 'draft' },
        });
        expect(patch.statusCode).toBe(200);
        expect(patch.json<RecordBody>().watermark).toBe(WATERMARK);
      });
    });

    it('验收10：清理命令清掉过期的 record_file/record_image 暂存；孤儿清理不删已保存附件', async () => {
      await withApp(database, 'cleanup', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const fresh = await upload(ctx, ctx.token.chief, projectId, 'record_file', '演示新暂存（测试）.pdf', PDF);
        const expiredFile = await upload(ctx, ctx.token.chief, projectId, 'record_file', '演示过期文件（测试）.pdf', PDF);
        const expiredImage = await upload(ctx, ctx.token.chief, projectId, 'record_image', '演示过期图片（测试）.jpg', JPG);
        const kept = await upload(ctx, ctx.token.chief, projectId, 'record_file', '演示已保存（测试）.pdf', PDF);
        await createRecord(ctx, ctx.token.chief, projectId, { ...RECORD_PAYLOAD, fileIds: [kept.id] });
        await ctx.db.query(
          `UPDATE record_attachments SET created_at = NOW() - INTERVAL '25 hours' WHERE id = ANY($1::uuid[])`,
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
        const orphan = await runCli(['event:cleanup-attachments'], {
          DATABASE_URL: ctx.url, FILE_STORAGE_DIR: ctx.storageDir, APP_ENV: 'test',
        });
        expect(orphan.code).toBe(0);
        expect((await stat(path.join(ctx.storageDir, keyOf(kept.id)))).size).toBe(PDF.length);

        const cleanup = await runCli(['record:cleanup-uploads'], {
          DATABASE_URL: ctx.url, FILE_STORAGE_DIR: ctx.storageDir, APP_ENV: 'test',
        });
        expect(cleanup.code).toBe(0);
        expect(cleanup.output).toContain('已清理记录图片暂存 2 个');
        for (const id of [expiredFile.id, expiredImage.id]) {
          await expect(stat(path.join(ctx.storageDir, keyOf(id)))).rejects.toMatchObject({ code: 'ENOENT' });
        }
        expect((await stat(path.join(ctx.storageDir, keyOf(fresh.id)))).size).toBe(PDF.length);
        expect((await stat(path.join(ctx.storageDir, keyOf(kept.id)))).size).toBe(PDF.length);
      });
    });

    it('验收11：附件转正写入失败时整条记录回滚，暂存行保持未转正', async () => {
      let failed = false;
      const wrapDb = (base: Db): Db => {
        const wrap = (target: Db): Db => ({
          query: async (sql, params) => {
            if (!failed && sql.includes('UPDATE record_attachments')) {
              failed = true;
              throw new Error('测试注入：附件转正失败');
            }
            return target.query(sql, params);
          },
          transaction: (fn) => target.transaction((tx) => fn(wrap(tx))),
          close: () => target.close(),
        });
        return wrap(base);
      };
      await withApp(database, 'rollback', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const file = await upload(ctx, ctx.token.chief, projectId, 'record_file', '演示回滚（测试）.pdf', PDF);
        const response = await ctx.app.inject({
          method: 'POST', url: recordsPath(projectId), headers: auth(ctx.token.chief),
          payload: { ...RECORD_PAYLOAD, fileIds: [file.id] },
        });
        expect(response.statusCode).toBe(500);
        expect(failed).toBe(true);
        const records = await ctx.db.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM daily_records WHERE project_id = $1`, [projectId]);
        expect(records.rows[0]?.total).toBe(0);
        const staged = await ctx.db.query<{ claimed_at: Date | null }>(
          `SELECT claimed_at FROM record_attachments WHERE id = $1`, [file.id]);
        expect(staged.rows[0]?.claimed_at).toBeNull();
      }, { wrapDb });
    });
  });
});
