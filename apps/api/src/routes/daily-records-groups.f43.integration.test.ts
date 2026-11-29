/**
 * F-43 三个新分组（工程款支付及索赔、工程单据、其他/工作记录及总结）集成用例（真实数据库）。
 *
 * 覆盖：11 个子类型的新建/暂存/保存、字段与跨字段校验、摘要、状态规则、
 * 双向权限、跨项目/跨公司隔离，以及总监审批与类型中文名。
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

const CONSTRUCTION_PAYMENT_CONTENT = {
  requestUnit: '演示施工单位-甲（测试）',
  totalInvestment: '20000000.00',
  contractAmount: '15000000.00',
  periodNo: 3,
  declaredValue: '1200000.00',
  supervisorApprovedValue: '1150000.00',
  auditApprovedValue: '1100000.00',
  ownerAuditValue: '1100000.00',
  paymentRatio: '80.00',
  payableAmount: '920000.00',
  actualPaidAmount: '920000.00',
  supervisorOpinion: '审核意见：同意支付（测试）',
};

const OTHER_PAYMENT_CONTENT = {
  paymentType: 'design',
  requestUnit: '演示设计单位-乙（测试）',
  contractAmount: '800000.00',
  periodNo: 2,
  declaredValue: '200000.00',
  supervisorApprovedValue: '195000.00',
  paymentRatio: '75.00',
  actualPaidAmount: '150000.50',
  supervisorOpinion: '审核意见：同意支付（测试）',
};

const INVESTMENT_ADVICE_CONTENT = {
  reason: '演示事由：造价偏高（测试）',
  amount: '50000.00',
  advice: '建议优化设计以控制投资（测试）',
  recipient: '演示建设单位-甲（测试）',
  content: '建议书内容：调整材料选型（测试）',
  archived: true,
  majorQualityDefect: false,
  majorSafetyHazard: false,
};

const COST_CLAIM_CONTENT = {
  claimUnit: '演示施工单位-甲（测试）',
  claimDate: '2026-11-20',
  claimAmount: '80000.00',
  reason: '索赔事由：停工待图（测试）',
  supervisorOpinion: '监理审核意见：同意部分索赔（测试）',
  ownerOpinion: '建设单位审批意见：同意（测试）',
  auditOpinion: '审计审核意见：核减后同意（测试）',
  approvalDate: '2026-11-25',
  approvedAmount: '76000.00',
};

const SCHEDULE_CLAIM_CONTENT = {
  claimUnit: '演示施工单位-甲（测试）',
  part: '3# 楼主体结构（测试）',
  claimDate: '2026-11-20',
  claimDays: 10,
  reason: '工期索赔事由：停工待图（测试）',
  supervisorOpinion: '监理审核意见：同意（测试）',
  approvalDate: '2026-11-25',
  approvedDays: 8,
};

const CONTACT_SHEET_CONTENT = {
  issuer: '演示监理单位-甲（测试）',
  recipient: '演示施工单位-甲（测试）',
  cc: '演示建设单位-甲（测试）',
  subject: '关于临边防护整改（测试）',
  content: '工作联系单内容（测试）',
  notes: '注意事项：三日内回复（测试）',
  replied: true,
  replyStatus: '已回复并整改（测试）',
};

const DESIGN_CHANGE_CONTENT = {
  issuer: '演示设计单位-乙（测试）',
  recipient: '演示施工单位-甲（测试）',
  subject: '变更事由：调整构造柱（测试）',
  content: '变更内容：构造柱截面调整（测试）',
  notes: '注意事项：按图施工（测试）',
};

const SITE_VISA_CONTENT = {
  visaParty: '演示施工单位-甲（测试）',
  part: '3# 楼基础（测试）',
  content: '签证内容：基础加深处理（测试）',
  quantityOrAmount: 'C30 混凝土 12 立方米（测试）',
};

const PRICE_INQUIRY_CONTENT = {
  department: '演示监理项目部（测试）',
  inquirers: '演示询价人（测试）',
  content: '询价内容：钢筋价格（测试）',
  method: '电话询价（测试）',
  confirmedPrice: '3980.00',
};

const OTHER_CONTENT = {
  unit: '演示监理单位-甲（测试）',
  person: '演示人员（测试）',
  content: '工作记录内容（测试）',
};

const SUMMARY_CONTENT = {
  projectName: '演示项目-甲（测试）',
  agency: '演示监理项目部（测试）',
  contractPerformance: '合同履约情况：正常（测试）',
  effectiveness: '监理工作成效：质量安全受控（测试）',
  issuesHandling: '问题处理情况：已闭环（测试）',
  suggestions: '说明和建议：加强巡查（测试）',
};

interface GroupCase {
  readonly groupCode: string;
  readonly subType: string;
  readonly content: Readonly<Record<string, unknown>>;
  readonly summary: string;
}

const GROUP_CASES: readonly GroupCase[] = [
  {
    groupCode: 'payment_claim',
    subType: 'construction_payment',
    content: CONSTRUCTION_PAYMENT_CONTENT,
    summary: '施工单位｜演示施工单位-甲（测试）｜第3期｜实际支付 920000.00 元',
  },
  {
    groupCode: 'payment_claim',
    subType: 'other_payment',
    content: OTHER_PAYMENT_CONTENT,
    summary: '设计单位｜演示设计单位-乙（测试）｜第2期｜实际支付 150000.50 元',
  },
  {
    groupCode: 'payment_claim',
    subType: 'investment_advice',
    content: INVESTMENT_ADVICE_CONTENT,
    summary: '演示事由：造价偏高（测试）｜发文对象：演示建设单位-甲（测试）',
  },
  {
    groupCode: 'payment_claim',
    subType: 'cost_claim',
    content: COST_CLAIM_CONTENT,
    summary: '演示施工单位-甲（测试）｜2026-11-20｜索赔 80000.00 元',
  },
  {
    groupCode: 'payment_claim',
    subType: 'schedule_claim',
    content: SCHEDULE_CLAIM_CONTENT,
    summary: '演示施工单位-甲（测试）｜3# 楼主体结构（测试）｜索赔 10 天',
  },
  {
    groupCode: 'document',
    subType: 'contact_sheet',
    content: CONTACT_SHEET_CONTENT,
    summary: '演示监理单位-甲（测试）→演示施工单位-甲（测试）｜关于临边防护整改（测试）',
  },
  {
    groupCode: 'document',
    subType: 'design_change',
    content: DESIGN_CHANGE_CONTENT,
    summary: '演示设计单位-乙（测试）→演示施工单位-甲（测试）｜变更事由：调整构造柱（测试）',
  },
  {
    groupCode: 'document',
    subType: 'site_visa',
    content: SITE_VISA_CONTENT,
    summary: '演示施工单位-甲（测试）｜3# 楼基础（测试）｜C30 混凝土 12 立方米（测试）',
  },
  {
    groupCode: 'document',
    subType: 'price_inquiry',
    content: PRICE_INQUIRY_CONTENT,
    summary: '演示监理项目部（测试）｜询价内容：钢筋价格（测试）',
  },
  {
    groupCode: 'other',
    subType: 'other',
    content: OTHER_CONTENT,
    summary: '演示监理单位-甲（测试）｜演示人员（测试）｜工作记录内容（测试）',
  },
  {
    groupCode: 'other',
    subType: 'summary',
    content: SUMMARY_CONTENT,
    summary: '演示项目-甲（测试）｜演示监理项目部（测试）｜监理工作成效：质量安全受控（测试）',
  },
];

/** 每个分组一条代表性子类型，用于双向权限与隔离用例。 */
const PERMISSION_CASES: readonly GroupCase[] = [
  GROUP_CASES[0] as GroupCase,
  GROUP_CASES[5] as GroupCase,
  GROUP_CASES[9] as GroupCase,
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

async function markRecordStatus(
  db: Db,
  projectId: string,
  recordId: string,
  status: 'approved' | 'returned',
  decidedByUserId: string | null,
): Promise<void> {
  await db.query(
    `UPDATE daily_records
     SET status = $3, decided_at = NOW(), decided_by_user_id = $4
     WHERE project_id = $1 AND id = $2`,
    [projectId, recordId, status, decidedByUserId],
  );
}

describe('F-43 每日记录新分组', () => {
  registerDatabaseSuite('项目每日记录 F-43 分组', (database: DatabaseSuite) => {
    it('验收1：11 个子类型可暂存/提交，返回值与库内容一致，decimal 字段为字符串', async () => {
      await withGroupApp(database, 'create', async ({ db, handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        let index = 0;
        for (const testCase of GROUP_CASES) {
          index += 1;
          const action = index % 2 === 0 ? 'submit' : 'draft';
          const created = await createViaApi(
            handle,
            fixture.tokens.inspector,
            projectId,
            testCase.groupCode,
            testCase.subType,
            testCase.content,
            action,
          );
          expect(created.groupCode).toBe(testCase.groupCode);
          expect(created.subType).toBe(testCase.subType);
          expect(created.recordDate).toBe('2026-11-30');
          expect(created.content).toEqual(testCase.content);
          expect(created.status).toBe(action === 'draft' ? 'draft' : 'submitted');
          expect(created.submittedAt === null).toBe(action === 'draft');

          const row = await db.query<{
            content: Record<string, unknown>;
            quantity: string | null;
            period: string | null;
            amount_type: string | null;
          }>(
            `SELECT content,
                    content->>'actualPaidAmount' AS quantity,
                    content->>'periodNo' AS period,
                    jsonb_typeof(content->'periodNo') AS amount_type
             FROM daily_records WHERE id = $1`,
            [created.id],
          );
          expect(row.rows[0]?.content).toEqual(testCase.content);
          if (testCase.subType === 'construction_payment') {
            expect(row.rows[0]?.quantity).toBe('920000.00');
            expect(row.rows[0]?.amount_type).toBe('number');
            expect(row.rows[0]?.period).toBe('3');
          }
        }

        const listed = await listViaApi(handle, fixture.tokens.inspector, projectId, 'groupCode=payment_claim');
        expect(listed.total).toBe(5);
        const documents = await listViaApi(handle, fixture.tokens.inspector, projectId, 'groupCode=document');
        expect(documents.total).toBe(4);
        const others = await listViaApi(handle, fixture.tokens.inspector, projectId, 'groupCode=other');
        expect(others.total).toBe(2);
      });
    });

    it('验收4：每个子类型的必填、类型、多余字段与跨字段规则一律 400 且不落库', async () => {
      await withGroupApp(database, 'validation', async ({ db, handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const before = await countRecords(db, projectId);
        const invalid: ReadonlyArray<{
          readonly groupCode: string;
          readonly subType: string;
          readonly content: Readonly<Record<string, unknown>>;
        }> = [
          // 施工款项支付情况
          { groupCode: 'payment_claim', subType: 'construction_payment', content: { ...CONSTRUCTION_PAYMENT_CONTENT, requestUnit: '' } },
          { groupCode: 'payment_claim', subType: 'construction_payment', content: { ...CONSTRUCTION_PAYMENT_CONTENT, periodNo: 0 } },
          { groupCode: 'payment_claim', subType: 'construction_payment', content: { ...CONSTRUCTION_PAYMENT_CONTENT, paymentRatio: '100.01' } },
          { groupCode: 'payment_claim', subType: 'construction_payment', content: { ...CONSTRUCTION_PAYMENT_CONTENT, actualPaidAmount: '12.345' } },
          { groupCode: 'payment_claim', subType: 'construction_payment', content: { ...CONSTRUCTION_PAYMENT_CONTENT, paymentType: 'design' } },
          // 其他款项支付情况
          { groupCode: 'payment_claim', subType: 'other_payment', content: { ...OTHER_PAYMENT_CONTENT, paymentType: 'contractor' } },
          { groupCode: 'payment_claim', subType: 'other_payment', content: { ...OTHER_PAYMENT_CONTENT, paymentType: undefined } },
          { groupCode: 'payment_claim', subType: 'other_payment', content: { ...OTHER_PAYMENT_CONTENT, contractAmount: 100 } },
          { groupCode: 'payment_claim', subType: 'other_payment', content: { ...OTHER_PAYMENT_CONTENT, extra: '不允许' } },
          // 投资建议书
          { groupCode: 'payment_claim', subType: 'investment_advice', content: { ...INVESTMENT_ADVICE_CONTENT, reason: '' } },
          { groupCode: 'payment_claim', subType: 'investment_advice', content: { ...INVESTMENT_ADVICE_CONTENT, archived: 'true' } },
          { groupCode: 'payment_claim', subType: 'investment_advice', content: { ...INVESTMENT_ADVICE_CONTENT, amount: '-1' } },
          { groupCode: 'payment_claim', subType: 'investment_advice', content: { ...INVESTMENT_ADVICE_CONTENT, extra: '不允许' } },
          // 费用索赔（跨字段：审批日期不得早于索赔时间）
          { groupCode: 'payment_claim', subType: 'cost_claim', content: { ...COST_CLAIM_CONTENT, claimUnit: '' } },
          { groupCode: 'payment_claim', subType: 'cost_claim', content: { ...COST_CLAIM_CONTENT, claimDate: '2026-02-30' } },
          { groupCode: 'payment_claim', subType: 'cost_claim', content: { ...COST_CLAIM_CONTENT, approvalDate: '2026-11-19' } },
          { groupCode: 'payment_claim', subType: 'cost_claim', content: { ...COST_CLAIM_CONTENT, claimAmount: 80000 } },
          { groupCode: 'payment_claim', subType: 'cost_claim', content: { ...COST_CLAIM_CONTENT, reason: '长'.repeat(2001) } },
          // 工期索赔（跨字段：审批日期不得早于索赔时间）
          { groupCode: 'payment_claim', subType: 'schedule_claim', content: { ...SCHEDULE_CLAIM_CONTENT, claimDays: 0 } },
          { groupCode: 'payment_claim', subType: 'schedule_claim', content: { ...SCHEDULE_CLAIM_CONTENT, claimDays: '10' } },
          { groupCode: 'payment_claim', subType: 'schedule_claim', content: { ...SCHEDULE_CLAIM_CONTENT, part: '' } },
          { groupCode: 'payment_claim', subType: 'schedule_claim', content: { ...SCHEDULE_CLAIM_CONTENT, approvalDate: '2026-11-01' } },
          { groupCode: 'payment_claim', subType: 'schedule_claim', content: { ...SCHEDULE_CLAIM_CONTENT, extra: '不允许' } },
          // 工作联系单
          { groupCode: 'document', subType: 'contact_sheet', content: { ...CONTACT_SHEET_CONTENT, subject: '' } },
          { groupCode: 'document', subType: 'contact_sheet', content: { ...CONTACT_SHEET_CONTENT, replied: 'true' } },
          { groupCode: 'document', subType: 'contact_sheet', content: { ...CONTACT_SHEET_CONTENT, cc: '单'.repeat(501) } },
          { groupCode: 'document', subType: 'contact_sheet', content: { ...CONTACT_SHEET_CONTENT, extra: '不允许' } },
          // 设计变更通知单
          { groupCode: 'document', subType: 'design_change', content: { ...DESIGN_CHANGE_CONTENT, content: '' } },
          { groupCode: 'document', subType: 'design_change', content: { ...DESIGN_CHANGE_CONTENT, subject: '' } },
          { groupCode: 'document', subType: 'design_change', content: { ...DESIGN_CHANGE_CONTENT, content: '长'.repeat(2001) } },
          { groupCode: 'document', subType: 'design_change', content: { ...DESIGN_CHANGE_CONTENT, extra: '不允许' } },
          // 工程签证
          { groupCode: 'document', subType: 'site_visa', content: { ...SITE_VISA_CONTENT, visaParty: '' } },
          { groupCode: 'document', subType: 'site_visa', content: { ...SITE_VISA_CONTENT, quantityOrAmount: 12 } },
          { groupCode: 'document', subType: 'site_visa', content: { ...SITE_VISA_CONTENT, content: '长'.repeat(2001) } },
          { groupCode: 'document', subType: 'site_visa', content: { ...SITE_VISA_CONTENT, extra: '不允许' } },
          // 询价工作
          { groupCode: 'document', subType: 'price_inquiry', content: { ...PRICE_INQUIRY_CONTENT, method: '' } },
          { groupCode: 'document', subType: 'price_inquiry', content: { ...PRICE_INQUIRY_CONTENT, confirmedPrice: '1.234' } },
          { groupCode: 'document', subType: 'price_inquiry', content: { ...PRICE_INQUIRY_CONTENT, confirmedPrice: 3980 } },
          { groupCode: 'document', subType: 'price_inquiry', content: { ...PRICE_INQUIRY_CONTENT, extra: '不允许' } },
          // 其他
          { groupCode: 'other', subType: 'other', content: { ...OTHER_CONTENT, person: '' } },
          { groupCode: 'other', subType: 'other', content: { ...OTHER_CONTENT, content: '长'.repeat(2001) } },
          { groupCode: 'other', subType: 'other', content: { ...OTHER_CONTENT, extra: '不允许' } },
          // 总结
          { groupCode: 'other', subType: 'summary', content: { ...SUMMARY_CONTENT, projectName: '' } },
          { groupCode: 'other', subType: 'summary', content: { ...SUMMARY_CONTENT, effectiveness: '' } },
          { groupCode: 'other', subType: 'summary', content: { ...SUMMARY_CONTENT, suggestions: '长'.repeat(2001) } },
          { groupCode: 'other', subType: 'summary', content: { ...SUMMARY_CONTENT, extra: '不允许' } },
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

        // 跨字段通过：审批日期与索赔时间同日允许。
        await createViaApi(handle, fixture.tokens.prof, projectId, 'payment_claim', 'cost_claim', {
          ...COST_CLAIM_CONTENT,
          approvalDate: '2026-11-20',
        }, 'draft');
        await createViaApi(handle, fixture.tokens.prof, projectId, 'payment_claim', 'schedule_claim', {
          ...SCHEDULE_CLAIM_CONTENT,
          approvalDate: '2026-11-20',
        }, 'draft');
        expect(await countRecords(db, projectId)).toBe(before + 2);
      });
    });

    it('验收2/3：摘要按口径生成，超 120 字截断', async () => {
      await withGroupApp(database, 'summary', async ({ handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        for (const testCase of GROUP_CASES) {
          const created = await createViaApi(
            handle,
            fixture.tokens.inspector,
            projectId,
            testCase.groupCode,
            testCase.subType,
            testCase.content,
            'draft',
          );
          expect(created.summary).toBe(testCase.summary);
        }

        const longContent = {
          ...OTHER_CONTENT,
          unit: `演示超长单位${'甲'.repeat(80)}（测试）`,
          content: `演示超长内容${'乙'.repeat(80)}（测试）`,
        };
        const long = await createViaApi(handle, fixture.tokens.inspector, projectId, 'other', 'other', longContent, 'draft');
        expect(long.summary).not.toBe('');
        expect([...long.summary].length).toBe(120);
        expect(buildDailyRecordSummary('other', 'other', longContent)).toBe(long.summary);
      });
    });

    it('验收4：本人 submitted 无 update_any 改 403；approved 改 409 RECORD_LOCKED（三个分组各一条）', async () => {
      await withGroupApp(database, 'status', async ({ db, handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        for (const testCase of PERMISSION_CASES) {
          const submitted = await createViaApi(
            handle,
            fixture.tokens.inspector,
            projectId,
            testCase.groupCode,
            testCase.subType,
            testCase.content,
            'submit',
          );
          const ownSubmitted = await handle.app.inject({
            method: 'PATCH',
            url: recordPath(projectId, submitted.id),
            headers: auth(fixture.tokens.inspector),
            payload: {
              recordDate: '2026-12-01',
              content: testCase.content,
              action: 'submit',
            },
          });
          expect(ownSubmitted.statusCode).toBe(403);
          expect(ownSubmitted.json()).toMatchObject({ code: 'FORBIDDEN' });

          await markRecordStatus(db, projectId, submitted.id, 'approved', fixture.users.chief.id);
          const locked = await handle.app.inject({
            method: 'PATCH',
            url: recordPath(projectId, submitted.id),
            headers: auth(fixture.tokens.chief),
            payload: {
              recordDate: '2026-12-01',
              content: testCase.content,
              action: 'submit',
            },
          });
          expect(locked.statusCode).toBe(409);
          expect(locked.json()).toMatchObject({ code: 'RECORD_LOCKED' });
        }
      });
    });

    it('双向权限：有权限能看能建能改，无权限看不到做不了（三个新分组各一组）', async () => {
      await withGroupApp(database, 'permissions', async ({ handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;

        for (const testCase of PERMISSION_CASES) {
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

        const ownDraft = await createViaApi(
          handle,
          fixture.tokens.inspector,
          projectId,
          'payment_claim',
          'construction_payment',
          CONSTRUCTION_PAYMENT_CONTENT,
          'draft',
        );
        const ownPatched = await handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, ownDraft.id),
          headers: auth(fixture.tokens.inspector),
          payload: {
            recordDate: '2026-12-01',
            content: { ...CONSTRUCTION_PAYMENT_CONTENT, actualPaidAmount: '910000.00' },
            action: 'draft',
          },
        });
        expect(ownPatched.statusCode).toBe(200);
        expect(ownPatched.json<RecordBody>().content.actualPaidAmount).toBe('910000.00');

        const submitted = await createViaApi(
          handle,
          fixture.tokens.prof,
          projectId,
          'document',
          'contact_sheet',
          CONTACT_SHEET_CONTENT,
          'submit',
        );
        const chiefPatched = await handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, submitted.id),
          headers: auth(fixture.tokens.chief),
          payload: {
            recordDate: '2026-12-02',
            content: { ...CONTACT_SHEET_CONTENT, subject: '关于临边防护整改的通知（测试）' },
            action: 'submit',
          },
        });
        expect(chiefPatched.statusCode).toBe(200);
        expect(chiefPatched.json<RecordBody>().content.subject).toBe('关于临边防护整改的通知（测试）');
      });
    });

    it('跨项目/跨公司：列表与详情双向隔离，伪造范围取不到数据', async () => {
      await withGroupApp(database, 'isolation', async ({ db, handle, fixture }) => {
        const projectA = fixture.tenantA.projectAId;
        const projectB = fixture.tenantA.projectBId;
        const tenantBProject = fixture.tenantB.projectId;

        for (const testCase of PERMISSION_CASES) {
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

    it('验收5：总监能看并审批三个分组记录，类型中文名与分组筛选正确', async () => {
      await withGroupApp(database, 'approval', async ({ handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const payment = await createViaApi(handle, fixture.tokens.inspector, projectId, 'payment_claim', 'cost_claim', COST_CLAIM_CONTENT, 'submit');
        const document = await createViaApi(handle, fixture.tokens.inspector, projectId, 'document', 'site_visa', SITE_VISA_CONTENT, 'submit');
        const other = await createViaApi(handle, fixture.tokens.inspector, projectId, 'other', 'summary', SUMMARY_CONTENT, 'submit');

        const pending = await handle.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/approvals/pending?targetType=daily_record`,
          headers: auth(fixture.tokens.chief),
        });
        expect(pending.statusCode).toBe(200);
        const pendingBody = pending.json<PendingBody>();
        expect(pendingBody.total).toBe(3);
        expect(pendingBody.items.map((item) => item.id).sort()).toEqual(
          [payment.id, document.id, other.id].sort(),
        );
        const labels = new Map(pendingBody.items.map((item) => [item.id, item.typeLabel]));
        expect(labels.get(payment.id)).toBe('工程款支付及索赔 / 费用索赔');
        expect(labels.get(document.id)).toBe('工程单据 / 工程签证');
        expect(labels.get(other.id)).toBe('其他/工作记录及总结 / 总结');

        for (const [groupCode, expectedId] of [
          ['payment_claim', payment.id],
          ['document', document.id],
          ['other', other.id],
        ] as const) {
          const filtered = await handle.app.inject({
            method: 'GET',
            url: `/projects/${projectId}/approvals/pending?targetType=daily_record&groupCode=${groupCode}`,
            headers: auth(fixture.tokens.chief),
          });
          expect(filtered.statusCode).toBe(200);
          expect(filtered.json<PendingBody>().total).toBe(1);
          expect(filtered.json<PendingBody>().items[0]?.id).toBe(expectedId);
        }

        const approve = await handle.app.inject({
          method: 'POST',
          url: `/projects/${projectId}/approvals/approve`,
          headers: auth(fixture.tokens.chief),
          payload: {
            targetType: 'daily_record',
            ids: [payment.id, document.id, other.id],
            expectedStatus: 'submitted',
          },
        });
        expect(approve.statusCode).toBe(200);
        expect(approve.json()).toMatchObject({ approvedCount: 3 });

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
        expect(logLabels).toContain('工程款支付及索赔 / 费用索赔');
        expect(logLabels).toContain('工程单据 / 工程签证');
        expect(logLabels).toContain('其他/工作记录及总结 / 总结');
      });
    });
  });
});