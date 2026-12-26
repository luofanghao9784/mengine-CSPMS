/**
 * F-62 质量/安全通知单台账、施工单位人员台账集成用例。
 *
 * 覆盖验收表 1～9：纳入条件与勾选分表、复盘人取最近处理记录、人员所属单位与
 * 报审时间、我方口径在场天数与来源删除后的空值、脱敏、卡片计数与最近更新、
 * 导出计数、跨项目/跨公司隔离与双向权限。验收 10（其他台账回归）由原有用例保证。
 */

import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { listNoticeLedgerRows } from '../data/ledger-notices.ts';
import { listPersonnelLedgerRows } from '../data/ledger-personnel.ts';
import { listLedgerSummaries } from '../data/ledgers.ts';
import { pScope } from '../data/test-scope.ts';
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

const QUALITY_COLUMNS = [
  '序号',
  '事由',
  '签发日期',
  '发文对象',
  '抄送单位',
  '监理复查人',
  '复查结论',
  '通知单及回复单',
] as const;

const PERSONNEL_COLUMNS = [
  '序号',
  '所属单位',
  '岗位名称',
  '姓名',
  '电话号码',
  '证书名称',
  '证书编号',
  '有效期至',
  '报审时间',
  '离场时间',
  '累计在场时间（天）',
] as const;

interface Harness {
  readonly app: AppHandle['app'];
  readonly db: Db;
  readonly fixture: AccessFixture;
}

interface TableBody {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly projectName: string;
}

interface Card {
  readonly code: string;
  readonly source: string;
  readonly recordCount: number;
  readonly latestUpdatedAt: string | null;
  readonly downloadCount: number;
}

interface FormSeed {
  readonly tenantId: string;
  readonly projectId: string;
  readonly kind?: 'notice' | 'contact_form';
  readonly approvalStatus?: 'pending' | 'approved' | 'rejected';
  readonly isQuality: boolean;
  readonly isSafety: boolean;
  readonly processingTime: string;
  readonly reason: string;
  readonly recipient?: string | null;
  readonly cc?: string | null;
  readonly createdAt: string;
  readonly createdByUserId: string;
}

