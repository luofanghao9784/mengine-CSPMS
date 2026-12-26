/**
 * F-54 项目首页（工程管理-数据看板）集成用例。
 *
 * 覆盖：看板卡片与顺序、工程概况保存/读取与分部行顺序、投资指标（排除暂存、精确到分、
 * 建安投资为 0）、建设进度可注入今天、天气本日新增/重复 409/改昨日 400/非法天气 400、
 * 日常工作只计非暂存且 0 显示「0份」「0次」、照片目录与内部文件可见性、
 * 负责人联系方式对外部脱敏、双向权限与跨项目/跨公司隔离。
 */

import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { redactPhone } from '@mengine/shared';
import { describe, expect, it, vi } from 'vitest';

import * as qweather from '../data/qweather.ts';
import { startWeatherScheduler } from '../maintenance/weather-scheduler.ts';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import {
  computeConstructionProgress,
  computeInvestmentCompletionRatio,
  localDateInUtc8,
} from '../data/project-home.ts';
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

interface Harness {
  readonly app: AppHandle['app'];
  readonly db: Db;
  readonly fixture: AccessFixture;
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function json<T>(response: { json: () => unknown }): T {
  return response.json() as T;
}

interface HomeBody {
  readonly project: { id: string; name: string; startDate: string; endDate: string | null };
  readonly companyName: string;
  readonly profile: {
    projectName: string;
    supervisionUnit: string;
    constructionUnit: string | null;
    constructionPurpose: number | null;
    generalConstructionUnit: string | null;
    totalInvestmentScale: string | null;
    buildingInstallationInvestment: string | null;
    subpartProjects: { subpartProjectName: string; quantityOfWork: string | null }[];
    physicalProgressRatio: string | null;
    updatedByUserName: string | null;
  };
  readonly chief: { displayName: string; phone: string } | null;
  readonly weather: {
    latest: { recordDate: string; weather: string; windPower: number } | null;
    today: { id: string; recordDate: string; weather: string } | null;
    canModifyToday: boolean;
  };
  readonly investment: {
    buildingInvestment: string | null;
    completedValue: string;
    ratio: string | null;
    payableAmount: string;
    actualPaidAmount: string;
    paymentGap: string;
    paidRatio: string | null;
  };
  readonly constructionProgress: {
    constructedDays: number;
    totalDays: number | null;
    ratio: string | null;
  };
  readonly dailyWork: {
    title: string;
    items: { key: string; label: string; pending: boolean; value: string }[];
  };
  readonly photos: { id: string; fileName: string; extension: string }[];
  readonly hazards: {
    title: string;
    columns: string[];
    danger: { id: string; categoryName: string; part: string; status: number }[];
    superDanger: { id: string; categoryName: string; part: string; status: number }[];
  };
}

function profileBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    constructionUnit: '演示-建设单位（测试）',
    agentConstructionUnit: null,
    constructionPurpose: 2,
    designUnit: null,
    constructionSite: '演示-建设地点（测试）',
    surveyUnit: null,
    generalConstructionUnit: '10000',
    auditUnit: null,
    totalInvestmentScale: '2000000.00',
    testingUnit: null,
    buildingInstallationInvestment: '1000000.00',
    buildingUnit: '演示-施工单位（测试）',
    provisionalSum: null,
    startTime: '2026-01-01',
    endTime: '2026-12-31',
    structuralType: null,
    basicType: null,
    numberOfLayers: '3',
    buildingHeight: null,
    floorArea: null,
    undergroundArea: null,
    civilAirDefenseLevel: null,
    seismicFortificationCategory: null,
    subpartProjects: [
      {
        subpartProjectName: '土石方工程',
        quantityOfWork: '1000',
        budgetAmount: '50000.00',
        plannedStartTime: '2026-01-01',
        plannedCompletionTime: '2026-02-01',
        actualStartTime: null,
        actualCompletionTime: null,
        settlementAmount: null,
        remark: '演示-第一行（测试）',
      },
      {
        subpartProjectName: '主体工程',
        quantityOfWork: '2000',
        budgetAmount: '80000.00',
        plannedStartTime: '2026-02-02',
        plannedCompletionTime: '2026-06-01',
        actualStartTime: null,
        actualCompletionTime: null,
        settlementAmount: null,
        remark: '演示-第二行（测试）',
      },
    ],
    ...overrides,
  };
}

async function insertDailyRecord(
  db: Db,
  input: {
    tenantId: string;
    projectId: string;
    userId: string;
    groupCode: string;
    subType: string;
    status: string;
    content: Record<string, unknown>;
    recordDate?: string;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO daily_records
       (tenant_id, project_id, group_code, sub_type, record_date, content, summary, status, created_by_user_id)
     VALUES ($1, $2, $3, $4, $5::date, $6::jsonb, $7, $8, $9)`,
    [
      input.tenantId,
      input.projectId,
      input.groupCode,
      input.subType,
      input.recordDate ?? '2026-03-01',
      JSON.stringify(input.content),
      '演示-记录（测试）',
      input.status,
      input.userId,
    ],
  );
}

async function insertWeeklyReport(
  db: Db,
  input: {
    tenantId: string;
    projectId: string;
    userId: string;
    periodStart: string;
    status: string;
  },
): Promise<void> {
  const start = new Date(`${input.periodStart}T00:00:00Z`);
  const end = new Date(start.getTime() + 6 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  await db.query(
    `INSERT INTO weekly_reports
       (tenant_id, project_id, period_start, period_end, status, created_by_user_id)
     VALUES ($1, $2, $3::date, $4::date, $5, $6)`,
    [input.tenantId, input.projectId, input.periodStart, end, input.status, input.userId],
  );
}

async function insertMonthlyReport(
  db: Db,
  input: {
    tenantId: string;
    projectId: string;
    userId: string;
    periodStart: string;
    periodEnd: string;
    status: string;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO monthly_reports
       (tenant_id, project_id, period_start, period_end, status, created_by_user_id)
     VALUES ($1, $2, $3::date, $4::date, $5, $6)`,
    [input.tenantId, input.projectId, input.periodStart, input.periodEnd, input.status, input.userId],
  );
}

