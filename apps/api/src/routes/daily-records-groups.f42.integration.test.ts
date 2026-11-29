/**
 * F-42 两个新分组（审查审核、检查）集成用例（真实数据库）。
 *
 * 覆盖：七个新子类型的新建/暂存/保存、字段与跨字段校验、摘要、
 * 状态规则、双向权限、跨项目/跨公司隔离，以及总监审批与类型中文名。
 */

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import {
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

const REVIEW_TAIL = {
  reviewer: '测试-审查人（演示）',
  approver: '测试-审核人（演示）',
  conclusion: '同意（测试）',
};

const COMPANY_CONTENT = {
  applicantUnit: '演示施工单位-甲（测试）',
  contractScope: '主体结构、装饰装修及室外工程（测试）',
  items: [
    { itemName: '营业执照（测试）', result: 'conform', remark: '' },
    { itemName: '资质证书（测试）', result: 'conform' },
    { itemName: '安全生产许可证（测试）', result: 'nonconform', remark: '待补充（测试）' },
    { itemName: '项目经理资格（测试）', result: 'conform' },
    { itemName: '特种作业证（测试）', result: 'conform' },
  ],
  ...REVIEW_TAIL,
};

const PERSONNEL_CONTENT = {
  unit: '演示劳务分包-乙（测试）',
  personnel: [
    {
      post: '木工',
      name: '测试-人员甲（演示）',
      phone: '19900000001',
      certificateName: '岗位证书（测试）',
      certificateNo: 'TES-A-001（测试）',
      validUntil: '2027-12-31',
    },
    {
      post: '电工',
      name: '测试-人员乙（演示）',
      phone: '19900000002',
      certificateName: '特种作业证（测试）',
      certificateNo: 'TES-A-002（测试）',
      validUntil: '2027-06-30',
    },
  ],
  ...REVIEW_TAIL,
};

const PLAN_CONTENT = {
  planName: '演示模板工程专项施工方案（测试）',
  applicantUnit: '演示施工单位-甲（测试）',
  reviewContent: '方案内容完整，同意按方案实施（测试）',
  ...REVIEW_TAIL,
};

const PROBLEMS = [
  {
    description: '现场临边防护缺失（测试）',
    requirement: '立即补齐临边防护（测试）',
    responsibleUnit: '演示施工单位-甲（测试）',
  },
  {
    description: '材料堆放凌乱（测试）',
    requirement: '分类码放并标识（测试）',
    responsibleUnit: '演示施工单位-甲（测试）',
  },
  {
    description: '安全交底记录不全（测试）',
    requirement: '补做安全交底并留存记录（测试）',
    responsibleUnit: '演示施工单位-乙（测试）',
  },
];

const PERIODIC_CONTENT = {
  topic: '演示周期检查（测试）',
  organizer: '演示监理单位（测试）',
  checkUnit: '演示施工单位-甲（测试）',
  inspectors: '测试-检查人甲（演示）',
  checkDate: '2026-11-20',
  problems: PROBLEMS,
  replyDate: '2026-11-25',
  handling: '已整改完成（测试）',
};

const SPECIAL_CONTENT = {
  category: 'quality',
  topic: '演示专项检查（测试）',
  organizer: '演示监理单位（测试）',
  checkUnit: '演示施工单位-甲（测试）',
  inspectors: '测试-检查人甲（演示）',
  checkDate: '2026-11-21',
  problems: PROBLEMS,
  replyDate: '2026-11-21',
};

const EXTERNAL_CONTENT = {
  reason: '主管部门抽查（测试）',
  category: 'safety',
  checkUnit: '演示主管部门（测试）',
  checkDate: '2026-11-18',
  record: '抽查现场安全防护与特种作业持证情况（测试）',
  replyDate: '2026-11-22',
  handling: '已按要求整改（测试）',
};

const MIGRANT_CONTENT = {
  inspector: '测试-检查人乙（演示）',
  checkDate: '2026-11-19',
  content: '抽查农民工工资发放与实名制管理（测试）',
  issues: '无（测试）',
  replied: true,
};

interface GroupCase {
  readonly groupCode: string;
  readonly subType: string;
  readonly content: Readonly<Record<string, unknown>>;
}

const GROUP_CASES: readonly GroupCase[] = [
  { groupCode: 'review', subType: 'company_qualification', content: COMPANY_CONTENT },
  { groupCode: 'review', subType: 'personnel_qualification', content: PERSONNEL_CONTENT },
  { groupCode: 'review', subType: 'construction_plan', content: PLAN_CONTENT },
  { groupCode: 'check', subType: 'periodic', content: PERIODIC_CONTENT },
  { groupCode: 'check', subType: 'special', content: SPECIAL_CONTENT },
  { groupCode: 'check', subType: 'external', content: EXTERNAL_CONTENT },
  { groupCode: 'check', subType: 'migrant_worker', content: MIGRANT_CONTENT },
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

describe('F-42 每日记录审查审核与检查分组', () => {
  registerDatabaseSuite('项目每日记录审查审核与检查', (database: DatabaseSuite) => {
    it('验收1：七个新子类型可暂存/提交，返回值与库内容一致', async () => {
      await withGroupApp(database, 'create', async ({ db, handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        for (const testCase of GROUP_CASES) {
          const draft = await createViaApi(
            handle,
            fixture.tokens.inspector,
            projectId,
            testCase.groupCode,
            testCase.subType,
            testCase.content,
            'draft',
          );
          expect(draft.status).toBe('draft');
          expect(draft.groupCode).toBe(testCase.groupCode);
          expect(draft.subType).toBe(testCase.subType);
          expect(draft.content).toEqual(testCase.content);
          expect(draft.submittedAt).toBeNull();

          const submitted = await createViaApi(
            handle,
            fixture.tokens.prof,
            projectId,
            testCase.groupCode,
            testCase.subType,
            testCase.content,
            'submit',
          );
          expect(submitted.status).toBe('submitted');
          expect(submitted.submittedAt).not.toBeNull();

          const row = await db.query<{ content: unknown; status: string }>(
            'SELECT content, status FROM daily_records WHERE id = $1',
            [submitted.id],
          );
          expect(row.rows[0]?.content).toEqual(testCase.content);
          expect(row.rows[0]?.status).toBe('submitted');

          const listed = await listViaApi(
            handle,
            fixture.tokens.inspector,
            projectId,
            `groupCode=${testCase.groupCode}&subType=${testCase.subType}`,
          );
          expect(listed.total).toBe(2);
        }
      });
    });

    it('验收2：必填为空、类型/格式非法、多余字段一律 400 且不落库', async () => {
      await withGroupApp(database, 'validation', async ({ db, handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const before = await countRecords(db, projectId);

        const invalid: ReadonlyArray<GroupCase> = [
          // 必填为空
          { groupCode: 'review', subType: 'company_qualification', content: { ...COMPANY_CONTENT, applicantUnit: '' } },
          { groupCode: 'review', subType: 'personnel_qualification', content: { ...PERSONNEL_CONTENT, unit: '' } },
          { groupCode: 'review', subType: 'construction_plan', content: { ...PLAN_CONTENT, planName: '' } },
          { groupCode: 'check', subType: 'periodic', content: { ...PERIODIC_CONTENT, topic: '' } },
          { groupCode: 'check', subType: 'special', content: { ...SPECIAL_CONTENT, category: undefined } },
          { groupCode: 'check', subType: 'external', content: { ...EXTERNAL_CONTENT, record: '' } },
          { groupCode: 'check', subType: 'migrant_worker', content: { ...MIGRANT_CONTENT, inspector: '' } },
          // 类型/格式非法
          { groupCode: 'review', subType: 'company_qualification', content: { ...COMPANY_CONTENT, items: [{ itemName: '营业执照（测试）', result: '未定' }] } },
          { groupCode: 'review', subType: 'company_qualification', content: { ...COMPANY_CONTENT, items: Array.from({ length: 21 }, () => ({ itemName: '测试-审查项（演示）', result: 'conform' })) } },
          { groupCode: 'review', subType: 'personnel_qualification', content: { ...PERSONNEL_CONTENT, personnel: [{ post: '木工', name: '测试-人员甲（演示）', phone: '1'.repeat(21) }] } },
          { groupCode: 'review', subType: 'personnel_qualification', content: { ...PERSONNEL_CONTENT, personnel: [{ post: '木工', name: '测试-人员甲（演示）', certificateNo: '证'.repeat(51) }] } },
          { groupCode: 'review', subType: 'personnel_qualification', content: { ...PERSONNEL_CONTENT, personnel: [{ post: '木工', name: '测试-人员甲（演示）', validUntil: '2027-02-30' }] } },
          { groupCode: 'review', subType: 'personnel_qualification', content: { ...PERSONNEL_CONTENT, personnel: Array.from({ length: 51 }, () => ({ post: '木工', name: '测试-人员甲（演示）' })) } },
          { groupCode: 'review', subType: 'construction_plan', content: { ...PLAN_CONTENT, reviewContent: '长'.repeat(2001) } },
          { groupCode: 'check', subType: 'periodic', content: { ...PERIODIC_CONTENT, checkDate: '2026-02-30' } },
          { groupCode: 'check', subType: 'special', content: { ...SPECIAL_CONTENT, category: 'other' } },
          { groupCode: 'check', subType: 'external', content: { ...EXTERNAL_CONTENT, checkDate: '2026-11-31' } },
          { groupCode: 'check', subType: 'migrant_worker', content: { ...MIGRANT_CONTENT, replied: 'yes' } },
          // 多余字段
          { groupCode: 'review', subType: 'company_qualification', content: { ...COMPANY_CONTENT, extra: '不允许' } },
          { groupCode: 'review', subType: 'personnel_qualification', content: { ...PERSONNEL_CONTENT, personnel: [{ post: '木工', name: '测试-人员甲（演示）', idCard: '110101199001010000' }] } },
          { groupCode: 'review', subType: 'construction_plan', content: { ...PLAN_CONTENT, extra: '不允许' } },
          { groupCode: 'check', subType: 'periodic', content: { ...PERIODIC_CONTENT, extra: '不允许' } },
          { groupCode: 'check', subType: 'special', content: { ...SPECIAL_CONTENT, extra: '不允许' } },
          { groupCode: 'check', subType: 'external', content: { ...EXTERNAL_CONTENT, extra: '不允许' } },
          { groupCode: 'check', subType: 'migrant_worker', content: { ...MIGRANT_CONTENT, extra: '不允许' } },
          // 跨字段：回复日期不得早于检查日期
          { groupCode: 'check', subType: 'periodic', content: { ...PERIODIC_CONTENT, replyDate: '2026-11-19' } },
          { groupCode: 'check', subType: 'special', content: { ...SPECIAL_CONTENT, replyDate: '2026-11-20' } },
          { groupCode: 'check', subType: 'external', content: { ...EXTERNAL_CONTENT, replyDate: '2026-11-17' } },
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

        // 跨字段通过：回复日期等于检查日期
        const sameDay = await createViaApi(
          handle,
          fixture.tokens.inspector,
          projectId,
          'check',
          'periodic',
          { ...PERIODIC_CONTENT, replyDate: '2026-11-20' },
          'draft',
        );
        expect(sameDay.status).toBe('draft');
      });
    });

    it('验收3：摘要按口径生成，超 120 字截断；人员摘要不含电话', async () => {
      await withGroupApp(database, 'summary', async ({ db, handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        for (const testCase of GROUP_CASES) {
          await createViaApi(
            handle,
            fixture.tokens.inspector,
            projectId,
            testCase.groupCode,
            testCase.subType,
            testCase.content,
            'draft',
          );
        }

        const review = await listViaApi(handle, fixture.tokens.inspector, projectId, 'groupCode=review');
        const company = review.items.find((item) => item.subType === 'company_qualification');
        expect(company?.summary).toBe(
          '演示施工单位-甲（测试）｜主体结构、装饰装修及室外工程（测试）｜不符合项：1 项',
        );
        const personnel = review.items.find((item) => item.subType === 'personnel_qualification');
        expect(personnel?.summary).toBe('演示劳务分包-乙（测试）｜进场人员 2 人');
        expect(personnel?.summary).not.toContain('19900000001');
        const plan = review.items.find((item) => item.subType === 'construction_plan');
        expect(plan?.summary).toBe(
          '演示模板工程专项施工方案（测试）｜演示施工单位-甲（测试）',
        );

        const check = await listViaApi(handle, fixture.tokens.inspector, projectId, 'groupCode=check');
        const periodic = check.items.find((item) => item.subType === 'periodic');
        expect(periodic?.summary).toBe(
          '演示周期检查（测试）｜演示监理单位（测试）｜2026-11-20｜问题 3 条',
        );
        const special = check.items.find((item) => item.subType === 'special');
        expect(special?.summary).toBe(
          '质量类｜演示专项检查（测试）｜演示监理单位（测试）｜2026-11-21｜问题 3 条',
        );
        const external = check.items.find((item) => item.subType === 'external');
        expect(external?.summary).toBe(
          '安全类｜主管部门抽查（测试）｜演示主管部门（测试）｜2026-11-18',
        );
        const migrant = check.items.find((item) => item.subType === 'migrant_worker');
        expect(migrant?.summary).toBe(
          '2026-11-19｜测试-检查人乙（演示）｜抽查农民工工资发放与实名制管理（测试）',
        );

        const contractScope = `${'承'.repeat(40)}（测试）`;
        const longCompany = buildDailyRecordSummary('review', 'company_qualification', {
          ...COMPANY_CONTENT,
          contractScope,
        });
        expect(longCompany).toBe(
          `${COMPANY_CONTENT.applicantUnit}｜${[...contractScope].slice(0, 30).join('')}｜不符合项：1 项`,
        );

        const longPersonnel = buildDailyRecordSummary('review', 'personnel_qualification', {
          ...PERSONNEL_CONTENT,
          unit: `演示超长单位${'甲'.repeat(200)}（测试）`,
        });
        expect([...longPersonnel].length).toBe(120);

        const longMigrant = buildDailyRecordSummary('check', 'migrant_worker', {
          ...MIGRANT_CONTENT,
          content: `演示超长检查内容${'乙'.repeat(300)}（测试）`,
        });
        expect([...longMigrant].length).toBe(120);

        const parsed = parseDailyRecordContent('review', 'personnel_qualification', PERSONNEL_CONTENT);
        if (!parsed.ok) throw new Error('人员资格审查内容应合法');
        expect(parsed.content).toEqual(PERSONNEL_CONTENT);
        const row = await db.query<{ total: number }>(
          'SELECT count(*)::int AS total FROM daily_records WHERE project_id = $1',
          [projectId],
        );
        expect(row.rows[0]?.total).toBe(GROUP_CASES.length);
      });
    });

    it('验收4：本人 submitted 无 update_any 改 403；approved 改 409 RECORD_LOCKED', async () => {
      await withGroupApp(database, 'status', async ({ handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;

        for (const testCase of GROUP_CASES.filter((item) => item.subType === 'company_qualification' || item.subType === 'periodic')) {
          const submitted = await createViaApi(
            handle,
            fixture.tokens.inspector,
            projectId,
            testCase.groupCode,
            testCase.subType,
            testCase.content,
            'submit',
          );
          const forbidden = await handle.app.inject({
            method: 'PATCH',
            url: recordPath(projectId, submitted.id),
            headers: auth(fixture.tokens.inspector),
            payload: { recordDate: '2026-12-01', content: testCase.content, action: 'submit' },
          });
          expect(forbidden.statusCode).toBe(403);
          expect(forbidden.json()).toMatchObject({ code: 'FORBIDDEN' });

          const approved = await handle.app.inject({
            method: 'POST',
            url: `/projects/${projectId}/approvals/approve`,
            headers: auth(fixture.tokens.chief),
            payload: { targetType: 'daily_record', ids: [submitted.id], expectedStatus: 'submitted' },
          });
          expect(approved.statusCode).toBe(200);

          const locked = await handle.app.inject({
            method: 'PATCH',
            url: recordPath(projectId, submitted.id),
            headers: auth(fixture.tokens.chief),
            payload: { recordDate: '2026-12-02', content: testCase.content, action: 'submit' },
          });
          expect(locked.statusCode).toBe(409);
          expect(locked.json()).toMatchObject({ code: 'RECORD_LOCKED' });
        }
      });
    });

    it('双向权限：有权限能看能建，无权限看不到做不了（两个分组各一组）', async () => {
      await withGroupApp(database, 'permissions', async ({ db, handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const cases: readonly GroupCase[] = [
          { groupCode: 'review', subType: 'company_qualification', content: COMPANY_CONTENT },
          { groupCode: 'check', subType: 'periodic', content: PERIODIC_CONTENT },
        ];

        for (const testCase of cases) {
          for (const token of [fixture.tokens.chief, fixture.tokens.prof, fixture.tokens.safety, fixture.tokens.inspector]) {
            const list = await handle.app.inject({
              method: 'GET',
              url: `${recordsPath(projectId)}?groupCode=${testCase.groupCode}`,
              headers: auth(token),
            });
            expect(list.statusCode).toBe(200);
            const created = await createViaApi(
              handle,
              token,
              projectId,
              testCase.groupCode,
              testCase.subType,
              testCase.content,
              'draft',
            );
            expect(created.status).toBe('draft');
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

        const adminRows = await db.query<{ total: number }>(
          'SELECT count(*)::int AS total FROM daily_records WHERE project_id = $1',
          [projectId],
        );
        expect(adminRows.rows[0]?.total).toBe(cases.length * 4);

        // 专监改本人 draft：允许
        const ownDraft = await createViaApi(
          handle,
          fixture.tokens.prof,
          projectId,
          'review',
          'company_qualification',
          COMPANY_CONTENT,
          'draft',
        );
        const ownPatched = await handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, ownDraft.id),
          headers: auth(fixture.tokens.prof),
          payload: {
            recordDate: '2026-12-01',
            content: { ...COMPANY_CONTENT, applicantUnit: '演示资质单位-乙（测试）' },
            action: 'draft',
          },
        });
        expect(ownPatched.statusCode).toBe(200);
        expect(ownPatched.json<RecordBody>().content.applicantUnit).toBe('演示资质单位-乙（测试）');

        // 总监改他人 submitted：允许（update_any）
        const othersSubmitted = await createViaApi(
          handle,
          fixture.tokens.inspector,
          projectId,
          'check',
          'periodic',
          PERIODIC_CONTENT,
          'submit',
        );
        const chiefPatched = await handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, othersSubmitted.id),
          headers: auth(fixture.tokens.chief),
          payload: {
            recordDate: '2026-12-02',
            content: { ...PERIODIC_CONTENT, topic: '演示周期检查-复核（测试）' },
            action: 'submit',
          },
        });
        expect(chiefPatched.statusCode).toBe(200);
        expect(chiefPatched.json<RecordBody>().content.topic).toBe('演示周期检查-复核（测试）');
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

    it('验收5：总监能看并审批两个新分组记录，类型中文名与分组筛选正确', async () => {
      await withGroupApp(database, 'approval', async ({ handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const company = await createViaApi(handle, fixture.tokens.inspector, projectId, 'review', 'company_qualification', COMPANY_CONTENT, 'submit');
        const periodic = await createViaApi(handle, fixture.tokens.inspector, projectId, 'check', 'periodic', PERIODIC_CONTENT, 'submit');

        const pending = await handle.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/approvals/pending?targetType=daily_record`,
          headers: auth(fixture.tokens.chief),
        });
        expect(pending.statusCode).toBe(200);
        const pendingBody = pending.json<PendingBody>();
        expect(pendingBody.total).toBe(2);
        expect(pendingBody.items.map((item) => item.id).sort()).toEqual(
          [company.id, periodic.id].sort(),
        );
        expect(pendingBody.items.find((item) => item.id === company.id)?.typeLabel).toBe(
          '审查审核 / 公司资质审查',
        );
        expect(pendingBody.items.find((item) => item.id === periodic.id)?.typeLabel).toBe(
          '检查 / 周期检查',
        );

        const filteredReview = await handle.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/approvals/pending?targetType=daily_record&groupCode=review`,
          headers: auth(fixture.tokens.chief),
        });
        expect(filteredReview.statusCode).toBe(200);
        expect(filteredReview.json<PendingBody>().total).toBe(1);
        expect(filteredReview.json<PendingBody>().items[0]?.id).toBe(company.id);

        const filteredCheck = await handle.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/approvals/pending?targetType=daily_record&groupCode=check`,
          headers: auth(fixture.tokens.chief),
        });
        expect(filteredCheck.statusCode).toBe(200);
        expect(filteredCheck.json<PendingBody>().total).toBe(1);
        expect(filteredCheck.json<PendingBody>().items[0]?.id).toBe(periodic.id);

        const approve = await handle.app.inject({
          method: 'POST',
          url: `/projects/${projectId}/approvals/approve`,
          headers: auth(fixture.tokens.chief),
          payload: { targetType: 'daily_record', ids: [company.id, periodic.id], expectedStatus: 'submitted' },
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
        expect(logLabels).toContain('审查审核 / 公司资质审查');
        expect(logLabels).toContain('检查 / 周期检查');
      });
    });
  });
});