async function insertRecord(
  db: Db,
  input: {
    readonly tenantId: string;
    readonly projectId: string;
    readonly userId: string;
    readonly groupCode?: string;
    readonly subType?: string;
    readonly recordDate?: string;
    readonly content?: unknown;
  },
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO daily_records
       (tenant_id, project_id, group_code, sub_type, record_date, content, summary,
        status, created_by_user_id)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, '演示-台账来源记录（测试）', 'submitted', $7)
     RETURNING id`,
    [
      input.tenantId,
      input.projectId,
      input.groupCode ?? 'document',
      input.subType ?? 'contact_sheet',
      input.recordDate ?? '2026-03-01',
      JSON.stringify(input.content ?? { remark: '演示（测试）' }),
      input.userId,
    ],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('插入每日记录失败');
  return id;
}

async function insertForm(db: Db, input: FormSeed): Promise<string> {
  const recordId = await insertRecord(db, {
    tenantId: input.tenantId,
    projectId: input.projectId,
    userId: input.createdByUserId,
    recordDate: input.processingTime,
  });
  const result = await db.query<{ id: string }>(
    `INSERT INTO notice_contact_forms
       (tenant_id, project_id, daily_record_id, kind, processing_time, recipient, cc, reason,
        content, archive, is_quality, is_safety, approval_status, created_by_user_id, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '演示-通知内容（测试）', false, $9, $10, $11, $12, $13)
     RETURNING id`,
    [
      input.tenantId,
      input.projectId,
      recordId,
      input.kind ?? 'notice',
      input.processingTime,
      input.recipient ?? '测试-施工单位（演示）',
      input.cc === undefined ? '测试-建设单位（演示）' : input.cc,
      input.reason,
      input.isQuality,
      input.isSafety,
      input.approvalStatus ?? 'approved',
      input.createdByUserId,
      input.createdAt,
    ],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('插入单据失败');
  return id;
}

async function insertApproval(
  db: Db,
  tenantId: string,
  projectId: string,
  formId: string,
  userId: string,
  decidedAt: string,
): Promise<void> {
  await db.query(
    `INSERT INTO approval_logs
       (tenant_id, project_id, target_type, target_id, decision, reason,
        decided_by_user_id, batch_id, decided_at)
     VALUES ($1, $2, 'notice_contact_form', $3, 'approved', NULL, $4, $5, $6)`,
    [tenantId, projectId, formId, userId, randomUUID(), decidedAt],
  );
}

async function insertEventWithRecords(
  db: Db,
  input: {
    readonly tenantId: string;
    readonly projectId: string;
    readonly formId: string;
    readonly isQuality: boolean;
    readonly isSafety: boolean;
    readonly records: readonly {
      readonly conclusion: string;
      readonly passed: boolean;
      readonly userId: string;
      readonly handledAt: string;
    }[];
  },
): Promise<string> {
  const event = await db.query<{ id: string }>(
    `INSERT INTO project_events
       (tenant_id, project_id, source_type, source_id, name, content,
        is_quality, is_safety, status, submitted_at, due_at, created_at)
     VALUES ($1, $2, 'notice', $3, '通知单 2026.03.08', '演示-通知事由（测试）',
             $4, $5, 1, '2026-03-08T00:00:00Z', '2026-03-08T00:00:00Z',
             '2026-03-08T00:00:00Z')
     RETURNING id`,
    [input.tenantId, input.projectId, input.formId, input.isQuality, input.isSafety],
  );
  const eventId = event.rows[0]?.id;
  if (eventId === undefined) throw new Error('插入事件失败');
  for (const record of input.records) {
    await db.query(
      `INSERT INTO project_event_records
         (tenant_id, project_id, event_id, conclusion, passed, handled_by_user_id, handled_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        input.tenantId,
        input.projectId,
        eventId,
        record.conclusion,
        record.passed,
        record.userId,
        record.handledAt,
      ],
    );
  }
  return eventId;
}

