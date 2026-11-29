/**
 * F-40 两个新分组（报验记录、见证取样和平行检验）集成用例（真实数据库）。
 *
 * 覆盖：迁移 CHECK 放行 12 组全部子类型、新建/暂存/保存、字段校验、
 * 摘要、双向权限、跨项目/跨公司隔离，以及总监审批与类型中文名。
 */

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import {
  DAILY_RECORD_GROUP_MODULES,
  buildDailyRecordSummary,
  parseDailyRecordContent,
} from '../data/daily-records-catalog.ts';
import { createDailyRecord, findDailyRecordById, listDailyRecords } from '../data/daily-records.ts';
import { addProjectMember } from '../data/project-members.ts';
import { findProjectById } from '../data/projects.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import { findActiveTenantMemberForUser } from '../data/tenant-access.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
import type { ProjectStatus } from '../data/types.ts';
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
  FILE_STORAGE_DIR: DEFAULT_FILE_STORAGE_DIR,
  FILE_MAX_BYTES: DEFAULT_FILE_MAX_BYTES,
  FILE_BATCH_MAX_BYTES: DEFAULT_FILE_BATCH_MAX_BYTES,
};

const ALL_TENANT_PERMISSIONS: readonly string[] = [...TENANT_PERMISSION_CODES];

const MATERIAL_CONTENT = {
  category: 'material',
  name: '演示钢筋（测试）',
  usagePart: '3# 楼 5 层（测试）',
  specification: 'HRB400E φ20（测试）',
  quantity: '12.50',
  unit: '吨',
  manufacturer: '演示钢厂（测试）',
  designRequirement: '符合设计图纸要求（测试）',
  meetsDesign: true,
  entryApproved: true,
  acceptor: '测试-验收人（演示）',
  acceptedAt: '2026-11-30T10:30',
};

const WITNESS_CONTENT = {
  sampleName: '演示钢筋（测试）',
  samplingPart: '3# 楼 5 层（测试）',
  sampleModel: 'HRB400E φ20（测试）',
  quantity: '3.00',
  unit: '组',
  manufacturer: '演示钢厂（测试）',
  witness: '测试-见证人（演示）',
  sampledAt: '2026-11-30T09:00',
  sentAt: '2026-11-30T10:00',
  reportDueDate: '2026-12-05',
  meetsDesign: true,
};

const PARALLEL_CONTENT = {
  testPart: '3# 楼 5 层（测试）',
  testItem: '钢筋保护层厚度（测试）',
  quantity: '5 处',
  inspector: '测试-检验人（演示）',
  testContent: '抽测钢筋保护层厚度并记录（测试）',
  result: 'pass',
  issues: '无（测试）',
  rectification: '无需整改（测试）',
};

interface GroupCase {
  readonly groupCode: string;
  readonly subType: string;
  readonly content: Readonly<Record<string, unknown>>;
}

const GROUP_CASES: readonly GroupCase[] = [
  { groupCode: 'material_inspection', subType: 'entry', content: MATERIAL_CONTENT },
  { groupCode: 'sampling', subType: 'witness', content: WITNESS_CONTENT },
  { groupCode: 'sampling', subType: 'parallel', content: PARALLEL_CONTENT },
];

interface RecordBody {
  id: string;
  groupCode: string;
  subType: string;
  recordDate: string;
  content: Record<string, unknown>;
  summary: string;
  status: string;
  createdByUserId: string;
  submittedAt: string | null;
}

interface RecordListBody {
  items: RecordBody[];
  total: number;
}

interface PendingBody {
  items: Array<{
    id: string;
    typeLabel: string;
    groupCode: string;
    subType: string;
    summary: string;
  }>;
  total: number;
}

interface Tokens {
  readonly adminA: string;
  readonly adminB: string;
  readonly chief: string;
  readonly prof: string;
  readonly safety: string;
  readonly inspector: string;
  readonly readonlyInspector: string;
  readonly special: string;
  readonly multi: string;
  readonly extOwner: string;
  readonly extAuthority: string;
  readonly extContractor: string;
}

