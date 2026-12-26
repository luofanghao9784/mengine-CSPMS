/**
 * F-66 不合格项（质量/安全）处理台账（事件提醒）集成用例。
 *
 * 覆盖验收表 1～9：只纳入 5 类每日记录提醒事件（通知单/联系单不进）、
 * 全部处理状态、最近一条处理记录、监理复查人取来源记录最近审批通过人、
 * 倒序与序号、Asia/Shanghai 日期、卡片计数与最近更新、跨项目/跨公司隔离、
 * 双向权限。验收 10（其余 32 张台账回归）由原有用例保证。
 */

import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import {
  NONCONFORMITY_LEDGER_COLUMNS,
  listNonconformityLedgerRows,
} from '../data/ledger-nonconformity.ts';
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

interface Harness {
  readonly app: AppHandle['app'];
  readonly db: Db;
  readonly fixture: AccessFixture;
}

interface TableBody {
  readonly changeIds?: readonly (string | null)[];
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
  readonly latestUpdatedAt: string | Date | null;
}

const SOURCE_TYPES = {
  inspectionQuality: 'inspection_quality',
  inspectionSafety: 'inspection_safety',
  acceptanceInspectionLot: 'acceptance_inspection_lot',
  acceptanceSafety: 'acceptance_safety',
  checkExternal: 'check_external',
} as const;

async function insertSourceRecord(
  db: Db,
  input: {
    readonly tenantId: string;
    readonly projectId: string;
    readonly userId: string;
    readonly recordDate?: string;
  },
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO daily_records
       (tenant_id, project_id, group_code, sub_type, record_date, content, summary,
        status, created_by_user_id)
     VALUES ($1, $2, 'inspection', 'quality', $3, '{}'::jsonb,
             '演示-不合格项来源记录（测试）', 'approved', $4)
     RETURNING id`,
    [input.tenantId, input.projectId, input.recordDate ?? '2026-10-01', input.userId],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('插入每日记录失败');
  return id;
}

async function insertApproval(
  db: Db,
  input: {
    readonly tenantId: string;
    readonly projectId: string;
    readonly recordId: string;
    readonly decision: 'approved' | 'returned';
    readonly userId: string;
    readonly decidedAt: string;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO approval_logs
       (tenant_id, project_id, target_type, target_id, decision, reason,
        decided_by_user_id, batch_id, decided_at)
     VALUES ($1, $2, 'daily_record', $3, $4, $5, $6, $7, $8)`,
    [
      input.tenantId,
      input.projectId,
      input.recordId,
      input.decision,
      input.decision === 'returned' ? '演示-退回原因（测试）' : null,
      input.userId,
      input.decision === 'approved' ? randomUUID() : null,
      input.decidedAt,
    ],
  );
}