async function insertPersonnel(
  db: Db,
  input: {
    readonly tenantId: string;
    readonly projectId: string;
    readonly sourceRecordId: string;
    readonly name: string;
    readonly position: string;
    readonly phone: string;
    readonly idCard: string;
    readonly leaveTime: string | null;
    readonly updatedAt: string;
  },
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO qualification_personnel
       (tenant_id, project_id, source_record_id, position, name, phone, id_card,
        cert_name, cert_no, valid_until, leave_time, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, '演示-证书（测试）', '演示-ZS-001', '2027-01-01',
             $8, $9, $9)
     RETURNING id`,
    [
      input.tenantId,
      input.projectId,
      input.sourceRecordId,
      input.position,
      input.name,
      input.phone,
      input.idCard,
      input.leaveTime,
      input.updatedAt,
    ],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('插入人员失败');
  return id;
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

async function fetchTable(
  app: AppHandle['app'],
  token: string,
  projectId: string,
  code: string,
  query = '',
): Promise<TableBody> {
  const response = await app.inject({
    method: 'GET',
    url: `/projects/${projectId}/ledgers/${code}/records${query}`,
    headers: auth(token),
  });
  expect(response.statusCode).toBe(200);
  return response.json<TableBody>();
}

async function fetchCards(
  app: AppHandle['app'],
  token: string,
  projectId: string,
): Promise<readonly Card[]> {
  const response = await app.inject({
    method: 'GET',
    url: `/projects/${projectId}/ledgers`,
    headers: auth(token),
  });
  expect(response.statusCode).toBe(200);
  return response.json<{ items: readonly Card[] }>().items;
}

function cardOf(cards: readonly Card[], code: string): Card {
  const card = cards.find((item) => item.code === code);
  if (card === undefined) throw new Error(`台账卡片不存在：${code}`);
  return card;
}

describe('F-62 通知单与人员台账', () => {
  registerDatabaseSuite('通知单与人员台账', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(
      tag: string,
      run: (harness: Harness) => Promise<void>,
    ): Promise<void> {
      const schema = `${config.schema}_${tag}`;
      const url = withSchema(config.migrationUrl, schema);
      expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
      const db = createDb(url);
      const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
      await handle.app.ready();
      try {
        await run({ app: handle.app, db, fixture: await seedAccessFixture(db) });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    }

    it('验收1～4、8：通知单纳入条件、勾选分表、复查人/结论、卡片计数与最近更新', async () => {
      await withHarness('notices', async ({ app, db, fixture }) => {
        const tenantId = fixture.tenantA.tenantId;
        const pid = fixture.tenantA.projectAId;
        const chief = fixture.users.chief;
        const prof = fixture.users.plainUser;

        const qualityId = await insertForm(db, {
          tenantId,
          projectId: pid,
          isQuality: true,
          isSafety: false,
          processingTime: '2026-03-06',
          reason: '演示-质量事由A（测试）',
          recipient: '测试-施工单位A（演示）',
          cc: '测试-建设单位A（演示）',
          createdAt: '2026-03-05T06:32:00Z',
          createdByUserId: chief.id,
        });
        await insertApproval(db, tenantId, pid, qualityId, chief.id, '2026-04-01T01:00:00Z');

        const safetyId = await insertForm(db, {
          tenantId,
          projectId: pid,
          isQuality: false,
          isSafety: true,
          processingTime: '2026-03-08',
          reason: '演示-安全事由B（测试）',
          recipient: '测试-施工单位B（演示）',
          cc: null,
          createdAt: '2026-03-07T01:05:00Z',
          createdByUserId: chief.id,
        });
        await insertApproval(db, tenantId, pid, safetyId, chief.id, '2026-04-02T01:00:00Z');
        await insertEventWithRecords(db, {
          tenantId,
          projectId: pid,
          formId: safetyId,
          isQuality: false,
          isSafety: true,
          records: [
            {
              conclusion: '演示-首次复查不通过（测试）',
              passed: false,
              userId: prof.id,
              handledAt: '2026-04-03T01:00:00Z',
            },
            {
              conclusion: '演示-复查通过（测试）',
              passed: true,
              userId: chief.id,
              handledAt: '2026-04-05T02:00:00Z',
            },
          ],
        });

        // C 安全待审批；D 已通过联单；F 已拒绝通知单：三张都不应出现。
        await insertForm(db, {
          tenantId,
          projectId: pid,
          approvalStatus: 'pending',
          isQuality: false,
          isSafety: true,
          processingTime: '2026-03-09',
          reason: '演示-待审批C（测试）',
          createdAt: '2026-03-09T00:00:00Z',
          createdByUserId: chief.id,
        });
        await insertForm(db, {
          tenantId,
          projectId: pid,
          kind: 'contact_form',
          isQuality: true,
          isSafety: false,
          processingTime: '2026-03-10',
          reason: '演示-联系单D（测试）',
          createdAt: '2026-03-10T00:00:00Z',
          createdByUserId: chief.id,
        });
        await insertForm(db, {
          tenantId,
          projectId: pid,
          approvalStatus: 'rejected',
          isQuality: true,
          isSafety: true,
          processingTime: '2026-03-11',
          reason: '演示-已拒绝F（测试）',
          createdAt: '2026-03-11T00:00:00Z',
          createdByUserId: chief.id,
        });

        const token = await loginToken(app, prof.phone);
        const quality = await fetchTable(app, token, pid, 'quality_notice');
        expect(quality.columns).toEqual(QUALITY_COLUMNS);
        expect(quality.total).toBe(1);
        expect(quality.projectName).toBe('测试-项目甲（演示）');
        expect(quality.rows).toEqual([
          [
            '1',
            '演示-质量事由A（测试）',
            '2026.03.06',
            '测试-施工单位A（演示）',
            '测试-建设单位A（演示）',
            '',
            '',
            '未选择归档',
          ],
        ]);

        const safety = await fetchTable(app, token, pid, 'safety_notice');
        expect(safety.total).toBe(1);
        expect(safety.rows[0]).toEqual([
          '1',
          '演示-安全事由B（测试）',
          '2026.03.08',
          '测试-施工单位B（演示）',
          '',
          '测试-总监（演示）',
          '演示-复查通过（测试）',
          '未选择归档',
        ]);

        const cards = await fetchCards(app, token, pid);
        expect(cardOf(cards, 'quality_notice')).toMatchObject({
          source: 'notices',
          recordCount: 1,
          latestUpdatedAt: '2026-04-01T01:00:00.000Z',
        });
        expect(cardOf(cards, 'safety_notice')).toMatchObject({
          source: 'notices',
          recordCount: 1,
          latestUpdatedAt: '2026-04-05T02:00:00.000Z',
        });

        // 质量+安全都勾的已通过通知单：两张台账都出现，序号按创建时间连续。
        await insertForm(db, {
          tenantId,
          projectId: pid,
          isQuality: true,
          isSafety: true,
          processingTime: '2026-03-12',
          reason: '演示-质量安全双勾E（测试）',
          createdAt: '2026-03-06T00:00:00Z',
          createdByUserId: chief.id,
        });
        const qualityAgain = await fetchTable(app, token, pid, 'quality_notice');
        expect(qualityAgain.rows.map((row) => row[1])).toEqual([
          '演示-质量事由A（测试）',
          '演示-质量安全双勾E（测试）',
        ]);
        expect(qualityAgain.rows.map((row) => row[0])).toEqual(['1', '2']);
        const safetyAgain = await fetchTable(app, token, pid, 'safety_notice');
        expect(safetyAgain.rows.map((row) => row[1])).toEqual([
          '演示-质量安全双勾E（测试）',
          '演示-安全事由B（测试）',
        ]);

        const ranged = await fetchTable(
          app,
          token,
          pid,
          'quality_notice',
          '?from=2026-03-12&to=2026-03-12',
        );
        expect(ranged.rows.map((row) => row[1])).toEqual(['演示-质量安全双勾E（测试）']);

        const secondPage = await fetchTable(
          app,
          token,
          pid,
          'quality_notice',
          '?page=2&pageSize=1',
        );
        expect(secondPage.rows[0]?.[0]).toBe('2');
      });
    });

    it('验收5、6：人员所属单位/报审时间、在场天数、来源删除后为空、脱敏同口径', async () => {
      await withHarness('personnel', async ({ app, db, fixture }) => {
        const tenantId = fixture.tenantA.tenantId;
        const pid = fixture.tenantA.projectAId;
        const chief = fixture.users.chief;

        const recordOne = await insertRecord(db, {
          tenantId,
          projectId: pid,
          userId: chief.id,
          groupCode: 'review',
          subType: 'personnel_qualification',
          recordDate: '2026-03-01',
          content: { unit: '测试-施工单位甲（演示）', personnel: [] },
        });
        const recordTwo = await insertRecord(db, {
          tenantId,
          projectId: pid,
          userId: chief.id,
          groupCode: 'review',
          subType: 'personnel_qualification',
          recordDate: '2026-03-02',
          content: { unit: '测试-施工单位乙（演示）', personnel: [] },
        });

        await insertPersonnel(db, {
          tenantId,
          projectId: pid,
          sourceRecordId: recordOne,
          name: '测试-人员甲（演示）',
          position: '监理员',
          phone: '19900000001',
          idCard: '110101199001011234',
          leaveTime: '2026-03-05',
          updatedAt: '2026-04-01T00:00:00Z',
        });
        await insertPersonnel(db, {
          tenantId,
          projectId: pid,
          sourceRecordId: recordTwo,
          name: '测试-人员乙（演示）',
          position: '安全员',
          phone: '19900000002',
          idCard: '110101199202022345',
          leaveTime: null,
          updatedAt: '2026-04-02T00:00:00Z',
        });

        const internal = await listPersonnelLedgerRows(
          db,
          pScope(tenantId, pid),
          { page: 1, pageSize: 20, today: '2026-03-10' },
          true,
        );
        expect(internal.columns).toEqual(PERSONNEL_COLUMNS);
        expect(internal.rows).toEqual([
          [
            '1',
            '测试-施工单位甲（演示）',
            '监理员',
            '测试-人员甲（演示）',
            '19900000001',
            '演示-证书（测试）',
            '演示-ZS-001',
            '2027.01.01',
            '2026.03.01',
            '2026.03.05',
            '5',
          ],
          [
            '2',
            '测试-施工单位乙（演示）',
            '安全员',
            '测试-人员乙（演示）',
            '19900000002',
            '演示-证书（测试）',
            '演示-ZS-001',
            '2027.01.01',
            '2026.03.02',
            '',
            '9',
          ],
        ]);

        const masked = await listPersonnelLedgerRows(
          db,
          pScope(tenantId, pid),
          { page: 1, pageSize: 20, today: '2026-03-10' },
          false,
        );
        expect(masked.rows[0]?.[4]).toBe('199****0001');
        expect(masked.rows[1]?.[4]).toBe('199****0002');
        expect(masked.columns).toEqual(PERSONNEL_COLUMNS);
        expect(masked.rows[0]?.[5]).toBe('演示-证书（测试）');
        expect(masked.rows[1]?.[5]).toBe('演示-证书（测试）');
        expect(masked.rows.map(row => row.length)).toEqual([11, 11]);

        const cards = await fetchCards(app, await loginToken(app, chief.phone), pid);
        expect(cardOf(cards, 'contractor_personnel')).toMatchObject({
          source: 'personnel',
          recordCount: 2,
          latestUpdatedAt: '2026-04-02T00:00:00.000Z',
        });

        const token = await loginToken(app, chief.phone);
        const viaRoute = await fetchTable(app, token, pid, 'contractor_personnel');
        expect(viaRoute.rows).toHaveLength(2);
        expect(viaRoute.rows[0]?.[4]).toBe('19900000001');

        // 来源记录删除：人员保留，所属单位与报审时间（及在场天数）为空。
        await db.query(`DELETE FROM daily_records WHERE id = $1`, [recordOne]);
        const afterDelete = await listPersonnelLedgerRows(
          db,
          pScope(tenantId, pid),
          { page: 1, pageSize: 20, today: '2026-03-10' },
          true,
        );
        expect(afterDelete.rows.map((row) => row[3])).toEqual([
          '测试-人员乙（演示）',
          '测试-人员甲（演示）',
        ]);
        expect(afterDelete.rows[1]?.slice(1, 2)).toEqual(['']);
        expect(afterDelete.rows[1]?.[8]).toBe('');
        expect(afterDelete.rows[1]?.[10]).toBe('');
      });
    });

    it('验收7、9：导出计数、跨项目/跨公司隔离、双向权限', async () => {
      await withHarness('isolation', async ({ app, db, fixture }) => {
        const tenantA = fixture.tenantA.tenantId;
        const projectA = fixture.tenantA.projectAId;
        const projectB = fixture.tenantA.projectBId;
        const tenantB = fixture.tenantB.tenantId;
        const projectOther = fixture.tenantB.projectId;
        const chief = fixture.users.chief;

        await insertForm(db, {
          tenantId: tenantA,
          projectId: projectA,
          isQuality: true,
          isSafety: false,
          processingTime: '2026-03-06',
          reason: '演示-项目甲通知（测试）',
          createdAt: '2026-03-05T00:00:00Z',
          createdByUserId: chief.id,
        });
        const recordOther = await insertRecord(db, {
          tenantId: tenantB,
          projectId: projectOther,
          userId: fixture.tenantB.adminUserId,
          groupCode: 'review',
          subType: 'personnel_qualification',
          recordDate: '2026-03-01',
          content: { unit: '测试-他租户单位（演示）', personnel: [] },
        });
        await insertPersonnel(db, {
          tenantId: tenantB,
          projectId: projectOther,
          sourceRecordId: recordOther,
          name: '测试-他租户人员（演示）',
          position: '监理员',
          phone: '19900000009',
          idCard: '110101199001019999',
          leaveTime: null,
          updatedAt: '2026-04-01T00:00:00Z',
        });
        const recordB = await insertRecord(db, {
          tenantId: tenantA,
          projectId: projectB,
          userId: fixture.users.specialUser.id,
          groupCode: 'review',
          subType: 'personnel_qualification',
          recordDate: '2026-03-01',
          content: { unit: '测试-项目乙单位（演示）', personnel: [] },
        });
        await insertPersonnel(db, {
          tenantId: tenantA,
          projectId: projectB,
          sourceRecordId: recordB,
          name: '测试-项目乙人员（演示）',
          position: '监理员',
          phone: '19900000008',
          idCard: '110101199001018888',
          leaveTime: null,
          updatedAt: '2026-04-01T00:00:00Z',
        });

        const tokenA = await loginToken(app, chief.phone);
        const cardsA = await fetchCards(app, tokenA, projectA);
        expect(cardOf(cardsA, 'quality_notice').recordCount).toBe(1);
        expect(cardOf(cardsA, 'contractor_personnel').recordCount).toBe(0);

        const wrongTenant = await listLedgerSummaries(db, pScope(tenantB, projectA), true);
        expect(wrongTenant.find((item) => item.code === 'quality_notice')?.recordCount).toBe(0);
        const wrongNotice = await listNoticeLedgerRows(
          db,
          pScope(tenantB, projectA),
          { kind: 'notices', category: 'quality' },
          { page: 1, pageSize: 20 },
        );
        expect(wrongNotice.total).toBe(0);
        const wrongNoticeProject = await listNoticeLedgerRows(
          db,
          pScope(tenantA, projectB),
          { kind: 'notices', category: 'quality' },
          { page: 1, pageSize: 20 },
        );
        expect(wrongNoticeProject.total).toBe(0);
        const wrongProject = await listPersonnelLedgerRows(
          db,
          pScope(tenantA, projectB),
          { page: 1, pageSize: 20, today: '2026-03-10' },
          true,
        );
        expect(wrongProject.rows.map((row) => row[3])).toEqual(['测试-项目乙人员（演示）']);

        const tokenOther = await loginToken(app, fixture.users.otherTenantAdmin.phone);
        const crossCompany = await app.inject({
          method: 'GET',
          url: `/projects/${projectA}/ledgers/quality_notice/records`,
          headers: auth(tokenOther),
        });
        expect(crossCompany.statusCode).toBe(403);
        const crossProject = await app.inject({
          method: 'GET',
          url: `/projects/${projectB}/ledgers/contractor_personnel/records`,
          headers: auth(tokenA),
        });
        expect(crossProject.statusCode).toBe(403);

        for (const user of [fixture.users.extAuthority, fixture.users.extOwner]) {
          const externalToken = await loginToken(app, user.phone);
          const read = await app.inject({
            method: 'GET',
            url: `/projects/${projectA}/ledgers/quality_notice/records`,
            headers: auth(externalToken),
          });
          expect(read.statusCode).toBe(403);
          expect(read.json<{ code: string }>().code).toBe('FORBIDDEN');
          const exported = await app.inject({
            method: 'POST',
            url: `/projects/${projectA}/ledgers/contractor_personnel/exports`,
            headers: auth(externalToken),
          });
          expect(exported.statusCode).toBe(403);
        }

        const first = await app.inject({
          method: 'POST',
          url: `/projects/${projectA}/ledgers/quality_notice/exports`,
          headers: auth(tokenA),
        });
        expect(first.statusCode).toBe(201);
        expect(first.json<{ downloadCount: number }>().downloadCount).toBe(1);
        const second = await app.inject({
          method: 'POST',
          url: `/projects/${projectA}/ledgers/contractor_personnel/exports`,
          headers: auth(tokenA),
        });
        expect(second.statusCode).toBe(201);
        expect(second.json<{ downloadCount: number }>().downloadCount).toBe(1);
      });
    });
  });
});