interface Fixture extends AccessFixture {
  readonly tokens: Tokens;
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function recordsPath(projectId: string): string {
  return `/projects/${projectId}/records`;
}

function recordPath(projectId: string, recordId: string): string {
  return `${recordsPath(projectId)}/${recordId}`;
}

async function advanceTo(
  db: Db,
  tenantId: string,
  projectId: string,
  actorMemberId: string,
  target: ProjectStatus,
): Promise<void> {
  const chain: ReadonlyArray<{ readonly from: ProjectStatus; readonly to: ProjectStatus }> = [
    { from: 'pending_approval', to: 'negotiating' },
    { from: 'negotiating', to: 'in_progress' },
  ];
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
    throw new Error(`无法推进到目标状态 ${target}，当前 ${final?.status ?? 'missing'}`);
  }
}

async function withGroupApp(
  database: DatabaseSuite,
  suffix: string,
  fn: (context: { readonly db: Db; readonly handle: AppHandle; readonly fixture: Fixture }) => Promise<void>,
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);

  const db = createDb(url);
  const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
  await handle.app.ready();
  try {
    const seeded = await seedAccessFixture(db);
    const fixture = await buildFixtureFromSeeded(db, seeded, handle);
    await fn({ db, handle, fixture });
  } finally {
    await handle.app.close();
    await handle.database.close();
    await db.close();
    await dropSchema(database.config.migrationUrl, schema);
  }
}

/** 与 buildFixture 拆开，便于在 app 就绪后登录拿 token。 */
async function buildFixtureFromSeeded(
  db: Db,
  seeded: AccessFixture,
  handle: AppHandle,
): Promise<Fixture> {
  const adminAMember = await findActiveTenantMemberForUser(db, seeded.tenantA.ownerUserId, seeded.tenantA.tenantId);
  const adminBMember = await findActiveTenantMemberForUser(db, seeded.tenantB.adminUserId, seeded.tenantB.tenantId);
  const chiefMember = await findActiveTenantMemberForUser(db, seeded.users.chief.id, seeded.tenantA.tenantId);
  if (adminAMember === null || adminBMember === null || chiefMember === null) {
    throw new Error('测试夹具缺少公司成员');
  }
  await advanceTo(db, seeded.tenantA.tenantId, seeded.tenantA.projectAId, adminAMember.id, 'in_progress');
  await advanceTo(db, seeded.tenantA.tenantId, seeded.tenantA.projectBId, adminAMember.id, 'in_progress');
  await addProjectMember(db, pScope(seeded.tenantA.tenantId, seeded.tenantA.projectBId), {
    tenantMemberId: chiefMember.id,
    position: 'chief_supervisor',
  });
  await advanceTo(db, seeded.tenantB.tenantId, seeded.tenantB.projectId, adminBMember.id, 'in_progress');

  return {
    ...seeded,
    tokens: {
      adminA: await loginToken(handle.app, seeded.tenantA.ownerPhone),
      adminB: await loginToken(handle.app, seeded.users.otherTenantAdmin.phone),
      chief: await loginToken(handle.app, seeded.users.chief.phone),
      prof: await loginToken(handle.app, seeded.users.plainUser.phone),
      safety: await loginToken(handle.app, seeded.users.safetySupervisor.phone),
      inspector: await loginToken(handle.app, seeded.users.inspectorStaff.phone),
      readonlyInspector: await loginToken(handle.app, seeded.users.readonlyInspector.phone),
      special: await loginToken(handle.app, seeded.users.specialUser.phone),
      multi: await loginToken(handle.app, seeded.users.multi.phone),
      extOwner: await loginToken(handle.app, seeded.users.extOwner.phone),
      extAuthority: await loginToken(handle.app, seeded.users.extAuthority.phone),
      extContractor: await loginToken(handle.app, seeded.users.extContractor.phone),
    },
  };
}

