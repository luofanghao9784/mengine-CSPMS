/**
 * F-41 三个新分组（旁站、验收情况、会议情况）集成用例（真实数据库）。
 *
 * 覆盖：新建/暂存/保存、字段与跨字段校验、摘要、双向权限、
 * 跨项目/跨公司隔离，以及总监审批与类型中文名。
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
import type { ProjectStatus } from '../data/types.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import { type DatabaseSuite, registerDatabaseSuite, runCli } from '../db/test-support.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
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
const RECORD_DATE = '2026-11-30';

const SIDE_CONTENT = {
  keyPartProcess: '土方回填（测试）',
  contractor: '演示施工单位-甲（测试）',
  sidePart: '1# 楼基础（测试）',
  startAt: '2026-11-30T08:00',
  endAt: '2026-11-30T12:00',
  managersPresent: true,
  workersInput: '木工 8 人（测试）',
  materialCheck: '材料合格（测试）',
  machinery: '挖掘机 1 台（测试）',
  planConformity: '符合方案（测试）',
  testingSampling: '见证取样 1 组（测试）',
  otherWork: '无（测试）',
  constructionStatus: '土方回填分层夯实（测试）',
  issues: '无（测试）',
  rectification: '无（测试）',
};

const EQUIPMENT_CONTENT = {
  equipmentName: '演示塔吊（测试）',
  specification: 'QTZ63（测试）',
  quantity: '2.00',
  unit: '台',
  manufacturer: '演示设备厂（测试）',
  ownerUnit: '演示产权单位（测试）',
  installUnit: '演示安装单位（测试）',
  applicantUnit: '演示施工单位-甲（测试）',
  acceptor: '测试-验收人（演示）',
  entryDate: '2026-11-01',
  nextCheckDate: '2026-12-01',
  exitDate: '2027-01-01',
  conclusion: 'approved',
};

const ACCEPTANCE_CONTENT = {
  workName: '演示验收工作（测试）',
  part: '1# 楼 3 层（测试）',
  applicantUnit: '演示施工单位-甲（测试）',
  acceptors: '测试-验收人（演示）',
  acceptedAt: '2026-11-30T14:00',
  result: 'pass',
  issues: '无（测试）',
  rectificationRequirement: '无（测试）',
  rectificationStatus: '已完成（测试）',
};

const MEETING_BASE = {
  meetingAt: '2026-11-30T09:00',
  location: '演示会议室（测试）',
  host: '测试-主持人（演示）',
  recorder: '测试-记录人（演示）',
  content: '会议内容（测试）',
};

const FIRST_SITE_CONTENT = { ...MEETING_BASE, topic: '演示主题（测试）' };
const REGULAR_CONTENT = { ...MEETING_BASE, meetingName: '演示监理例会（测试）', session: 3 };
const TOPIC_CONTENT = { ...MEETING_BASE, topic: '演示专题（测试）', category: 'quality' };

interface GroupCase {
  readonly groupCode: string;
  readonly subType: string;
  readonly content: Readonly<Record<string, unknown>>;
}

const SUBTYPE_CASES: readonly GroupCase[] = [
  { groupCode: 'side_station', subType: 'quality', content: SIDE_CONTENT },
  { groupCode: 'side_station', subType: 'safety', content: SIDE_CONTENT },
  { groupCode: 'acceptance', subType: 'equipment_entry', content: EQUIPMENT_CONTENT },
  { groupCode: 'acceptance', subType: 'safety', content: ACCEPTANCE_CONTENT },
  { groupCode: 'acceptance', subType: 'inspection_lot', content: ACCEPTANCE_CONTENT },
  { groupCode: 'acceptance', subType: 'division', content: ACCEPTANCE_CONTENT },
  { groupCode: 'acceptance', subType: 'unit', content: ACCEPTANCE_CONTENT },
  { groupCode: 'meeting', subType: 'first_site', content: FIRST_SITE_CONTENT },
  { groupCode: 'meeting', subType: 'regular', content: REGULAR_CONTENT },
  { groupCode: 'meeting', subType: 'topic', content: TOPIC_CONTENT },
];

/** 每个分组取一个代表子类型，用于权限、隔离、审批等分组级用例。 */
const GROUP_CASES: readonly GroupCase[] = [
  { groupCode: 'side_station', subType: 'quality', content: SIDE_CONTENT },
  { groupCode: 'acceptance', subType: 'equipment_entry', content: EQUIPMENT_CONTENT },
  { groupCode: 'meeting', subType: 'regular', content: REGULAR_CONTENT },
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
  fn: (context: {
    readonly db: Db;
    readonly handle: AppHandle;
    readonly fixture: Fixture;
  }) => Promise<void>,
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
  const adminAMember = await findActiveTenantMemberForUser(
    db,
    seeded.tenantA.ownerUserId,
    seeded.tenantA.tenantId,
  );
  const adminBMember = await findActiveTenantMemberForUser(
    db,
    seeded.tenantB.adminUserId,
    seeded.tenantB.tenantId,
  );
  const chiefMember = await findActiveTenantMemberForUser(
    db,
    seeded.users.chief.id,
    seeded.tenantA.tenantId,
  );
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
): Promise<RecordBody> {
  const response = await handle.app.inject({
    method: 'POST',
    url: recordsPath(projectId),
    headers: auth(token),
    payload: { groupCode, subType, recordDate: RECORD_DATE, content, action },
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

describe('F-41 每日记录旁站、验收情况、会议情况分组', () => {
  registerDatabaseSuite('项目每日记录 F-41 分组', (database: DatabaseSuite) => {
    it('每个子类型可暂存/提交，返回值与库内容一致，数量与期数按口径存储', async () => {
      await withGroupApp(database, 'create', async ({ db, handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;

        for (const testCase of SUBTYPE_CASES) {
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
          expect(draft.recordDate).toBe(RECORD_DATE);
          expect(draft.submittedAt).toBeNull();
          expect(draft.content).toEqual(testCase.content);
        }

        const submitted = await createViaApi(
          handle,
          fixture.tokens.prof,
          projectId,
          'side_station',
          'quality',
          SIDE_CONTENT,
          'submit',
        );
        expect(submitted.status).toBe('submitted');
        expect(submitted.submittedAt).not.toBeNull();

        const equipment = await createViaApi(
          handle,
          fixture.tokens.safety,
          projectId,
          'acceptance',
          'equipment_entry',
          EQUIPMENT_CONTENT,
          'submit',
        );
        expect(equipment.status).toBe('submitted');

        const meeting = await createViaApi(
          handle,
          fixture.tokens.inspector,
          projectId,
          'meeting',
          'regular',
          REGULAR_CONTENT,
          'submit',
        );
        expect(meeting.status).toBe('submitted');

        const rows = await db.query<{
          quantity: string;
          session: string;
          conclusion: string;
        }>(
          `SELECT content->>'quantity' AS quantity,
                  content->>'session' AS session,
                  content->>'conclusion' AS conclusion
           FROM daily_records
           WHERE id = ANY($1::uuid[])`,
          [[equipment.id, meeting.id]],
        );
        expect(rows.rows.map((row) => row.quantity).filter(Boolean)).toEqual(['2.00']);
        expect(rows.rows.map((row) => row.session).filter(Boolean)).toEqual(['3']);
        expect(rows.rows.map((row) => row.conclusion).filter(Boolean)).toEqual(['approved']);
      });
    });

    it('每个子类型的必填为空、类型非法、多余字段与跨字段规则一律 400 且不落库', async () => {
      await withGroupApp(database, 'validation', async ({ db, handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const before = await countRecords(db, projectId);
        const invalid: ReadonlyArray<GroupCase> = [
          { groupCode: 'side_station', subType: 'quality', content: { ...SIDE_CONTENT, keyPartProcess: '' } },
          { groupCode: 'side_station', subType: 'quality', content: { ...SIDE_CONTENT, extra: '不允许' } },
          { groupCode: 'side_station', subType: 'quality', content: { ...SIDE_CONTENT, startAt: '2026-02-30T10:00' } },
          { groupCode: 'side_station', subType: 'safety', content: { ...SIDE_CONTENT, contractor: '' } },
          { groupCode: 'side_station', subType: 'safety', content: { ...SIDE_CONTENT, extra: '不允许' } },
          { groupCode: 'side_station', subType: 'safety', content: { ...SIDE_CONTENT, managersPresent: '是' } },
          { groupCode: 'acceptance', subType: 'equipment_entry', content: { ...EQUIPMENT_CONTENT, equipmentName: '' } },
          { groupCode: 'acceptance', subType: 'equipment_entry', content: { ...EQUIPMENT_CONTENT, extra: '不允许' } },
          { groupCode: 'acceptance', subType: 'equipment_entry', content: { ...EQUIPMENT_CONTENT, quantity: 2.5 } },
          { groupCode: 'acceptance', subType: 'equipment_entry', content: { ...EQUIPMENT_CONTENT, unit: '台'.repeat(21) } },
          { groupCode: 'acceptance', subType: 'equipment_entry', content: { ...EQUIPMENT_CONTENT, entryDate: '2026-02-30' } },
          { groupCode: 'acceptance', subType: 'safety', content: { ...ACCEPTANCE_CONTENT, workName: '' } },
          { groupCode: 'acceptance', subType: 'safety', content: { ...ACCEPTANCE_CONTENT, extra: '不允许' } },
          { groupCode: 'acceptance', subType: 'safety', content: { ...ACCEPTANCE_CONTENT, acceptedAt: '2026-11-30T24:00' } },
          { groupCode: 'acceptance', subType: 'inspection_lot', content: { ...ACCEPTANCE_CONTENT, part: '' } },
          { groupCode: 'acceptance', subType: 'inspection_lot', content: { ...ACCEPTANCE_CONTENT, extra: '不允许' } },
          { groupCode: 'acceptance', subType: 'inspection_lot', content: { ...ACCEPTANCE_CONTENT, result: 'unknown' } },
          { groupCode: 'acceptance', subType: 'division', content: { ...ACCEPTANCE_CONTENT, acceptors: '' } },
          { groupCode: 'acceptance', subType: 'division', content: { ...ACCEPTANCE_CONTENT, extra: '不允许' } },
          { groupCode: 'acceptance', subType: 'division', content: { ...ACCEPTANCE_CONTENT, acceptedAt: '2026-11-30T14:00Z' } },
          { groupCode: 'acceptance', subType: 'unit', content: { ...ACCEPTANCE_CONTENT, applicantUnit: '' } },
          { groupCode: 'acceptance', subType: 'unit', content: { ...ACCEPTANCE_CONTENT, extra: '不允许' } },
          { groupCode: 'acceptance', subType: 'unit', content: { ...ACCEPTANCE_CONTENT, issues: 1 } },
          { groupCode: 'meeting', subType: 'first_site', content: { ...FIRST_SITE_CONTENT, topic: '' } },
          { groupCode: 'meeting', subType: 'first_site', content: { ...FIRST_SITE_CONTENT, extra: '不允许' } },
          { groupCode: 'meeting', subType: 'first_site', content: { ...FIRST_SITE_CONTENT, meetingAt: '2026-11-30T24:00' } },
          { groupCode: 'meeting', subType: 'regular', content: { ...REGULAR_CONTENT, meetingName: '' } },
          { groupCode: 'meeting', subType: 'regular', content: { ...REGULAR_CONTENT, extra: '不允许' } },
          { groupCode: 'meeting', subType: 'regular', content: { ...REGULAR_CONTENT, session: 0 } },
          { groupCode: 'meeting', subType: 'topic', content: { ...TOPIC_CONTENT, topic: '' } },
          { groupCode: 'meeting', subType: 'topic', content: { ...TOPIC_CONTENT, extra: '不允许' } },
          { groupCode: 'meeting', subType: 'topic', content: { ...TOPIC_CONTENT, category: 'other' } },

          { groupCode: 'side_station', subType: 'quality', content: { ...SIDE_CONTENT, endAt: '2026-11-30T07:00' } },
          { groupCode: 'acceptance', subType: 'equipment_entry', content: { ...EQUIPMENT_CONTENT, nextCheckDate: '2026-10-31' } },
          { groupCode: 'acceptance', subType: 'equipment_entry', content: { ...EQUIPMENT_CONTENT, exitDate: '2026-10-31' } },
          { groupCode: 'acceptance', subType: 'equipment_entry', content: { ...EQUIPMENT_CONTENT, conclusion: 'rejected' } },
          { groupCode: 'acceptance', subType: 'equipment_entry', content: { ...EQUIPMENT_CONTENT, rejectReason: '不符合要求（测试）' } },
          { groupCode: 'acceptance', subType: 'safety', content: { ...ACCEPTANCE_CONTENT, result: 'fail', issues: '' } },
        ];

        for (const payload of invalid) {
          const response = await handle.app.inject({
            method: 'POST',
            url: recordsPath(projectId),
            headers: auth(fixture.tokens.prof),
            payload: { ...payload, recordDate: RECORD_DATE, action: 'draft' },
          });
          expect(response.statusCode).toBe(400);
          expect(response.json()).toMatchObject({ code: 'INVALID_REQUEST' });
        }
        expect(await countRecords(db, projectId)).toBe(before);

        const rejected = await createViaApi(
          handle,
          fixture.tokens.prof,
          projectId,
          'acceptance',
          'equipment_entry',
          {
            ...EQUIPMENT_CONTENT,
            conclusion: 'rejected',
            rejectReason: '资料不齐全（测试）',
          },
          'draft',
        );
        expect(rejected.content.conclusion).toBe('rejected');

        const failed = await createViaApi(
          handle,
          fixture.tokens.prof,
          projectId,
          'acceptance',
          'safety',
          { ...ACCEPTANCE_CONTENT, result: 'fail', issues: '已整改（测试）' },
          'draft',
        );
        expect(failed.content.result).toBe('fail');

        const firstSession = await createViaApi(
          handle,
          fixture.tokens.prof,
          projectId,
          'meeting',
          'regular',
          { ...REGULAR_CONTENT, session: 1 },
          'draft',
        );
        expect(firstSession.content.session).toBe(1);
      });
    });

    it('摘要按口径生成，超 120 字截断', async () => {
      await withGroupApp(database, 'summary', async ({ handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        for (const testCase of SUBTYPE_CASES) {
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
        const longContent = {
          ...SIDE_CONTENT,
          constructionStatus: `演示超长施工情况${'甲'.repeat(300)}（测试）`,
        };
        await createViaApi(
          handle,
          fixture.tokens.inspector,
          projectId,
          'side_station',
          'quality',
          longContent,
          'draft',
        );

        const side = await listViaApi(
          handle,
          fixture.tokens.inspector,
          projectId,
          'groupCode=side_station&subType=quality',
        );
        const normal = side.items.find(
          (item) => item.content.constructionStatus === SIDE_CONTENT.constructionStatus,
        );
        expect(normal?.summary).toBe(
          '2026-11-30 土方回填（测试）｜演示施工单位-甲（测试）｜08:00–12:00｜土方回填分层夯实（测试）',
        );
        const long = side.items.find(
          (item) => item.content.constructionStatus === longContent.constructionStatus,
        );
        expect([...(long?.summary ?? '')].length).toBe(120);

        const acceptance = await listViaApi(
          handle,
          fixture.tokens.inspector,
          projectId,
          'groupCode=acceptance',
        );
        expect(
          acceptance.items.find((item) => item.subType === 'equipment_entry')?.summary,
        ).toBe('演示塔吊（测试）｜2.00台｜演示施工单位-甲（测试）｜同意进场');
        expect(
          acceptance.items.find((item) => item.subType === 'inspection_lot')?.summary,
        ).toBe('演示验收工作（测试）｜1# 楼 3 层（测试）｜结果：通过');

        const meeting = await listViaApi(
          handle,
          fixture.tokens.inspector,
          projectId,
          'groupCode=meeting',
        );
        expect(meeting.items.find((item) => item.subType === 'first_site')?.summary).toBe(
          '第一次工地会议｜演示主题（测试）｜2026-11-30 09:00｜演示会议室（测试）',
        );
        expect(meeting.items.find((item) => item.subType === 'regular')?.summary).toBe(
          '监理例会｜演示监理例会（测试） 第3期｜2026-11-30 09:00｜演示会议室（测试）',
        );
        expect(meeting.items.find((item) => item.subType === 'topic')?.summary).toBe(
          '专题会议｜演示专题（测试）｜2026-11-30 09:00｜演示会议室（测试）',
        );

        expect(buildDailyRecordSummary('side_station', 'quality', SIDE_CONTENT)).toBe(
          '2026-11-30 土方回填（测试）｜演示施工单位-甲（测试）｜08:00–12:00｜土方回填分层夯实（测试）',
        );
      });
    });

    it('双向权限：有权限能看能建能改，无权限看不到做不了（三个分组各一组）', async () => {
      await withGroupApp(database, 'permissions', async ({ handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;

        for (const testCase of GROUP_CASES) {
          for (const token of [
            fixture.tokens.chief,
            fixture.tokens.prof,
            fixture.tokens.safety,
            fixture.tokens.inspector,
          ]) {
            const list = await handle.app.inject({
              method: 'GET',
              url: `${recordsPath(projectId)}?groupCode=${testCase.groupCode}`,
              headers: auth(token),
            });
            expect(list.statusCode).toBe(200);
          }

          for (const token of [
            fixture.tokens.extOwner,
            fixture.tokens.extAuthority,
            fixture.tokens.extContractor,
          ]) {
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
              payload: { ...testCase, recordDate: RECORD_DATE, action: 'draft' },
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
            payload: { ...testCase, recordDate: RECORD_DATE, action: 'draft' },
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
            payload: { ...testCase, recordDate: RECORD_DATE, action: 'draft' },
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
          'side_station',
          'quality',
          SIDE_CONTENT,
          'draft',
        );
        const ownPatched = await handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, ownDraft.id),
          headers: auth(fixture.tokens.inspector),
          payload: {
            recordDate: '2026-12-01',
            content: { ...SIDE_CONTENT, sidePart: '2# 楼基础（测试）' },
            action: 'draft',
          },
        });
        expect(ownPatched.statusCode).toBe(200);
        expect(ownPatched.json<RecordBody>().content.sidePart).toBe('2# 楼基础（测试）');

        const submitted = await createViaApi(
          handle,
          fixture.tokens.safety,
          projectId,
          'acceptance',
          'equipment_entry',
          EQUIPMENT_CONTENT,
          'submit',
        );
        const chiefPatched = await handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, submitted.id),
          headers: auth(fixture.tokens.chief),
          payload: {
            recordDate: '2026-12-02',
            content: { ...EQUIPMENT_CONTENT, acceptor: '测试-总监代填（演示）' },
            action: 'submit',
          },
        });
        expect(chiefPatched.statusCode).toBe(200);
        expect(chiefPatched.json<RecordBody>().content.acceptor).toBe('测试-总监代填（演示）');
      });
    });

    it('状态规则：本人 submitted 无 update_any 改 403，approved 改 409 RECORD_LOCKED', async () => {
      await withGroupApp(database, 'status', async ({ handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;

        for (const testCase of GROUP_CASES) {
          const submitted = await createViaApi(
            handle,
            fixture.tokens.inspector,
            projectId,
            testCase.groupCode,
            testCase.subType,
            testCase.content,
            'submit',
          );

          const forbiddenPatch = await handle.app.inject({
            method: 'PATCH',
            url: recordPath(projectId, submitted.id),
            headers: auth(fixture.tokens.inspector),
            payload: { recordDate: '2026-12-01', content: testCase.content, action: 'submit' },
          });
          expect(forbiddenPatch.statusCode).toBe(403);
          expect(forbiddenPatch.json()).toMatchObject({ code: 'FORBIDDEN' });

          const approve = await handle.app.inject({
            method: 'POST',
            url: `/projects/${projectId}/approvals/approve`,
            headers: auth(fixture.tokens.chief),
            payload: {
              targetType: 'daily_record',
              ids: [submitted.id],
              expectedStatus: 'submitted',
            },
          });
          expect(approve.statusCode).toBe(200);

          const lockedPatch = await handle.app.inject({
            method: 'PATCH',
            url: recordPath(projectId, submitted.id),
            headers: auth(fixture.tokens.chief),
            payload: { recordDate: '2026-12-01', content: testCase.content, action: 'submit' },
          });
          expect(lockedPatch.statusCode).toBe(409);
          expect(lockedPatch.json()).toMatchObject({ code: 'RECORD_LOCKED' });
        }
      });
    });

    it('跨项目/跨公司：列表与详情双向隔离', async () => {
      await withGroupApp(database, 'isolation', async ({ db, handle, fixture }) => {
        const projectA = fixture.tenantA.projectAId;
        const projectB = fixture.tenantA.projectBId;
        const tenantBProject = fixture.tenantB.projectId;

        for (const testCase of GROUP_CASES) {
          const recordA = await createViaApi(
            handle,
            fixture.tokens.inspector,
            projectA,
            testCase.groupCode,
            testCase.subType,
            testCase.content,
            'draft',
          );
          const recordB = await createViaApi(
            handle,
            fixture.tokens.special,
            projectB,
            testCase.groupCode,
            testCase.subType,
            testCase.content,
            'draft',
          );

          const parsedTenantB = parseDailyRecordContent(
            testCase.groupCode,
            testCase.subType,
            testCase.content,
          );
          if (!parsedTenantB.ok) throw new Error('测试内容不合法');
          const recordTenantB = await createDailyRecord(
            db,
            pScope(fixture.tenantB.tenantId, tenantBProject),
            {
              groupCode: testCase.groupCode,
              subType: testCase.subType,
              recordDate: RECORD_DATE,
              content: parsedTenantB.content,
              summary: buildDailyRecordSummary(
                testCase.groupCode,
                testCase.subType,
                parsedTenantB.content,
              ),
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
            {
              groupCode: testCase.groupCode,
              subType: testCase.subType,
              page: 1,
              pageSize: 10,
            },
            fixture.users.inspectorStaff.id,
          );
          expect(forgedList.total).toBe(0);
        }
      });
    });

    it('审批：总监能看并审批三个分组记录，类型中文名与分组筛选正确', async () => {
      await withGroupApp(database, 'approval', async ({ handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const created: RecordBody[] = [];
        for (const testCase of GROUP_CASES) {
          created.push(
            await createViaApi(
              handle,
              fixture.tokens.inspector,
              projectId,
              testCase.groupCode,
              testCase.subType,
              testCase.content,
              'submit',
            ),
          );
        }

        const pending = await handle.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/approvals/pending?targetType=daily_record`,
          headers: auth(fixture.tokens.chief),
        });
        expect(pending.statusCode).toBe(200);
        const pendingBody = pending.json<PendingBody>();
        expect(pendingBody.total).toBe(3);
        expect(pendingBody.items.map((item) => item.id).sort()).toEqual(
          created.map((item) => item.id).sort(),
        );
        expect(pendingBody.items.find((item) => item.groupCode === 'side_station')?.typeLabel).toBe(
          '旁站 / 质量旁站',
        );
        expect(
          pendingBody.items.find((item) => item.groupCode === 'acceptance')?.typeLabel,
        ).toBe('验收情况 / 施工机械设备进场验收');
        expect(pendingBody.items.find((item) => item.groupCode === 'meeting')?.typeLabel).toBe(
          '会议情况 / 监理例会',
        );

        const filtered = await handle.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/approvals/pending?targetType=daily_record&groupCode=acceptance`,
          headers: auth(fixture.tokens.chief),
        });
        expect(filtered.statusCode).toBe(200);
        expect(filtered.json<PendingBody>().total).toBe(1);
        expect(
          filtered.json<PendingBody>().items[0]?.typeLabel,
        ).toBe('验收情况 / 施工机械设备进场验收');

        const approve = await handle.app.inject({
          method: 'POST',
          url: `/projects/${projectId}/approvals/approve`,
          headers: auth(fixture.tokens.chief),
          payload: {
            targetType: 'daily_record',
            ids: created.map((item) => item.id),
            expectedStatus: 'submitted',
          },
        });
        expect(approve.statusCode).toBe(200);
        expect(approve.json()).toMatchObject({ approvedCount: 3 });

        const logs = await handle.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/approvals/logs`,
          headers: auth(fixture.tokens.chief),
        });
        expect(logs.statusCode).toBe(200);
        const logLabels = logs
          .json<{ items: Array<{ typeLabel: string }> }>()
          .items.map((item) => item.typeLabel);
        expect(logLabels).toContain('旁站 / 质量旁站');
        expect(logLabels).toContain('验收情况 / 施工机械设备进场验收');
        expect(logLabels).toContain('会议情况 / 监理例会');
      });
    });

    it('注册表：三个分组已实现且子类型与迁移 CHECK 清单一致', async () => {
      await withGroupApp(database, 'catalog', async ({ db, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const tenantId = fixture.tenantA.tenantId;
        const userId = fixture.users.inspectorStaff.id;

        for (const testCase of SUBTYPE_CASES) {
          const inserted = await db.query(
            `INSERT INTO daily_records
               (tenant_id, project_id, group_code, sub_type, record_date, content, summary,
                status, created_by_user_id)
             VALUES ($1, $2, $3, $4, '2026-11-30', '{}'::jsonb, '迁移检查（测试）', 'draft', $5)
             RETURNING id`,
            [tenantId, projectId, testCase.groupCode, testCase.subType, userId],
          );
          expect(inserted.rowCount).toBe(1);
        }

        for (const groupCode of ['side_station', 'acceptance', 'meeting']) {
          const group = DAILY_RECORD_GROUP_MODULES.find((item) => item.code === groupCode);
          expect(group).toBeDefined();
          expect('pending' in (group ?? {})).toBe(false);
        }

        for (const [groupCode, subType] of [
          ['side_station', 'hazard'],
          ['acceptance', 'hazard'],
          ['meeting', 'other'],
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
      });
    });
  });
});