async function insertEvent(
  db: Db,
  input: {
    readonly tenantId: string;
    readonly projectId: string;
    readonly sourceType: string;
    readonly sourceRecordId?: string;
    readonly sourceFormId?: string;
    readonly name: string;
    readonly content: string;
    readonly createdAt: string;
    readonly isQuality?: boolean;
    readonly isSafety?: boolean;
  },
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO project_events
       (tenant_id, project_id, source_type, source_id, source_record_id, name, content,
        is_quality, is_safety, status, submitted_at, due_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, $10, $10, $10)
     RETURNING id`,
    [
      input.tenantId,
      input.projectId,
      input.sourceType,
      input.sourceFormId ?? null,
      input.sourceRecordId ?? null,
      input.name,
      input.content,
      input.isQuality ?? false,
      input.isSafety ?? false,
      input.createdAt,
    ],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('插入事件失败');
  return id;
}

async function insertEventRecord(
  db: Db,
  input: {
    readonly tenantId: string;
    readonly projectId: string;
    readonly eventId: string;
    readonly conclusion: string;
    readonly passed: boolean;
    readonly userId: string;
    readonly handledAt: string;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO project_event_records
       (tenant_id, project_id, event_id, conclusion, passed, handled_by_user_id, handled_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      input.tenantId,
      input.projectId,
      input.eventId,
      input.conclusion,
      input.passed,
      input.userId,
      input.handledAt,
    ],
  );
}

async function insertNoticeRoman(
  db: Db,
  input: {
    readonly tenantId: string;
    readonly projectId: string;
    readonly userId: string;
    readonly kind: 'notice' | 'contact_form';
  },
): Promise<string> {
  const recordId = await insertSourceRecord(db, input);
  const result = await db.query<{ id: string }>(
    `INSERT INTO notice_contact_forms
       (tenant_id, project_id, daily_record_id, kind, processing_time, recipient, cc, reason,
        content, archive, is_quality, is_safety, approval_status, created_by_user_id, created_at)
     VALUES ($1, $2, $3, $4, '2026-10-15', '测试-施工单位（演示）',
             '测试-建设单位（演示）', '演示-通知事由（测试）', '演示-内容（测试）', false,
             false, true, 'approved', $5, '2026-10-15T00:00:00Z')
     RETURNING id`,
    [input.tenantId, input.projectId, recordId, input.kind, input.userId],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('插入单据失败');
  return id;
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

async function fetchTable(
  app: AppHandle['app'],
  token: string,
  projectId: string,
  code = 'nonconformity',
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

describe('F-66 不合格项处理台账', () => {
  registerDatabaseSuite('不合格项处理台账', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(
      tag: string,
      run: (harness: Harness) => Promise<void>,
    ): Promise<void> {
      const schema = `${config.schema}_${tag}`;
      const url = withSchema(config.migrationUrl, schema);
      expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
      const db = createDb(url);
      const handle = buildApp({ env: BASE_ENV, db });
      await handle.app.ready();
      try {
        const fixture = await seedAccessFixture(db);
        await run({ app: handle.app, db, fixture });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    }

    it('验收 1～8：只纳入 5 类提醒事件、状态与最近处理、复查人、排序、日期、卡片', async () => {
      await withHarness('rows', async ({ app, db, fixture }) => {
        const tenantId = fixture.tenantA.tenantId;
        const pid = fixture.tenantA.projectAId;
        const author = fixture.users.plainUser;

        const qualityRecord = await insertSourceRecord(db, {
          tenantId,
          projectId: pid,
          userId: author.id,
          recordDate: '2026-10-13',
        });
        await insertApproval(db, {
          tenantId,
          projectId: pid,
          recordId: qualityRecord,
          decision: 'approved',
          userId: fixture.users.chief.id,
          decidedAt: '2026-10-13T02:00:00Z',
        });

        const safetyRecord = await insertSourceRecord(db, {
          tenantId,
          projectId: pid,
          userId: author.id,
        });
        await insertApproval(db, {
          tenantId,
          projectId: pid,
          recordId: safetyRecord,
          decision: 'approved',
          userId: author.id,
          decidedAt: '2026-10-10T02:00:00Z',
        });
        await insertApproval(db, {
          tenantId,
          projectId: pid,
          recordId: safetyRecord,
          decision: 'returned',
          userId: fixture.users.chief.id,
          decidedAt: '2026-10-11T02:00:00Z',
        });
        await insertApproval(db, {
          tenantId,
          projectId: pid,
          recordId: safetyRecord,
          decision: 'approved',
          userId: fixture.users.safetySupervisor.id,
          decidedAt: '2026-10-12T02:00:00Z',
        });

        const lotRecord = await insertSourceRecord(db, {
          tenantId,
          projectId: pid,
          userId: author.id,
        });
        const acceptanceRecord = await insertSourceRecord(db, {
          tenantId,
          projectId: pid,
          userId: author.id,
        });
        const externalRecord = await insertSourceRecord(db, {
          tenantId,
          projectId: pid,
          userId: author.id,
        });

        await insertEvent(db, {
          tenantId,
          projectId: pid,
          sourceType: SOURCE_TYPES.inspectionQuality,
          sourceRecordId: qualityRecord,
          name: '巡视检查（质量） 2026.10.13',
          content: '演示-质量问题一（测试）',
          createdAt: '2026-10-13T15:30:00Z',
          isQuality: true,
        });
        const safetyEvent = await insertEvent(db, {
          tenantId,
          projectId: pid,
          sourceType: SOURCE_TYPES.inspectionSafety,
          sourceRecordId: safetyRecord,
          name: '巡视检查（安全） 2026.10.12',
          content: '演示-安全问题（测试）',
          createdAt: '2026-10-12T02:00:00Z',
          isSafety: true,
        });
        const lotEvent = await insertEvent(db, {
          tenantId,
          projectId: pid,
          sourceType: SOURCE_TYPES.acceptanceInspectionLot,
          sourceRecordId: lotRecord,
          name: '检验批验收 2026.10.11',
          content: '演示-检验批问题（测试）',
          createdAt: '2026-10-11T02:00:00Z',
          isQuality: true,
        });
        const acceptanceEvent = await insertEvent(db, {
          tenantId,
          projectId: pid,
          sourceType: SOURCE_TYPES.acceptanceSafety,
          sourceRecordId: acceptanceRecord,
          name: '安全验收 2026.10.10',
          content: '演示-安全问题二（测试）',
          createdAt: '2026-10-10T02:00:00Z',
          isSafety: true,
        });
        await insertEvent(db, {
          tenantId,
          projectId: pid,
          sourceType: SOURCE_TYPES.checkExternal,
          sourceRecordId: externalRecord,
          name: '外部检查 2026.10.09',
          content: '演示-外部检查问题（测试）',
          createdAt: '2026-10-09T02:00:00Z',
          isSafety: true,
        });

        // 未处理：qualityEvent
        await insertEventRecord(db, {
          tenantId,
          projectId: pid,
          eventId: safetyEvent,
          conclusion: '已整改完成',
          passed: true,
          userId: fixture.users.plainUser.id,
          handledAt: '2026-10-14T02:00:00Z',
        });
        // 同一事件先不通过、后通过，取最近一条。
        await insertEventRecord(db, {
          tenantId,
          projectId: pid,
          eventId: lotEvent,
          conclusion: '未整改',
          passed: false,
          userId: fixture.users.plainUser.id,
          handledAt: '2026-10-12T02:00:00Z',
        });
        await insertEventRecord(db, {
          tenantId,
          projectId: pid,
          eventId: lotEvent,
          conclusion: '复查通过',
          passed: true,
          userId: fixture.users.chief.id,
          handledAt: '2026-10-14T02:00:00Z',
        });
        await insertEventRecord(db, {
          tenantId,
          projectId: pid,
          eventId: acceptanceEvent,
          conclusion: '未整改',
          passed: false,
          userId: fixture.users.plainUser.id,
          handledAt: '2026-10-11T02:00:00Z',
        });

        // 通知单/联系单来源的事件不纳入。
        const noticeFormId = await insertNoticeRoman(db, {
          tenantId,
          projectId: pid,
          userId: author.id,
          kind: 'notice',
        });
        const contactFormId = await insertNoticeRoman(db, {
          tenantId,
          projectId: pid,
          userId: author.id,
          kind: 'contact_form',
        });
        await insertEvent(db, {
          tenantId,
          projectId: pid,
          sourceType: 'notice',
          sourceFormId: noticeFormId,
          name: '通知单 2026.10.15',
          content: '演示-通知单问题（测试）',
          createdAt: '2026-10-15T02:00:00Z',
        });
        await insertEvent(db, {
          tenantId,
          projectId: pid,
          sourceType: 'contact_form',
          sourceFormId: contactFormId,
          name: '联系单 2026.10.15',
          content: '演示-联系单问题（测试）',
          createdAt: '2026-10-15T02:00:00Z',
        });

        const token = await loginToken(app, author.phone);
        const table = await fetchTable(app, token, pid);
        expect(table.columns).toEqual([...NONCONFORMITY_LEDGER_COLUMNS]);
        expect(table.columns).toHaveLength(8);
        expect(table.total).toBe(5);
        expect(table.changeIds).toEqual([qualityRecord, safetyRecord, lotRecord, acceptanceRecord, externalRecord]);
        expect(table.projectName).toBe('测试-项目甲（演示）');
        expect(table.rows.map((row) => row[0])).toEqual(['1', '2', '3', '4', '5']);
        // 按生成时间倒序，通知单/联系单事件不出现。
        expect(table.rows.map((row) => row[1])).toEqual([
          '巡视检查（质量） 2026.10.13',
          '巡视检查（安全） 2026.10.12',
          '检验批验收 2026.10.11',
          '安全验收 2026.10.10',
          '外部检查 2026.10.09',
        ]);
        expect(table.rows.map((row) => row[2])).toEqual([
          '演示-质量问题一（测试）',
          '演示-安全问题（测试）',
          '演示-检验批问题（测试）',
          '演示-安全问题二（测试）',
          '演示-外部检查问题（测试）',
        ]);
        // 2026-10-13 23:30（UTC+8）显示 2026.10.13。
        expect(table.rows[0]?.[3]).toBe('2026.10.13');
        // 未处理：整改日期、结论、是否通过为空。
        expect(table.rows[0]?.[4]).toBe('');
        expect(table.rows[0]?.[6]).toBe('');
        expect(table.rows[0]?.[7]).toBe('');
        expect(table.rows[0]?.[5]).toBe('测试-总监（演示）');
        // 已完成：当日日期 + 结论 + 是；复查人取最近一次审批通过人。
        expect(table.rows[1]?.[4]).toBe('2026.10.14');
        expect(table.rows[1]?.[5]).toBe('测试-安监专监（演示）');
        expect(table.rows[1]?.[6]).toBe('已整改完成');
        expect(table.rows[1]?.[7]).toBe('是');
        // 两次处理取最近一条。
        expect(table.rows[2]?.[4]).toBe('2026.10.14');
        expect(table.rows[2]?.[6]).toBe('复查通过');
        expect(table.rows[2]?.[7]).toBe('是');
        // 未通过。
        expect(table.rows[3]?.[4]).toBe('2026.10.11');
        expect(table.rows[3]?.[6]).toBe('未整改');
        expect(table.rows[3]?.[7]).toBe('否');

        const ranged = await fetchTable(app, token, pid, 'nonconformity', '?from=2026-10-12&to=2026-10-13');
        expect(ranged.total).toBe(2);
        expect(ranged.rows.map((row) => row[1])).toEqual([
          '巡视检查（质量） 2026.10.13',
          '巡视检查（安全） 2026.10.12',
        ]);

        const secondPage = await fetchTable(app, token, pid, 'nonconformity', '?page=2&pageSize=2');
        expect(secondPage.total).toBe(5);
        expect(secondPage.rows.map((row) => row[0])).toEqual(['3', '4']);
        expect(secondPage.rows.map((row) => row[1])).toEqual([
          '检验批验收 2026.10.11',
          '安全验收 2026.10.10',
        ]);

        const cards = await fetchCards(app, token, pid);
        const card = cardOf(cards, 'nonconformity');
        expect(card.source).toBe('reminder_events');
        expect(card.recordCount).toBe(5);
        // 最近更新 = max(事件生成时间, 最近处理时间)。
        expect(card.latestUpdatedAt).toBe('2026-10-14T02:00:00.000Z');

        // 空项目：计数为 0，最近更新为空，不显示「汇总待接入」。
        const onlyNotices = await listLedgerSummaries(
          db,
          pScope(tenantId, fixture.tenantA.projectBId),
          true,
        );
        const emptyCard = cardOf(onlyNotices, 'nonconformity');
        expect(emptyCard.recordCount).toBe(0);
        expect(emptyCard.latestUpdatedAt).toBeNull();
        expect(emptyCard.source).toBe('reminder_events');
      });
    });

    it('验收 9：跨项目/跨公司隔离与双向权限', async () => {
      await withHarness('isolation', async ({ app, db, fixture }) => {
        const tenantA = fixture.tenantA.tenantId;
        const projectA = fixture.tenantA.projectAId;
        const projectB = fixture.tenantA.projectBId;
        const tenantB = fixture.tenantB.tenantId;
        const projectOther = fixture.tenantB.projectId;
        const userA = fixture.users.chief;
        const userB = fixture.users.specialUser;

        async function seedEvent(
          tenantId: string,
          projectId: string,
          userId: string,
          name: string,
        ): Promise<string> {
          const recordId = await insertSourceRecord(db, {
            tenantId,
            projectId,
            userId,
          });
          return insertEvent(db, {
            tenantId,
            projectId,
            sourceType: SOURCE_TYPES.inspectionQuality,
            sourceRecordId: recordId,
            name,
            content: '演示-隔离问题（测试）',
            createdAt: '2026-10-13T02:00:00Z',
            isQuality: true,
          });
        }

        await seedEvent(tenantA, projectA, userA.id, '巡视检查（质量） 2026.10.13');
        await seedEvent(tenantA, projectB, userB.id, '巡视检查（质量） 2026.10.14');
        await seedEvent(tenantB, projectOther, fixture.tenantB.adminUserId, '巡视检查（质量） 2026.10.15');

        const tokenA = await loginToken(app, userA.phone);
        const tokenB = await loginToken(app, userB.phone);
        const tokenOther = await loginToken(app, fixture.users.otherTenantAdmin.phone);

        expect(cardOf(await fetchCards(app, tokenA, projectA), 'nonconformity').recordCount).toBe(1);
        expect(cardOf(await fetchCards(app, tokenB, projectB), 'nonconformity').recordCount).toBe(1);
        expect(
          cardOf(await fetchCards(app, tokenOther, projectOther), 'nonconformity').recordCount,
        ).toBe(1);

        // 仓储层范围条件：租户或项目错配时查不到。
        const wrongTenant = await listNonconformityLedgerRows(db, pScope(tenantB, projectA), {
          page: 1,
          pageSize: 20,
        });
        expect(wrongTenant.total).toBe(0);
        expect(wrongTenant.rows).toHaveLength(0);
        const wrongProject = await listNonconformityLedgerRows(db, pScope(tenantA, projectOther), {
          page: 1,
          pageSize: 20,
        });
        expect(wrongProject.total).toBe(0);

        // 有 project.ledger.view 的内部成员能看；外部/非本项目/跨公司 403。
        for (const user of [
          fixture.users.chief,
          fixture.users.plainUser,
          fixture.users.safetySupervisor,
          fixture.users.inspectorStaff,
          fixture.users.readonlyInspector,
        ]) {
          const token = await loginToken(app, user.phone);
          const response = await app.inject({
            method: 'GET',
            url: `/projects/${projectA}/ledgers/nonconformity/records`,
            headers: auth(token),
          });
          expect(response.statusCode).toBe(200);
        }
        for (const user of [
          fixture.users.extOwner,
          fixture.users.extAuthority,
          fixture.users.extContractor,
          fixture.users.specialUser,
          fixture.users.otherTenantAdmin,
        ]) {
          const token = await loginToken(app, user.phone);
          const response = await app.inject({
            method: 'GET',
            url: `/projects/${projectA}/ledgers/nonconformity/records`,
            headers: auth(token),
          });
          expect(response.statusCode).toBe(403);
          expect(response.json<{ code: string }>().code).toBe('FORBIDDEN');
        }
        const anonymous = await app.inject({
          method: 'GET',
          url: `/projects/${projectA}/ledgers/nonconformity/records`,
        });
        expect(anonymous.statusCode).toBe(401);
        expect(anonymous.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
      });
    });
  });
});