async function createViaApi(
  handle: AppHandle,
  token: string,
  projectId: string,
  groupCode: string,
  subType: string,
  content: Readonly<Record<string, unknown>>,
  action: 'draft' | 'submit',
  recordDate = '2026-11-30',
): Promise<RecordBody> {
  const response = await handle.app.inject({
    method: 'POST',
    url: recordsPath(projectId),
    headers: auth(token),
    payload: { groupCode, subType, recordDate, content, action },
  });
  expect(response.statusCode).toBe(201);
  return response.json<RecordBody>();
}

async function listViaApi(
  handle: AppHandle,
  token: string,
  projectId: string,
  query: string,
): Promise<RecordListBody> {
  const response = await handle.app.inject({
    method: 'GET',
    url: `${recordsPath(projectId)}?${query}`,
    headers: auth(token),
  });
  expect(response.statusCode).toBe(200);
  return response.json<RecordListBody>();
}

async function countRecords(db: Db, projectId: string): Promise<number> {
  const result = await db.query<{ total: number }>(
    'SELECT count(*)::int AS total FROM daily_records WHERE project_id = $1',
    [projectId],
  );
  return result.rows[0]?.total ?? 0;
}

describe('F-40 每日记录新分组', () => {
  registerDatabaseSuite('项目每日记录新分组', (database: DatabaseSuite) => {
    it('验收3：报验记录与见证取样、平行检验可暂存/提交，返回值与库内容一致，quantity 为字符串', async () => {
      await withGroupApp(database, 'create', async ({ db, handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const draft = await createViaApi(handle, fixture.tokens.inspector, projectId, 'material_inspection', 'entry', MATERIAL_CONTENT, 'draft');
        expect(draft.status).toBe('draft');
        expect(draft.groupCode).toBe('material_inspection');
        expect(draft.subType).toBe('entry');
        expect(draft.recordDate).toBe('2026-11-30');
        expect(draft.submittedAt).toBeNull();
        expect(draft.content).toEqual(MATERIAL_CONTENT);

        const row = await db.query<{ quantity: string; accepted_at: string; status: string }>(
          `SELECT content->>'quantity' AS quantity,
                  content->>'acceptedAt' AS accepted_at,
                  status
           FROM daily_records WHERE id = $1`,
          [draft.id],
        );
        expect(row.rows[0]?.quantity).toBe('12.50');
        expect(row.rows[0]?.accepted_at).toBe('2026-11-30T10:30');
        expect(row.rows[0]?.status).toBe('draft');

        const submitted = await createViaApi(handle, fixture.tokens.prof, projectId, 'material_inspection', 'entry', MATERIAL_CONTENT, 'submit');
        expect(submitted.status).toBe('submitted');
        expect(submitted.submittedAt).not.toBeNull();

        const witness = await createViaApi(handle, fixture.tokens.safety, projectId, 'sampling', 'witness', WITNESS_CONTENT, 'draft');
        expect(witness.status).toBe('draft');
        expect(witness.content).toEqual(WITNESS_CONTENT);

        const parallel = await createViaApi(handle, fixture.tokens.inspector, projectId, 'sampling', 'parallel', PARALLEL_CONTENT, 'submit');
        expect(parallel.status).toBe('submitted');
        expect(parallel.content).toEqual(PARALLEL_CONTENT);

        const listed = await listViaApi(handle, fixture.tokens.inspector, projectId, 'groupCode=material_inspection&subType=entry');
        expect(listed.total).toBe(2);
        expect(listed.items.map((item) => item.id)).toContain(draft.id);
      });
    });

    it('验收4：非法字段一律 400 且不落库', async () => {
      await withGroupApp(database, 'validation', async ({ db, handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const before = await countRecords(db, projectId);
        const invalid = [
          { groupCode: 'material_inspection', subType: 'entry', content: { ...MATERIAL_CONTENT, category: 'other' } },
          { groupCode: 'material_inspection', subType: 'entry', content: { ...MATERIAL_CONTENT, quantity: 12.5 } },
          { groupCode: 'material_inspection', subType: 'entry', content: { ...MATERIAL_CONTENT, quantity: '-1' } },
          { groupCode: 'material_inspection', subType: 'entry', content: { ...MATERIAL_CONTENT, quantity: '12.345' } },
          { groupCode: 'material_inspection', subType: 'entry', content: { ...MATERIAL_CONTENT, quantity: '1234567890123' } },
          { groupCode: 'material_inspection', subType: 'entry', content: { ...MATERIAL_CONTENT, acceptedAt: '2026-02-30T10:00' } },
          { groupCode: 'material_inspection', subType: 'entry', content: { ...MATERIAL_CONTENT, acceptedAt: '2026-11-30T24:00' } },
          { groupCode: 'material_inspection', subType: 'entry', content: { ...MATERIAL_CONTENT, acceptedAt: '2026-11-30T10:00Z' } },
          { groupCode: 'material_inspection', subType: 'entry', content: { ...MATERIAL_CONTENT, unit: '单'.repeat(21) } },
          { groupCode: 'material_inspection', subType: 'entry', content: { ...MATERIAL_CONTENT, extra: '不允许' } },
          { groupCode: 'material_inspection', subType: 'entry', content: { ...MATERIAL_CONTENT, name: '' } },
          { groupCode: 'material_inspection', subType: 'entry', content: { ...MATERIAL_CONTENT, category: undefined } },
          { groupCode: 'sampling', subType: 'witness', content: { ...WITNESS_CONTENT, sentAt: '2026-11-30T08:00' } },
          { groupCode: 'sampling', subType: 'parallel', content: { ...PARALLEL_CONTENT, result: 'fail', issues: '' } },
        ];

        for (const payload of invalid) {
          const response = await handle.app.inject({
            method: 'POST',
            url: recordsPath(projectId),
            headers: auth(fixture.tokens.prof),
            payload: { ...payload, recordDate: '2026-11-30', action: 'draft' },
          });
          expect(response.statusCode).toBe(400);
          expect(response.json()).toMatchObject({ code: 'INVALID_REQUEST' });
        }
        expect(await countRecords(db, projectId)).toBe(before);
      });
    });

    it('验收5：摘要按口径生成，超 120 字截断', async () => {
      await withGroupApp(database, 'summary', async ({ handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        await createViaApi(handle, fixture.tokens.inspector, projectId, 'material_inspection', 'entry', MATERIAL_CONTENT, 'draft');
        await createViaApi(handle, fixture.tokens.inspector, projectId, 'sampling', 'witness', WITNESS_CONTENT, 'draft');
        await createViaApi(handle, fixture.tokens.inspector, projectId, 'sampling', 'parallel', PARALLEL_CONTENT, 'draft');
        const longContent = {
          ...MATERIAL_CONTENT,
          name: `演示超长名称${'甲'.repeat(80)}（测试）`,
          usagePart: `演示超长部位${'乙'.repeat(80)}（测试）`,
        };
        await createViaApi(handle, fixture.tokens.inspector, projectId, 'material_inspection', 'entry', longContent, 'draft');

        const material = await listViaApi(handle, fixture.tokens.inspector, projectId, 'groupCode=material_inspection&subType=entry');
        const normal = material.items.find((item) => item.content.name === MATERIAL_CONTENT.name);
        expect(normal?.summary).toBe('材料｜演示钢筋（测试）｜3# 楼 5 层（测试）｜12.50吨｜同意进场：是');
        const long = material.items.find((item) => item.content.name === longContent.name);
        expect(long?.summary).not.toBeUndefined();
        expect([...(long?.summary ?? '')].length).toBe(120);

        const sampling = await listViaApi(handle, fixture.tokens.inspector, projectId, 'groupCode=sampling');
        const witness = sampling.items.find((item) => item.subType === 'witness');
        const parallel = sampling.items.find((item) => item.subType === 'parallel');
        expect(witness?.summary).toBe('演示钢筋（测试）｜3# 楼 5 层（测试）｜见证人：测试-见证人（演示）');
        expect(parallel?.summary).toBe('3# 楼 5 层（测试）｜钢筋保护层厚度（测试）｜结果：合格');

        const rebuilt = buildDailyRecordSummary('material_inspection', 'entry', MATERIAL_CONTENT);
        expect(rebuilt).toBe('材料｜演示钢筋（测试）｜3# 楼 5 层（测试）｜12.50吨｜同意进场：是');
      });
    });

    it('验收1：迁移 CHECK 放行 12 组全部子类型，拒绝未知组合', async () => {
      await withGroupApp(database, 'check', async ({ db, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const tenantId = fixture.tenantA.tenantId;
        const userId = fixture.users.inspectorStaff.id;
        let expected = 0;
        for (const group of DAILY_RECORD_GROUP_MODULES) {
          for (const subType of group.subTypes) {
            expected += 1;
            const inserted = await db.query(
              `INSERT INTO daily_records
                 (tenant_id, project_id, group_code, sub_type, record_date, content, summary,
                  status, created_by_user_id)
               VALUES ($1, $2, $3, $4, '2026-11-30', '{}'::jsonb, '迁移检查（测试）', 'draft', $5)
               RETURNING id`,
              [tenantId, projectId, group.code, subType.code, userId],
            );
            expect(inserted.rowCount).toBe(1);
          }
        }
        expect(await countRecords(db, projectId)).toBe(expected);

        for (const [groupCode, subType] of [
          ['side_station', 'hazard'],
          ['review', 'workers'],
          ['unknown_group', 'entry'],
        ] as const) {
          await expect(
            db.query(
              `INSERT INTO daily_records
                 (tenant_id, project_id, group_code, sub_type, record_date, content, summary,
                  status, created_by_user_id)
               VALUES ($1, $2, $3, $4, '2026-11-30', '{}'::jsonb, '迁移检查（测试）', 'draft', $5)`,
              [tenantId, projectId, groupCode, subType, userId],
            ),
          ).rejects.toMatchObject({ code: '23514' });
        }
        expect(await countRecords(db, projectId)).toBe(expected);
      });
    });

    it('双向权限：有权限能看能建能改，无权限看不到做不了（两个新分组各一组）', async () => {
      await withGroupApp(database, 'permissions', async ({ handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;

        for (const testCase of GROUP_CASES) {
          for (const token of [fixture.tokens.chief, fixture.tokens.prof, fixture.tokens.safety, fixture.tokens.inspector]) {
            const list = await handle.app.inject({
              method: 'GET',
              url: `${recordsPath(projectId)}?groupCode=${testCase.groupCode}`,
              headers: auth(token),
            });
            expect(list.statusCode).toBe(200);
          }

          for (const token of [fixture.tokens.extOwner, fixture.tokens.extAuthority, fixture.tokens.extContractor]) {
            const list = await handle.app.inject({
              method: 'GET',
              url: `${recordsPath(projectId)}?groupCode=${testCase.groupCode}`,
              headers: auth(token),
            });
            expect(list.statusCode).toBe(403);
            expect(list.json()).toMatchObject({ code: 'FORBIDDEN' });
            const create = await handle.app.inject({
              method: 'POST',
              url: recordsPath(projectId),
              headers: auth(token),
              payload: { ...testCase, recordDate: '2026-11-30', action: 'draft' },
            });
            expect(create.statusCode).toBe(403);
          }

          const notMember = await handle.app.inject({
            method: 'GET',
            url: `${recordsPath(projectId)}?groupCode=${testCase.groupCode}`,
            headers: auth(fixture.tokens.multi),
          });
          expect(notMember.statusCode).toBe(403);

          const adminView = await handle.app.inject({
            method: 'GET',
            url: `${recordsPath(projectId)}?groupCode=${testCase.groupCode}`,
            headers: auth(fixture.tokens.adminA),
          });
          expect(adminView.statusCode).toBe(200);
          const adminCreate = await handle.app.inject({
            method: 'POST',
            url: recordsPath(projectId),
            headers: auth(fixture.tokens.adminA),
            payload: { ...testCase, recordDate: '2026-11-30', action: 'draft' },
          });
          expect(adminCreate.statusCode).toBe(403);

          const readonlyView = await handle.app.inject({
            method: 'GET',
            url: `${recordsPath(projectId)}?groupCode=${testCase.groupCode}`,
            headers: auth(fixture.tokens.readonlyInspector),
          });
          expect(readonlyView.statusCode).toBe(200);
          const readonlyCreate = await handle.app.inject({
            method: 'POST',
            url: recordsPath(projectId),
            headers: auth(fixture.tokens.readonlyInspector),
            payload: { ...testCase, recordDate: '2026-11-30', action: 'draft' },
          });
          expect(readonlyCreate.statusCode).toBe(403);

          const anonymous = await handle.app.inject({
            method: 'GET',
            url: `${recordsPath(projectId)}?groupCode=${testCase.groupCode}`,
          });
          expect(anonymous.statusCode).toBe(401);
          expect(anonymous.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
        }

        const ownDraft = await createViaApi(handle, fixture.tokens.inspector, projectId, 'material_inspection', 'entry', MATERIAL_CONTENT, 'draft');
        const ownPatched = await handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, ownDraft.id),
          headers: auth(fixture.tokens.inspector),
          payload: { recordDate: '2026-12-01', content: { ...MATERIAL_CONTENT, unit: '件' }, action: 'draft' },
        });
        expect(ownPatched.statusCode).toBe(200);
        expect(ownPatched.json<RecordBody>().content.unit).toBe('件');

        const submitted = await createViaApi(handle, fixture.tokens.inspector, projectId, 'sampling', 'witness', WITNESS_CONTENT, 'submit');
        const chiefPatched = await handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, submitted.id),
          headers: auth(fixture.tokens.chief),
          payload: { recordDate: '2026-12-02', content: { ...WITNESS_CONTENT, witness: '测试-总监代填（演示）' }, action: 'submit' },
        });
        expect(chiefPatched.statusCode).toBe(200);
        expect(chiefPatched.json<RecordBody>().content.witness).toBe('测试-总监代填（演示）');
      });
    });

    it('跨项目/跨公司：列表与详情双向隔离', async () => {
      await withGroupApp(database, 'isolation', async ({ db, handle, fixture }) => {
        const projectA = fixture.tenantA.projectAId;
        const projectB = fixture.tenantA.projectBId;
        const tenantBProject = fixture.tenantB.projectId;

        for (const testCase of GROUP_CASES) {
          const recordA = await createViaApi(handle, fixture.tokens.inspector, projectA, testCase.groupCode, testCase.subType, testCase.content, 'draft');
          const recordB = await createViaApi(handle, fixture.tokens.special, projectB, testCase.groupCode, testCase.subType, testCase.content, 'draft');
          const parsedTenantB = parseDailyRecordContent(testCase.groupCode, testCase.subType, testCase.content);
          if (!parsedTenantB.ok) throw new Error('测试内容不合法');
          const recordTenantB = await createDailyRecord(
            db,
            pScope(fixture.tenantB.tenantId, tenantBProject),
            {
              groupCode: testCase.groupCode,
              subType: testCase.subType,
              recordDate: '2026-11-30',
              content: parsedTenantB.content,
              summary: buildDailyRecordSummary(testCase.groupCode, testCase.subType, parsedTenantB.content),
              status: 'draft',
              createdByUserId: fixture.tenantB.adminUserId,
            },
          );

          const query = `groupCode=${testCase.groupCode}&subType=${testCase.subType}`;
          const listA = await listViaApi(handle, fixture.tokens.inspector, projectA, query);
          expect(listA.items.map((item) => item.id)).toEqual([recordA.id]);
          const listB = await listViaApi(handle, fixture.tokens.special, projectB, query);
          expect(listB.items.map((item) => item.id)).toEqual([recordB.id]);
          const listTenantB = await listViaApi(handle, fixture.tokens.adminB, tenantBProject, query);
          expect(listTenantB.items.map((item) => item.id)).toEqual([recordTenantB.id]);

          const crossProject = await handle.app.inject({
            method: 'GET',
            url: recordPath(projectA, recordB.id),
            headers: auth(fixture.tokens.inspector),
          });
          expect(crossProject.statusCode).toBe(404);
          expect(crossProject.json()).toMatchObject({ code: 'RECORD_NOT_FOUND' });

          const reverseCrossProject = await handle.app.inject({
            method: 'GET',
            url: recordPath(projectB, recordA.id),
            headers: auth(fixture.tokens.special),
          });
          expect(reverseCrossProject.statusCode).toBe(404);

          const crossTenant = await handle.app.inject({
            method: 'GET',
            url: recordPath(projectA, recordTenantB.id),
            headers: auth(fixture.tokens.inspector),
          });
          expect(crossTenant.statusCode).toBe(404);

          const tenantBCrossCompany = await handle.app.inject({
            method: 'GET',
            url: `${recordsPath(projectA)}?groupCode=${testCase.groupCode}`,
            headers: auth(fixture.tokens.adminB),
          });
          expect(tenantBCrossCompany.statusCode).toBe(403);

          const forgedScope = pScope(fixture.tenantB.tenantId, projectA);
          const forgedFound = await findDailyRecordById(
            db,
            forgedScope,
            recordA.id,
            fixture.users.inspectorStaff.id,
          );
          expect(forgedFound).toBeNull();
          const forgedList = await listDailyRecords(
            db,
            forgedScope,
            { groupCode: testCase.groupCode, subType: testCase.subType, page: 1, pageSize: 10 },
            fixture.users.inspectorStaff.id,
          );
          expect(forgedList.total).toBe(0);
        }
      });
    });

    it('验收6：总监能看并审批新分组记录，类型中文名与分组筛选正确', async () => {
      await withGroupApp(database, 'approval', async ({ handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const material = await createViaApi(handle, fixture.tokens.inspector, projectId, 'material_inspection', 'entry', MATERIAL_CONTENT, 'submit');
        const witness = await createViaApi(handle, fixture.tokens.inspector, projectId, 'sampling', 'witness', WITNESS_CONTENT, 'submit');

        const pending = await handle.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/approvals/pending?targetType=daily_record`,
          headers: auth(fixture.tokens.chief),
        });
        expect(pending.statusCode).toBe(200);
        const pendingBody = pending.json<PendingBody>();
        expect(pendingBody.total).toBe(2);
        expect(pendingBody.items.map((item) => item.id).sort()).toEqual(
          [material.id, witness.id].sort(),
        );
        expect(pendingBody.items.find((item) => item.id === material.id)?.typeLabel).toBe(
          '报验记录 / 材料、构配件、设备报验',
        );
        expect(pendingBody.items.find((item) => item.id === witness.id)?.typeLabel).toBe(
          '见证取样和平行检验 / 见证取样',
        );

        const filtered = await handle.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/approvals/pending?targetType=daily_record&groupCode=material_inspection`,
          headers: auth(fixture.tokens.chief),
        });
        expect(filtered.statusCode).toBe(200);
        expect(filtered.json<PendingBody>().total).toBe(1);
        expect(filtered.json<PendingBody>().items[0]?.id).toBe(material.id);

        const approve = await handle.app.inject({
          method: 'POST',
          url: `/projects/${projectId}/approvals/approve`,
          headers: auth(fixture.tokens.chief),
          payload: { targetType: 'daily_record', ids: [material.id, witness.id], expectedStatus: 'submitted' },
        });
        expect(approve.statusCode).toBe(200);
        expect(approve.json()).toMatchObject({ approvedCount: 2 });

        const remaining = await handle.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/approvals/pending?targetType=daily_record`,
          headers: auth(fixture.tokens.chief),
        });
        expect(remaining.json<PendingBody>().total).toBe(0);

        const logs = await handle.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/approvals/logs`,
          headers: auth(fixture.tokens.chief),
        });
        expect(logs.statusCode).toBe(200);
        const logLabels = logs.json<{ items: Array<{ typeLabel: string }> }>().items.map((item) => item.typeLabel);
        expect(logLabels).toContain('报验记录 / 材料、构配件、设备报验');
        expect(logLabels).toContain('见证取样和平行检验 / 见证取样');
      });
    });
  });
});