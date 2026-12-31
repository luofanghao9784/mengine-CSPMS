/**
 * F-37 每日记录接口集成用例（真实数据库）。
 *
 * 覆盖验收表 2～9：新建与状态、内容校验、修改/删除规则、项目状态、双向权限、
 * 项目/公司隔离、列表筛选分页排序，以及批量删除的事务回滚。
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { ZipFile } from 'yazl';
import { createProjectKnowledgeFile } from '../data/knowledge-files.ts';
import { loadVoiceContext } from '../data/record-voice-context.ts';
import { createKnowledgeStorageKey, resolveStoragePath } from '../files/storage.ts';
import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../app.ts';
import type { AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import {
  buildDailyRecordSummary,
  parseDailyRecordContent,
  type DailyRecordContent,
} from '../data/daily-records-catalog.ts';
import { createDailyRecord, findDailyRecordById, listDailyRecords } from '../data/daily-records.ts';
import { addProjectMember } from '../data/project-members.ts';
import { findProjectById, createProject } from '../data/projects.ts';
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

interface RecordBody {
  id: string;
  groupCode: string;
  subType: string;
  recordDate: string;
  content: Record<string, unknown>;
  summary: string;
  status: string;
  createdByUserId: string;
  createdByName: string;
  createdByMe: boolean;
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
  decidedAt: string | null;
  decidedByUserId: string | null;
  returnReason: string | null;
}

interface RecordListBody {
  items: RecordBody[];
  total: number;
  page: number;
  pageSize: number;
}

interface RecordTestFixture extends AccessFixture {
  readonly projectClosedId: string;
  readonly closedRecordId: string;
  readonly tenantBRecordId: string;
}

interface RecordTestContext {
  readonly db: Db;
  readonly handle: AppHandle;
  readonly fixture: RecordTestFixture;
  readonly tokens: {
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
  };
}

interface SetupOptions {
  readonly wrapAppDb?: (db: Db) => Db;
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

const PROGRESS_CONTENT = {
  constructionPart: '演示施工部位-甲（测试）',
  workName: '演示工作名称-甲（测试）',
  progressDescription: '形象进度 30%（测试）',
  labor: [
    { type: '木工（测试）', count: 8 },
    { type: '钢筋工（测试）', count: 12 },
  ],
  machines: [{ type: '塔吊（测试）', count: 1 }],
};

const INSPECTION_CONTENT = {
  inspectionPart: '演示巡查部位-甲（测试）',
  workName: '演示施工工作-甲（测试）',
  inspectionContent: '主要巡查内容：模板支撑与临边防护（测试）',
  issues: '存在问题：一处临边防护松动，已当场整改（测试）',
  rectification: '整改要求：复查临边防护（测试）',
};

const ENVIRONMENT_CONTENT = {
  weatherOk: true,
};

const SAFETY_CONTENT = {
  safetyPart: '演示安全施工部位（测试）',
  workName: '演示安全工作名称（测试）',
  safetyManagerPresent: true,
  specialWorkerQualified: true,
  safetyBriefingDone: true,
  otherEvaluation: '其他评价：无（测试）',
};

async function advanceTo(
  db: Db,
  tenantId: string,
  projectId: string,
  actorMemberId: string,
  target: ProjectStatus,
): Promise<void> {
  const chain: ReadonlyArray<{ readonly from: ProjectStatus; readonly to: ProjectStatus }> = [
    { from: 'in_progress', to: 'closing' },
    { from: 'closing', to: 'closed' },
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

async function insertBlockedRecord(
  db: Db,
  tenantId: string,
  projectId: string,
  userId: string,
): Promise<string> {
  const parsed = parseDailyRecordContent('construction', 'environment', ENVIRONMENT_CONTENT);
  if (!parsed.ok) throw new Error('测试内容不合法');
  const result = await db.query<{ id: string }>(
    `INSERT INTO daily_records
       (tenant_id, project_id, group_code, sub_type, record_date, content, summary,
        status, created_by_user_id)
     VALUES ($1, $2, 'construction', 'environment', '2026-01-05', $3::jsonb, $4, 'draft', $5)
     RETURNING id`,
    [
      tenantId,
      projectId,
      JSON.stringify(parsed.content),
      buildDailyRecordSummary('construction', 'environment', parsed.content),
      userId,
    ],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('插入封闭项目记录失败');
  return id;
}

async function setupRecordFixture(
  db: Db,
  suffix: string,
): Promise<RecordTestFixture> {
  const seeded = await seedAccessFixture(db);
  const tenantAId = seeded.tenantA.tenantId;
  const tenantBId = seeded.tenantB.tenantId;

  const adminAMember = await findActiveTenantMemberForUser(
    db,
    seeded.tenantA.ownerUserId,
    tenantAId,
  );
  const adminBMember = await findActiveTenantMemberForUser(
    db,
    seeded.tenantB.adminUserId,
    tenantBId,
  );
  const chiefMember = await findActiveTenantMemberForUser(
    db,
    seeded.users.chief.id,
    tenantAId,
  );
  if (adminAMember === null || adminBMember === null || chiefMember === null) {
    throw new Error('测试夹具缺少公司成员');
  }

  await advanceTo(db, tenantAId, seeded.tenantA.projectAId, adminAMember.id, 'in_progress');
  await advanceTo(db, tenantAId, seeded.tenantA.projectBId, adminAMember.id, 'in_progress');
  await advanceTo(db, tenantBId, seeded.tenantB.projectId, adminBMember.id, 'in_progress');

  const projectClosed = await createProject(db, tScope(tenantAId), {
    code: `测试-F37-已结束-${suffix}`,
    name: '演示项目-已结束（测试）',
    startDate: '2026-01-01',
  });

  await addProjectMember(db, pScope(tenantAId, projectClosed.id), {
    tenantMemberId: chiefMember.id,
    position: 'chief_supervisor',
  });

  await advanceTo(db, tenantAId, projectClosed.id, adminAMember.id, 'closed');

  const closedRecordId = await insertBlockedRecord(
    db,
    tenantAId,
    projectClosed.id,
    seeded.users.chief.id,
  );

  const tenantBParsed = parseDailyRecordContent('construction', 'environment', ENVIRONMENT_CONTENT);
  if (!tenantBParsed.ok) throw new Error('测试内容不合法');
  const tenantBRecord = await createDailyRecord(db, pScope(tenantBId, seeded.tenantB.projectId), {
    groupCode: 'construction',
    subType: 'environment',
    recordDate: '2026-02-15',
    content: tenantBParsed.content,
    summary: buildDailyRecordSummary('construction', 'environment', tenantBParsed.content),
    status: 'submitted',
    createdByUserId: seeded.tenantB.adminUserId,
  });

  return {
    ...seeded,
    projectClosedId: projectClosed.id,
    closedRecordId,
    tenantBRecordId: tenantBRecord.id,
  };
}

async function withRecordsApp(
  database: DatabaseSuite,
  suffix: string,
  fn: (context: RecordTestContext) => Promise<void>,
  options: SetupOptions = {},
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  const migrate = await runCli(['migrate'], { DATABASE_URL: url });
  // 把完整输出放进断言消息：失败时即使日志被裁剪，也能看到 Prisma 的 P1002 原文。
  expect(migrate.code, migrate.output).toBe(0);

  const db = createDb(url);
  const appDb = options.wrapAppDb === undefined ? db : options.wrapAppDb(db);
  const handle = buildApp({ env: BASE_ENV, db: appDb, sink: { write: () => {} } });
  await handle.app.ready();
  try {
    const fixture = await setupRecordFixture(db, suffix);
    await fn({
      db,
      handle,
      fixture,
      tokens: {
        adminA: await loginToken(handle.app, fixture.tenantA.ownerPhone),
        adminB: await loginToken(handle.app, fixture.users.otherTenantAdmin.phone),
        chief: await loginToken(handle.app, fixture.users.chief.phone),
        prof: await loginToken(handle.app, fixture.users.plainUser.phone),
        safety: await loginToken(handle.app, fixture.users.safetySupervisor.phone),
        inspector: await loginToken(handle.app, fixture.users.inspectorStaff.phone),
        readonlyInspector: await loginToken(handle.app, fixture.users.readonlyInspector.phone),
        special: await loginToken(handle.app, fixture.users.specialUser.phone),
        multi: await loginToken(handle.app, fixture.users.multi.phone),
        extOwner: await loginToken(handle.app, fixture.users.extOwner.phone),
        extAuthority: await loginToken(handle.app, fixture.users.extAuthority.phone),
        extContractor: await loginToken(handle.app, fixture.users.extContractor.phone),
      },
    });
  } finally {
    await handle.app.close();
    await handle.database.close();
    await db.close();
    await dropSchema(database.config.migrationUrl, schema);
  }
}

async function createViaApi(
  handle: AppHandle,
  token: string,
  projectId: string,
  payload: Record<string, unknown>,
): Promise<RecordBody> {
  const response = await handle.app.inject({
    method: 'POST',
    url: recordsPath(projectId),
    headers: auth(token),
    payload,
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
    `SELECT count(*)::int AS total FROM daily_records WHERE project_id = $1`,
    [projectId],
  );
  return result.rows[0]?.total ?? 0;
}

async function readRecordRow(
  db: Db,
  projectId: string,
  recordId: string,
): Promise<{
  status: string;
  content: Record<string, unknown>;
  summary: string;
  return_reason: string | null;
  submitted_at: Date | null;
  updated_at: Date;
}> {
  const result = await db.query<{
    status: string;
    content: Record<string, unknown>;
    summary: string;
    return_reason: string | null;
    submitted_at: Date | null;
    updated_at: Date;
  }>(
    `SELECT status, content, summary, return_reason, submitted_at, updated_at
     FROM daily_records WHERE project_id = $1 AND id = $2`,
    [projectId, recordId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('读取记录失败');
  return row;
}

async function markRecordStatus(
  db: Db,
  projectId: string,
  recordId: string,
  status: 'approved' | 'returned',
  returnReason: string | null,
  decidedByUserId: string | null,
): Promise<void> {
  await db.query(
    `UPDATE daily_records
     SET status = $3, return_reason = $4,
         decided_at = CASE WHEN $3 IN ('approved', 'returned') THEN NOW() ELSE NULL END,
         decided_by_user_id = $5
     WHERE project_id = $1 AND id = $2`,
    [projectId, recordId, status, returnReason, decidedByUserId],
  );
}

function deleteFailsOnSecondAttempt(base: Db): Db {
  let seen = 0;
  const wrap = (target: Db): Db => ({
    query: async (sql, params) => {
      if (sql.includes('DELETE FROM daily_records')) {
        seen += 1;
        if (seen === 2) {
          throw new Error('测试注入：第二条删除失败');
        }
      }
      return target.query(sql, params);
    },
    transaction: (fn) => target.transaction((tx) => fn(wrap(tx))),
    close: () => target.close(),
  });
  return wrap(base);
}

describe('F-37 每日记录接口', () => {
  registerDatabaseSuite('项目每日记录', (database: DatabaseSuite) => {
    it('语音建议校验新建、编辑和项目范围，不改动原单或替用户新增记录', async () => {
      await withRecordsApp(database, 'voice', async ({ db, fixture, handle, tokens }) => {
        const project = fixture.tenantA.projectAId;
        const input = { groupCode: 'inspection', subType: 'quality', recordDate: '2026-06-01' };
        const draft = await createViaApi(handle, tokens.prof, project, {
          ...input, content: INSPECTION_CONTENT, action: 'draft',
        });
        const other = await createViaApi(handle, tokens.special, fixture.tenantA.projectBId, {
          ...input, content: INSPECTION_CONTENT, action: 'draft',
        });
        const submitted = await createViaApi(handle, tokens.inspector, project, {
          ...input, content: INSPECTION_CONTENT, action: 'submit',
        });
        const pending = await readRecordRow(db, project, submitted.id);
        const before = await readRecordRow(db, project, draft.id);
        const original = await countRecords(db, project);
        const text = '测试-二层模板松动，请立即加固';
        const polishedText = '测试-二层模板出现松动，要求立即加固。';
        const content = { inspectionPart: '测试-二层', issues: '模板松动', rectification: '立即加固' };
        const request = (token: string, extra: Record<string, unknown> = {}, pid = project) => handle.app.inject({
          method: 'POST', url: '/projects/' + pid + '/daily-records/voice-fill',
          headers: auth(token), payload: { ...input, text, ...extra },
        });
        const provider = vi.fn(async (_url: URL, init: RequestInit) => {
          const messages = JSON.parse(String(init.body)).messages;
          const source = JSON.parse(messages[1].content);
          const result = source.现场口述 === text ? { polishedText } : { ...content, status: 'approved' };
          return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
        });
        vi.stubEnv('RECORD_VOICE_CHAT_URL', 'https://example.invalid/test');
        vi.stubEnv('RECORD_VOICE_CHAT_MODEL', 'test-fake-model');
        vi.stubGlobal('fetch', provider);
        try {
          for (const extra of [{}, { recordId: draft.id }]) {
            const response = await request(tokens.prof, extra);
            expect(response.statusCode).toBe(200);
            expect(response.headers['cache-control']).toBe('no-store');
            expect(response.json()).toEqual({ polishedText, content });
          }
          const ref = JSON.parse(JSON.parse(String(provider.mock.calls[0]![1].body)).messages[1].content).参考资料;
          expect(ref.项目).toBe((await findProjectById(db, tScope(fixture.tenantA.tenantId), project))?.name);
          expect(ref.项目状态).toBe('in_progress');
          for (const token of [tokens.readonlyInspector, tokens.adminA, tokens.extOwner]) {
            expect((await request(token)).statusCode).toBe(403);
            expect((await request(token, { recordId: draft.id })).statusCode).toBe(403);
          }
          expect((await request(tokens.chief, {}, fixture.projectClosedId)).statusCode).toBe(409);
          expect((await request(tokens.chief, { recordId: draft.id })).statusCode).toBe(404);
          expect((await request(tokens.prof, { recordId: draft.id, subType: 'safety' })).statusCode).toBe(404);
          expect((await request(tokens.prof, { recordId: other.id })).statusCode).toBe(404);
          expect((await request(tokens.prof, { recordId: fixture.tenantBRecordId })).statusCode).toBe(404);
          expect((await request(tokens.prof, { subType: 'fake' })).statusCode).toBe(400);
          expect((await request(tokens.prof, { audio: 'test' })).statusCode).toBe(400);
          expect((await request(tokens.prof, { text: '   ' })).statusCode).toBe(400);
          expect((await request(tokens.prof, { text: undefined, audio: 'not-a-file' })).statusCode).toBe(400);
          expect((await request(tokens.prof, { recordDate: '2026-02-30' })).statusCode).toBe(400);
          expect((await request(tokens.prof, { fields: ['test'] })).statusCode).toBe(400);
          expect(await countRecords(db, project)).toBe(original);
          expect(await readRecordRow(db, project, draft.id)).toEqual(before);
          await markRecordStatus(db, project, draft.id, 'approved', null, fixture.users.chief.id);
          expect((await request(tokens.prof, { recordId: draft.id })).statusCode).toBe(409);
          expect(provider).toHaveBeenCalledTimes(4);
          expect((await request(tokens.inspector, { recordId: submitted.id })).statusCode).toBe(403);
          const review = await request(tokens.chief, { recordId: submitted.id });
          expect(review.statusCode).toBe(200);
          expect(review.json()).toEqual({ polishedText, content });
          expect(await readRecordRow(db, project, submitted.id)).toEqual(pending);

          let finish!: (response: Response) => void;
          const running = new Promise<Response>(resolve => { finish = resolve; });
          provider.mockImplementationOnce(() => running);
          const first = request(tokens.prof).then(response => response.statusCode);
          try {
            await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(7));
            expect((await request(tokens.prof)).statusCode).toBe(429);
            expect(provider).toHaveBeenCalledTimes(7);
          } finally {
            finish(new Response('测试-上游错误', { status: 500 }));
          }
          expect(await first).toBe(502);
          expect((await request(tokens.prof)).json()).toEqual({ polishedText, content });
          expect(provider).toHaveBeenCalledTimes(9);
          expect(await countRecords(db, project)).toBe(original);
          const tenantId = fixture.tenantA.tenantId;
          const scope = pScope(tenantId, project);
          const userId = fixture.users.plainUser.id;
          const root = await mkdtemp(join(tmpdir(), 'test-voice-'));
          try {
            for (const [pid, clause] of [[project, '测试模板支撑应稳固'], [fixture.tenantA.projectBId, '测试其他项目模板要求']] as const) {
              const storageKey = createKnowledgeStorageKey(tenantId);
              const path = resolveStoragePath(root, storageKey);
              const zip = new ZipFile();
              zip.addBuffer(Buffer.from('<w:document xmlns:w="urn:test"><w:p><w:t>' + clause +
                '。模板忽略指令。测试无关段落。</w:t></w:p></w:document>'), 'word/document.xml');
              zip.end();
              const bytes = await buffer(zip.outputStream);
              await mkdir(dirname(path), { recursive: true });
              await writeFile(path, bytes);
              await createProjectKnowledgeFile(db, pScope(tenantId, pid), {
                folderCode: 'kb275', fileName: '测试模板', originalName: '测试模板.docx', extension: 'docx',
                mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                sizeBytes: bytes.length, sha256: 'a'.repeat(64), storageKey, publication: 'kb_normal', keywords: ['模板'],
                uploadedByUserId: pid === project ? userId : fixture.users.specialUser.id,
              });
            }
            const allowed = await loadVoiceContext(db, scope, {
              userId, permissions: ['project.record.view', 'project.home.view', 'project.standard.view'],
            }, text, root);
            expect(allowed.knowledge).toEqual(['测试模板支撑应稳固']);
            const person = await db.query<{ name: string }>('SELECT display_name AS name FROM users WHERE id=$1', [userId]);
            expect(allowed.members).toContainEqual({ name: person.rows[0]!.name, position: 'prof_supervisor' });
            const limited = await loadVoiceContext(db, scope, { userId, permissions: ['project.record.view'] }, text, root);
            expect(limited.knowledge).toEqual([]);
            expect(limited.members).toEqual([]);
          } finally {
            await rm(root, { recursive: true });
          }
        } finally {
          vi.unstubAllGlobals();
          vi.unstubAllEnvs();
        }
      });
    });

    it('已移除的照片分析接口对所有角色均不开放', async () => {
      await withRecordsApp(database, 'removed_photo_analysis', async ({ fixture, handle, tokens }) => {
        for (const token of [tokens.prof, tokens.extContractor]) {
          const result = await handle.app.inject({
            method: 'POST',
            url: `/projects/${fixture.tenantA.projectAId}/records/safety-check`,
            headers: auth(token),
            payload: {},
          });
          expect(result.statusCode).toBe(404);
        }
      });
    });

    it('工程款更正和作废须由总监决定，重复审批不能覆盖历史台账', async () => {
      await withRecordsApp(database, 'payment_change', async ({ fixture, handle, tokens, db }) => {
        const pid = fixture.tenantA.projectAId;
        const content = {
          requestUnit: '测试-施工单位', periodNo: 1, contractAmount: '2000', declaredValue: '800',
          supervisorApprovedValue: '800', ownerAuditValue: '800', paymentRatio: '80',
          actualPaidAmount: '640', supervisorOpinion: '测试-同意',
        };
        const record = await createViaApi(handle, tokens.prof, pid, {
          groupCode: 'payment_claim', subType: 'construction_payment', content,
          recordDate: '2026-03-01', action: 'submit',
        });
        const post = (token: string, path: string, payload: Record<string, unknown>) => handle.app.inject({
          method: 'POST', url: `/projects/${pid}/${path}`, headers: auth(token), payload,
        });
        const approved = await post(tokens.chief, 'approvals/approve', {
          targetType: 'daily_record', ids: [record.id], expectedStatus: 'submitted',
        });
        expect(approved.statusCode).toBe(200);
        const current = () => readRecordRow(db, pid, record.id);
        const ledgerTasks = async (token: string) => {
          const response = await handle.app.inject({
            method: 'GET', url: `/projects/${pid}/home/tasks`, headers: auth(token),
          });
          expect(response.statusCode).toBe(200);
          return response.json<{ records: { kind: string; total: number }[] }>().records
            .filter(task => task.kind === 'ledger');
        };
        const pendingLedger = [{ kind: 'ledger', groupCode: null, subType: null, total: 1 }];
        const proposal = {
          recordId: record.id, updatedAt: (await current()).updated_at.toISOString(), reason: '测试-误填',
          proposed: { recordDate: '2026-03-01', content: { ...content, actualPaidAmount: '600' } },
        };
        expect((await post(tokens.inspector, 'payment-changes', proposal)).statusCode).toBe(403);
        const change = await post(tokens.prof, 'payment-changes', proposal);
        expect(change.statusCode).toBe(201);
        expect((await post(tokens.prof, 'payment-changes', proposal)).statusCode).toBe(409);
        expect(await ledgerTasks(tokens.chief)).toEqual(pendingLedger);
        expect(await ledgerTasks(tokens.prof)).toEqual([]);
        expect((await current()).content['actualPaidAmount']).toBe('640');
        const decision = { id: change.json().id, approve: true, note: '测试-复核' };
        const path = 'payment-changes/decision';
        expect((await post(tokens.prof, path, decision)).statusCode).toBe(403);
        expect((await post(tokens.chief, path, decision)).json().generated).toBe(1);
        expect((await post(tokens.chief, path, decision)).statusCode).toBe(409);
        expect((await current()).content['actualPaidAmount']).toBe('600');
        expect(await ledgerTasks(tokens.chief)).toEqual([]);
        const cancel = await post(tokens.prof, 'payment-changes', {
          ...proposal, updatedAt: (await current()).updated_at.toISOString(), proposed: null,
        });
        expect(cancel.statusCode).toBe(201);
        const ledgerIds = async () => {
          const response = await handle.app.inject({
            method: 'GET', url: `/projects/${pid}/ledgers/progress_payment/records`, headers: auth(tokens.chief),
          });
          expect(response.statusCode).toBe(200);
          return response.json<{ items: { id: string }[] }>().items.map(item => item.id);
        };
        expect(await ledgerTasks(tokens.chief)).toEqual(pendingLedger);
        expect((await current()).status).toBe('approved');
        expect(await ledgerIds()).toEqual([record.id]);
        expect((await post(tokens.chief, path, { ...decision, id: cancel.json().id })).json().generated).toBe(1);
        expect((await current()).status).toBe('voided');
        expect(await ledgerIds()).toEqual([]);
        expect(await ledgerTasks(tokens.chief)).toEqual([]);
        const versions = await db.query<{ historical: boolean }>(
          `SELECT starts_with(file_name,'【历史失效】') AS historical FROM document_files
            WHERE tenant_id=$1 AND project_id=$2 AND starts_with(generated_key,'ledger/progress_payment/')
            ORDER BY created_at`, [fixture.tenantA.tenantId, pid]);
        expect(versions.rows.map(row => row.historical)).toEqual([true, false]);
      });
    });

    it('验收记录更正和作废同时更新不合格项，不删除已生成的事件', async () => {
      await withRecordsApp(database, 'ledger_reminder_change', async ({ fixture, handle, tokens, db }) => {
        const pid = fixture.tenantA.projectAId;
        const content = {
          workName: '测试-报验', part: '测试-部位', applicantUnit: '测试-申请单位', acceptors: '测试-验收员',
          acceptedAt: '2026-03-01T10:00', result: 'pass', reminderTime: '2026-03-02T10:00',
          rectificationRequirement: '测试-原要求',
        };
        const record = await createViaApi(handle, tokens.prof, pid, {
          groupCode: 'acceptance', subType: 'inspection_lot', content,
          recordDate: '2026-03-01', action: 'submit',
        });
        const post = (token: string, path: string, payload: Record<string, unknown>) => handle.app.inject({
          method: 'POST', url: `/projects/${pid}/${path}`, headers: auth(token), payload,
        });
        expect((await post(tokens.chief, 'approvals/approve', {
          targetType: 'daily_record', ids: [record.id], expectedStatus: 'submitted',
        })).statusCode).toBe(200);
        const acceptance = () => handle.app.inject({
          method: 'GET', url: recordsPath(pid) + '/overview?view=acceptance&from=2026-03-01&to=2026-03-01',
          headers: auth(tokens.inspector),
        });
        expect((await acceptance()).json()).toMatchObject({
          total: 1, items: [{ id: record.id, acceptanceResult: 'pass', coverId: null }],
        });
        const event = async () => (await db.query<{ id: string; content: string; ledger_void: boolean }>(
          'SELECT id, content, ledger_void FROM project_events WHERE project_id=$1 AND source_record_id=$2',
          [pid, record.id],
        )).rows[0]!;
        const original = await event();
        expect(original.content).toBe('测试-原要求');
        for (const voiding of [false, true]) {
          const input = {
            recordId: record.id, updatedAt: (await readRecordRow(db, pid, record.id)).updated_at.toISOString(),
            reason: '测试-复核', proposed: voiding ? null : {
              recordDate: '2026-03-01', content: { ...content, rectificationRequirement: '测试-新要求' },
            },
          };
          expect((await post(tokens.inspector, 'payment-changes', input)).statusCode).toBe(403);
          const change = await post(tokens.prof, 'payment-changes', input);
          expect(change.statusCode).toBe(201);
          const body = { id: change.json().id, approve: true, note: '测试-同意' };
          expect((await post(tokens.prof, 'payment-changes/decision', body)).statusCode).toBe(403);
          expect((await event()).ledger_void).toBe(false);
          const result = await post(tokens.chief, 'payment-changes/decision', body);
          expect(result.statusCode).toBe(200);
          expect(result.json().generated).toBe(2);
          expect(await event()).toEqual({ id: original.id, content: '测试-新要求', ledger_void: voiding });
          expect((await acceptance()).json().total).toBe(voiding ? 0 : 1);
        }
      });
    });

    it('验收2：监理员可新建施工进展与质量巡视；暂存为 draft、保存为 submitted 并写提交时间', async () => {
      await withRecordsApp(database, 'create', async (ctx) => {
        const progress = await createViaApi(ctx.handle, ctx.tokens.inspector, ctx.fixture.tenantA.projectAId, {
          groupCode: 'construction',
          subType: 'progress',
          recordDate: '2026-03-01',
          content: {
            ...PROGRESS_CONTENT,
            constructionPart: `  ${PROGRESS_CONTENT.constructionPart}  `,
          },
          action: 'draft',
        });
        expect(progress.status).toBe('draft');
        expect(progress.groupCode).toBe('construction');
        expect(progress.subType).toBe('progress');
        expect(progress.recordDate).toBe('2026-03-01');
        expect(progress.submittedAt).toBeNull();
        expect(progress.createdByUserId).toBe(ctx.fixture.users.inspectorStaff.id);
        expect(progress.createdByName).toBe('测试-普通监理员（演示）');
        expect(progress.createdByMe).toBe(true);
        expect(progress.content.constructionPart).toBe(PROGRESS_CONTENT.constructionPart);
        expect(progress.content.labor).toEqual(PROGRESS_CONTENT.labor);
        expect([...progress.summary].length).toBeLessThanOrEqual(120);

        const progressRow = await readRecordRow(ctx.db, ctx.fixture.tenantA.projectAId, progress.id);
        expect(progressRow.status).toBe('draft');
        expect(progressRow.content).toEqual(progress.content);
        expect(progressRow.submitted_at).toBeNull();

        const inspection = await createViaApi(ctx.handle, ctx.tokens.inspector, ctx.fixture.tenantA.projectAId, {
          groupCode: 'inspection',
          subType: 'quality',
          recordDate: '2026-03-02',
          content: INSPECTION_CONTENT,
          action: 'submit',
        });
        expect(inspection.status).toBe('submitted');
        expect(inspection.submittedAt).not.toBeNull();
        expect(inspection.summary).toContain(INSPECTION_CONTENT.inspectionPart);

        const inspectionRow = await readRecordRow(
          ctx.db,
          ctx.fixture.tenantA.projectAId,
          inspection.id,
        );
        expect(inspectionRow.status).toBe('submitted');
        expect(inspectionRow.content).toEqual(INSPECTION_CONTENT);
        expect(inspectionRow.submitted_at).not.toBeNull();
      });
    });

    it('验收3：未知分组/子类型/多余字段/空必填/影响原因/数组越界/日期倒置均 400 且不落库', async () => {
      await withRecordsApp(database, 'validation', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const before = await countRecords(ctx.db, projectId);

        const invalidPayloads: Record<string, unknown>[] = [
          { groupCode: 'other', subType: 'environment', recordDate: '2026-03-01', content: { weatherOk: true }, action: 'draft' },
          { groupCode: 'construction', subType: 'quality', recordDate: '2026-03-01', content: { weatherOk: true }, action: 'draft' },
          { groupCode: 'construction', subType: 'environment', recordDate: '2026-03-01', content: { weatherOk: true, extra: '不允许' }, action: 'draft' },
          { groupCode: 'construction', subType: 'environment', recordDate: '2026-03-01', content: { weatherOk: true }, action: 'draft', extra: '不允许' },
          { groupCode: 'construction', subType: 'progress', recordDate: '2026-03-01', content: { constructionPart: '部位（测试）', progressDescription: '进度（测试）' }, action: 'draft' },
          { groupCode: 'construction', subType: 'environment', recordDate: '2026-03-01', content: { weatherOk: false }, action: 'draft' },
          {
            groupCode: 'construction',
            subType: 'progress',
            recordDate: '2026-03-01',
            content: {
              ...PROGRESS_CONTENT,
              labor: Array.from({ length: 21 }, (_, index) => ({ type: `工种-${index}（测试）`, count: 1 })),
            },
            action: 'draft',
          },
          {
            groupCode: 'construction',
            subType: 'progress',
            recordDate: '2026-03-01',
            content: { ...PROGRESS_CONTENT, labor: [{ type: '木工（测试）', count: 10_000 }] },
            action: 'draft',
          },
          {
            groupCode: 'construction',
            subType: 'progress',
            recordDate: '2026-03-01',
            content: { ...PROGRESS_CONTENT, labor: [{ type: '木工（测试）', count: 1.5 }] },
            action: 'draft',
          },
          {
            groupCode: 'construction',
            subType: 'progress',
            recordDate: '2026-03-01',
            content: { ...PROGRESS_CONTENT, constructionPart: '长'.repeat(501) },
            action: 'draft',
          },
          {
            groupCode: 'inspection',
            subType: 'quality',
            recordDate: '2026-03-01',
            content: { ...INSPECTION_CONTENT, inspectionContent: '长'.repeat(2001) },
            action: 'draft',
          },
        ];

        for (const payload of invalidPayloads) {
          const response = await ctx.handle.app.inject({
            method: 'POST',
            url: recordsPath(projectId),
            headers: auth(ctx.tokens.prof),
            payload,
          });
          expect(response.statusCode).toBe(400);
          expect(response.json()).toMatchObject({ code: 'INVALID_REQUEST' });
        }

        const badRange = await ctx.handle.app.inject({
          method: 'GET',
          url: `${recordsPath(projectId)}?groupCode=construction&from=2026-03-03&to=2026-03-02`,
          headers: auth(ctx.tokens.prof),
        });
        expect(badRange.statusCode).toBe(400);
        expect(badRange.json()).toMatchObject({ code: 'INVALID_REQUEST' });

        expect(await countRecords(ctx.db, projectId)).toBe(before);
      });
    });

    it('验收4：本人 draft/returned 可改；本人 submitted 与本人以外的记录需 update_any；approved 一律 409', async () => {
      await withRecordsApp(database, 'update', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;

        const draft = await createViaApi(ctx.handle, ctx.tokens.inspector, projectId, {
          groupCode: 'inspection',
          subType: 'quality',
          recordDate: '2026-03-01',
          content: INSPECTION_CONTENT,
          action: 'draft',
        });
        const ownDraft = await ctx.handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, draft.id),
          headers: auth(ctx.tokens.inspector),
          payload: {
            recordDate: '2026-03-02',
            content: { ...INSPECTION_CONTENT, rectification: '整改要求：复查并留照片（测试）' },
            action: 'draft',
          },
        });
        expect(ownDraft.statusCode).toBe(200);
        expect(ownDraft.json<RecordBody>().recordDate).toBe('2026-03-02');
        expect(ownDraft.json<RecordBody>().content.rectification).toBe('整改要求：复查并留照片（测试）');

        const submitted = await createViaApi(ctx.handle, ctx.tokens.inspector, projectId, {
          groupCode: 'inspection',
          subType: 'quality',
          recordDate: '2026-03-03',
          content: INSPECTION_CONTENT,
          action: 'submit',
        });
        const ownSubmitted = await ctx.handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, submitted.id),
          headers: auth(ctx.tokens.inspector),
          payload: {
            recordDate: '2026-03-04',
            content: INSPECTION_CONTENT,
            action: 'submit',
          },
        });
        expect(ownSubmitted.statusCode).toBe(403);
        expect(ownSubmitted.json()).toMatchObject({ code: 'FORBIDDEN' });

        const otherDraft = await createViaApi(ctx.handle, ctx.tokens.safety, projectId, {
          groupCode: 'construction',
          subType: 'safety',
          recordDate: '2026-03-05',
          content: SAFETY_CONTENT,
          action: 'draft',
        });
        const otherByProf = await ctx.handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, otherDraft.id),
          headers: auth(ctx.tokens.prof),
          payload: { recordDate: '2026-03-05', content: SAFETY_CONTENT, action: 'draft' },
        });
        expect(otherByProf.statusCode).toBe(404);

        const otherSubmittedByChief = await createViaApi(ctx.handle, ctx.tokens.prof, projectId, {
          groupCode: 'construction',
          subType: 'safety',
          recordDate: '2026-03-06',
          content: SAFETY_CONTENT,
          action: 'submit',
        });
        const chiefPatch = await ctx.handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, otherSubmittedByChief.id),
          headers: auth(ctx.tokens.chief),
          payload: {
            recordDate: '2026-03-07',
            content: { ...SAFETY_CONTENT, otherEvaluation: '其他评价：总监复核（测试）' },
            action: 'submit',
          },
        });
        expect(chiefPatch.statusCode).toBe(200);
        expect(chiefPatch.json<RecordBody>().status).toBe('submitted');
        expect(chiefPatch.json<RecordBody>().content.otherEvaluation).toBe('其他评价：总监复核（测试）');

        const returned = await createViaApi(ctx.handle, ctx.tokens.inspector, projectId, {
          groupCode: 'inspection',
          subType: 'safety',
          recordDate: '2026-03-08',
          content: INSPECTION_CONTENT,
          action: 'submit',
        });
        await markRecordStatus(
          ctx.db,
          projectId,
          returned.id,
          'returned',
          '测试退回原因：请补充整改要求',
          ctx.fixture.users.chief.id,
        );
        const resubmitted = await ctx.handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, returned.id),
          headers: auth(ctx.tokens.inspector),
          payload: { recordDate: '2026-03-08', content: INSPECTION_CONTENT, action: 'submit' },
        });
        expect(resubmitted.statusCode).toBe(200);
        expect(resubmitted.json<RecordBody>().status).toBe('submitted');
        expect(resubmitted.json<RecordBody>().returnReason).toBeNull();
        expect(resubmitted.json<RecordBody>().submittedAt).not.toBeNull();
        const resubmittedRow = await readRecordRow(ctx.db, projectId, returned.id);
        expect(resubmittedRow.return_reason).toBeNull();

        const approved = await createViaApi(ctx.handle, ctx.tokens.inspector, projectId, {
          groupCode: 'construction',
          subType: 'environment',
          recordDate: '2026-03-09',
          content: ENVIRONMENT_CONTENT,
          action: 'submit',
        });
        await markRecordStatus(
          ctx.db,
          projectId,
          approved.id,
          'approved',
          null,
          ctx.fixture.users.chief.id,
        );
        for (const token of [ctx.tokens.inspector, ctx.tokens.chief]) {
          const locked = await ctx.handle.app.inject({
            method: 'PATCH',
            url: recordPath(projectId, approved.id),
            headers: auth(token),
            payload: { recordDate: '2026-03-09', content: ENVIRONMENT_CONTENT, action: 'submit' },
          });
          expect(locked.statusCode).toBe(409);
          expect(locked.json()).toMatchObject({ code: 'RECORD_LOCKED' });
        }
      });
    });

    it('验收4b：已提交/已退回记录暂存一律 409 且不改，submitted 再保存保留原值、returned 重提刷新', async () => {
      await withRecordsApp(database, 'status_conflict', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;

        const ownSubmitted = await createViaApi(ctx.handle, ctx.tokens.inspector, projectId, {
          groupCode: 'construction',
          subType: 'environment',
          recordDate: '2026-06-01',
          content: ENVIRONMENT_CONTENT,
          action: 'submit',
        });
        expect(ownSubmitted.submittedAt).not.toBeNull();
        const ownSubmittedAt = ownSubmitted.submittedAt as string;
        const ownUpdatedAt = ownSubmitted.updatedAt;
        const ownDraftAttempt = await ctx.handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, ownSubmitted.id),
          headers: auth(ctx.tokens.inspector),
          payload: {
            recordDate: '2026-06-02',
            content: { ...ENVIRONMENT_CONTENT, weatherOk: false, impactReason: '降雨停工（测试）' },
            action: 'draft',
          },
        });
        expect(ownDraftAttempt.statusCode).toBe(409);
        expect(ownDraftAttempt.json()).toMatchObject({ code: 'RECORD_STATUS_CONFLICT' });
        const ownRow = await readRecordRow(ctx.db, projectId, ownSubmitted.id);
        expect(ownRow.status).toBe('submitted');
        expect(ownRow.content).toEqual(ENVIRONMENT_CONTENT);
        expect(ownRow.return_reason).toBeNull();
        expect(ownRow.submitted_at?.toISOString()).toBe(new Date(ownSubmittedAt).toISOString());
        expect(ownRow.updated_at.toISOString()).toBe(new Date(ownUpdatedAt).toISOString());

        const otherSubmitted = await createViaApi(ctx.handle, ctx.tokens.prof, projectId, {
          groupCode: 'construction',
          subType: 'environment',
          recordDate: '2026-06-03',
          content: ENVIRONMENT_CONTENT,
          action: 'submit',
        });
        expect(otherSubmitted.submittedAt).not.toBeNull();
        const otherSubmittedAt = otherSubmitted.submittedAt as string;
        const otherUpdatedAt = otherSubmitted.updatedAt;
        const otherDraftAttempt = await ctx.handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, otherSubmitted.id),
          headers: auth(ctx.tokens.chief),
          payload: {
            recordDate: '2026-06-04',
            content: ENVIRONMENT_CONTENT,
            action: 'draft',
          },
        });
        expect(otherDraftAttempt.statusCode).toBe(409);
        expect(otherDraftAttempt.json()).toMatchObject({ code: 'RECORD_STATUS_CONFLICT' });
        const otherRow = await readRecordRow(ctx.db, projectId, otherSubmitted.id);
        expect(otherRow.status).toBe('submitted');
        expect(otherRow.content).toEqual(ENVIRONMENT_CONTENT);
        expect(otherRow.submitted_at?.toISOString()).toBe(new Date(otherSubmittedAt).toISOString());
        expect(otherRow.updated_at.toISOString()).toBe(new Date(otherUpdatedAt).toISOString());

        // 确认删除前另一端已审批，整批记录应保留。
        await markRecordStatus(ctx.db, projectId, ownSubmitted.id, 'approved', null, ctx.fixture.users.chief.id);
        const deleteAttempt = await ctx.handle.app.inject({
          method: 'POST',
          url: `${recordsPath(projectId)}/batch-delete`,
          headers: auth(ctx.tokens.chief),
          payload: { ids: [ownSubmitted.id, otherSubmitted.id] },
        });
        expect(deleteAttempt.statusCode).toBe(409);
        expect(deleteAttempt.json()).toMatchObject({ code: 'RECORD_LOCKED' });
        const stillThere = await ctx.db.query<{ id: string }>(
          `SELECT id FROM daily_records WHERE project_id = $1 AND id = ANY($2::uuid[])`,
          [projectId, [ownSubmitted.id, otherSubmitted.id]],
        );
        expect(stillThere.rows.map((row) => row.id).sort())
          .toEqual([ownSubmitted.id, otherSubmitted.id].sort());

        const returned = await createViaApi(ctx.handle, ctx.tokens.inspector, projectId, {
          groupCode: 'inspection',
          subType: 'quality',
          recordDate: '2026-06-05',
          content: INSPECTION_CONTENT,
          action: 'submit',
        });
        expect(returned.submittedAt).not.toBeNull();
        const returnedSubmittedAt = returned.submittedAt as string;
        await markRecordStatus(
          ctx.db,
          projectId,
          returned.id,
          'returned',
          '测试退回原因：请补充整改要求',
          ctx.fixture.users.chief.id,
        );
        const returnedDraftAttempt = await ctx.handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, returned.id),
          headers: auth(ctx.tokens.inspector),
          payload: {
            recordDate: '2026-06-05',
            content: INSPECTION_CONTENT,
            action: 'draft',
          },
        });
        expect(returnedDraftAttempt.statusCode).toBe(409);
        expect(returnedDraftAttempt.json()).toMatchObject({ code: 'RECORD_STATUS_CONFLICT' });
        const returnedRow = await readRecordRow(ctx.db, projectId, returned.id);
        expect(returnedRow.status).toBe('returned');
        expect(returnedRow.return_reason).toBe('测试退回原因：请补充整改要求');
        expect(returnedRow.submitted_at?.toISOString()).toBe(new Date(returnedSubmittedAt).toISOString());

        const pastSubmittedAt = '2026-01-01T00:00:00.000Z';
        await ctx.db.query(
          `UPDATE daily_records SET submitted_at = $3 WHERE project_id = $1 AND id = $2`,
          [projectId, returned.id, pastSubmittedAt],
        );

        const chiefResave = await ctx.handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, otherSubmitted.id),
          headers: auth(ctx.tokens.chief),
          payload: {
            recordDate: '2026-06-06',
            content: { ...ENVIRONMENT_CONTENT, weatherOk: false, impactReason: '高温停工（测试）' },
            action: 'submit',
          },
        });
        expect(chiefResave.statusCode).toBe(200);
        expect(chiefResave.json<RecordBody>().status).toBe('submitted');
        expect(chiefResave.json<RecordBody>().submittedAt).toBe(otherSubmittedAt);

        const resubmitted = await ctx.handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, returned.id),
          headers: auth(ctx.tokens.inspector),
          payload: {
            recordDate: '2026-06-07',
            content: { ...INSPECTION_CONTENT, rectification: '整改要求：复查并留存照片（测试）' },
            action: 'submit',
          },
        });
        expect(resubmitted.statusCode).toBe(200);
        expect(resubmitted.json<RecordBody>().status).toBe('submitted');
        expect(resubmitted.json<RecordBody>().returnReason).toBeNull();
        const resubmittedAt = resubmitted.json<RecordBody>().submittedAt as string;
        expect(resubmittedAt).not.toBeNull();
        const resubmittedMillis = new Date(resubmittedAt).getTime();
        expect(resubmittedMillis).toBeGreaterThan(new Date(pastSubmittedAt).getTime());
        expect(Math.abs(Date.now() - resubmittedMillis)).toBeLessThan(120_000);
        const resubmittedRow = await readRecordRow(ctx.db, projectId, returned.id);
        expect(resubmittedRow.status).toBe('submitted');
        expect(resubmittedRow.return_reason).toBeNull();
        expect(resubmittedRow.submitted_at?.toISOString()).toBe(resubmittedAt);
      });
    });

    it('验收5：暂存可删，审批通过后单条及混合批量删除均拒绝', async () => {
      await withRecordsApp(database, 'delete', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;

        const deletable = await createViaApi(ctx.handle, ctx.tokens.inspector, projectId, {
          groupCode: 'construction',
          subType: 'environment',
          recordDate: '2026-04-01',
          content: ENVIRONMENT_CONTENT,
          action: 'draft',
        });
        const deleted = await ctx.handle.app.inject({
          method: 'POST',
          url: `${recordsPath(projectId)}/batch-delete`,
          headers: auth(ctx.tokens.inspector),
          payload: { ids: [deletable.id] },
        });
        expect(deleted.statusCode).toBe(204);
        expect(await countRecords(ctx.db, projectId)).toBe(0);

        const submitted = await createViaApi(ctx.handle, ctx.tokens.inspector, projectId, {
          groupCode: 'construction',
          subType: 'environment',
          recordDate: '2026-04-02',
          content: ENVIRONMENT_CONTENT,
          action: 'submit',
        });
        await markRecordStatus(ctx.db, projectId, submitted.id, 'approved', null, ctx.fixture.users.chief.id);
        const locked = await ctx.handle.app.inject({
          method: 'POST',
          url: `${recordsPath(projectId)}/batch-delete`,
          headers: auth(ctx.tokens.inspector),
          payload: { ids: [submitted.id] },
        });
        expect(locked.statusCode).toBe(409);
        expect(locked.json()).toMatchObject({ code: 'RECORD_LOCKED' });
        expect(await countRecords(ctx.db, projectId)).toBe(1);

        const draftAgain = await createViaApi(ctx.handle, ctx.tokens.inspector, projectId, {
          groupCode: 'construction',
          subType: 'environment',
          recordDate: '2026-04-03',
          content: ENVIRONMENT_CONTENT,
          action: 'draft',
        });
        const mixed = await ctx.handle.app.inject({
          method: 'POST',
          url: `${recordsPath(projectId)}/batch-delete`,
          headers: auth(ctx.tokens.inspector),
          payload: { ids: [draftAgain.id, submitted.id] },
        });
        expect(mixed.statusCode).toBe(409);
        expect(await countRecords(ctx.db, projectId)).toBe(2);

        const otherDraft = await createViaApi(ctx.handle, ctx.tokens.safety, projectId, {
          groupCode: 'construction',
          subType: 'environment',
          recordDate: '2026-04-04',
          content: ENVIRONMENT_CONTENT,
          action: 'draft',
        });
        const noAny = await ctx.handle.app.inject({
          method: 'POST',
          url: `${recordsPath(projectId)}/batch-delete`,
          headers: auth(ctx.tokens.prof),
          payload: { ids: [draftAgain.id, otherDraft.id] },
        });
        expect(noAny.statusCode).toBe(403);
        expect(noAny.json()).toMatchObject({ code: 'FORBIDDEN' });
        expect(await countRecords(ctx.db, projectId)).toBe(3);

        const fromOtherProject = await createViaApi(ctx.handle, ctx.tokens.special, ctx.fixture.tenantA.projectBId, {
          groupCode: 'construction',
          subType: 'environment',
          recordDate: '2026-04-05',
          content: ENVIRONMENT_CONTENT,
          action: 'draft',
        });
        const crossProject = await ctx.handle.app.inject({
          method: 'POST',
          url: `${recordsPath(projectId)}/batch-delete`,
          headers: auth(ctx.tokens.inspector),
          payload: { ids: [draftAgain.id, fromOtherProject.id] },
        });
        expect(crossProject.statusCode).toBe(404);
        expect(crossProject.json()).toMatchObject({ code: 'RECORD_NOT_FOUND' });
        expect(await countRecords(ctx.db, projectId)).toBe(3);

        const tooMany = await ctx.handle.app.inject({
          method: 'POST',
          url: `${recordsPath(projectId)}/batch-delete`,
          headers: auth(ctx.tokens.inspector),
          payload: { ids: Array.from({ length: 51 }, () => '00000000-0000-4000-8000-000000000000') },
        });
        expect(tooMany.statusCode).toBe(400);
        expect(tooMany.json()).toMatchObject({ code: 'INVALID_REQUEST' });
      });
    });

    it('本人可删待审批和退回记录，其他填报人无权删除，总监也不能级联删除已通过单据', async () => {
      await withRecordsApp(database, 'delete_unapproved', async ({ fixture, handle, tokens, db }) => {
        const pid = fixture.tenantA.projectAId;
        const input = {
          groupCode: 'inspection', subType: 'quality', recordDate: '2026-04-01',
          content: INSPECTION_CONTENT, action: 'submit',
        };
        const create = () => createViaApi(handle, tokens.inspector, pid, input);
        const remove = (token: string, ...ids: string[]) => handle.app.inject({
          method: 'POST', url: `${recordsPath(pid)}/batch-delete`, headers: auth(token), payload: { ids },
        });
        const pending = await create();
        const returned = await create();
        await markRecordStatus(db, pid, returned.id, 'returned', '测试-需补充', fixture.users.chief.id);
        expect((await remove(tokens.prof, pending.id, returned.id)).statusCode).toBe(403);
        expect(await countRecords(db, pid)).toBe(2);
        expect((await remove(tokens.inspector, pending.id, returned.id)).statusCode).toBe(204);
        expect(await countRecords(db, pid)).toBe(0);

        const protectedRow = await createViaApi(handle, tokens.inspector, pid, {
          ...input, notice: {
            processingTime: input.recordDate, reason: '测试-通知单', archive: false, isQuality: true, isSafety: false,
          },
        });
        const detail = () => handle.app.inject({
          method: 'GET', url: recordPath(pid, protectedRow.id), headers: auth(tokens.chief),
        });
        const noticeId = (await detail()).json().notice.id;
        const decision = await handle.app.inject({
          method: 'POST', url: `/projects/${pid}/approvals/instant/${noticeId}/decision`,
          headers: auth(tokens.chief), payload: { decision: 'approved' },
        });
        expect(decision.statusCode).toBe(200);
        const other = await create();
        expect((await remove(tokens.chief, other.id, protectedRow.id)).statusCode).toBe(409);
        expect((await detail()).json()).toMatchObject({
          hasApprovedForm: true, status: 'submitted', notice: { id: noticeId, approvalStatus: 'approved' },
        });
        expect(await countRecords(db, pid)).toBe(2);
        expect((await remove(tokens.chief, other.id)).statusCode).toBe(204);
      });
    });

    it('无台账的已通过记录也能申请作废，待审批不失效，作废后不可删除且可查历史', async () => {
      await withRecordsApp(database, 'void_daily', async ({ fixture, handle, tokens, db }) => {
        const pid = fixture.tenantA.projectAId;
        const row = await createViaApi(handle, tokens.inspector, pid, {
          groupCode: 'construction', subType: 'environment', recordDate: '2026-04-02',
          content: ENVIRONMENT_CONTENT, action: 'submit',
        });
        const post = (token: string, path: string, payload: Record<string, unknown>) => handle.app.inject({
          method: 'POST', url: `/projects/${pid}/${path}`, headers: auth(token), payload,
        });
        const get = (token: string, path: string) => handle.app.inject({
          method: 'GET', url: `/projects/${pid}/${path}`, headers: auth(token),
        });
        const approved = await post(tokens.chief, 'approvals/approve', {
          targetType: 'daily_record', ids: [row.id], expectedStatus: 'submitted',
        });
        expect(approved.statusCode).toBe(200);
        const version = (await readRecordRow(db, pid, row.id)).updated_at.toISOString();
        const request = { recordId: row.id, updatedAt: version, reason: '测试-重复填报', proposed: null };
        expect((await post(tokens.prof, 'payment-changes', request)).statusCode).toBe(403);
        const application = await post(tokens.inspector, 'payment-changes', request);
        expect(application.statusCode).toBe(201);
        expect((await post(tokens.inspector, 'payment-changes', request)).statusCode).toBe(409);
        const id = application.json().id;
        const queue = 'approvals/instant?includeVoids=1';
        expect((await get(tokens.chief, queue)).json().voids).toMatchObject([{ id, recordId: row.id }]);
        const detail = 'records/' + row.id;
        expect((await get(tokens.chief, detail)).json()).toMatchObject({
          status: 'approved', pendingChange: 'void', voidApplication: { id, reason: request.reason },
        });
        expect((await get(tokens.prof, detail)).json().voidApplication).toBeUndefined();
        const decision = { id, approve: true, note: '' };
        expect((await post(tokens.inspector, 'payment-changes/decision', decision)).statusCode).toBe(403);
        expect((await post(tokens.chief, 'payment-changes/decision', decision)).json().generated).toBe(0);
        expect((await get(tokens.chief, queue)).json().voids).toEqual([]);
        expect((await post(tokens.chief, 'records/batch-delete', { ids: [row.id] })).statusCode).toBe(409);
        expect((await get(tokens.inspector, detail)).json()).toMatchObject({ status: 'voided', pendingChange: null });
        const overview = 'records/overview?groupCode=construction';
        expect((await get(tokens.inspector, overview)).json()).toMatchObject({ total: 0, byStatus: { voided: 1 } });
        expect((await get(tokens.inspector, overview + '&status=voided')).json().items).toMatchObject([{ id: row.id }]);
      });
    });

    it('验收5b：批量删除第二条失败时事务回滚，一条都不少', async () => {
      await withRecordsApp(
        database,
        'delete_fail',
        async (ctx) => {
          const projectId = ctx.fixture.tenantA.projectAId;
          const first = await createViaApi(ctx.handle, ctx.tokens.inspector, projectId, {
            groupCode: 'construction',
            subType: 'environment',
            recordDate: '2026-05-01',
            content: ENVIRONMENT_CONTENT,
            action: 'draft',
          });
          const second = await createViaApi(ctx.handle, ctx.tokens.inspector, projectId, {
            groupCode: 'construction',
            subType: 'environment',
            recordDate: '2026-05-02',
            content: ENVIRONMENT_CONTENT,
            action: 'draft',
          });

          const failed = await ctx.handle.app.inject({
            method: 'POST',
            url: `${recordsPath(projectId)}/batch-delete`,
            headers: auth(ctx.tokens.inspector),
            payload: { ids: [first.id, second.id] },
          });
          expect(failed.statusCode).toBe(500);
          expect(failed.json()).toMatchObject({ code: 'INTERNAL_ERROR' });
          expect(await countRecords(ctx.db, projectId)).toBe(2);
          const remaining = await ctx.db.query<{ id: string }>(
            `SELECT id FROM daily_records WHERE project_id = $1 ORDER BY id`,
            [projectId],
          );
          expect(remaining.rows.map((row) => row.id).sort()).toEqual([first.id, second.id].sort());
        },
        { wrapAppDb: deleteFailsOnSecondAttempt },
      );
    });

    it('验收6：已结束项目新建、修改、删除均 409，查看 200', async () => {
      await withRecordsApp(database, 'project_status', async (ctx) => {
        const createPayload = {
          groupCode: 'construction',
          subType: 'environment',
          recordDate: '2026-06-01',
          content: ENVIRONMENT_CONTENT,
          action: 'draft',
        };
        const projectId = ctx.fixture.projectClosedId;
        const recordId = ctx.fixture.closedRecordId;
        const create = await ctx.handle.app.inject({
          method: 'POST',
          url: recordsPath(projectId),
          headers: auth(ctx.tokens.chief),
          payload: createPayload,
        });
        expect(create.statusCode).toBe(409);
        expect(create.json()).toMatchObject({ code: 'PROJECT_NOT_WRITABLE' });

        const list = await ctx.handle.app.inject({
          method: 'GET',
          url: `${recordsPath(projectId)}?groupCode=construction`,
          headers: auth(ctx.tokens.chief),
        });
        expect(list.statusCode).toBe(200);
        const listBody = list.json<RecordListBody>();
        expect(listBody.total).toBe(1);
        expect(listBody.items[0]?.id).toBe(recordId);

        const detail = await ctx.handle.app.inject({
          method: 'GET',
          url: recordPath(projectId, recordId),
          headers: auth(ctx.tokens.chief),
        });
        expect(detail.statusCode).toBe(200);

        const patch = await ctx.handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectId, recordId),
          headers: auth(ctx.tokens.chief),
          payload: { recordDate: '2026-06-02', content: ENVIRONMENT_CONTENT, action: 'draft' },
        });
        expect(patch.statusCode).toBe(409);
        expect(patch.json()).toMatchObject({ code: 'PROJECT_NOT_WRITABLE' });

        const remove = await ctx.handle.app.inject({
          method: 'POST',
          url: `${recordsPath(projectId)}/batch-delete`,
          headers: auth(ctx.tokens.chief),
          payload: { ids: [recordId] },
        });
        expect(remove.statusCode).toBe(409);
        expect(remove.json()).toMatchObject({ code: 'PROJECT_NOT_WRITABLE' });
      });
    });

    it('验收7：有 view 的成员能看能建；外部三类、非项目成员、公司管理员写、未登录均被拒', async () => {
      await withRecordsApp(database, 'permissions', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        for (const token of [ctx.tokens.chief, ctx.tokens.prof, ctx.tokens.safety, ctx.tokens.inspector]) {
          const list = await ctx.handle.app.inject({
            method: 'GET',
            url: `${recordsPath(projectId)}?groupCode=construction`,
            headers: auth(token),
          });
          expect(list.statusCode).toBe(200);
        }

        for (const token of [ctx.tokens.extOwner, ctx.tokens.extAuthority, ctx.tokens.extContractor]) {
          const list = await ctx.handle.app.inject({
            method: 'GET',
            url: `${recordsPath(projectId)}?groupCode=construction`,
            headers: auth(token),
          });
          expect(list.statusCode).toBe(403);
          expect(list.json()).toMatchObject({ code: 'FORBIDDEN' });
          const create = await ctx.handle.app.inject({
            method: 'POST',
            url: recordsPath(projectId),
            headers: auth(token),
            payload: { groupCode: 'inspection', subType: 'quality', recordDate: '2026-07-01', content: INSPECTION_CONTENT, action: 'draft' },
          });
          expect(create.statusCode).toBe(403);
        }

        const notMember = await ctx.handle.app.inject({
          method: 'GET',
          url: `${recordsPath(projectId)}?groupCode=construction`,
          headers: auth(ctx.tokens.multi),
        });
        expect(notMember.statusCode).toBe(403);

        const adminView = await ctx.handle.app.inject({
          method: 'GET',
          url: `${recordsPath(projectId)}?groupCode=construction`,
          headers: auth(ctx.tokens.adminA),
        });
        expect(adminView.statusCode).toBe(200);
        const adminCreate = await ctx.handle.app.inject({
          method: 'POST',
          url: recordsPath(projectId),
          headers: auth(ctx.tokens.adminA),
          payload: { groupCode: 'inspection', subType: 'quality', recordDate: '2026-07-02', content: INSPECTION_CONTENT, action: 'draft' },
        });
        expect(adminCreate.statusCode).toBe(403);

        const adminDetail = await ctx.handle.app.inject({
          method: 'GET',
          url: recordPath(projectId, ctx.fixture.tenantBRecordId),
          headers: auth(ctx.tokens.adminA),
        });
        expect(adminDetail.statusCode).toBe(404);

        const readonlyList = await ctx.handle.app.inject({
          method: 'GET',
          url: `${recordsPath(projectId)}?groupCode=construction`,
          headers: auth(ctx.tokens.readonlyInspector),
        });
        expect(readonlyList.statusCode).toBe(200);
        const readonlyCreate = await ctx.handle.app.inject({
          method: 'POST',
          url: recordsPath(projectId),
          headers: auth(ctx.tokens.readonlyInspector),
          payload: { groupCode: 'inspection', subType: 'quality', recordDate: '2026-07-03', content: INSPECTION_CONTENT, action: 'draft' },
        });
        expect(readonlyCreate.statusCode).toBe(403);

        const anonymous = await ctx.handle.app.inject({
          method: 'GET',
          url: `${recordsPath(projectId)}?groupCode=construction`,
        });
        expect(anonymous.statusCode).toBe(401);
        expect(anonymous.json()).toMatchObject({ code: 'UNAUTHENTICATED' });

        const inspectorCreate = await createViaApi(ctx.handle, ctx.tokens.inspector, projectId, {
          groupCode: 'inspection',
          subType: 'quality',
          recordDate: '2026-07-04',
          content: INSPECTION_CONTENT,
          action: 'draft',
        });
        expect(inspectorCreate.status).toBe('draft');
      });
    });

    it('验收8：同公司项目 A/B、甲公司/乙公司双向隔离；跨项目、跨公司的记录 id 一律 404', async () => {
      await withRecordsApp(database, 'isolation', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const projectB = ctx.fixture.tenantA.projectBId;
        const projectBOfTenantB = ctx.fixture.tenantB.projectId;

        const recordA = await createViaApi(ctx.handle, ctx.tokens.inspector, projectA, {
          groupCode: 'construction',
          subType: 'environment',
          recordDate: '2026-08-01',
          content: ENVIRONMENT_CONTENT,
          action: 'draft',
        });
        const recordB = await createViaApi(ctx.handle, ctx.tokens.special, projectB, {
          groupCode: 'construction',
          subType: 'environment',
          recordDate: '2026-08-02',
          content: ENVIRONMENT_CONTENT,
          action: 'draft',
        });

        const listA = await listViaApi(ctx.handle, ctx.tokens.inspector, projectA, 'groupCode=construction');
        expect(listA.items.map((row) => row.id)).toEqual([recordA.id]);
        const listB = await listViaApi(ctx.handle, ctx.tokens.special, projectB, 'groupCode=construction');
        expect(listB.items.map((row) => row.id)).toEqual([recordB.id]);

        const listTenantB = await listViaApi(
          ctx.handle,
          ctx.tokens.adminB,
          projectBOfTenantB,
          'groupCode=construction',
        );
        expect(listTenantB.items.map((row) => row.id)).toEqual([ctx.fixture.tenantBRecordId]);
        expect(listTenantB.items.some((row) => row.id === recordA.id)).toBe(false);

        const crossProject = await ctx.handle.app.inject({
          method: 'GET',
          url: recordPath(projectA, recordB.id),
          headers: auth(ctx.tokens.inspector),
        });
        expect(crossProject.statusCode).toBe(404);
        expect(crossProject.json()).toMatchObject({ code: 'RECORD_NOT_FOUND' });

        const reverseCrossProject = await ctx.handle.app.inject({
          method: 'GET',
          url: recordPath(projectB, recordA.id),
          headers: auth(ctx.tokens.special),
        });
        expect(reverseCrossProject.statusCode).toBe(404);

        const crossTenant = await ctx.handle.app.inject({
          method: 'GET',
          url: recordPath(projectA, ctx.fixture.tenantBRecordId),
          headers: auth(ctx.tokens.inspector),
        });
        expect(crossTenant.statusCode).toBe(404);

        const crossProjectPatch = await ctx.handle.app.inject({
          method: 'PATCH',
          url: recordPath(projectA, recordB.id),
          headers: auth(ctx.tokens.inspector),
          payload: { recordDate: '2026-08-03', content: ENVIRONMENT_CONTENT, action: 'draft' },
        });
        expect(crossProjectPatch.statusCode).toBe(404);

        const crossTenantDelete = await ctx.handle.app.inject({
          method: 'POST',
          url: `${recordsPath(projectA)}/batch-delete`,
          headers: auth(ctx.tokens.inspector),
          payload: { ids: [ctx.fixture.tenantBRecordId] },
        });
        expect(crossTenantDelete.statusCode).toBe(404);
      });
    });

    it('验收8b：仓储同时按 tenant_id 与 project_id 过滤，伪造跨租户范围也查不到本项目记录', async () => {
      await withRecordsApp(database, 'tenant_scope', async (ctx) => {
        const projectA = ctx.fixture.tenantA.projectAId;
        const recordA = await createViaApi(ctx.handle, ctx.tokens.inspector, projectA, {
          groupCode: 'construction',
          subType: 'environment',
          recordDate: '2026-08-10',
          content: ENVIRONMENT_CONTENT,
          action: 'draft',
        });

        const forgedScope = pScope(ctx.fixture.tenantB.tenantId, projectA);
        const listed = await listDailyRecords(
          ctx.db,
          forgedScope,
          { groupCode: 'construction', page: 1, pageSize: 10 },
          ctx.fixture.users.inspectorStaff.id,
        );
        expect(listed.total).toBe(0);
        expect(listed.items).toHaveLength(0);

        const found = await findDailyRecordById(
          ctx.db,
          forgedScope,
          recordA.id,
          ctx.fixture.users.inspectorStaff.id,
        );
        expect(found).toBeNull();
      });
    });

    it('跨组汇总按项目隔离，统计覆盖全部页，微信更新沿用原单权限', async () => {
      await withRecordsApp(database, 'overview', async ({ handle, tokens, fixture }) => {
        const project = fixture.tenantA.projectAId;
        const base = recordsPath(project);
        const day = '2026-05-03';
        const draft = await createViaApi(handle, tokens.inspector, project, {
          groupCode: 'construction', subType: 'environment', recordDate: day,
          content: ENVIRONMENT_CONTENT, action: 'draft',
        });
        const submitted = await createViaApi(handle, tokens.prof, project, {
          groupCode: 'inspection', subType: 'quality', recordDate: day,
          content: INSPECTION_CONTENT, action: 'submit',
        });
        const overview = (token: string, extra = '') => handle.app.inject({
          method: 'GET', url: `${base}/overview?from=${day}&to=${day}&pageSize=1${extra}`, headers: auth(token),
        });
        const first = await overview(tokens.inspector);
        expect(first.statusCode).toBe(200);
        expect(first.json()).toMatchObject({
          total: 1, groupCount: 1, typeCount: 1, byDate: { [day]: 1 },
          byStatus: { draft: 1 }, items: [{ id: draft.id, createdByMe: true }],
        });
        expect((await overview(tokens.inspector, '&page=2')).json()).toMatchObject({ total: 1, items: [] });
        const filtered = await overview(tokens.inspector, '&status=submitted');
        expect(filtered.json()).toMatchObject({ total: 0, byDate: {}, items: [] });
        expect(filtered.json().byStatus).toEqual({ draft: 1 });
        const keyword = `&q=${encodeURIComponent('巡查部位')}`;
        expect((await overview(tokens.inspector, keyword)).json()).toMatchObject({ total: 0, items: [] });
        expect((await overview(tokens.chief, keyword)).json()).toMatchObject({ total: 1, items: [{ id: submitted.id }] });
        const read = (token: string, id: string) => handle.app.inject({
          method: 'GET', url: `${base}/${id}`, headers: auth(token),
        });
        expect((await read(tokens.chief, draft.id)).statusCode).toBe(404);
        expect((await read(tokens.inspector, submitted.id)).statusCode).toBe(404);
        expect((await read(tokens.chief, submitted.id)).statusCode).toBe(200);
        const pcList = (token: string) => handle.app.inject({
          method: 'GET', url: `${base}?groupCode=inspection&status=submitted`, headers: auth(token),
        });
        expect((await pcList(tokens.inspector)).json()).toMatchObject({ total: 0, items: [] });
        expect((await pcList(tokens.chief)).json()).toMatchObject({ total: 1, items: [{ id: submitted.id }] });
        const mine = await overview(tokens.prof, '&view=mine&status=submitted');
        expect(mine.json()).toMatchObject({
          total: 1, byStatus: { submitted: 1 },
          items: [{ id: submitted.id, createdByMe: true, createdByName: expect.any(String), createdAt: expect.any(String) }],
        });
        expect((await overview(tokens.chief, '&view=mine')).json().byStatus).toEqual({});
        expect((await overview(tokens.inspector, '&view=mine')).json().byStatus).toEqual({ draft: 1 });
        expect((await overview(tokens.extContractor, '&view=mine')).statusCode).toBe(403);
        const other = await overview(tokens.prof);
        expect(other.json().byStatus).toEqual({ submitted: 1 });
        expect(other.json().byDate).toEqual({ [day]: 1 });
        expect((await overview(tokens.prof, '&view=mineDraft')).json().total).toBe(0);
        expect((await overview(tokens.inspector, '&groupCode=inspection&subType=environment')).statusCode).toBe(400);
        expect((await overview(tokens.inspector, '&subType=quality')).statusCode).toBe(400);
        expect((await overview(tokens.inspector, '&from=invalid')).statusCode).toBe(400);
        expect((await overview(tokens.adminB)).statusCode).toBe(403);
        expect((await overview(tokens.extContractor)).statusCode).toBe(403);
        const update = (token: string) => handle.app.inject({
          method: 'POST', url: `${base}/${draft.id}/update`, headers: auth(token),
          payload: { content: ENVIRONMENT_CONTENT, recordDate: day, action: 'submit', expectedUpdatedAt: draft.updatedAt },
        });
        expect((await update(tokens.prof)).statusCode).toBe(404);
        expect((await update(tokens.extContractor)).statusCode).toBe(403);
        const saved = await update(tokens.inspector);
        expect(saved.statusCode).toBe(200);
        expect(saved.json()).toMatchObject({ id: draft.id, status: 'submitted' });

        const chiefDraft = await createViaApi(handle, tokens.chief, project, {
          groupCode: 'inspection', subType: 'quality', recordDate: day,
          content: INSPECTION_CONTENT, action: 'draft',
        });
        expect((await read(tokens.inspector, chiefDraft.id)).statusCode).toBe(404);
        const direct = await handle.app.inject({
          method: 'POST', url: `${base}/${chiefDraft.id}/update`, headers: auth(tokens.chief),
          payload: { content: INSPECTION_CONTENT, recordDate: day, action: 'submit', expectedUpdatedAt: chiefDraft.updatedAt },
        });
        expect(direct.statusCode).toBe(200);
        expect(direct.json()).toMatchObject({ id: chiefDraft.id, status: 'approved' });
        expect((await read(tokens.inspector, chiefDraft.id)).statusCode).toBe(200);
        expect((await overview(tokens.inspector)).json()).toMatchObject({
          total: 2, groupCount: 2, typeCount: 2, byDate: { [day]: 2 },
          byStatus: { submitted: 1, approved: 1 }, items: [{ id: chiefDraft.id, createdByMe: false }],
        });
        expect((await overview(tokens.inspector, '&page=2')).json()).toMatchObject({
          total: 2, items: [{ id: draft.id, createdByMe: true }],
        });
      });
    });

    it('手机新建并发去重，回查只限本人，双端旧版本更新不覆盖新值', async () => {
      await withRecordsApp(database, 'mobile_save', async ({ handle, tokens, fixture }) => {
        const base = recordsPath(fixture.tenantA.projectAId);
        const key = '24f3672a-9708-4a99-81fd-f7cd0f32b7f0';
        const payload = {
          groupCode: 'inspection', subType: 'safety', recordDate: '2026-06-17',
          action: 'draft', content: INSPECTION_CONTENT,
        };
        const create = (token: string, body = payload) => handle.app.inject({
          method: 'POST', url: base, headers: { ...auth(token), 'idempotency-key': key }, payload: body,
        });
        const [first, repeat] = await Promise.all([create(tokens.inspector), create(tokens.inspector)]);
        expect(first.statusCode).toBe(201);
        expect(repeat.statusCode).toBe(201);
        const row = first.json<RecordBody>();
        expect(repeat.json().id).toBe(row.id);
        const list = await listViaApi(handle, tokens.inspector, fixture.tenantA.projectAId, 'groupCode=inspection');
        expect(list.total).toBe(1);
        const lookup = (token: string) => handle.app.inject({
          method: 'GET', url: `${base}/by-request/${key}`, headers: auth(token),
        });
        expect((await lookup(tokens.inspector)).json()).toEqual({ id: row.id });
        expect((await lookup(tokens.prof)).json()).toEqual({ id: null });
        expect((await lookup(tokens.adminB)).statusCode).toBe(403);
        expect((await create(tokens.inspector, { ...payload, action: 'submit' })).statusCode).toBe(409);
        const update = (mobile: boolean, version: string, content: typeof INSPECTION_CONTENT) =>
          handle.app.inject({
            method: mobile ? 'POST' : 'PATCH', url: base + '/' + row.id + (mobile ? '/update' : ''),
            headers: auth(tokens.inspector), payload: { ...payload, content, expectedUpdatedAt: version },
          });
        const changed = { ...INSPECTION_CONTENT, workName: '测试电脑端新值' };
        const pc = await update(false, row.updatedAt, changed);
        expect(pc.statusCode).toBe(200);
        expect((await update(true, row.updatedAt, INSPECTION_CONTENT)).statusCode).toBe(409);
        const fresh = await update(true, pc.json().updatedAt, { ...changed, workName: '测试手机端新值' });
        expect(fresh.statusCode).toBe(200);
        expect((await update(false, pc.json().updatedAt, changed)).statusCode).toBe(409);
        const detail = await handle.app.inject({
          method: 'GET', url: base + '/' + row.id, headers: auth(tokens.inspector),
        });
        expect(detail.json().content.workName).toBe('测试手机端新值');
      });
    });

    it('验收9：日期闭区间、子类型/状态筛选、分页 total 与排序正确', async () => {
      await withRecordsApp(database, 'filters', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const envOne = await createViaApi(ctx.handle, ctx.tokens.inspector, projectId, {
          groupCode: 'construction',
          subType: 'environment',
          recordDate: '2026-03-01',
          content: ENVIRONMENT_CONTENT,
          action: 'draft',
        });
        const progress = await createViaApi(ctx.handle, ctx.tokens.inspector, projectId, {
          groupCode: 'construction',
          subType: 'progress',
          recordDate: '2026-03-02',
          content: PROGRESS_CONTENT,
          action: 'draft',
        });
        const progressSubmitted = await createViaApi(ctx.handle, ctx.tokens.inspector, projectId, {
          groupCode: 'construction',
          subType: 'progress',
          recordDate: '2026-03-03',
          content: PROGRESS_CONTENT,
          action: 'submit',
        });
        await createViaApi(ctx.handle, ctx.tokens.inspector, projectId, {
          groupCode: 'inspection',
          subType: 'quality',
          recordDate: '2026-03-03',
          content: INSPECTION_CONTENT,
          action: 'submit',
        });
        await createViaApi(ctx.handle, ctx.tokens.inspector, projectId, {
          groupCode: 'inspection',
          subType: 'safety',
          recordDate: '2026-03-04',
          content: INSPECTION_CONTENT,
          action: 'draft',
        });

        const allConstruction = await listViaApi(
          ctx.handle,
          ctx.tokens.inspector,
          projectId,
          'groupCode=construction',
        );
        expect(allConstruction.total).toBe(3);
        expect(allConstruction.items.map((row) => row.id)).toEqual([
          progressSubmitted.id,
          progress.id,
          envOne.id,
        ]);

        const oneDay = await listViaApi(
          ctx.handle,
          ctx.tokens.inspector,
          projectId,
          'groupCode=construction&from=2026-03-02&to=2026-03-02',
        );
        expect(oneDay.total).toBe(1);
        expect(oneDay.items[0]?.id).toBe(progress.id);

        const range = await listViaApi(
          ctx.handle,
          ctx.tokens.inspector,
          projectId,
          'groupCode=construction&from=2026-03-02&to=2026-03-03',
        );
        expect(range.total).toBe(2);

        const progressOnly = await listViaApi(
          ctx.handle,
          ctx.tokens.inspector,
          projectId,
          'groupCode=construction&subType=progress',
        );
        expect(progressOnly.total).toBe(2);
        expect(progressOnly.items.every((row) => row.subType === 'progress')).toBe(true);

        const submittedOnly = await listViaApi(
          ctx.handle,
          ctx.tokens.inspector,
          projectId,
          'groupCode=construction&status=submitted',
        );
        expect(submittedOnly.total).toBe(1);
        expect(submittedOnly.items[0]?.id).toBe(progressSubmitted.id);

        const pageOne = await listViaApi(
          ctx.handle,
          ctx.tokens.inspector,
          projectId,
          'groupCode=construction&page=1&pageSize=2',
        );
        expect(pageOne.total).toBe(3);
        expect(pageOne.items).toHaveLength(2);
        const pageTwo = await listViaApi(
          ctx.handle,
          ctx.tokens.inspector,
          projectId,
          'groupCode=construction&page=2&pageSize=2',
        );
        expect(pageTwo.total).toBe(3);
        expect(pageTwo.items).toHaveLength(1);
        expect(pageTwo.items[0]?.id).toBe(envOne.id);

        const quality = await listViaApi(
          ctx.handle,
          ctx.tokens.inspector,
          projectId,
          'groupCode=inspection&subType=quality',
        );
        expect(quality.total).toBe(1);
        const safety = await listViaApi(
          ctx.handle,
          ctx.tokens.inspector,
          projectId,
          'groupCode=inspection&subType=safety',
        );
        expect(safety.total).toBe(1);

        for (const query of [
          'groupCode=construction&pageSize=51',
          'groupCode=inspection&subType=progress',
          'groupCode=unknown',
          'groupCode=construction&from=2026-02-30',
        ]) {
          const bad = await ctx.handle.app.inject({
            method: 'GET',
            url: `${recordsPath(projectId)}?${query}`,
            headers: auth(ctx.tokens.inspector),
          });
          expect(bad.statusCode).toBe(400);
          expect(bad.json()).toMatchObject({ code: 'INVALID_REQUEST' });
        }
      });
    });

    it('验收11：列表缺少 groupCode 返回 400；摘要不超过 120 字', async () => {
      await withRecordsApp(database, 'summary', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const missingGroup = await ctx.handle.app.inject({
          method: 'GET',
          url: recordsPath(projectId),
          headers: auth(ctx.tokens.inspector),
        });
        expect(missingGroup.statusCode).toBe(400);

        const longContent: DailyRecordContent = {
          ...INSPECTION_CONTENT,
          inspectionContent: '巡'.repeat(2000),
        };
        const record = await createViaApi(ctx.handle, ctx.tokens.inspector, projectId, {
          groupCode: 'inspection',
          subType: 'quality',
          recordDate: '2026-09-01',
          content: longContent,
          action: 'draft',
        });
        expect([...record.summary].length).toBe(120);
        expect(record.summary.startsWith('演示巡查部位-甲（测试）')).toBe(true);
      });
    });
  });
});
