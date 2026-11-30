/**
 * F-50 危大工程接口集成用例。
 *
 * 覆盖：类型字典 8 类 47 条、双向权限、跨项目/跨公司隔离、列表筛选与页内序号、
 * 类别/条目与状态校验、附件归档到正确目录并出现在资料归档页、附件校验、事务回滚。
 */

import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { HAZARD_TYPES } from '../data/hazard-catalog.ts';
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
const CATEGORY_0_ITEM_2 =
  '开挖深度超过 5m(含 5m)的基坑(槽)的土方开挖、支护、降水工程，或超过 3m(含3m)但现场地质情况和周围环境较复杂的土质基坑、极破碎的软岩基坑以及极软岩基坑。';
const CATEGORY_1_ITEM_0 =
  '各类工具式模板工程:包括滑模、爬模、飞模、挂篮、隧道模等工程';

const PDF_CONTENT = Buffer.from('%PDF-1.4\n演示-危大方案内容（测试）\n%%EOF\n', 'utf8');

interface Harness {
  readonly app: AppHandle['app'];
  readonly db: Db;
  readonly fixture: AccessFixture;
  readonly logs: readonly string[];
  readonly storageDir: string;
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
  target: 'in_progress' | 'closed',
): Promise<void> {
  const chain = [
    { from: 'pending_approval', to: 'negotiating' },
    { from: 'negotiating', to: 'in_progress' },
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

function hazardBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    category: 0,
    content: CATEGORY_0_ITEM_0,
    part: '演示-基坑东侧（测试）',
    isSuperDanger: false,
    description: '演示-规模与工程特征描述（测试）',
    constructionPlanName: '演示-专项施工方案（测试）',
    approvalUnit: '演示-报审单位（测试）',
    approvalTime: '2026-03-02',
    reviewer: '测试-审核人（演示）',
    auditConclusion: '演示-审核结论（测试）',
    argumentSituation: '演示-专家论证情况（测试）',
    reviewStatus: '已签字审核（测试）',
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
  const boundary = `----mengine-f50-${randomUUID()}`;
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

async function uploadAttachment(
  app: AppHandle['app'],
  token: string,
  pid: string,
  uploadItem: string,
  file: MultipartFile = { name: '演示-危大方案（测试）.pdf', content: PDF_CONTENT },
): Promise<{ readonly statusCode: number; readonly body: Record<string, unknown> }> {
  const multipart = buildMultipart([['uploadItem', uploadItem]], file);
  const response = await app.inject({
    method: 'POST',
    url: `/projects/${pid}/hazards/attachments`,
    headers: { ...auth(token), ...multipart.headers },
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
}

async function insertFile(db: Db, input: InsertFileInput): Promise<string> {
  const id = randomUUID();
  await db.query(
    `INSERT INTO document_files
       (id, tenant_id, scope_kind, project_id, folder_code, file_name, original_name,
        extension, mime_type, size_bytes, sha256, storage_key, publication, keywords,
        uploaded_by_user_id, created_at)
     VALUES ($1, $2, 'project', $3, $4, $5, $6, 'pdf', 'application/pdf', 9, $7, $8,
             $9, '{}', $10, '2026-03-01T02:00:00Z')`,
    [
      id,
      input.tenantId,
      input.projectId,
      input.folderCode,
      `演示-资料-${id.slice(0, 6)}（测试）`,
      `演示-原文件-${id.slice(0, 6)}.pdf（测试）`,
      'a'.repeat(64),
      `${input.tenantId}/${input.projectId}/${id}`,
      input.publication ?? 'internal',
      input.uploaderUserId,
    ],
  );
  return id;
}

describe('F-50 危大工程接口', () => {
  registerDatabaseSuite('危大工程接口', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(tag: string, run: (harness: Harness) => Promise<void>): Promise<void> {
      const schema = `${config.schema}_${tag}`;
      const url = withSchema(config.migrationUrl, schema);
      expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
      const db = createDb(url);
      const storageDir = path.join(
        await mkdtemp(path.join(tmpdir(), `mengine-f50-${tag}-`)),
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
        // 跨项目用例需要同一人能在两个项目里管理危大工程；补一个总监成员，不改变原有公司/项目隔离。
        const chiefMemberId = await findMemberId(db, fixture.tenantA.tenantId, fixture.users.chief.id);
        await addProjectMember(db, pScope(fixture.tenantA.tenantId, fixture.tenantA.projectBId), {
          tenantMemberId: chiefMemberId,
          position: 'chief_supervisor',
        });
        await addProjectMember(db, pScope(fixture.tenantB.tenantId, fixture.tenantB.projectId), {
          tenantMemberId: tenantBMemberId,
          position: 'chief_supervisor',
        });
        await run({ app: handle.app, db, fixture, logs, storageDir });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await rm(path.dirname(storageDir), { recursive: true, force: true });
        await dropSchema(config.migrationUrl, schema);
      }
    }

    it('验收 1：字典 8 类 47 条与立达一致；有权限的角色能增改查与切换状态', async () => {
      await withHarness('crud', async ({ app, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const chief = await loginToken(app, fixture.users.chief.phone);

        const types = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/hazards/types`,
          headers: auth(chief),
        });
        expect(types.statusCode).toBe(200);
        const categories = json<{
          categories: {
            value: number;
            name: string;
            items: { content: string; isSuperDanger: boolean }[];
          }[];
        }>(types).categories;
        expect(categories).toHaveLength(8);
        expect(categories.reduce((sum, category) => sum + category.items.length, 0)).toBe(47);
        expect(
          categories.map((category) => ({
            value: category.value,
            name: category.name,
            items: category.items.map((item) => ({
              content: item.content,
              isSuperDanger: item.isSuperDanger,
            })),
          })),
        ).toEqual(
          HAZARD_TYPES.map((type) => ({
            value: type.value,
            name: type.name,
            items: type.children.map((item) => ({
              content: item.name,
              isSuperDanger: item.is_super_danger,
            })),
          })),
        );

        const created = await createHazard(app, chief, pid, hazardBody());
        expect(created.statusCode).toBe(201);
        expect(created.body.category).toBe(0);
        expect(created.body.categoryName).toBe('基坑工程');
        expect(created.body.content).toBe(CATEGORY_0_ITEM_0);
        expect(created.body.part).toBe('演示-基坑东侧（测试）');
        expect(created.body.isSuperDanger).toBe(false);
        expect(created.body.status).toBe(0);
        expect(created.body.isPass).toBeNull();
        expect(created.body.attachments).toEqual([]);
        const id = String(created.body.id);

        const list = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/hazards?page=1&pageSize=10`,
          headers: auth(chief),
        });
        expect(list.statusCode).toBe(200);
        const listed = json<{ items: Record<string, unknown>[]; total: number }>(list);
        expect(listed.total).toBe(1);
        expect(listed.items[0]).toMatchObject({
          id,
          index: 1,
          category: 0,
          categoryName: '基坑工程',
          content: CATEGORY_0_ITEM_0,
          part: '演示-基坑东侧（测试）',
          declarationDate: '2026-03-01',
          isSuperDanger: false,
          status: 0,
        });

        const updated = await app.inject({
          method: 'PUT',
          url: `/projects/${pid}/hazards/${id}`,
          headers: auth(chief),
          payload: hazardBody({
            part: '演示-基坑西侧（测试）',
            content: CATEGORY_0_ITEM_2,
            isSuperDanger: true,
            status: 1,
          }),
        });
        expect(updated.statusCode).toBe(200);
        const updatedBody = json<Record<string, unknown>>(updated);
        expect(updatedBody.part).toBe('演示-基坑西侧（测试）');
        expect(updatedBody.content).toBe(CATEGORY_0_ITEM_2);
        expect(updatedBody.isSuperDanger).toBe(true);
        expect(updatedBody.status).toBe(1);

        const patched = await app.inject({
          method: 'PATCH',
          url: `/projects/${pid}/hazards/${id}/status`,
          headers: auth(chief),
          payload: { status: 2 },
        });
        expect(patched.statusCode).toBe(200);
        expect(json<Record<string, unknown>>(patched).status).toBe(2);

        const detail = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/hazards/${id}`,
          headers: auth(chief),
        });
        expect(detail.statusCode).toBe(200);
        expect(json<Record<string, unknown>>(detail)).toMatchObject({
          id,
          part: '演示-基坑西侧（测试）',
          status: 2,
          reviewStatus: '已签字审核（测试）',
        });
      });
    });

    it('验收 2：双向权限——只读监理员能看不能改，外部单位没有 view 一律 403，未登录 401', async () => {
      await withHarness('permissions', async ({ app, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const chief = await loginToken(app, fixture.users.chief.phone);
        const created = await createHazard(app, chief, pid, hazardBody({ part: '演示-权限部位（测试）' }));
        expect(created.statusCode).toBe(201);
        const id = String(created.body.id);

        const inspector = await loginToken(app, fixture.users.inspectorStaff.phone);
        const inspectorList = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/hazards`,
          headers: auth(inspector),
        });
        expect(inspectorList.statusCode).toBe(200);
        expect(json<{ total: number }>(inspectorList).total).toBe(1);
        const inspectorDetail = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/hazards/${id}`,
          headers: auth(inspector),
        });
        expect(inspectorDetail.statusCode).toBe(200);
        expect(json<Record<string, unknown>>(inspectorDetail).part).toBe('演示-权限部位（测试）');

        const deniedCreate = await createHazard(app, inspector, pid, hazardBody());
        expect(deniedCreate.statusCode).toBe(403);
        expect(deniedCreate.body.code).toBe('FORBIDDEN');
        const deniedUpdate = await app.inject({
          method: 'PUT',
          url: `/projects/${pid}/hazards/${id}`,
          headers: auth(inspector),
          payload: hazardBody({ part: '演示-越权修改（测试）' }),
        });
        expect(deniedUpdate.statusCode).toBe(403);
        const deniedStatus = await app.inject({
          method: 'PATCH',
          url: `/projects/${pid}/hazards/${id}/status`,
          headers: auth(inspector),
          payload: { status: 1 },
        });
        expect(deniedStatus.statusCode).toBe(403);
        const deniedUpload = await uploadAttachment(app, inspector, pid, 'construction_plan');
        expect(deniedUpload.statusCode).toBe(403);

        for (const external of [fixture.users.extOwner, fixture.users.extContractor]) {
          const token = await loginToken(app, external.phone);
          const deniedList = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/hazards`,
            headers: auth(token),
          });
          expect(deniedList.statusCode).toBe(403);
          expect(json<Record<string, unknown>>(deniedList).code).toBe('FORBIDDEN');
          const deniedExternalCreate = await createHazard(app, token, pid, hazardBody());
          expect(deniedExternalCreate.statusCode).toBe(403);
        }

        const anonymous = await app.inject({ method: 'GET', url: `/projects/${pid}/hazards` });
        expect(anonymous.statusCode).toBe(401);
        expect(json<Record<string, unknown>>(anonymous).code).toBe('UNAUTHENTICATED');
      });
    });

    it('验收 3：跨项目与跨公司隔离，两个方向都看不到对方数据', async () => {
      await withHarness('isolation', async ({ app, fixture }) => {
        const projectA = fixture.tenantA.projectAId;
        const projectB = fixture.tenantA.projectBId;
        const chief = await loginToken(app, fixture.users.chief.phone);
        const tenantBAdmin = await loginToken(app, fixture.users.otherTenantAdmin.phone);

        const hazardA = await createHazard(app, chief, projectA, hazardBody({ part: '演示-甲项目部位（测试）' }));
        expect(hazardA.statusCode).toBe(201);
        const hazardB = await createHazard(app, chief, projectB, hazardBody({ part: '演示-乙项目部位（测试）' }));
        expect(hazardB.statusCode).toBe(201);
        const hazardOther = await createHazard(
          app,
          tenantBAdmin,
          fixture.tenantB.projectId,
          hazardBody({ part: '演示-他公司部位（测试）' }),
        );
        expect(hazardOther.statusCode).toBe(201);

        const listA = await app.inject({
          method: 'GET',
          url: `/projects/${projectA}/hazards`,
          headers: auth(chief),
        });
        expect(listA.statusCode).toBe(200);
        const itemsA = json<{ items: { id: string }[]; total: number }>(listA);
        expect(itemsA.total).toBe(1);
        expect(itemsA.items.map((item) => item.id)).toEqual([String(hazardA.body.id)]);

        const listB = await app.inject({
          method: 'GET',
          url: `/projects/${projectB}/hazards`,
          headers: auth(chief),
        });
        expect(listB.statusCode).toBe(200);
        const itemsB = json<{ items: { id: string }[]; total: number }>(listB);
        expect(itemsB.total).toBe(1);
        expect(itemsB.items.map((item) => item.id)).toEqual([String(hazardB.body.id)]);

        const crossProjectDetail = await app.inject({
          method: 'GET',
          url: `/projects/${projectB}/hazards/${String(hazardA.body.id)}`,
          headers: auth(chief),
        });
        expect(crossProjectDetail.statusCode).toBe(404);
        expect(json<Record<string, unknown>>(crossProjectDetail).code).toBe('HAZARD_NOT_FOUND');
        const reverseCrossProject = await app.inject({
          method: 'GET',
          url: `/projects/${projectA}/hazards/${String(hazardB.body.id)}`,
          headers: auth(chief),
        });
        expect(reverseCrossProject.statusCode).toBe(404);

        const companyBList = await app.inject({
          method: 'GET',
          url: `/projects/${fixture.tenantB.projectId}/hazards`,
          headers: auth(tenantBAdmin),
        });
        expect(companyBList.statusCode).toBe(200);
        const itemsOther = json<{ items: { id: string }[]; total: number }>(companyBList);
        expect(itemsOther.total).toBe(1);
        expect(itemsOther.items.map((item) => item.id)).toEqual([String(hazardOther.body.id)]);

        const bToA = await app.inject({
          method: 'GET',
          url: `/projects/${projectA}/hazards`,
          headers: auth(tenantBAdmin),
        });
        expect(bToA.statusCode).toBe(403);
        const aToB = await app.inject({
          method: 'GET',
          url: `/projects/${fixture.tenantB.projectId}/hazards`,
          headers: auth(chief),
        });
        expect(aToB.statusCode).toBe(403);
      });
    });

    it('验收 4：筛选与分页序号；类别/条目不匹配、状态非法、必填缺失都返回 400', async () => {
      await withHarness('validation', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const chief = await loginToken(app, fixture.users.chief.phone);

        for (const part of ['演示-序号一（测试）', '演示-序号二（测试）', '演示-序号三（测试）']) {
          const created = await createHazard(app, chief, pid, hazardBody({ part }));
          expect(created.statusCode).toBe(201);
        }
        const categoryOne = await createHazard(
          app,
          chief,
          pid,
          hazardBody({
            category: 1,
            content: CATEGORY_1_ITEM_0,
            part: '演示-模板工程部位（测试）',
          }),
        );
        expect(categoryOne.statusCode).toBe(201);

        const page1 = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/hazards?page=1&pageSize=2`,
          headers: auth(chief),
        });
        expect(page1.statusCode).toBe(200);
        const page1Body = json<{ items: { index: number }[]; total: number; page: number; pageSize: number }>(
          page1,
        );
        expect(page1Body.total).toBe(4);
        expect(page1Body.items.map((item) => item.index)).toEqual([1, 2]);
        const page2 = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/hazards?page=2&pageSize=2`,
          headers: auth(chief),
        });
        expect(json<{ items: { index: number }[] }>(page2).items.map((item) => item.index)).toEqual([3, 4]);

        const filtered = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/hazards?category=1&page=1&pageSize=10`,
          headers: auth(chief),
        });
        const filteredBody = json<{ items: { category: number; content: string; index: number }[]; total: number }>(
          filtered,
        );
        expect(filteredBody.total).toBe(1);
        expect(filteredBody.items[0]).toMatchObject({
          category: 1,
          content: CATEGORY_1_ITEM_0,
          index: 1,
        });

        const mismatch = await createHazard(app, chief, pid, hazardBody({ category: 1 }));
        expect(mismatch.statusCode).toBe(400);
        expect(mismatch.body.code).toBe('INVALID_REQUEST');
        const unknownCategory = await createHazard(app, chief, pid, hazardBody({ category: 99 }));
        expect(unknownCategory.statusCode).toBe(400);
        const missingPart = await createHazard(app, chief, pid, hazardBody({ part: '' }));
        expect(missingPart.statusCode).toBe(400);
        const badDate = await createHazard(app, chief, pid, hazardBody({ declarationDate: '2026-02-30' }));
        expect(badDate.statusCode).toBe(400);
        const badStatus = await createHazard(app, chief, pid, hazardBody({ status: 9 }));
        expect(badStatus.statusCode).toBe(400);

        const anyId = String(categoryOne.body.id);
        const badPatch = await app.inject({
          method: 'PATCH',
          url: `/projects/${pid}/hazards/${anyId}/status`,
          headers: auth(chief),
          payload: { status: 9 },
        });
        expect(badPatch.statusCode).toBe(400);
        expect(json<Record<string, unknown>>(badPatch).code).toBe('INVALID_REQUEST');

        const missing = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/hazards/${randomUUID()}`,
          headers: auth(chief),
        });
        expect(missing.statusCode).toBe(404);
        expect(json<Record<string, unknown>>(missing).code).toBe('HAZARD_NOT_FOUND');

        // 项目已结束后不允许再写，沿用每日记录/资料归档的项目状态口径。
        const ownerMemberId = await findMemberId(
          db,
          fixture.tenantA.tenantId,
          fixture.tenantA.ownerUserId,
        );
        await advanceTo(db, fixture.tenantA.tenantId, pid, ownerMemberId, 'closed');
        const closedCreate = await createHazard(app, chief, pid, hazardBody());
        expect(closedCreate.statusCode).toBe(409);
        expect(closedCreate.body.code).toBe('PROJECT_NOT_WRITABLE');
      });
    });

    it('验收 5：附件进入立达目录并能在归档页看到；跨目录、他项目、公开方式不符均拒绝', async () => {
      await withHarness('attachments', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const chief = await loginToken(app, fixture.users.chief.phone);
        const inspector = await loginToken(app, fixture.users.inspectorStaff.phone);

        const uploaded = await uploadAttachment(app, chief, pid, 'construction_plan');
        expect(uploaded.statusCode).toBe(201);
        expect(uploaded.body.uploadItem).toBe('construction_plan');
        expect(uploaded.body.extension).toBe('pdf');
        expect(uploaded.body.sizeBytes).toBe(PDF_CONTENT.length);
        const uploadedId = String(uploaded.body.id);

        const fileRow = await db.query<{
          folder_code: string;
          publication: string;
          uploaded_by_user_id: string;
        }>(`SELECT folder_code, publication, uploaded_by_user_id FROM document_files WHERE id = $1`, [
          uploadedId,
        ]);
        expect(fileRow.rows[0]).toEqual({
          folder_code: 'f209',
          publication: 'internal',
          uploaded_by_user_id: fixture.users.chief.id,
        });

        const archiveFiles = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/archive/files?folder=f209&page=1&pageSize=10`,
          headers: auth(inspector),
        });
        expect(archiveFiles.statusCode).toBe(200);
        const archiveItems = json<{ items: { id: string }[]; total: number }>(archiveFiles);
        expect(archiveItems.total).toBe(1);
        expect(archiveItems.items.map((item) => item.id)).toEqual([uploadedId]);

        const created = await createHazard(
          app,
          chief,
          pid,
          hazardBody({
            attachments: [
              { uploadItem: 'construction_plan', documentFileId: uploadedId },
            ],
          }),
        );
        expect(created.statusCode).toBe(201);
        const createdAttachments = created.body.attachments as Record<string, unknown>[];
        expect(createdAttachments).toHaveLength(1);
        expect(createdAttachments[0]).toMatchObject({
          uploadItem: 'construction_plan',
          fileId: uploadedId,
          extension: 'pdf',
        });
        const hazardId = String(created.body.id);

        const detail = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/hazards/${hazardId}`,
          headers: auth(inspector),
        });
        expect(detail.statusCode).toBe(200);
        expect((json<Record<string, unknown>>(detail).attachments as unknown[]).length).toBe(1);

        const otherFolderFile = await uploadAttachment(app, chief, pid, 'supervision_implementation_rules');
        expect(otherFolderFile.statusCode).toBe(201);
        const wrongFolder = await createHazard(
          app,
          chief,
          pid,
          hazardBody({
            part: '演示-跨目录附件（测试）',
            attachments: [
              { uploadItem: 'construction_plan', documentFileId: String(otherFolderFile.body.id) },
            ],
          }),
        );
        expect(wrongFolder.statusCode).toBe(400);
        expect(wrongFolder.body.code).toBe('INVALID_REQUEST');

        const projectBFile = await insertFile(db, {
          tenantId: fixture.tenantA.tenantId,
          projectId: fixture.tenantA.projectBId,
          uploaderUserId: fixture.users.chief.id,
          folderCode: 'f209',
        });
        const crossProjectFile = await createHazard(
          app,
          chief,
          pid,
          hazardBody({
            part: '演示-跨项目附件（测试）',
            attachments: [
              { uploadItem: 'construction_plan', documentFileId: projectBFile },
            ],
          }),
        );
        expect(crossProjectFile.statusCode).toBe(400);

        const publicFile = await insertFile(db, {
          tenantId: fixture.tenantA.tenantId,
          projectId: pid,
          uploaderUserId: fixture.users.chief.id,
          folderCode: 'f209',
          publication: 'public',
        });
        const publicAttachment = await createHazard(
          app,
          chief,
          pid,
          hazardBody({
            part: '演示-公开附件（测试）',
            attachments: [{ uploadItem: 'construction_plan', documentFileId: publicFile }],
          }),
        );
        expect(publicAttachment.statusCode).toBe(400);

        const disabledUpload = await uploadAttachment(app, chief, pid, 'owner_review');
        expect(disabledUpload.statusCode).toBe(400);
        expect(disabledUpload.body.code).toBe('INVALID_REQUEST');
        const unknownUpload = await uploadAttachment(app, chief, pid, 'unknown_item');
        expect(unknownUpload.statusCode).toBe(400);

        // 修改时替换附件：旧关联删除，新关联写入。
        const replacement = await uploadAttachment(app, chief, pid, 'construction_plan');
        expect(replacement.statusCode).toBe(201);
        const updated = await app.inject({
          method: 'PUT',
          url: `/projects/${pid}/hazards/${hazardId}`,
          headers: auth(chief),
          payload: hazardBody({
            attachments: [
              { uploadItem: 'construction_plan', documentFileId: String(replacement.body.id) },
            ],
          }),
        });
        expect(updated.statusCode).toBe(200);
        const updatedBody = json<Record<string, unknown>>(updated);
        const updatedAttachments = updatedBody.attachments as Record<string, unknown>[];
        expect(updatedAttachments).toHaveLength(1);
        expect(updatedAttachments[0]?.fileId).toBe(replacement.body.id);
        const linkRows = await db.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM hazard_attachments WHERE hazard_id = $1`,
          [hazardId],
        );
        expect(linkRows.rows[0]?.count).toBe(1);
      });
    });

    it('验收 6：新建/修改事务注入失败时整体回滚，记录与旧附件都不留半截', async () => {
      await withHarness('rollback', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const chief = await loginToken(app, fixture.users.chief.phone);
        const fileA = await uploadAttachment(app, chief, pid, 'construction_plan');
        expect(fileA.statusCode).toBe(201);
        const fileB = await uploadAttachment(app, chief, pid, 'construction_plan');
        expect(fileB.statusCode).toBe(201);

        const existing = await createHazard(
          app,
          chief,
          pid,
          hazardBody({
            part: '演示-回滚前记录（测试）',
            attachments: [{ uploadItem: 'construction_plan', documentFileId: String(fileA.body.id) }],
          }),
        );
        expect(existing.statusCode).toBe(201);
        const existingId = String(existing.body.id);

        await db.query(`
          CREATE OR REPLACE FUNCTION f50_fail_attachment() RETURNS trigger AS $$
          BEGIN
            IF NEW.document_file_id = '${String(fileB.body.id)}'::uuid THEN
              RAISE EXCEPTION '测试-注入附件写入失败';
            END IF;
            RETURN NEW;
          END;
          $$ LANGUAGE plpgsql`);
        await db.query(`
          CREATE TRIGGER f50_fail_attachment_trigger
          BEFORE INSERT ON hazard_attachments
          FOR EACH ROW EXECUTE FUNCTION f50_fail_attachment()`);

        try {
          const failedCreate = await createHazard(
            app,
            chief,
            pid,
            hazardBody({
              part: '演示-新建回滚记录（测试）',
              attachments: [{ uploadItem: 'construction_plan', documentFileId: String(fileB.body.id) }],
            }),
          );
          expect(failedCreate.statusCode).toBe(500);
          expect(failedCreate.body.code).toBe('INTERNAL_ERROR');
          const createdRows = await db.query<{ count: number }>(
            `SELECT count(*)::int AS count FROM hazard_projects
             WHERE tenant_id = $1 AND project_id = $2 AND part = '演示-新建回滚记录（测试）'`,
            [fixture.tenantA.tenantId, pid],
          );
          expect(createdRows.rows[0]?.count).toBe(0);

          const failedUpdate = await app.inject({
            method: 'PUT',
            url: `/projects/${pid}/hazards/${existingId}`,
            headers: auth(chief),
            payload: hazardBody({
              part: '演示-修改回滚后（测试）',
              attachments: [{ uploadItem: 'construction_plan', documentFileId: String(fileB.body.id) }],
            }),
          });
          expect(failedUpdate.statusCode).toBe(500);

          const detail = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/hazards/${existingId}`,
            headers: auth(chief),
          });
          expect(detail.statusCode).toBe(200);
          const body = json<Record<string, unknown>>(detail);
          expect(body.part).toBe('演示-回滚前记录（测试）');
          expect((body.attachments as { fileId: string }[]).map((item) => item.fileId)).toEqual([
            String(fileA.body.id),
          ]);
        } finally {
          await db.query('DROP TRIGGER IF EXISTS f50_fail_attachment_trigger ON hazard_attachments');
          await db.query('DROP FUNCTION IF EXISTS f50_fail_attachment()');
        }
      });
    });
  });
});