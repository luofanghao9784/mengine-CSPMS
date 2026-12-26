/**
 * F-45 台账查询接口集成用例。
 *
 * 覆盖：卡片计数/最近更新/下载量、记录状态与日期/子类型筛选、分页、
 * 导出计数、双向权限、跨项目与跨公司隔离；可见性由 F-44 同一套判断决定。
 */

import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import {
  listLedgerRecords,
  listLedgerSummaries,
  type LedgerRecordStatus,
} from '../data/ledgers.ts';
import { pScope } from '../data/test-scope.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import { type DatabaseSuite, registerDatabaseSuite, runCli } from '../db/test-support.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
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

interface RecordInput {
  readonly tenantId: string;
  readonly projectId: string;
  readonly groupCode: string;
  readonly subType: string;
  readonly recordDate: string;
  readonly status: LedgerRecordStatus | 'draft';
  readonly createdByUserId: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly decidedAt?: string | null;
  readonly content?: Readonly<Record<string, unknown>>;
}

interface FileInput {
  readonly tenantId: string;
  readonly projectId: string;
  readonly uploaderUserId: string;
  readonly folderCode: string;
  readonly publication?: 'public' | 'internal';
  readonly downloadCount?: number;
  readonly createdAt?: string;
}

interface Card {
  readonly code: string;
  readonly name: string;
  readonly folderCode: string;
  readonly source: 'records' | 'files' | 'pending' | 'notices' | 'personnel' | 'reminder_events';
  readonly pendingReason?: string;
  readonly subTypes: readonly { readonly code: string; readonly label: string }[];
  readonly recordCount: number;
  readonly fileCount: number;
  readonly latestUpdatedAt: string | null;
  readonly downloadCount: number;
}

