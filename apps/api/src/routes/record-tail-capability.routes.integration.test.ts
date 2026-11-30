/**
 * F-70 每日记录公共尾部按立达逐表单显隐（接口集成用例，真实数据库）。
 *
 * 覆盖验收表 7～9：不支持的尾部项传非空值整笔 400，传 null/空数组照常保存；
 * 历史记录里已有的通知单详情照常返回、编辑清空成功、编辑新增被拒。
 */

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import type { AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { createDailyRecord, findDailyRecordById } from '../data/daily-records.ts';
import { findProjectById } from '../data/projects.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import { findActiveTenantMemberForUser } from '../data/tenant-access.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import { type DatabaseSuite, registerDatabaseSuite, runCli } from '../db/test-support.ts';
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

const ATTACHMENT_ID = '11111111-1111-4111-8111-111111111111';

const INVESTMENT_CONTENT = {
  reason: '演示投资建议事由（测试）',
  advice: '演示投资控制建议（测试）',
  recipient: '演示建设单位（测试）',
  content: '演示建议书内容（测试）',
  archived: false,
  majorQualityDefect: false,
  majorSafetyHazard: false,
};

const EXTERNAL_CONTENT = {
  reason: '演示外部检查事由（测试）',
  category: 'quality',
  checkUnit: '演示检查单位（测试）',
  checkDate: '2026-04-01',
  record: '演示外部检查记录（测试）',
};

const ENTRY_CONTENT = {
  category: 'material',
  name: '演示钢筋（测试）',
  usagePart: '3# 楼 5 层（测试）',
  quantity: '12.50',
  unit: '吨',
  meetsDesign: true,
  entryApproved: true,
  acceptor: '测试-验收人（演示）',
  acceptedAt: '2026-04-01T10:30',
};

const MIGRANT_CONTENT = {
  inspector: '测试-检查人（演示）',
  checkDate: '2026-04-01',
  content: '演示检查内容（测试）',
  replied: true,
};

const NOTICE_INPUT = {
  processingTime: '2026-04-01',
  recipient: null,
  cc: null,
  reason: '演示通知单事由（测试）',
  content: null,
  archive: false,
  isQuality: true,
  isSafety: false,
};

interface Context {
  readonly db: Db;
  readonly app: AppHandle['app'];
  readonly fixture: AccessFixture;
  readonly inspectorToken: string;
  readonly readonlyToken: string;
}

async function advanceTo(
  db: Db,
  tenantId: string,
  projectId: string,
  actorMemberId: string,
): Promise<void> {
  const chain: ReadonlyArray<{ readonly from: ProjectStatus; readonly to: ProjectStatus }> = [
    { from: 'pending_approval', to: 'negotiating' },
    { from: 'negotiating', to: 'in_progress' },
  ];
  for (const step of chain) {
    const loaded = await findProjectById(db, tScope(tenantId), projectId);
    if (loaded === null) throw new Error('项目不存在');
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
}

async function withApp(
  database: DatabaseSuite,
  suffix: string,
  fn: (context: Context) => Promise<void>,
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  const db = createDb(url);
  const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
  await handle.app.ready();
  try {
    const fixture = await seedAccessFixture(db);
    const tenantAId = fixture.tenantA.tenantId;
    const adminA = await findActiveTenantMemberForUser(db, fixture.tenantA.ownerUserId, tenantAId);
    if (adminA === null) throw new Error('测试夹具缺少公司成员');
    await advanceTo(db, tenantAId, fixture.tenantA.projectAId, adminA.id);
    await fn({
      db,
      app: handle.app,
      fixture,
      inspectorToken: await loginToken(handle.app, fixture.users.inspectorStaff.phone),
      readonlyToken: await loginToken(handle.app, fixture.users.readonlyInspector.phone),
    });
  } finally {
    await handle.app.close();
    await handle.database.close();
    await db.close();
    await dropSchema(database.config.migrationUrl, schema);
  }
}

function recordsPath(projectId: string): string {
  return `/projects/${projectId}/records`;
}

async function countRecords(db: Db, projectId: string): Promise<number> {
  const result = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM daily_records WHERE project_id = $1`,
    [projectId],
  );
  return result.rows[0]?.total ?? 0;
}

describe('F-70 记录尾部按子表单显隐', () => {
  registerDatabaseSuite('尾部能力接口校验', (database: DatabaseSuite) => {
    it('验收7：不支持的四项传非空值时 400 RECORD_TAIL_ITEM_NOT_ALLOWED，库无变化', async () => {
      await withApp(database, 'reject', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const cases = [
          {
            groupCode: 'payment_claim',
            subType: 'investment_advice',
            content: INVESTMENT_CONTENT,
            extra: { notice: NOTICE_INPUT },
          },
          {
            groupCode: 'check',
            subType: 'external',
            content: EXTERNAL_CONTENT,
            extra: { fileIds: [ATTACHMENT_ID] },
          },
          {
            groupCode: 'material_inspection',
            subType: 'entry',
            content: ENTRY_CONTENT,
            extra: { imageIds: [ATTACHMENT_ID] },
          },
          {
            groupCode: 'check',
            subType: 'migrant_worker',
            content: MIGRANT_CONTENT,
            extra: { watermark: '演示水印（测试）' },
          },
        ];
        for (const item of cases) {
          const response = await ctx.app.inject({
            method: 'POST',
            url: recordsPath(projectId),
            headers: { authorization: `Bearer ${ctx.inspectorToken}` },
            payload: {
              groupCode: item.groupCode,
              subType: item.subType,
              recordDate: '2026-04-01',
              content: item.content,
              action: 'draft',
              ...item.extra,
            },
          });
          expect(response.statusCode).toBe(400);
          expect(response.json<{ code: string }>().code).toBe('RECORD_TAIL_ITEM_NOT_ALLOWED');
        }
        expect(await countRecords(ctx.db, projectId)).toBe(0);
      });
    });

    it('验收8：同样四项传 null / 空数组 / 空串时正常保存', async () => {
      await withApp(database, 'allow_empty', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const cases = [
          {
            groupCode: 'payment_claim',
            subType: 'investment_advice',
            content: INVESTMENT_CONTENT,
            extra: { contactForm: null, notice: null, fileIds: [], imageIds: [], watermark: null },
          },
          {
            groupCode: 'check',
            subType: 'external',
            content: EXTERNAL_CONTENT,
            extra: { contactForm: null, notice: null, fileIds: [], imageIds: [], watermark: '' },
          },
          {
            groupCode: 'material_inspection',
            subType: 'entry',
            content: ENTRY_CONTENT,
            extra: { contactForm: null, notice: null, fileIds: [], imageIds: [], watermark: '' },
          },
          {
            groupCode: 'check',
            subType: 'migrant_worker',
            content: MIGRANT_CONTENT,
            extra: { contactForm: null, notice: null, fileIds: [], imageIds: [], watermark: null },
          },
        ];
        for (const item of cases) {
          const response = await ctx.app.inject({
            method: 'POST',
            url: recordsPath(projectId),
            headers: { authorization: `Bearer ${ctx.inspectorToken}` },
            payload: {
              groupCode: item.groupCode,
              subType: item.subType,
              recordDate: '2026-04-01',
              content: item.content,
              action: 'draft',
              ...item.extra,
            },
          });
          expect(response.statusCode).toBe(201);
        }
        expect(await countRecords(ctx.db, projectId)).toBe(4);
      });
    });

    it('验收9：历史通知单详情照常返回、编辑可清空、再新增 400 且库不变', async () => {
      await withApp(database, 'history', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const scope = pScope(ctx.fixture.tenantA.tenantId, projectId);
        const created = await createDailyRecord(ctx.db, scope, {
          groupCode: 'payment_claim',
          subType: 'investment_advice',
          recordDate: '2026-03-30',
          content: INVESTMENT_CONTENT,
          summary: '演示投资建议事由（测试）',
          status: 'draft',
          createdByUserId: ctx.fixture.users.inspectorStaff.id,
          notice: NOTICE_INPUT,
        });

        const detail = await ctx.app.inject({
          method: 'GET',
          url: `${recordsPath(projectId)}/${created.id}`,
          headers: { authorization: `Bearer ${ctx.inspectorToken}` },
        });
        expect(detail.statusCode).toBe(200);
        const detailBody = detail.json<{ notice: { reason: string } | null }>();
        expect(detailBody.notice?.reason).toBe('演示通知单事由（测试）');

        // 编辑清空成功：null 允许，整笔保存。
        const clear = await ctx.app.inject({
          method: 'PATCH',
          url: `${recordsPath(projectId)}/${created.id}`,
          headers: { authorization: `Bearer ${ctx.inspectorToken}` },
          payload: {
            recordDate: '2026-03-30',
            content: INVESTMENT_CONTENT,
            action: 'draft',
            notice: null,
          },
        });
        expect(clear.statusCode).toBe(200);
        expect(clear.json<{ notice: unknown }>().notice).toBeNull();
        const cleared = await findDailyRecordById(
          ctx.db,
          scope,
          created.id,
          ctx.fixture.users.inspectorStaff.id,
        );
        expect(cleared?.notice).toBeNull();

        // 编辑新增被拒，库里保持清空后的状态。
        const add = await ctx.app.inject({
          method: 'PATCH',
          url: `${recordsPath(projectId)}/${created.id}`,
          headers: { authorization: `Bearer ${ctx.inspectorToken}` },
          payload: {
            recordDate: '2026-03-30',
            content: INVESTMENT_CONTENT,
            action: 'draft',
            notice: NOTICE_INPUT,
          },
        });
        expect(add.statusCode).toBe(400);
        expect(add.json<{ code: string }>().code).toBe('RECORD_TAIL_ITEM_NOT_ALLOWED');
        const unchanged = await findDailyRecordById(
          ctx.db,
          scope,
          created.id,
          ctx.fixture.users.inspectorStaff.id,
        );
        expect(unchanged?.notice).toBeNull();
      });
    });

    it('双向权限：有 create 权限的监理员能带尾部保存，只读成员 403 且不落库', async () => {
      await withApp(database, 'permission', async (ctx) => {
        const projectId = ctx.fixture.tenantA.projectAId;
        const payload = {
          groupCode: 'construction',
          subType: 'environment',
          recordDate: '2026-04-01',
          content: { weatherOk: true },
          action: 'draft',
          watermark: '演示水印（测试）',
        };

        const allowed = await ctx.app.inject({
          method: 'POST',
          url: recordsPath(projectId),
          headers: { authorization: `Bearer ${ctx.inspectorToken}` },
          payload,
        });
        expect(allowed.statusCode).toBe(201);
        expect(allowed.json<{ watermark: string }>().watermark).toBe('演示水印（测试）');
        expect(await countRecords(ctx.db, projectId)).toBe(1);

        const denied = await ctx.app.inject({
          method: 'POST',
          url: recordsPath(projectId),
          headers: { authorization: `Bearer ${ctx.readonlyToken}` },
          payload,
        });
        expect(denied.statusCode).toBe(403);
        expect(denied.json<{ code: string }>().code).toBe('FORBIDDEN');
        expect(await countRecords(ctx.db, projectId)).toBe(1);
      });
    });
  });
});