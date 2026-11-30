/**
 * F-53 每日记录危大子类型（危大巡视 / 危大旁站 / 危大工程验收）集成用例（真实数据库）。
 *
 * 覆盖：三个子类型的新建/暂存/保存、字段与跨字段校验、危大引用与快照、
 * 下拉与施工单位建议、双向权限、跨项目/跨公司隔离、3 张危大台账与迁移 CHECK。
 */

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { HAZARD_INSPECTION_ITEMS } from '../data/daily-record-groups/inspection.ts';
import { createDailyRecord } from '../data/daily-records.ts';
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
import {
  DEFAULT_FILE_BATCH_MAX_BYTES,
  DEFAULT_FILE_MAX_BYTES,
  DEFAULT_FILE_STORAGE_DIR,
  type ApiEnv,
} from '../env.ts';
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

const HAZARD_NAME = '基坑工程';
const HAZARD_CONTENT = '演示危大内容-甲（测试）';
const HAZARD_PART = '1# 楼基坑（测试）';
const HAZARD_LABEL = `${HAZARD_NAME}————${HAZARD_CONTENT}————${HAZARD_PART}`;
const CHECK_ANSWERS = HAZARD_INSPECTION_ITEMS.map((item) => item.options[0] ?? null);

const INSPECTION_CONTENT = {
  hazardId: '',
  part: '3# 楼基础（测试）',
  constructionUnit: '演示施工单位-甲（测试）',
  monitoringPersonnel: '测试-巡视人（演示）',
  inspectionItems: CHECK_ANSWERS,
  otherSituation: '其他评价：总体受控（测试）',
  problemHandle: '存在问题及处理情况：无（测试）',
  rectificationRequirements: '整改要求：保持监测（测试）',
};

const SIDE_STATION_CONTENT = {
  hazardId: '',
  onsiteSupervisionName: '基坑支护（测试）',
  siteContractor: '演示施工单位-甲（测试）',
  part: '1# 楼基坑东侧（测试）',
  startTime: '2026-11-30T09:00',
  endTime: '2026-11-30T11:30',
  managementPersonnelOnDuty: '管理人员到岗 2 人（测试）',
  personnelInputSituation: '作业人员 6 人（测试）',
  materialComponentsInspectionAcceptanceStatus: '材料已验收（测试）',
  equipmentQuantity: '挖掘机 1 台（测试）',
  meetConditions: '与方案一致（测试）',
  safetyTestingAndInspection: '监测正常（测试）',
  otherWorkSituations: '旁站记录完整（测试）',
  issuesHandlingSituations: '无（测试）',
  rectificationRequirements: '按方案施工（测试）',
};

const ACCEPTANCE_CONTENT = {
  hazardId: '',
  part: '1# 楼基坑（测试）',
  inspectionUnit: '演示施工单位-甲（测试）',
  inspector: '测试-验收人（演示）',
  acceptanceTime: '2026-11-30T15:00',
  acceptanceResult: 'pass',
  existingProblem: '无（测试）',
  rectificationRequirements: '继续监测（测试）',
};

interface RecordBody {
  id: string;
  groupCode: string;
  subType: string;
  recordDate: string;
  content: Record<string, unknown>;
  summary: string;
  status: string;
}

interface Tokens {
  readonly adminA: string;
  readonly adminB: string;
  readonly chief: string;
  readonly prof: string;
  readonly special: string;
  readonly readonlyInspector: string;
  readonly extOwner: string;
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

function hazardOptionsPath(projectId: string): string {
  return `/projects/${projectId}/daily-records/hazard-options`;
}

function contractorOptionsPath(projectId: string): string {
  return `/projects/${projectId}/daily-records/contractor-options`;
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

async function withHazardApp(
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
      special: await loginToken(handle.app, seeded.users.specialUser.phone),
      readonlyInspector: await loginToken(handle.app, seeded.users.readonlyInspector.phone),
      extOwner: await loginToken(handle.app, seeded.users.extOwner.phone),
      extContractor: await loginToken(handle.app, seeded.users.extContractor.phone),
    },
  };
}