interface LedgerRecordItem {
  readonly canChange?: boolean;
  readonly id: string;
  readonly groupCode: string;
  readonly subType: string;
  readonly recordDate: string;
  readonly status: string;
  readonly createdByName: string;
  readonly submittedAt: string | null;
  readonly decidedAt: string | null;
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function json<T>(response: { json: () => unknown }): T {
  return response.json() as T;
}

function iso(year: number, month: number, day: number, hour = 0): string {
  return new Date(Date.UTC(year, month - 1, day, hour)).toISOString();
}

async function insertRecord(db: Db, input: RecordInput): Promise<string> {
  const id = randomUUID();
  await db.query(
    `INSERT INTO daily_records
       (id, tenant_id, project_id, group_code, sub_type, record_date, content, summary,
        status, created_by_user_id, created_at, updated_at, submitted_at, decided_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $11, $13)`,
    [
      id,
      input.tenantId,
      input.projectId,
      input.groupCode,
      input.subType,
      input.recordDate,
      JSON.stringify(input.content ?? { remark: `演示-${id.slice(0, 6)}（测试）` }),
      `演示-台账记录-${id.slice(0, 6)}（测试）`,
      input.status,
      input.createdByUserId,
      input.createdAt ?? iso(2026, 3, 1, 2),
      input.updatedAt ?? input.createdAt ?? iso(2026, 3, 1, 2),
      input.decidedAt ?? (input.status === 'approved' || input.status === 'returned'
        ? iso(2026, 3, 2, 2)
        : null),
    ],
  );
  return id;
}

async function insertFile(db: Db, input: FileInput): Promise<string> {
  const id = randomUUID();
  await db.query(
    `INSERT INTO document_files
       (id, tenant_id, scope_kind, project_id, folder_code, file_name, original_name,
        extension, mime_type, size_bytes, sha256, storage_key, publication, keywords,
        uploaded_by_user_id, download_count, created_at)
     VALUES ($1, $2, 'project', $3, $4, $5, $6, 'pdf', 'application/pdf', 9, $7, $8,
             $9, $10, $11, $12, $13)`,
    [
      id,
      input.tenantId,
      input.projectId,
      input.folderCode,
      `演示-台账文件-${id.slice(0, 6)}（测试）`,
      `演示-台账原文件-${id.slice(0, 6)}.pdf（测试）`,
      'a'.repeat(64),
      `${input.tenantId}/${input.projectId}/${id}`,
      input.publication ?? 'public',
      ['演示'],
      input.uploaderUserId,
      input.downloadCount ?? 0,
      input.createdAt ?? iso(2026, 3, 1, 3),
    ],
  );
  return id;
}

async function insertExport(
  db: Db,
  tenantId: string,
  projectId: string,
  ledgerCode: string,
  userId: string,
): Promise<void> {
  await db.query(
    `INSERT INTO ledger_exports (tenant_id, project_id, ledger_code, exported_by_user_id)
     VALUES ($1, $2, $3, $4)`,
    [tenantId, projectId, ledgerCode, userId],
  );
}

async function fetchCards(
  app: AppHandle['app'],
  token: string,
  pid: string,
): Promise<readonly Card[]> {
  const response = await app.inject({
    method: 'GET',
    url: `/projects/${pid}/ledgers`,
    headers: auth(token),
  });
  expect(response.statusCode).toBe(200);
  return json<{ items: readonly Card[] }>(response).items;
}

function cardOf(cards: readonly Card[], code: string): Card {
  const card = cards.find((item) => item.code === code);
  if (card === undefined) throw new Error(`台账卡片不存在：${code}`);
  return card;
}

describe('F-45 台账查询接口', () => {
  registerDatabaseSuite('台账查询接口', (database: DatabaseSuite) => {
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

    it('验收 3：卡片计数、最近更新与下载量与造的数据一致，draft 不纳入', async () => {
      await withHarness('cards', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const tenantId = fixture.tenantA.tenantId;
        const author = fixture.users.chief;

        await insertRecord(db, {
          tenantId,
          projectId: pid,
          groupCode: 'document',
          subType: 'contact_sheet',
          recordDate: '2026-03-10',
          status: 'draft',
          createdByUserId: author.id,
          updatedAt: iso(2026, 4, 15, 2),
        });
        await insertRecord(db, {
          tenantId,
          projectId: pid,
          groupCode: 'document',
          subType: 'contact_sheet',
          recordDate: '2026-03-05',
          status: 'submitted',
          createdByUserId: author.id,
          updatedAt: iso(2026, 5, 1, 2),
        });
        await insertRecord(db, {
          tenantId,
          projectId: pid,
          groupCode: 'document',
          subType: 'contact_sheet',
          recordDate: '2026-03-06',
          status: 'approved',
          createdByUserId: author.id,
          updatedAt: iso(2026, 5, 2, 2),
        });
        await insertRecord(db, {
          tenantId,
          projectId: pid,
          groupCode: 'document',
          subType: 'contact_sheet',
          recordDate: '2026-03-07',
          status: 'returned',
          createdByUserId: author.id,
          updatedAt: iso(2026, 5, 3, 2),
        });
        await insertRecord(db, {
          tenantId,
          projectId: pid,
          groupCode: 'check',
          subType: 'periodic',
          recordDate: '2026-03-08',
          status: 'submitted',
          createdByUserId: author.id,
        });
        // 农民工专项检查不属于「周检、专项、外部检查台账」来源，不能计入。
        await insertRecord(db, {
          tenantId,
          projectId: pid,
          groupCode: 'check',
          subType: 'migrant_worker',
          recordDate: '2026-03-09',
          status: 'submitted',
          createdByUserId: author.id,
        });
        await insertRecord(db, {
          tenantId,
          projectId: pid,
          groupCode: 'side_station',
          subType: 'quality',
          recordDate: '2026-03-11',
          status: 'approved',
          createdByUserId: author.id,
        });
        await insertRecord(db, {
          tenantId,
          projectId: pid,
          groupCode: 'side_station',
          subType: 'safety',
          recordDate: '2026-03-12',
          status: 'returned',
          createdByUserId: author.id,
        });

        await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: author.id,
          folderCode: 'f248',
          publication: 'public',
          downloadCount: 3,
          createdAt: iso(2026, 6, 1, 2),
        });
        await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: author.id,
          folderCode: 'f248',
          publication: 'internal',
          downloadCount: 5,
          createdAt: iso(2026, 7, 1, 2),
        });
        await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: author.id,
          folderCode: 'f255',
          publication: 'public',
          downloadCount: 2,
          createdAt: iso(2026, 2, 1, 2),
        });
        await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: author.id,
          folderCode: 'f127',
          publication: 'public',
          createdAt: iso(2026, 2, 2, 2),
        });
        await insertExport(db, tenantId, pid, 'contact_sheet', author.id);
        await insertExport(db, tenantId, pid, 'contact_sheet', author.id);
        await insertExport(db, tenantId, pid, 'check', author.id);

        const peer = await loginToken(app, fixture.users.plainUser.phone);
        const peerCards = await fetchCards(app, peer, pid);
        expect(cardOf(peerCards, 'contact_sheet').recordCount).toBe(1);
        expect(cardOf(peerCards, 'side_station').recordCount).toBe(1);
        const token = await loginToken(app, author.phone);
        const cards = await fetchCards(app, token, pid);
        expect(cards).toHaveLength(33);

        const contact = cardOf(cards, 'contact_sheet');
        expect(contact.name).toBe('工作联系单台账');
        expect(contact.source).toBe('records');
        expect(contact.recordCount).toBe(3);
        expect(contact.fileCount).toBe(2);
        expect(contact.latestUpdatedAt).toBe(iso(2026, 7, 1, 2));
        expect(contact.downloadCount).toBe(10);
        expect(contact.subTypes).toEqual([
          { code: 'contact_sheet', label: '工作联系单' },
        ]);

        const check = cardOf(cards, 'check');
        expect(check.recordCount).toBe(1);
        expect(check.downloadCount).toBe(3);
        expect(check.subTypes.map((item) => item.code)).toEqual([
          'periodic',
          'special',
          'external',
        ]);

        expect(cardOf(cards, 'side_station').recordCount).toBe(2);
        expect(cardOf(cards, 'technical_documents').source).toBe('files');
        expect(cardOf(cards, 'technical_documents').recordCount).toBe(0);
        expect(cardOf(cards, 'technical_documents').fileCount).toBe(1);
        const nonconformity = cardOf(cards, 'nonconformity');
        expect(nonconformity.source).toBe('reminder_events');
        expect(nonconformity.pendingReason).toBeUndefined();
        expect(nonconformity.recordCount).toBe(0);
        expect(nonconformity.fileCount).toBe(0);

        // 外部账号拿不到 ledger.view（路由 403），这里直接按「看不到 internal」的
        // 可见性口径调用仓储，验证文件部分只算 public。
        const externalView = await listLedgerSummaries(db, pScope(tenantId, pid), false);
        const contactExternal = externalView.find((item) => item.code === 'contact_sheet');
        expect(contactExternal?.fileCount).toBe(1);
        expect(contactExternal?.downloadCount).toBe(5);
        expect(contactExternal?.latestUpdatedAt?.toISOString()).toBe(iso(2026, 6, 1, 2));
      });
    });

    it('验收 2：状态/日期/子类型筛选、分页正确，draft 不出现，非来源子类型 400', async () => {
      await withHarness('records', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const tenantId = fixture.tenantA.tenantId;
        const author = fixture.users.plainUser;
        const draftId = await insertRecord(db, {
          tenantId,
          projectId: pid,
          groupCode: 'document',
          subType: 'contact_sheet',
          recordDate: '2026-03-05',
          status: 'draft',
          createdByUserId: author.id,
        });
        const returnedId = await insertRecord(db, {
          tenantId,
          projectId: pid,
          groupCode: 'document',
          subType: 'contact_sheet',
          recordDate: '2026-03-01',
          status: 'returned',
          createdByUserId: author.id,
        });
        const submittedId = await insertRecord(db, {
          tenantId,
          projectId: pid,
          groupCode: 'document',
          subType: 'contact_sheet',
          recordDate: '2026-03-02',
          status: 'submitted',
          createdByUserId: author.id,
        });
        const approvedId = await insertRecord(db, {
          tenantId,
          projectId: pid,
          groupCode: 'document',
          subType: 'contact_sheet',
          recordDate: '2026-03-03',
          status: 'approved',
          createdByUserId: author.id,
        });

        const token = await loginToken(app, author.phone);
        const all = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/ledgers/contact_sheet/records?page=1&pageSize=50`,
          headers: auth(token),
        });
        expect(all.statusCode).toBe(200);
        const allBody = json<{ items: readonly LedgerRecordItem[]; total: number }>(all);
        expect(allBody.total).toBe(3);
        expect(allBody.items.map(item => item.canChange)).toEqual([true, undefined, undefined]);
        const otherToken = await loginToken(app, fixture.users.safetySupervisor.phone);
        const other = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/ledgers/contact_sheet/records?status=approved`,
          headers: auth(otherToken),
        });
        expect(other.statusCode).toBe(200);
        const otherRows = json<{ items: LedgerRecordItem[] }>(other).items;
        expect(otherRows[0]?.id).toBe(approvedId);
        expect(otherRows[0]?.canChange).toBeUndefined();
        expect(allBody.items.map((item) => item.id)).toEqual([
          approvedId,
          submittedId,
          returnedId,
        ]);
        expect(allBody.items.map((item) => item.id)).not.toContain(draftId);
        expect(allBody.items.map((item) => item.status)).toEqual([
          'approved',
          'submitted',
          'returned',
        ]);
        expect(allBody.items[0]?.createdByName).toBe('测试-普通专监（演示）');
        expect(allBody.items[0]?.submittedAt).not.toBeNull();
        expect(allBody.items[0]?.decidedAt).not.toBeNull();

        const submitted = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/ledgers/contact_sheet/records?status=submitted`,
          headers: auth(token),
        });
        expect(submitted.statusCode).toBe(200);
        expect(json<{ total: number; items: readonly LedgerRecordItem[] }>(submitted).items.map(
          (item) => item.id,
        )).toEqual([submittedId]);

        const ranged = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/ledgers/contact_sheet/records?from=2026-03-02&to=2026-03-03`,
          headers: auth(token),
        });
        expect(ranged.statusCode).toBe(200);
        expect(json<{ total: number }>(ranged).total).toBe(2);

        const firstPage = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/ledgers/contact_sheet/records?page=1&pageSize=2`,
          headers: auth(token),
        });
        const secondPage = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/ledgers/contact_sheet/records?page=2&pageSize=2`,
          headers: auth(token),
        });
        expect(json<{ total: number; items: readonly LedgerRecordItem[] }>(firstPage).total).toBe(3);
        expect(json<{ items: readonly LedgerRecordItem[] }>(firstPage).items).toHaveLength(2);
        expect(json<{ items: readonly LedgerRecordItem[] }>(secondPage).items.map(
          (item) => item.id,
        )).toEqual([returnedId]);

        const invalidSubType = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/ledgers/contact_sheet/records?subType=quality`,
          headers: auth(token),
        });
        expect(invalidSubType.statusCode).toBe(400);
        expect(json<{ code: string }>(invalidSubType).code).toBe('INVALID_REQUEST');

        const draftFilter = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/ledgers/contact_sheet/records?status=draft`,
          headers: auth(token),
        });
        expect(draftFilter.statusCode).toBe(400);
        expect(json<{ code: string }>(draftFilter).code).toBe('INVALID_REQUEST');
      });
    });

    it('验收 4：导出 records 台账下载量 +1；files 400、不合格项台账可导出、不存在 404', async () => {
      await withHarness('export', async ({ app, db, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const tenantId = fixture.tenantA.tenantId;
        const user = fixture.users.chief;
        await insertFile(db, {
          tenantId,
          projectId: pid,
          uploaderUserId: user.id,
          folderCode: 'f248',
          publication: 'public',
          downloadCount: 4,
        });
        const token = await loginToken(app, user.phone);

        const first = await app.inject({
          method: 'POST',
          url: `/projects/${pid}/ledgers/contact_sheet/exports`,
          headers: auth(token),
        });
        expect(first.statusCode).toBe(201);
        expect(json<{ downloadCount: number }>(first).downloadCount).toBe(5);

        const rows = await db.query<{
          tenant_id: string;
          project_id: string;
          ledger_code: string;
          exported_by_user_id: string;
        }>(
          `SELECT tenant_id, project_id, ledger_code, exported_by_user_id
           FROM ledger_exports`,
        );
        expect(rows.rows).toHaveLength(1);
        expect(rows.rows[0]?.tenant_id).toBe(tenantId);
        expect(rows.rows[0]?.project_id).toBe(pid);
        expect(rows.rows[0]?.ledger_code).toBe('contact_sheet');
        expect(rows.rows[0]?.exported_by_user_id).toBe(user.id);

        const second = await app.inject({
          method: 'POST',
          url: `/projects/${pid}/ledgers/contact_sheet/exports`,
          headers: auth(token),
        });
        expect(second.statusCode).toBe(201);
        expect(json<{ downloadCount: number }>(second).downloadCount).toBe(6);

        for (const code of ['technical_documents']) {
          const response = await app.inject({
            method: 'POST',
            url: `/projects/${pid}/ledgers/${code}/exports`,
            headers: auth(token),
          });
          expect(response.statusCode).toBe(400);
          expect(json<{ code: string }>(response).code).toBe('LEDGER_NO_RECORDS');
        }

        const nonconformityExport = await app.inject({
          method: 'POST',
          url: `/projects/${pid}/ledgers/nonconformity/exports`,
          headers: auth(token),
        });
        expect(nonconformityExport.statusCode).toBe(201);
        expect(json<{ downloadCount: number }>(nonconformityExport).downloadCount).toBe(1);

        const missing = await app.inject({
          method: 'POST',
          url: `/projects/${pid}/ledgers/no_such_ledger/exports`,
          headers: auth(token),
        });
        expect(missing.statusCode).toBe(404);
        expect(json<{ code: string }>(missing).code).toBe('LEDGER_NOT_FOUND');
      });
    });

    it('台账申请按指定文件定位，不能读取或作废他人上传的合同', async () => {
      await withHarness('change_source', async ({ app, db, fixture }) => {
        const projectId = fixture.tenantA.projectAId;
        await db.query('UPDATE projects SET status=$2 WHERE id=$1', [projectId, 'in_progress']);
        const uploader = fixture.users.plainUser;
        const file = { tenantId: fixture.tenantA.tenantId, projectId, uploaderUserId: uploader.id, folderCode: 'f17' };
        const id = await insertFile(db, file);
        await insertFile(db, file);
        const url = `/projects/${projectId}/payment-changes/sources`;
        const owner = await loginToken(app, uploader.phone);
        const other = await loginToken(app, fixture.users.safetySupervisor.phone);
        const request = (token: string) => app.inject({
          method: 'GET', url: `${url}?code=contract&id=${id}`, headers: auth(token),
        });
        const mine = await request(owner);
        expect(mine.statusCode).toBe(200);
        const rows = json<{ items: { id: string; updatedAt: string }[] }>(mine).items;
        expect(rows.map(row => row.id)).toEqual([id]);
        const denied = await request(other);
        expect(denied.statusCode).toBe(200);
        expect(json<{ items: unknown[] }>(denied).items).toEqual([]);
        const payload = { code: 'contract', id, updatedAt: rows[0]?.updatedAt, reason: '测试-误传合同', content: null };
        const submit = (token: string) => app.inject({ method: 'POST', url, headers: auth(token), payload });
        expect((await submit(other)).statusCode).toBe(403);
        expect((await submit(owner)).statusCode).toBe(201);
      });
    });

    it('验收 5：有 ledger.view 的角色能看，外部与非成员 403，未登录 401', async () => {
      await withHarness('permissions', async ({ app, fixture }) => {
        const pid = fixture.tenantA.projectAId;
        const allowed = [
          fixture.users.chief,
          fixture.users.plainUser,
          fixture.users.safetySupervisor,
          fixture.users.inspectorStaff,
          fixture.users.readonlyInspector,
        ];
        for (const user of allowed) {
          const token = await loginToken(app, user.phone);
          const cards = await fetchCards(app, token, pid);
          expect(cards).toHaveLength(33);
        }
        const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
        const ownerCards = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/ledgers`,
          headers: auth(ownerToken),
        });
        expect(ownerCards.statusCode).toBe(200);
        expect(json<{ items: readonly Card[] }>(ownerCards).items).toHaveLength(33);

        const chiefToken = await loginToken(app, fixture.users.chief.phone);
        const chiefRecords = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/ledgers/contact_sheet/records`,
          headers: auth(chiefToken),
        });
        expect(chiefRecords.statusCode).toBe(200);

        const cards = await fetchCards(app, chiefToken, pid);
        for (const card of cards) {
          const template = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/ledgers/${card.code}/template`,
            headers: auth(chiefToken),
          });
          expect(template.statusCode).toBe(200);
          expect(template.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
          expect(template.rawPayload.subarray(0, 4).toString('hex')).toBe('504b0304');
        }

        for (const user of [
          fixture.users.extAuthority,
          fixture.users.extOwner,
          fixture.users.extContractor,
        ]) {
          const token = await loginToken(app, user.phone);
          const template = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/ledgers/contract/template`,
            headers: auth(token),
          });
          expect(template.statusCode).toBe(403);
          const response = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/ledgers`,
            headers: auth(token),
          });
          expect(response.statusCode).toBe(403);
          expect(json<{ code: string }>(response).code).toBe('FORBIDDEN');
        }

        // specialUser 只是同公司另一个项目的成员；multi 只是公司成员、不是项目成员。
        for (const user of [fixture.users.specialUser, fixture.users.multi]) {
          const token = await loginToken(app, user.phone);
          const response = await app.inject({
            method: 'GET',
            url: `/projects/${pid}/ledgers`,
            headers: auth(token),
          });
          expect(response.statusCode).toBe(403);
        }

        const anonymous = await app.inject({
          method: 'GET',
          url: `/projects/${pid}/ledgers`,
        });
        expect(anonymous.statusCode).toBe(401);
        expect(json<{ code: string }>(anonymous).code).toBe('UNAUTHENTICATED');
      });
    });

    it('验收 6：跨项目、跨公司记录与导出计数都不串', async () => {
      await withHarness('isolation', async ({ app, db, fixture }) => {
        const tenantA = fixture.tenantA.tenantId;
        const projectA = fixture.tenantA.projectAId;
        const projectB = fixture.tenantA.projectBId;
        const tenantB = fixture.tenantB.tenantId;
        const projectOther = fixture.tenantB.projectId;
        const userA = fixture.users.chief;
        const userB = fixture.users.specialUser;

        await insertRecord(db, {
          tenantId: tenantA,
          projectId: projectA,
          groupCode: 'document',
          subType: 'contact_sheet',
          recordDate: '2026-03-01',
          status: 'submitted',
          createdByUserId: userA.id,
        });
        await insertFile(db, {
          tenantId: tenantA,
          projectId: projectA,
          uploaderUserId: userA.id,
          folderCode: 'f248',
          publication: 'public',
          downloadCount: 1,
        });
        await insertExport(db, tenantA, projectA, 'contact_sheet', userA.id);

        await insertRecord(db, {
          tenantId: tenantA,
          projectId: projectB,
          groupCode: 'document',
          subType: 'contact_sheet',
          recordDate: '2026-04-01',
          status: 'submitted',
          createdByUserId: userB.id,
        });
        await insertExport(db, tenantA, projectB, 'contact_sheet', userB.id);

        await insertRecord(db, {
          tenantId: tenantB,
          projectId: projectOther,
          groupCode: 'document',
          subType: 'contact_sheet',
          recordDate: '2026-05-01',
          status: 'submitted',
          createdByUserId: fixture.tenantB.adminUserId,
        });
        await insertFile(db, {
          tenantId: tenantB,
          projectId: projectOther,
          uploaderUserId: fixture.tenantB.adminUserId,
          folderCode: 'f248',
          publication: 'public',
          downloadCount: 2,
        });
        await insertExport(db, tenantB, projectOther, 'contact_sheet', fixture.tenantB.adminUserId);

        const tokenA = await loginToken(app, userA.phone);
        const tokenB = await loginToken(app, userB.phone);
        const tokenOther = await loginToken(app, fixture.users.otherTenantAdmin.phone);

        const cardsA = await fetchCards(app, tokenA, projectA);
        const cardsB = await fetchCards(app, tokenB, projectB);
        const cardsOther = await fetchCards(app, tokenOther, projectOther);
        expect(cardOf(cardsA, 'contact_sheet').recordCount).toBe(1);
        expect(cardOf(cardsA, 'contact_sheet').fileCount).toBe(1);
        expect(cardOf(cardsA, 'contact_sheet').downloadCount).toBe(2);
        expect(cardOf(cardsB, 'contact_sheet').recordCount).toBe(1);
        expect(cardOf(cardsB, 'contact_sheet').fileCount).toBe(0);
        expect(cardOf(cardsB, 'contact_sheet').downloadCount).toBe(1);
        expect(cardOf(cardsOther, 'contact_sheet').recordCount).toBe(1);
        expect(cardOf(cardsOther, 'contact_sheet').fileCount).toBe(1);
        expect(cardOf(cardsOther, 'contact_sheet').downloadCount).toBe(3);

        // 仓储层的范围条件：租户/项目错配时一条也查不到。
        const wrongTenant = await listLedgerSummaries(db, pScope(tenantB, projectA), true);
        expect(wrongTenant.every((item) => item.recordCount === 0 && item.fileCount === 0)).toBe(
          true,
        );
        const wrongProject = await listLedgerSummaries(db, pScope(tenantA, projectB), true, {
          userId: userB.id,
          permissions: [],
        });
        expect(cardOfDefinition(wrongProject, 'contact_sheet').recordCount).toBe(1);
        const wrongTenantRecords = await listLedgerRecords(
          db,
          pScope(tenantB, projectA),
          { kind: 'records', groupCode: 'document', subTypes: ['contact_sheet'] },
          { page: 1, pageSize: 20 },
        );
        expect(wrongTenantRecords.total).toBe(0);

        const crossCompany = await app.inject({
          method: 'GET',
          url: `/projects/${projectA}/ledgers`,
          headers: auth(tokenOther),
        });
        expect(crossCompany.statusCode).toBe(403);
        const crossProject = await app.inject({
          method: 'GET',
          url: `/projects/${projectB}/ledgers`,
          headers: auth(tokenA),
        });
        expect(crossProject.statusCode).toBe(403);
      });
    });
  });
});

function cardOfDefinition(
  cards: readonly { readonly code: string; readonly recordCount: number }[],
  code: string,
): { readonly code: string; readonly recordCount: number } {
  const card = cards.find((item) => item.code === code);
  if (card === undefined) throw new Error(`台账卡片不存在：${code}`);
  return card;
}