async function insertHazard(
  db: Db,
  input: {
    tenantId: string;
    projectId: string;
    userId: string;
    category: number;
    part: string;
    status: number;
    isSuperDanger: boolean;
    createdAt: string;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO hazard_projects
       (tenant_id, project_id, category, content, part, is_super_danger, declaration_date,
        status, created_by_user_id, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, '2026-03-01'::date, $7, $8, $9::timestamptz)`,
    [
      input.tenantId,
      input.projectId,
      input.category,
      '演示-危大条目（测试）',
      input.part,
      input.isSuperDanger,
      input.status,
      input.userId,
      input.createdAt,
    ],
  );
}

async function insertFile(
  db: Db,
  input: {
    tenantId: string;
    projectId: string;
    userId: string;
    folderCode: string;
    extension: string;
    publication: 'public' | 'internal';
    createdAt: string;
  },
): Promise<string> {
  const id = randomUUID();
  const mimeType = input.extension === 'jpg' ? 'image/jpeg' : 'application/pdf';
  await db.query(
    `INSERT INTO document_files
       (id, tenant_id, scope_kind, project_id, folder_code, file_name, original_name,
        extension, mime_type, size_bytes, sha256, storage_key, publication, keywords,
        uploaded_by_user_id, created_at)
     VALUES ($1, $2, 'project', $3, $4, $5, $6, $7, $8, 9, $9, $10, $11, '{}', $12, $13::timestamptz)`,
    [
      id,
      input.tenantId,
      input.projectId,
      input.folderCode,
      `演示-照片-${id.slice(0, 6)}（测试）`,
      `演示-照片-${id.slice(0, 6)}.${input.extension}（测试）`,
      input.extension,
      mimeType,
      'a'.repeat(64),
      `${input.tenantId}/${input.projectId}/${id}`,
      input.publication,
      input.userId,
      input.createdAt,
    ],
  );
  return id;
}

describe('F-54 建设进度与投资比例（纯函数，可注入今天）', () => {
  it('已施工天数按自然日差；total 与两位小数比例；结束日为空只有天数', () => {
    expect(computeConstructionProgress('2026-01-01', '2026-01-11', '2026-01-05')).toEqual({
      constructedDays: 4,
      totalDays: 10,
      ratio: '40.00',
    });
    expect(computeConstructionProgress('2026-02-01', '2026-02-11', '2026-01-31')).toEqual({
      constructedDays: 0,
      totalDays: 10,
      ratio: '0.00',
    });
    expect(computeConstructionProgress('2026-01-01', null, '2026-01-05')).toEqual({
      constructedDays: 4,
      totalDays: null,
      ratio: null,
    });
    expect(computeConstructionProgress('2026-01-05', '2026-01-05', '2026-01-05')).toEqual({
      constructedDays: 0,
      totalDays: null,
      ratio: null,
    });
    expect(computeConstructionProgress('2026-01-01', '2026-01-02', '2026-01-02')).toEqual({
      constructedDays: 1,
      totalDays: 1,
      ratio: '100.00',
    });
  });

  it('投资完成比例按十进制字符串计算；建安投资为空/0/非数字为 —', () => {
    expect(computeInvestmentCompletionRatio('1000000.00', '200000.00')).toBe('20.00');
    expect(computeInvestmentCompletionRatio('3.00', '1.00')).toBe('33.33');
    expect(computeInvestmentCompletionRatio('0', '200000.00')).toBeNull();
    expect(computeInvestmentCompletionRatio('', '200000.00')).toBeNull();
    expect(computeInvestmentCompletionRatio('一千万', '200000.00')).toBeNull();
    expect(computeInvestmentCompletionRatio('1,000,000.00', '1.00')).toBe('0.00');
  });
});

describe('F-54 项目首页接口', () => {
  registerDatabaseSuite('项目首页接口', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(tag: string, run: (harness: Harness) => Promise<void>): Promise<void> {
      const schema = `${config.schema}_${tag}`;
      const url = withSchema(config.migrationUrl, schema);
      expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
      const db = createDb(url);
      const storageDir = path.join(
        await mkdtemp(path.join(tmpdir(), `mengine-f54-${tag}-`)),
        'files',
      );
      await mkdir(storageDir, { recursive: true });
      const handle = buildApp({
        env: { ...BASE_ENV, FILE_STORAGE_DIR: storageDir, FILE_MAX_BYTES: 1_048_576 },
        db,
        sink: { write: () => undefined },
      });
      await handle.app.ready();
      try {
        const fixture = await seedAccessFixture(db);
        await run({ app: handle.app, db, fixture });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await rm(path.dirname(storageDir), { recursive: true, force: true });
        await dropSchema(config.migrationUrl, schema);
      }
    }

    it('验收 1/6/8/9：看板文案顺序、0 计数、联系方式双向权限与外部只读', async () => {
      await withHarness('cards', async ({ app, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const chief = await loginToken(app, fixture.users.chief.phone);
        const external = await loginToken(app, fixture.users.extContractor.phone);
        const inspector = await loginToken(app, fixture.users.inspectorStaff.phone);

        const home = await app.inject({ method: 'GET', url: `/projects/${pid}/home`, headers: auth(chief) });
        expect(home.statusCode).toBe(200);
        const body = json<HomeBody>(home);
        expect(body.project.name).toBe('测试-项目甲（演示）');
        expect(body.companyName).toBe(fixture.tenantA.tenantName);
        expect(body.profile.projectName).toBe('测试-项目甲（演示）');
        expect(body.profile.supervisionUnit).toBe(fixture.tenantA.tenantName);
        expect(body.profile.constructionPurpose).toBeNull();
        expect(body.profile.subpartProjects).toEqual([]);
        expect(body.dailyWork.title).toBe('监理日常工作');
        expect(body.dailyWork.items.map((item) => [item.label, item.value, item.pending])).toEqual([
          ['监理日志', `0/${body.constructionProgress.constructedDays}天`, false],
          ['安全日志', `0/${body.constructionProgress.constructedDays}天`, false],
          ['周报', '0份', false],
          ['月报', '0份', false],
          ['期报', '0份', false],
          ['质量监理通知单', '0/0份', false],
          ['安全监理通知单', '0/0份', false],
          ['专项检查', '0次', false],
          ['外部检查', '0次', false],
        ]);
        expect(body.investment).toEqual({
          buildingInvestment: null,
          completedValue: '0.00',
          ratio: null,
          payableAmount: '0.00',
          actualPaidAmount: '0.00',
          paymentGap: '0.00',
          paidRatio: null,
        });
        expect(body.weather).toEqual({ latest: null, today: null, canModifyToday: false });
        expect(body.hazards.title).toBe('危大工程管理');
        expect(body.hazards.columns).toEqual(['序号', '危大工程名称', '部位', '状态']);
        expect(body.chief?.displayName).toBe('测试-总监（演示）');
        expect(body.chief?.phone).toBe(fixture.users.chief.phone);

        // 监理员能看，但不能改工程概况与形象进度比例。
        const inspectorHome = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/home`,
          headers: auth(inspector),
        });
        expect(inspectorHome.statusCode).toBe(200);
        const inspectorPut = await app.inject({
          method: 'PUT',
          url: `/projects/${pid}/home/profile`,
          headers: auth(inspector),
          payload: profileBody(),
        });
        expect(inspectorPut.statusCode).toBe(403);
        expect(json<{ code: string }>(inspectorPut).code).toBe('FORBIDDEN');
        const inspectorRatio = await app.inject({
          method: 'PUT',
          url: `/projects/${pid}/home/progress-ratio`,
          headers: auth(inspector),
          payload: { ratio: '10.00' },
        });
        expect(inspectorRatio.statusCode).toBe(403);

        // 外部施工单位能看首页，负责人手机号脱敏，所有编辑入口 403。
        const externalHome = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/home`,
          headers: auth(external),
        });
        expect(externalHome.statusCode).toBe(200);
        const externalBody = json<HomeBody>(externalHome);
        expect(externalBody.chief?.phone).toBe(redactPhone(fixture.users.chief.phone));
        expect(externalBody.chief?.phone).not.toBe(fixture.users.chief.phone);
        const externalPut = await app.inject({
          method: 'PUT',
          url: `/projects/${pid}/home/profile`,
          headers: auth(external),
          payload: profileBody(),
        });
        expect(externalPut.statusCode).toBe(403);
        const externalWeatherPost = await app.inject({
          method: 'POST',
          url: `/projects/${pid}/weather`,
          headers: auth(external),
          payload: { weather: '晴', windPower: 3, maximumTemperature: 25, minimumTemperature: 18 },
        });
        expect(externalWeatherPost.statusCode).toBe(403);
      });
    });

    it('验收 2/9：总监保存工程概况、分部行顺序与建设用途校验', async () => {
      await withHarness('profile', async ({ app, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const chief = await loginToken(app, fixture.users.chief.phone);

        const saved = await app.inject({
          method: 'PUT',
          url: `/projects/${pid}/home/profile`,
          headers: auth(chief),
          payload: profileBody(),
        });
        expect(saved.statusCode).toBe(200);
        const savedBody = json<HomeBody['profile']>(saved);
        expect(savedBody.constructionUnit).toBe('演示-建设单位（测试）');
        expect(savedBody.constructionPurpose).toBe(2);
        expect(savedBody.generalConstructionUnit).toBe('10000');
        expect(savedBody.totalInvestmentScale).toBe('2000000.00');
        expect(savedBody.buildingInstallationInvestment).toBe('1000000.00');
        expect(savedBody.subpartProjects.map((row) => row.subpartProjectName)).toEqual([
          '土石方工程',
          '主体工程',
        ]);
        expect(savedBody.updatedByUserName).toBe('测试-总监（演示）');

        const reread = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/home/profile`,
          headers: auth(chief),
        });
        expect(reread.statusCode).toBe(200);
        expect(json<HomeBody['profile']>(reread)).toEqual(savedBody);

        const reversed = profileBody({
          subpartProjects: [
            {
              subpartProjectName: '主体工程',
              quantityOfWork: '2000',
              budgetAmount: null,
              plannedStartTime: null,
              plannedCompletionTime: null,
              actualStartTime: null,
              actualCompletionTime: null,
              settlementAmount: null,
              remark: null,
            },
            {
              subpartProjectName: '土石方工程',
              quantityOfWork: '1000',
              budgetAmount: null,
              plannedStartTime: null,
              plannedCompletionTime: null,
              actualStartTime: null,
              actualCompletionTime: null,
              settlementAmount: null,
              remark: null,
            },
          ],
        });
        const reordered = await app.inject({
          method: 'PUT',
          url: `/projects/${pid}/home/profile`,
          headers: auth(chief),
          payload: reversed,
        });
        expect(reordered.statusCode).toBe(200);
        expect(
          json<HomeBody['profile']>(reordered).subpartProjects.map((row) => row.subpartProjectName),
        ).toEqual(['主体工程', '土石方工程']);

        const invalidPurpose = await app.inject({
          method: 'PUT',
          url: `/projects/${pid}/home/profile`,
          headers: auth(chief),
          payload: profileBody({ constructionPurpose: 4 }),
        });
        expect(invalidPurpose.statusCode).toBe(400);
        expect(json<{ code: string }>(invalidPurpose).code).toBe('INVALID_REQUEST');

        const invalidSubpart = await app.inject({
          method: 'PUT',
          url: `/projects/${pid}/home/profile`,
          headers: auth(chief),
          payload: profileBody({
            subpartProjects: [
              {
                subpartProjectName: '不存在的工程名称',
                quantityOfWork: null,
                budgetAmount: null,
                plannedStartTime: null,
                plannedCompletionTime: null,
                actualStartTime: null,
                actualCompletionTime: null,
                settlementAmount: null,
                remark: null,
              },
            ],
          }),
        });
        expect(invalidSubpart.statusCode).toBe(400);
      });
    });

    it('验收 3：投资指标只计非暂存记录，金额精确到分，建安投资为 0 时比例为 —', async () => {
      await withHarness('investment', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const chief = await loginToken(app, fixture.users.chief.phone);
        const ownerMember = fixture.users.chief.id;

        await app.inject({
          method: 'PUT',
          url: `/projects/${pid}/home/profile`,
          headers: auth(chief),
          payload: profileBody(),
        });

        await insertDailyRecord(db, {
          tenantId: fixture.tenantA.tenantId,
          projectId: pid,
          userId: ownerMember,
          groupCode: 'payment_claim',
          subType: 'construction_payment',
          status: 'submitted',
          content: {
            supervisorApprovedValue: '123456.78',
            payableAmount: '100000.00',
            actualPaidAmount: '90000.00',
          },
        });
        await insertDailyRecord(db, {
          tenantId: fixture.tenantA.tenantId,
          projectId: pid,
          userId: ownerMember,
          groupCode: 'payment_claim',
          subType: 'construction_payment',
          status: 'approved',
          content: {
            supervisorApprovedValue: '76543.22',
            payableAmount: '50000.00',
            actualPaidAmount: '40000.00',
          },
        });
        // 暂存记录不参与统计；金额故意很大，若被计入会立刻让断言变红。
        await insertDailyRecord(db, {
          tenantId: fixture.tenantA.tenantId,
          projectId: pid,
          userId: ownerMember,
          groupCode: 'payment_claim',
          subType: 'construction_payment',
          status: 'draft',
          content: {
            supervisorApprovedValue: '999999999.99',
            payableAmount: '999999999.99',
            actualPaidAmount: '999999999.99',
          },
        });

        const home = await app.inject({ method: 'GET', url: `/projects/${pid}/home`, headers: auth(chief) });
        expect(home.statusCode).toBe(200);
        expect(json<HomeBody>(home).investment).toEqual({
          buildingInvestment: '1000000.00',
          completedValue: '200000.00',
          ratio: '20.00',
          payableAmount: '150000.00',
          actualPaidAmount: '130000.00',
          paymentGap: '20000.00',
          paidRatio: '86.67',
        });

        await app.inject({
          method: 'PUT',
          url: `/projects/${pid}/home/profile`,
          headers: auth(chief),
          payload: profileBody({ buildingInstallationInvestment: '0' }),
        });
        const zero = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/home`,
          headers: auth(chief),
        });
        expect(json<HomeBody>(zero).investment.ratio).toBeNull();

        const ratio = await app.inject({
          method: 'PUT',
          url: `/projects/${pid}/home/progress-ratio`,
          headers: auth(chief),
          payload: { ratio: '54.04' },
        });
        expect(ratio.statusCode).toBe(200);
        expect(json<{ physicalProgressRatio: string }>(ratio).physicalProgressRatio).toBe('54.04');
        const tooPrecise = await app.inject({
          method: 'PUT',
          url: `/projects/${pid}/home/progress-ratio`,
          headers: auth(chief),
          payload: { ratio: '54.045' },
        });
        expect(tooPrecise.statusCode).toBe(400);
      });
    });

    it('首页分析按业务权限分别授权，同组内不能读取未授权的危大工程', async () => {
      await withHarness('analysis', async ({ app, fixture }) => {
        const chief = await loginToken(app, fixture.users.chief.phone);
        const owner = await loginToken(app, fixture.users.extOwner.phone);
        const contractor = await loginToken(app, fixture.users.extContractor.phone);
        const read = (token: string, group: string) => app.inject({
          method: 'GET',
          url: `/projects/${fixture.tenantA.projectAId}/home/analysis?group=${group}`,
          headers: auth(token),
        });
        for (const group of ['quality', 'staff', 'expiry', 'records']) {
          const allowed = await read(chief, group);
          expect(allowed.statusCode).toBe(200);
          expect(allowed.headers['cache-control']).toBe('private, no-store');
          expect((await read(contractor, group)).statusCode).toBe(403);
        }
        const limited = await read(owner, 'quality');
        expect(limited.statusCode).toBe(200);
        expect(limited.json().risks).toHaveLength(3);
        expect(limited.json()).not.toHaveProperty('hazards');
        expect((await read(owner, 'staff')).statusCode).toBe(403);
        expect((await read(owner, 'expiry')).statusCode).toBe(403);
        expect((await read(owner, 'records')).statusCode).toBe(403);
      });
    });

    it('首页记录分析区分审批和验收结果，按部位与工作去重，人员与机械数量不交叉相乘', async () => {
      await withHarness('recordstats', async ({ app, db, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        const chief = await loginToken(app, fixture.users.chief.phone);
        const common = {
          tenantId: fixture.tenantA.tenantId, projectId, userId: fixture.users.chief.id, recordDate: localDateInUtc8(),
        };
        for (const [subType, result, status] of [
          ['unit', 'pass', 'approved'], ['division', 'fail', 'approved'], ['inspection_lot', 'pass', 'submitted'],
          ['safety', 'pass', 'approved'], ['unit', 'fail', 'returned'], ['division', 'pass', 'draft'], ['unit', 'fail', 'voided'],
        ] as const) {
          await insertDailyRecord(db, { ...common, groupCode: 'acceptance', subType, status, content: { result } });
        }
        for (const [part, count] of [['测试甲', 90], ['测试甲', 3], ['测试乙', 4]] as const) {
          await insertDailyRecord(db, {
            ...common, groupCode: 'construction', subType: 'progress', status: 'approved',
            content: {
              constructionPart: part, workName: '测试作业',
              labor: [{ type: '管理人员', count: 1 }, { type: '测试工种', count }],
              machines: [{ type: '测试机械甲', count: 1 }, { type: '测试机械乙', count: 2 }],
            },
          });
        }
        const response = await app.inject({
          method: 'GET', url: `/projects/${projectId}/home/analysis?group=records`, headers: auth(chief),
        });
        expect(response.statusCode).toBe(200);
        expect(response.json().days).toEqual([{
          day: common.recordDate, groups: { acceptance: 5, construction: 3 },
          approved: 6, submitted: 1, returned: 1, passed: 1, failed: 1,
          parts: 2, people: 9, managers: 2, machines: 6,
        }]);
      });
    });

    it('验收 4：建设进度返回已施工天数与比例；验收 6：日常工作只计非暂存', async () => {
      await withHarness('progress', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const chief = await loginToken(app, fixture.users.chief.phone);
        const userId = fixture.users.chief.id;

        await db.query(
          `UPDATE projects SET start_date = '2026-01-01'::date, end_date = '2026-01-11'::date
           WHERE tenant_id = $1 AND id = $2`,
          [fixture.tenantA.tenantId, pid],
        );
        await insertWeeklyReport(db, {
          tenantId: fixture.tenantA.tenantId,
          projectId: pid,
          userId,
          periodStart: '2026-03-02',
          status: 'submitted',
        });
        await insertWeeklyReport(db, {
          tenantId: fixture.tenantA.tenantId,
          projectId: pid,
          userId,
          periodStart: '2026-03-09',
          status: 'draft',
        });
        await insertMonthlyReport(db, {
          tenantId: fixture.tenantA.tenantId,
          projectId: pid,
          userId,
          periodStart: '2026-03-01',
          periodEnd: '2026-03-31',
          status: 'submitted',
        });
        // 暂存月报不参与首页计数。
        await insertMonthlyReport(db, {
          tenantId: fixture.tenantA.tenantId,
          projectId: pid,
          userId,
          periodStart: '2026-02-01',
          periodEnd: '2026-02-28',
          status: 'draft',
        });
        for (const [subType, status] of [
          ['special', 'submitted'],
          ['special', 'draft'],
          ['external', 'approved'],
          ['external', 'returned'],
        ] as const) {
          await insertDailyRecord(db, {
            tenantId: fixture.tenantA.tenantId,
            projectId: pid,
            userId,
            groupCode: 'check',
            subType,
            status,
            content: {},
          });
        }

        const taskPath = `/projects/${pid}/home/tasks`;
        const tasks = await app.inject({ method: 'GET', url: taskPath, headers: auth(chief) });
        expect(tasks.statusCode).toBe(200);
        expect(tasks.json().records).toEqual([
          { kind: 'daily', groupCode: null, subType: null, total: 1 },
          { kind: 'monthly', groupCode: null, subType: null, total: 1 },
          { kind: 'returnedDaily', groupCode: 'check', subType: 'external', total: 1 },
          { kind: 'weekly', groupCode: null, subType: null, total: 1 },
        ]);
        const inspector = await loginToken(app, fixture.users.inspectorStaff.phone);
        const external = await loginToken(app, fixture.users.extContractor.phone);
        for (const token of [inspector, external]) {
          const other = await app.inject({ method: 'GET', url: taskPath, headers: auth(token) });
          expect(other.statusCode).toBe(200);
          expect(other.json().records).toEqual([]);
        }
        const list = `/projects/${pid}/records?groupCode=check&subType=external&view=mineReturned`;
        for (const [token, total] of [[chief, 1], [inspector, 0]] as const) {
          const returned = await app.inject({ method: 'GET', url: list, headers: auth(token) });
          expect(returned.statusCode).toBe(200);
          expect(returned.json().total).toBe(total);
          expect(returned.json().items).toHaveLength(total);
        }
        for (const kind of ['weekly', 'monthly']) {
          const reported = await app.inject({
            method: 'GET', url: `/projects/${pid}/${kind}-reports?view=reported`, headers: auth(chief),
          });
          expect(reported.statusCode).toBe(200);
          expect(reported.json().total).toBe(1);
          expect(reported.json().items[0].status).toBe('submitted');
        }

        const home = await app.inject({ method: 'GET', url: `/projects/${pid}/home`, headers: auth(chief) });
        expect(home.statusCode).toBe(200);
        const body = json<HomeBody>(home);
        expect(body.dailyWork.items.map((item) => item.value)).toEqual([
          `0/${body.constructionProgress.constructedDays}天`,
          `0/${body.constructionProgress.constructedDays}天`,
          '1份',
          '1份',
          '0份',
          '0/0份',
          '0/0份',
          '1次',
          '2次',
        ]);
        // 项目开始于 2026-01-01，已施工天数按当前 UTC+8 自然日计算；断言至少 > 0 且比例非空。
        expect(body.constructionProgress.constructedDays).toBeGreaterThan(0);
        expect(body.constructionProgress.totalDays).toBe(10);
        expect(body.constructionProgress.ratio).toMatch(/^\d+\.\d{2}$/u);
        expect(body.project.startDate).toBe('2026-01-01');
        expect(body.project.endDate).toBe('2026-01-11');
      });
    });

    it('结束申请中可编辑，已结束时首页只读，重新启动后恢复填写', async () => {
      await withHarness('closed_home', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const headers = auth(await loginToken(app, fixture.users.chief.phone));
        const path = `/projects/${pid}`;
        const setStatus = (status: string) => db.query('UPDATE projects SET status=$2 WHERE id=$1', [pid, status]);
        const weather = { weather: '晴', windPower: 2, maximumTemperature: 20, minimumTemperature: 14 };
        const readTasks = async () => {
          const response = await app.inject({ method: 'GET', url: path + '/home/tasks', headers });
          expect(response.statusCode).toBe(200);
          return response.json();
        };
        await setStatus('closing');
        expect((await readTasks()).projectStatus).toBe('closing');
        const created = await app.inject({ method: 'POST', url: path + '/weather', headers, payload: weather });
        expect(created.statusCode).toBe(201);
        const weatherUrl = path + '/weather/' + created.json<{ id: string }>().id;
        await setStatus('closed');
        expect(await readTasks()).toEqual({ projectStatus: 'closed', records: [] });
        const responses = await Promise.all([
          app.inject({ method: 'PUT', url: path + '/home/profile', headers, payload: profileBody() }),
          app.inject({ method: 'PUT', url: path + '/home/progress-ratio', headers, payload: { ratio: 77 } }),
          app.inject({ method: 'POST', url: path + '/weather', headers, payload: weather }),
          app.inject({ method: 'PUT', url: weatherUrl, headers, payload: { ...weather, weather: '阴' } }),
          app.inject({ method: 'POST', url: path + '/weather/refresh', headers,
            payload: { date: localDateInUtc8(), manual: true } }),
        ]);
        for (const response of responses) {
          expect(response.statusCode).toBe(409);
          expect(response.json().code).toBe('PROJECT_NOT_WRITABLE');
        }
        const home = await app.inject({ method: 'GET', url: path + '/home', headers });
        expect(home.statusCode).toBe(200);
        expect(json<HomeBody>(home).weather.canModifyToday).toBe(false);
        expect(json<HomeBody>(home).weather.today?.weather).toBe('晴');
        expect(json<HomeBody>(home).profile.physicalProgressRatio).toBeNull();
        await setStatus('in_progress');
        expect((await readTasks()).projectStatus).toBe('in_progress');
        const changed = await app.inject({ method: 'PUT', url: weatherUrl, headers, payload: { ...weather, weather: '阴' } });
        expect(changed.statusCode).toBe(200);
        expect(changed.json().weather).toBe('阴');
      });
    });

    it('两端共用当天首个定位，六点只取一次，手动更新不换位置、不重复入账', async () => {
      // 在创建应用前安装时钟，保证会话签发、过期判断与天气取同一时间。
      vi.useFakeTimers({ toFake: ['Date'] });
      await withHarness('weather_sync', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const url = `/projects/${pid}/weather`;
        const date = localDateInUtc8();
        const point = { latitude: 26.5828, longitude: 106.7136 };
        const elsewhere = { latitude: 30, longitude: 110 };
        const forecast = { weather: '多云' as const, windPower: 2, maximumTemperature: '24.0',
          minimumTemperature: '14.0', attributions: ['测试-预报来源'] };
        const service = vi.spyOn(qweather, 'dailyForecast').mockResolvedValue(forecast);
        const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        let stop: (() => Promise<void>) | undefined;
        try {
          vi.setSystemTime(new Date(date + 'T05:59:59+08:00'));
          const first = await loginToken(app, fixture.users.inspectorStaff.phone);
          const second = await loginToken(app, fixture.users.chief.phone);
          const read = (token: string) => app.inject({ method: 'GET', url: url + '/today', headers: auth(token) });
          const submit = (token: string, manual: boolean, location?: typeof point) => app.inject({
            method: 'POST', url: url + '/refresh', headers: auth(token), payload: { date, manual, location },
          });
          for (const user of [fixture.users.extContractor, fixture.users.specialUser, fixture.users.otherTenantAdmin]) {
            expect((await submit(await loginToken(app, user.phone), true, elsewhere)).statusCode).toBe(403);
          }
          expect((await read(first)).json()).toEqual({ filled: false, record: null, date, needsLocation: true });
          expect((await submit(first, false, point)).json()).toEqual({ record: null });
          expect((await submit(second, false, elsewhere)).json()).toEqual({ record: null });
          expect((await read(second)).json()).toEqual({ filled: false, record: null, date, needsLocation: false });
          expect(service).not.toHaveBeenCalled();

          vi.setSystemTime(new Date(date + 'T06:00:00+08:00'));
          stop = startWeatherScheduler(db, logger);
          await vi.waitFor(async () => {
            const record = (await read(second)).json().record;
            expect(record?.weather).toBe('多云');
          });
          await stop();
          stop = undefined;
          expect(logger.error).not.toHaveBeenCalled();
          expect(service).toHaveBeenCalledExactlyOnceWith({ latitude: 26.58, longitude: 106.71 });
          const initial = (await read(second)).json().record;
          expect(initial.recordDate).toBe(date);
          expect(initial.attributions).toEqual(forecast.attributions);
          expect((await submit(second, false, elsewhere)).json().record.id).toBe(initial.id);
          expect(service).toHaveBeenCalledTimes(1);
          service.mockResolvedValueOnce({ ...forecast, weather: '晴' });
          const changed = (await submit(second, true, elsewhere)).json().record;
          expect(changed.id).toBe(initial.id);
          expect(changed.weather).toBe('晴');
          expect(service).toHaveBeenLastCalledWith({ latitude: 26.58, longitude: 106.71 });
          service.mockResolvedValueOnce({ message: '测试-天气服务暂不可用' });
          const failed = (await submit(first, true)).json();
          expect(failed.message).toBe('测试-天气服务暂不可用');
          expect(failed.record.weather).toBe('晴');
          const rows = await db.query('SELECT created_by_user_id FROM project_weather WHERE project_id=$1', [pid]);
          expect(rows.rows).toEqual([{ created_by_user_id: null }]);

          vi.setSystemTime(Date.now() + 86400000);
          const next = await loginToken(app, fixture.users.chief.phone);
          expect((await read(next)).json().needsLocation).toBe(true);
          expect((await submit(next, false, point)).json().message).toBe('日期已变更，请重新更新天气');
          // 模拟已收到当天首个定位、预报尚未返回时，另一端进入同一项目。
          const concurrentRead = new Promise<ReturnType<typeof read>>((resolve) => {
            service.mockImplementationOnce(async () => {
              resolve(read(next));
              await new Promise((done) => setTimeout(done, 100));
              return forecast;
            });
          });
          const requests = [1, 2].map(() => app.inject({
            method: 'POST', url: url + '/refresh', headers: auth(next),
            payload: { date: localDateInUtc8(), manual: false, location: elsewhere },
          }));
          const responses = await Promise.all(requests);
          expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);
          expect(service).toHaveBeenCalledTimes(4);
          expect(service).toHaveBeenLastCalledWith(elsewhere);
          const saved = (await read(next)).json().record;
          expect(saved.recordDate).toBe(localDateInUtc8());
          expect(responses.map((response) => response.json().record.id)).toEqual([saved.id, saved.id]);
          const duringRefresh = await concurrentRead;
          expect(duringRefresh.statusCode).toBe(200);
          expect(duringRefresh.json().needsLocation).toBe(false);
          expect(duringRefresh.json().record.id).toBe(saved.id);
        } finally {
          await stop?.();
          service.mockRestore();
        }
      }).finally(() => vi.useRealTimers());
    });

    it('验收 5/9：天气本日填写、重复 409、改昨日 400、非法天气 400、跨项目/跨公司 403', async () => {
      await withHarness('weather', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const chief = await loginToken(app, fixture.users.chief.phone);
        const inspector = await loginToken(app, fixture.users.inspectorStaff.phone);
        const special = await loginToken(app, fixture.users.specialUser.phone);
        const otherTenant = await loginToken(app, fixture.users.otherTenantAdmin.phone);
        const today = localDateInUtc8();

        const todayBefore = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/weather/today`,
          headers: auth(inspector),
        });
        expect(todayBefore.statusCode).toBe(200);
        expect(json<{ filled: boolean }>(todayBefore).filled).toBe(false);

        const created = await app.inject({
          method: 'POST',
          url: `/projects/${pid}/weather`,
          headers: auth(inspector),
          payload: { weather: '晴', windPower: 3, maximumTemperature: 25, minimumTemperature: 18 },
        });
        expect(created.statusCode).toBe(201);
        const createdBody = json<{ id: string; recordDate: string; weather: string; windPower: number; maximumTemperature: string; minimumTemperature: string }>(created);
        expect(createdBody.recordDate).toBe(today);
        expect(createdBody.weather).toBe('晴');
        expect(createdBody.windPower).toBe(3);
        expect(createdBody.maximumTemperature).toBe('25.0');
        expect(createdBody.minimumTemperature).toBe('18.0');

        const duplicate = await app.inject({
          method: 'POST',
          url: `/projects/${pid}/weather`,
          headers: auth(chief),
          payload: { weather: '阴', windPower: 2, maximumTemperature: 20, minimumTemperature: 15 },
        });
        expect(duplicate.statusCode).toBe(409);
        expect(json<{ code: string }>(duplicate).code).toBe('WEATHER_ALREADY_EXISTS');

        const todayAfter = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/weather/today`,
          headers: auth(inspector),
        });
        expect(json<{ filled: boolean }>(todayAfter).filled).toBe(true);
        const home = await app.inject({ method: 'GET', url: `/projects/${pid}/home`, headers: auth(chief) });
        expect(json<HomeBody>(home).weather.canModifyToday).toBe(true);
        expect(json<HomeBody>(home).weather.latest?.weather).toBe('晴');

        const yesterday = new Date(`${today}T00:00:00Z`).getTime() - 24 * 60 * 60 * 1000;
        const yesterdayDate = new Date(yesterday).toISOString().slice(0, 10);
        const yesterdayId = randomUUID();
        await db.query(
          `INSERT INTO project_weather
             (id, tenant_id, project_id, record_date, weather, wind_power,
              maximum_temperature, minimum_temperature, created_by_user_id)
           VALUES ($1, $2, $3, $4::date, '阴', 1, 10, 5, $5)`,
          [yesterdayId, fixture.tenantA.tenantId, pid, yesterdayDate, fixture.users.chief.id],
        );
        const modifyYesterday = await app.inject({
          method: 'PUT',
          url: `/projects/${pid}/weather/${yesterdayId}`,
          headers: auth(inspector),
          payload: { weather: '晴', windPower: 3, maximumTemperature: 25, minimumTemperature: 18 },
        });
        expect(modifyYesterday.statusCode).toBe(400);
        expect(json<{ code: string; message: string }>(modifyYesterday)).toMatchObject({
          code: 'WEATHER_NOT_TODAY',
          message: '仅限于修改本日',
        });

        const modifyToday = await app.inject({
          method: 'PUT',
          url: `/projects/${pid}/weather/${createdBody.id}`,
          headers: auth(inspector),
          payload: { weather: '中雨', windPower: 4, maximumTemperature: 22, minimumTemperature: 16 },
        });
        expect(modifyToday.statusCode).toBe(200);
        expect(json<{ weather: string }>(modifyToday).weather).toBe('中雨');

        const invalidWeather = await app.inject({
          method: 'POST',
          url: `/projects/${pid}/weather`,
          headers: auth(chief),
          payload: { weather: '多云', windPower: 3, maximumTemperature: 25, minimumTemperature: 18 },
        });
        expect(invalidWeather.statusCode).toBe(400);
        expect(json<{ code: string }>(invalidWeather).code).toBe('INVALID_REQUEST');
        const invalidWind = await app.inject({
          method: 'POST',
          url: `/projects/${pid}/weather`,
          headers: auth(chief),
          payload: { weather: '晴', windPower: 18, maximumTemperature: 25, minimumTemperature: 18 },
        });
        expect(invalidWind.statusCode).toBe(400);

        // 天气历史按日期倒序分页。
        const history = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/weather?page=1&pageSize=10`,
          headers: auth(chief),
        });
        expect(history.statusCode).toBe(200);
        const historyBody = json<{ items: { recordDate: string }[]; total: number }>(history);
        expect(historyBody.total).toBe(2);
        expect(historyBody.items.map((item) => item.recordDate)).toEqual([today, yesterdayDate]);

        // 跨项目（同公司另一项目）与跨公司都 403。
        const crossProject = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/home`,
          headers: auth(special),
        });
        expect(crossProject.statusCode).toBe(403);
        const crossTenant = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/home`,
          headers: auth(otherTenant),
        });
        expect(crossTenant.statusCode).toBe(403);
      });
    });

    it('验收 7/危大：照片只显示 f21 的 jpg 且按可见性过滤；危大两张表按创建时间倒序', async () => {
      await withHarness('photos', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const chief = await loginToken(app, fixture.users.chief.phone);
        const external = await loginToken(app, fixture.users.extAuthority.phone);
        const userId = fixture.users.chief.id;

        const publicId = await insertFile(db, {
          tenantId: fixture.tenantA.tenantId,
          projectId: pid,
          userId,
          folderCode: 'f21',
          extension: 'jpg',
          publication: 'public',
          createdAt: '2026-03-01T02:00:00Z',
        });
        const internalId = await insertFile(db, {
          tenantId: fixture.tenantA.tenantId,
          projectId: pid,
          userId,
          folderCode: 'f21',
          extension: 'jpg',
          publication: 'internal',
          createdAt: '2026-03-02T02:00:00Z',
        });
        await insertFile(db, {
          tenantId: fixture.tenantA.tenantId,
          projectId: pid,
          userId,
          folderCode: 'f21',
          extension: 'pdf',
          publication: 'public',
          createdAt: '2026-03-03T02:00:00Z',
        });
        await insertFile(db, {
          tenantId: fixture.tenantA.tenantId,
          projectId: pid,
          userId,
          folderCode: 'f22',
          extension: 'jpg',
          publication: 'public',
          createdAt: '2026-03-04T02:00:00Z',
        });

        const chiefHome = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/home`,
          headers: auth(chief),
        });
        expect(chiefHome.statusCode).toBe(200);
        expect(json<HomeBody>(chiefHome).photos.map((item) => item.id)).toEqual([
          internalId,
          publicId,
        ]);

        const externalHome = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/home`,
          headers: auth(external),
        });
        expect(externalHome.statusCode).toBe(200);
        expect(json<HomeBody>(externalHome).photos.map((item) => item.id)).toEqual([publicId]);

        await insertHazard(db, {
          tenantId: fixture.tenantA.tenantId,
          projectId: pid,
          userId,
          category: 0,
          part: '演示-部位甲（测试）',
          status: 1,
          isSuperDanger: false,
          createdAt: '2026-03-01T02:00:00Z',
        });
        await insertHazard(db, {
          tenantId: fixture.tenantA.tenantId,
          projectId: pid,
          userId,
          category: 1,
          part: '演示-部位乙（测试）',
          status: 0,
          isSuperDanger: true,
          createdAt: '2026-03-02T02:00:00Z',
        });
        const withHazards = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/home`,
          headers: auth(chief),
        });
        const hazards = json<HomeBody>(withHazards).hazards;
        expect(hazards.danger.map((item) => [item.categoryName, item.part, item.status])).toEqual([
          ['基坑工程', '演示-部位甲（测试）', 1],
        ]);
        expect(hazards.superDanger.map((item) => [item.categoryName, item.part, item.status])).toEqual([
          ['模板工程', '演示-部位乙（测试）', 0],
        ]);
      });
    });
  });
});