async function insertHazard(
  db: Db,
  tenantId: string,
  projectId: string,
  createdByUserId: string,
  options: {
    readonly category?: number;
    readonly content?: string;
    readonly part?: string;
    readonly createdAt?: string;
  } = {},
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO hazard_projects
       (tenant_id, project_id, category, content, part, is_super_danger,
        declaration_date, created_by_user_id, created_at)
     VALUES ($1, $2, $3, $4, $5, false, '2026-11-01', $6, COALESCE($7::timestamptz, NOW()))
     RETURNING id`,
    [
      tenantId,
      projectId,
      options.category ?? 0,
      options.content ?? HAZARD_CONTENT,
      options.part ?? HAZARD_PART,
      createdByUserId,
      options.createdAt ?? null,
    ],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('插入危大工程失败');
  return id;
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
    payload: { groupCode, subType, recordDate: '2026-11-30', content, action },
  });
  expect(response.statusCode).toBe(201);
  return response.json<RecordBody>();
}

async function countRecords(db: Db, projectId: string): Promise<number> {
  const result = await db.query<{ total: number }>(
    'SELECT count(*)::int AS total FROM daily_records WHERE project_id = $1',
    [projectId],
  );
  return result.rows[0]?.total ?? 0;
}

describe('F-53 每日记录危大子类型', () => {
  registerDatabaseSuite('项目每日记录 F-53 危大子类型', (database: DatabaseSuite) => {
    it('验收1/4：三个子类型可保存，快照以服务端为准，摘要按口径生成', async () => {
      await withHazardApp(database, 'create', async ({ db, handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const hazardId = await insertHazard(
          db,
          fixture.tenantA.tenantId,
          projectId,
          fixture.users.chief.id,
        );

        const cases = [
          {
            groupCode: 'inspection',
            subType: 'hazard',
            content: { ...INSPECTION_CONTENT, hazardId, hazardLabel: '伪造快照（测试）' },
            summary: `${HAZARD_LABEL}｜3# 楼基础（测试）`,
          },
          {
            groupCode: 'side_station',
            subType: 'hazard',
            content: { ...SIDE_STATION_CONTENT, hazardId },
            summary: `${HAZARD_LABEL}｜1# 楼基坑东侧（测试）｜09:00–11:30`,
          },
          {
            groupCode: 'acceptance',
            subType: 'hazard',
            content: { ...ACCEPTANCE_CONTENT, hazardId },
            summary: `${HAZARD_LABEL}｜1# 楼基坑（测试）｜验收通过`,
          },
        ] as const;

        for (const testCase of cases) {
          const created = await createViaApi(
            handle,
            fixture.tokens.prof,
            projectId,
            testCase.groupCode,
            testCase.subType,
            testCase.content,
            'submit',
          );
          expect(created.content['hazardId']).toBe(hazardId);
          expect(created.content['hazardLabel']).toBe(HAZARD_LABEL);
          expect(created.summary).toBe(testCase.summary);
        }

        const listed = await handle.app.inject({
          method: 'GET',
          url: `${recordsPath(projectId)}?groupCode=inspection&subType=hazard`,
          headers: auth(fixture.tokens.prof),
        });
        expect(listed.statusCode).toBe(200);
        const body = listed.json<{ items: RecordBody[]; total: number }>();
        expect(body.total).toBe(1);
        expect(body.items[0]?.summary).toBe(`${HAZARD_LABEL}｜3# 楼基础（测试）`);
      });
    });

    it('验收2/4/5：数组长度、选项、多余字段、必填、旁站时间与验收结果不合法一律 400 且不落库', async () => {
      await withHazardApp(database, 'validation', async ({ db, handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const hazardId = await insertHazard(
          db,
          fixture.tenantA.tenantId,
          projectId,
          fixture.users.chief.id,
        );
        const before = await countRecords(db, projectId);
        const invalid = [
          {
            groupCode: 'inspection',
            subType: 'hazard',
            content: { ...INSPECTION_CONTENT, hazardId, inspectionItems: CHECK_ANSWERS.slice(0, 15) },
          },
          {
            groupCode: 'inspection',
            subType: 'hazard',
            content: {
              ...INSPECTION_CONTENT,
              hazardId,
              inspectionItems: ['不存在的选项', ...CHECK_ANSWERS.slice(1)],
            },
          },
          {
            groupCode: 'inspection',
            subType: 'hazard',
            content: { ...INSPECTION_CONTENT, hazardId, extra: '不允许' },
          },
          {
            groupCode: 'inspection',
            subType: 'hazard',
            content: { ...INSPECTION_CONTENT, hazardId, part: '' },
          },
          {
            groupCode: 'side_station',
            subType: 'hazard',
            content: {
              ...SIDE_STATION_CONTENT,
              hazardId,
              startTime: '2026-11-30T11:00',
              endTime: '2026-11-30T10:00',
            },
          },
          {
            groupCode: 'acceptance',
            subType: 'hazard',
            content: { ...ACCEPTANCE_CONTENT, hazardId, acceptanceResult: 'unknown' },
          },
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

    it('验收3/4：跨项目/跨公司危大引用 400 HAZARD_REFERENCE_INVALID；修改同样校验且整行不变', async () => {
      await withHazardApp(database, 'reference', async ({ db, handle, fixture }) => {
        const projectA = fixture.tenantA.projectAId;
        const projectB = fixture.tenantA.projectBId;
        const hazardA = await insertHazard(
          db,
          fixture.tenantA.tenantId,
          projectA,
          fixture.users.chief.id,
        );
        const hazardB = await insertHazard(
          db,
          fixture.tenantA.tenantId,
          projectB,
          fixture.users.chief.id,
          { content: '演示危大内容-乙（测试）', part: '2# 楼基坑（测试）' },
        );
        const hazardTenantB = await insertHazard(
          db,
          fixture.tenantB.tenantId,
          fixture.tenantB.projectId,
          fixture.tenantB.adminUserId,
        );
        const before = await countRecords(db, projectA);

        for (const foreignHazard of [hazardB, hazardTenantB]) {
          const response = await handle.app.inject({
            method: 'POST',
            url: recordsPath(projectA),
            headers: auth(fixture.tokens.prof),
            payload: {
              groupCode: 'inspection',
              subType: 'hazard',
              recordDate: '2026-11-30',
              content: { ...INSPECTION_CONTENT, hazardId: foreignHazard },
              action: 'draft',
            },
          });
          expect(response.statusCode).toBe(400);
          expect(response.json()).toMatchObject({ code: 'HAZARD_REFERENCE_INVALID' });
        }
        expect(await countRecords(db, projectA)).toBe(before);

        const created = await createViaApi(
          handle,
          fixture.tokens.prof,
          projectA,
          'inspection',
          'hazard',
          { ...INSPECTION_CONTENT, hazardId: hazardA },
          'draft',
        );
        const patched = await handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectA, created.id),
          headers: auth(fixture.tokens.prof),
          payload: {
            recordDate: '2026-11-30',
            content: { ...INSPECTION_CONTENT, hazardId: hazardB },
            action: 'draft',
          },
        });
        expect(patched.statusCode).toBe(400);
        expect(patched.json()).toMatchObject({ code: 'HAZARD_REFERENCE_INVALID' });

        const stored = await db.query<{ hazard_id: string; label: string }>(
          `SELECT content->>'hazardId' AS hazard_id,
                  content->>'hazardLabel' AS label
           FROM daily_records WHERE id = $1`,
          [created.id],
        );
        expect(stored.rows[0]?.hazard_id).toBe(hazardA);
        expect(stored.rows[0]?.label).toBe(HAZARD_LABEL);

        const patchedOk = await handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectA, created.id),
          headers: auth(fixture.tokens.prof),
          payload: {
            recordDate: '2026-11-30',
            content: { ...INSPECTION_CONTENT, hazardId: hazardA, part: '3# 楼基础-修订（测试）' },
            action: 'draft',
          },
        });
        expect(patchedOk.statusCode).toBe(200);
        const patchedBody = patchedOk.json<RecordBody>();
        expect(patchedBody.content['hazardLabel']).toBe(HAZARD_LABEL);
        expect(patchedBody.summary).toBe(`${HAZARD_LABEL}｜3# 楼基础-修订（测试）`);

        const deleted = await handle.app.inject({
          method: 'POST',
          url: `${recordsPath(projectA)}/batch-delete`,
          headers: auth(fixture.tokens.prof),
          payload: { ids: [created.id] },
        });
        expect(deleted.statusCode).toBe(204);
        expect(await countRecords(db, projectA)).toBe(before);
      });
    });

    it('验收8：危大下拉与施工单位建议只返回本项目数据，双向权限 403/200/401', async () => {
      await withHazardApp(database, 'options', async ({ db, handle, fixture }) => {
        const projectA = fixture.tenantA.projectAId;
        const projectB = fixture.tenantA.projectBId;
        await insertHazard(db, fixture.tenantA.tenantId, projectA, fixture.users.chief.id, {
          content: '演示危大内容-旧（测试）',
          part: '旧部位（测试）',
          createdAt: '2026-11-01T00:00:00Z',
        });
        const newest = await insertHazard(db, fixture.tenantA.tenantId, projectA, fixture.users.chief.id, {
          createdAt: '2026-11-02T00:00:00Z',
        });
        await insertHazard(db, fixture.tenantA.tenantId, projectB, fixture.users.chief.id, {
          content: '演示危大内容-乙项目（测试）',
          part: '乙项目部位（测试）',
          createdAt: '2026-11-03T00:00:00Z',
        });
        await insertHazard(db, fixture.tenantB.tenantId, fixture.tenantB.projectId, fixture.tenantB.adminUserId, {
          content: '演示危大内容-乙公司（测试）',
          part: '乙公司部位（测试）',
          createdAt: '2026-11-04T00:00:00Z',
        });

        const contractorA = await db.query<{ id: string }>(
          `INSERT INTO parties (tenant_id, type, name, is_active)
           VALUES ($1, 'contractor', '演示施工单位-甲（测试）', true) RETURNING id`,
          [fixture.tenantA.tenantId],
        );
        const contractorB = await db.query<{ id: string }>(
          `INSERT INTO parties (tenant_id, type, name, is_active)
           VALUES ($1, 'contractor', '演示施工单位-乙项目（测试）', true) RETURNING id`,
          [fixture.tenantA.tenantId],
        );
        await db.query(
          `INSERT INTO project_parties (tenant_id, project_id, party_id) VALUES ($1, $2, $3)`,
          [fixture.tenantA.tenantId, projectA, contractorA.rows[0]?.id],
        );
        await db.query(
          `INSERT INTO project_parties (tenant_id, project_id, party_id) VALUES ($1, $2, $3)`,
          [fixture.tenantA.tenantId, projectB, contractorB.rows[0]?.id],
        );

        const optionsResponse = await handle.app.inject({
          method: 'GET',
          url: hazardOptionsPath(projectA),
          headers: auth(fixture.tokens.prof),
        });
        expect(optionsResponse.statusCode).toBe(200);
        const options = optionsResponse.json<{
          items: Array<{ id: string; label: string; name: string; content: string }>;
        }>().items;
        expect(options).toHaveLength(2);
        expect(Object.keys(options[0] ?? {}).sort()).toEqual(['content', 'id', 'label', 'name']);
        expect(options[0]?.id).toBe(newest);
        expect(options.map((item) => item.content)).not.toContain('演示危大内容-乙项目（测试）');
        expect(options.map((item) => item.content)).not.toContain('演示危大内容-乙公司（测试）');

        const contractors = await handle.app.inject({
          method: 'GET',
          url: contractorOptionsPath(projectA),
          headers: auth(fixture.tokens.prof),
        });
        expect(contractors.statusCode).toBe(200);
        const contractorItems = contractors.json<{ items: string[] }>().items;
        expect(contractorItems).toContain('演示施工单位-甲（测试）');
        expect(contractorItems).not.toContain('演示施工单位-乙项目（测试）');

        for (const token of [fixture.tokens.extOwner, fixture.tokens.extContractor]) {
          const forbidden = await handle.app.inject({
            method: 'GET',
            url: hazardOptionsPath(projectA),
            headers: auth(token),
          });
          expect(forbidden.statusCode).toBe(403);
          expect(forbidden.json()).toMatchObject({ code: 'FORBIDDEN' });
        }

        const readonly = await handle.app.inject({
          method: 'GET',
          url: hazardOptionsPath(projectA),
          headers: auth(fixture.tokens.readonlyInspector),
        });
        expect(readonly.statusCode).toBe(403);

        const readonlyCreate = await handle.app.inject({
          method: 'POST',
          url: recordsPath(projectA),
          headers: auth(fixture.tokens.readonlyInspector),
          payload: {
            groupCode: 'inspection',
            subType: 'hazard',
            recordDate: '2026-11-30',
            content: { ...INSPECTION_CONTENT, hazardId: newest },
            action: 'draft',
          },
        });
        expect(readonlyCreate.statusCode).toBe(403);
        const externalCreate = await handle.app.inject({
          method: 'POST',
          url: recordsPath(projectA),
          headers: auth(fixture.tokens.extContractor),
          payload: {
            groupCode: 'inspection',
            subType: 'hazard',
            recordDate: '2026-11-30',
            content: { ...INSPECTION_CONTENT, hazardId: newest },
            action: 'draft',
          },
        });
        expect(externalCreate.statusCode).toBe(403);

        const crossProject = await handle.app.inject({
          method: 'GET',
          url: hazardOptionsPath(projectB),
          headers: auth(fixture.tokens.prof),
        });
        expect(crossProject.statusCode).toBe(403);

        const crossCompany = await handle.app.inject({
          method: 'GET',
          url: hazardOptionsPath(projectA),
          headers: auth(fixture.tokens.adminB),
        });
        expect(crossCompany.statusCode).toBe(403);

        const anonymous = await handle.app.inject({
          method: 'GET',
          url: hazardOptionsPath(projectA),
        });
        expect(anonymous.statusCode).toBe(401);
        expect(anonymous.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
      });
    });

    it('验收6/7：3 张危大台账可查可导出，暂存不计入；其他台账计数不变；CHECK 拒绝错误组合', async () => {
      await withHazardApp(database, 'ledger', async ({ db, handle, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const hazardId = await insertHazard(
          db,
          fixture.tenantA.tenantId,
          projectId,
          fixture.users.chief.id,
        );
        await createViaApi(
          handle,
          fixture.tokens.prof,
          projectId,
          'inspection',
          'hazard',
          { ...INSPECTION_CONTENT, hazardId },
          'draft',
        );
        await createViaApi(
          handle,
          fixture.tokens.prof,
          projectId,
          'inspection',
          'hazard',
          { ...INSPECTION_CONTENT, hazardId },
          'submit',
        );
        await createViaApi(
          handle,
          fixture.tokens.prof,
          projectId,
          'side_station',
          'hazard',
          { ...SIDE_STATION_CONTENT, hazardId },
          'submit',
        );
        await createViaApi(
          handle,
          fixture.tokens.prof,
          projectId,
          'acceptance',
          'hazard',
          { ...ACCEPTANCE_CONTENT, hazardId },
          'submit',
        );

        const summaries = await handle.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/ledgers`,
          headers: auth(fixture.tokens.prof),
        });
        expect(summaries.statusCode).toBe(200);
        const items = summaries.json<{
          items: Array<{ code: string; source: string; recordCount: number }>;
        }>().items;
        const countOf = (code: string): number =>
          items.find((item) => item.code === code)?.recordCount ?? -1;
        expect(countOf('hazard_inspection')).toBe(1);
        expect(countOf('hazard_side_station')).toBe(1);
        expect(countOf('hazard_acceptance')).toBe(1);
        expect(countOf('weather')).toBe(0);
        expect(items.find((item) => item.code === 'hazard_inspection')?.source).toBe('records');

        const details = await handle.app.inject({
          method: 'GET',
          url: `/projects/${projectId}/ledgers/hazard_inspection/records`,
          headers: auth(fixture.tokens.prof),
        });
        expect(details.statusCode).toBe(200);
        const detailBody = details.json<{ items: Array<{ subType: string; summary: string }>; total: number }>();
        expect(detailBody.total).toBe(1);
        expect(detailBody.items[0]?.subType).toBe('hazard');
        expect(detailBody.items[0]?.summary).toBe(`${HAZARD_LABEL}｜3# 楼基础（测试）`);

        const exported = await handle.app.inject({
          method: 'POST',
          url: `/projects/${projectId}/ledgers/hazard_inspection/exports`,
          headers: auth(fixture.tokens.prof),
        });
        expect(exported.statusCode).toBe(201);
        expect(exported.json()).toMatchObject({ downloadCount: 1 });

        const invalidCombination = await db.query(
          `INSERT INTO daily_records
             (tenant_id, project_id, group_code, sub_type, record_date, content, summary,
              status, created_by_user_id)
           VALUES ($1, $2, 'meeting', 'hazard', '2026-11-30', '{}'::jsonb, '',
                   'draft', $3)`,
          [fixture.tenantA.tenantId, projectId, fixture.users.plainUser.id],
        ).then(
          () => null,
          (error: { code?: string }) => error.code ?? 'unknown',
        );
        expect(invalidCombination).toBe('23514');

        const parsed = await db.query<{ total: number }>(
          `SELECT count(*)::int AS total
           FROM daily_records
           WHERE project_id = $1 AND group_code = 'inspection' AND sub_type = 'hazard'`,
          [projectId],
        );
        expect(parsed.rows[0]?.total).toBe(2);

        // 直接仓储写入同样带范围条件，跨公司引用被拒且不落库。
        const rejected = await createDailyRecord(
          db,
          pScope(fixture.tenantA.tenantId, projectId),
          {
            groupCode: 'inspection',
            subType: 'hazard',
            recordDate: '2026-11-30',
            content: { ...INSPECTION_CONTENT, hazardId: '00000000-0000-4000-8000-000000000000' },
            summary: '',
            status: 'draft',
            createdByUserId: fixture.users.plainUser.id,
          },
        ).then(
          () => null,
          (error: { code?: string }) => error.code ?? 'unknown',
        );
        expect(rejected).toBe('DATA_HAZARD_REFERENCE_INVALID');
      });
    });
  });
});