/**
 * F-89 平台项目审批队列与全系统项目集成用例。
 *
 * 覆盖：平台门闸双向权限、三队列与五态筛选、跨租户可见性、
 * 平台审批按转换表写状态与事件、公司管理员不能再执行立项审批、详情只读与手机号脱敏。
 */

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { setCompanyMemberRole } from '../data/company-members.ts';
import type { Db } from '../data/db.ts';
import { createDb } from '../data/db.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import { createProject } from '../data/projects.ts';
import { tScope } from '../data/test-scope.ts';
import {
  addTenantMember,
  findRoleIdByCode,
} from '../data/tenant-members.ts';
import { createUser } from '../data/users.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  DATABASE_INTEGRATION_TIMEOUT_MS,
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
import { ACCESS_TEST_PASSWORD, loginToken, seedAccessFixture } from './access-test-seed.ts';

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

const PHONE_MASKED_PATTERN = /^\d{3}\*+\d{4}$/u;

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  return url;
}

interface TenantActor {
  readonly tenantId: string;
  readonly ownerMemberId: string;
}

async function resolveOwnerMember(db: Db, tenantId: string): Promise<string> {
  const result = await db.query<{ id: string }>(
    `SELECT id FROM tenant_members
     WHERE tenant_id = $1 AND is_owner = TRUE AND is_active = TRUE
     LIMIT 1`,
    [tenantId],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) {
    throw new Error('测试租户缺少主管理员');
  }
  return id;
}

/** 通过状态流转服务把项目推进到目标状态，事件链保持真实。 */
async function advanceTo(
  db: Db,
  tenantId: string,
  projectId: string,
  actorMemberId: string,
  target: 'pending_approval' | 'negotiating' | 'in_progress' | 'closing' | 'closed',
): Promise<void> {
  const chain = [
    ['pending_approval', 'negotiating'],
    ['negotiating', 'in_progress'],
    ['in_progress', 'closing'],
    ['closing', 'closed'],
  ] as const;
  for (const [from, to] of chain) {
    const current = await db.query<{ status: string }>(
      `SELECT status FROM projects WHERE tenant_id = $1 AND id = $2`,
      [tenantId, projectId],
    );
    if (current.rows[0]?.status === target) return;
    if (current.rows[0]?.status === from) {
      await transitionProjectStatus(db, tScope(tenantId), {
        projectId,
        toStatus: to,
        actorMemberId,
        actorPermissions: ALL_TENANT_PERMISSIONS,
        expectedFromStatus: from,
      });
    }
  }
}

interface SetupContext {
  readonly schema: string;
  readonly db: Db;
  readonly app: Awaited<ReturnType<typeof buildApp>>['app'];
  readonly fixture: Awaited<ReturnType<typeof seedAccessFixture>>;
  readonly tenantA: TenantActor;
  readonly tenantB: TenantActor;
  readonly projects: {
    readonly pendingA: string;
    readonly negotiatingA: string;
    readonly inProgressA: string;
    readonly closingA: string;
    readonly closedA: string;
    readonly pendingB: string;
  };
  readonly tokens: {
    readonly platform: string;
    readonly companyAdmin: string;
    readonly companySubAdmin: string;
    readonly companyUser: string;
    readonly companyReadonly: string;
    readonly companySpecial: string;
    readonly external: string;
  };
  close(): Promise<void>;
}

async function setup(config: DatabaseSuite['config'], suffix: string): Promise<SetupContext> {
  const schema = `${config.schema}_${suffix}`;
  const url = await migrateFreshSchema(config.migrationUrl, schema);
  const db = createDb(url);
  const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
  await handle.app.ready();
  try {
    const fixture = await seedAccessFixture(db);
    const ownerAMemberId = await resolveOwnerMember(db, fixture.tenantA.tenantId);
    const ownerBMemberId = await resolveOwnerMember(db, fixture.tenantB.tenantId);
    const tenantA: TenantActor = {
      tenantId: fixture.tenantA.tenantId,
      ownerMemberId: ownerAMemberId,
    };
    const tenantB: TenantActor = {
      tenantId: fixture.tenantB.tenantId,
      ownerMemberId: ownerBMemberId,
    };

    const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
    const userRoleId = await findRoleIdByCode(db, 'company_user');
    const subAdminUser = await createUser(db, {
      phone: nextUniqueTestPhone(),
      displayName: '测试-非主管理员（演示）',
      passwordHash,
    });
    const subAdminMember = await addTenantMember(db, tScope(tenantA.tenantId), {
      userId: subAdminUser.id,
      kind: 'staff',
      roleId: userRoleId,
    });
    // 非主管理员的公司管理员角色只能走成员角色变更服务（与成员管理一致）。
    await setCompanyMemberRole(db, tScope(tenantA.tenantId), subAdminMember.id, 'company_admin');

    // 五态各一个（含一个待审批），另在他租户放一个待审批。
    const make = async (tenant: TenantActor, code: string) => {
      const project = await createProject(db, tScope(tenant.tenantId), {
        code: `测试-${code}`,
        name: `测试-${code}（演示）`,
        startDate: '2026-09-01',
      });
      return project.id;
    };
    const pendingA = await make(tenantA, 'F89-待审批');
    const negotiatingA = await make(tenantA, 'F89-商议中');
    const inProgressA = await make(tenantA, 'F89-进行中');
    const closingA = await make(tenantA, 'F89-结束申请');
    const closedA = await make(tenantA, 'F89-已结束');
    const pendingB = await make(tenantB, 'F89-他租户待审批');

    await advanceTo(db, tenantA.tenantId, negotiatingA, ownerAMemberId, 'negotiating');
    await advanceTo(db, tenantA.tenantId, inProgressA, ownerAMemberId, 'in_progress');
    await advanceTo(db, tenantA.tenantId, closingA, ownerAMemberId, 'closing');
    await advanceTo(db, tenantA.tenantId, closedA, ownerAMemberId, 'closed');

    // 费用字段（立达 cost / apply_cost）只在平台详情展示，测试里直接写入假值。
    await db.query(
      `UPDATE projects SET cost = 100.00, apply_cost = 80.00, apply_remark = '测试-申请说明（演示）'
       WHERE tenant_id = $1 AND id = $2`,
      [tenantA.tenantId, negotiatingA],
    );

    const tokens = {
      platform: await loginToken(handle.app, fixture.users.platformAdmin.phone),
      companyAdmin: await loginToken(handle.app, fixture.tenantA.ownerPhone),
      companySubAdmin: await loginToken(handle.app, subAdminUser.phone),
      companyUser: await loginToken(handle.app, fixture.users.plainUser.phone),
      companyReadonly: await loginToken(handle.app, fixture.users.readonlyInspector.phone),
      companySpecial: await loginToken(handle.app, fixture.users.specialUser.phone),
      external: await loginToken(handle.app, fixture.users.extContractor.phone),
    };

    return {
      schema,
      db,
      app: handle.app,
      fixture,
      tenantA,
      tenantB,
      projects: { pendingA, negotiatingA, inProgressA, closingA, closedA, pendingB },
      tokens,
      async close() {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      },
    };
  } catch (error) {
    await handle.app.close();
    await handle.database.close();
    await db.close();
    await dropSchema(config.migrationUrl, schema);
    throw error;
  }
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function tenantHeaders(token: string, tenantId: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId };
}

interface PlatformProjectItem {
  id: string;
  tenantId: string;
  tenantName: string;
  contactName: string | null;
  contactPhone: string | null;
  cost: string | null;
  applyCost: string | null;
  applyRemark: string | null;
  status: string;
}

interface PlatformListBody {
  items: PlatformProjectItem[];
  total: number;
  queue?: string;
}

describe('F-89 平台项目审批队列与全系统项目', () => {
  registerDatabaseSuite('平台审批队列双向权限与跨租户', (database: DatabaseSuite) => {
    const { config } = database;

    it(
      '平台管理员 200；公司主/非主管理员、特殊/普通/只读、外部 403；未登录 401',
      async () => {
        const ctx = await setup(config, 'gate');
        try {
          const anonymousRequests: {
            method: 'GET' | 'POST';
            url: string;
            payload?: Record<string, string>;
          }[] = [
            { method: 'GET', url: '/platform/project-approvals?queue=new' },
            { method: 'GET', url: '/platform/projects' },
            { method: 'GET', url: `/platform/projects/${ctx.projects.pendingA}` },
            {
              method: 'POST',
              url: `/platform/project-approvals/${ctx.projects.pendingA}/decision`,
              payload: { queue: 'new', action: 'approve' },
            },
          ];
          for (const request of anonymousRequests) {
            const response = await ctx.app.inject(request);
            expect(response.statusCode, `${request.method} ${request.url}`).toBe(401);
            expect(response.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
          }

          const deniedTokens = [
            ['主管理员', ctx.tokens.companyAdmin],
            ['非主管理员', ctx.tokens.companySubAdmin],
            ['普通用户', ctx.tokens.companyUser],
            ['只读用户', ctx.tokens.companyReadonly],
            ['特殊用户', ctx.tokens.companySpecial],
            ['外部单位', ctx.tokens.external],
          ] as const;

          for (const [label, token] of deniedTokens) {
            for (const request of anonymousRequests) {
              const response = await ctx.app.inject({
                ...request,
                headers: bearer(token),
              });
              expect(response.statusCode, `${label} ${request.method} ${request.url}`).toBe(403);
              expect(response.json<{ code: string }>().code).toBe('FORBIDDEN');
            }
          }

          for (const request of anonymousRequests) {
            const response = await ctx.app.inject({
              ...request,
              headers: bearer(ctx.tokens.platform),
            });
            expect(response.statusCode, `${request.method} ${request.url}`).toBe(200);
          }

          // 平台「同意」确实走通：待审批 → 进行中。
          const status = await ctx.db.query<{ status: string }>(
            `SELECT status FROM projects WHERE id = $1`,
            [ctx.projects.pendingA],
          );
          expect(status.rows[0]?.status).toBe('in_progress');
        } finally {
          await ctx.close();
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '三队列与五态筛选、跨租户全量、详情只读且手机号脱敏',
      async () => {
        const ctx = await setup(config, 'list');
        try {
          const headers = bearer(ctx.tokens.platform);

          const newQueue = await ctx.app.inject({
            method: 'GET',
            url: '/platform/project-approvals?queue=new&page=1&pageSize=50',
            headers,
          });
          expect(newQueue.statusCode).toBe(200);
          const newBody = newQueue.json<PlatformListBody>();
          expect(newBody.queue).toBe('new');
          expect(newBody.items.map((item) => item.id).sort()).toEqual(
            [
              ctx.projects.pendingA,
              ctx.projects.pendingB,
              ctx.fixture.tenantA.projectAId,
              ctx.fixture.tenantA.projectBId,
              ctx.fixture.tenantB.projectId,
            ].sort(),
          );
          expect(newBody.total).toBe(5);

          // 跨租户：平台能看到他公司项目；公司账号看不到平台接口（上面已覆盖 403）。
          const tenantNames = new Set(newBody.items.map((item) => item.tenantName));
          expect(tenantNames.has(ctx.fixture.tenantA.tenantName)).toBe(true);
          expect(newBody.items.some((item) => item.tenantId === ctx.tenantB.tenantId)).toBe(true);

          const sample = newBody.items.find((item) => item.id === ctx.projects.pendingA);
          expect(sample?.contactName).toBe('测试-租户甲主管理（演示）');
          expect(sample?.contactPhone).toMatch(PHONE_MASKED_PATTERN);
          expect(sample?.contactPhone).not.toBe(ctx.fixture.tenantA.ownerPhone);

          const priceQueue = await ctx.app.inject({
            method: 'GET',
            url: '/platform/project-approvals?queue=price&page=1&pageSize=50',
            headers,
          });
          const priceBody = priceQueue.json<PlatformListBody>();
          expect(priceBody.items.map((item) => item.id)).toEqual([ctx.projects.negotiatingA]);
          const priceSample = priceBody.items[0];
          expect(priceSample?.status).toBe('negotiating');
          expect(priceSample?.cost).toBe('100.00');
          expect(priceSample?.applyCost).toBe('80.00');
          expect(priceSample?.applyRemark).toBe('测试-申请说明（演示）');

          const closeQueue = await ctx.app.inject({
            method: 'GET',
            url: '/platform/project-approvals?queue=close&page=1&pageSize=50',
            headers,
          });
          const closeBody = closeQueue.json<PlatformListBody>();
          expect(closeBody.items.map((item) => item.id)).toEqual([ctx.projects.closingA]);

          const all = await ctx.app.inject({
            method: 'GET',
            url: '/platform/projects?page=1&pageSize=50',
            headers,
          });
          expect(all.statusCode).toBe(200);
          const allBody = all.json<PlatformListBody>();
          expect(allBody.total).toBe(9);
          expect(allBody.items).toHaveLength(9);
          const seenStatuses = new Set(allBody.items.map((item) => item.status));
          expect(seenStatuses).toEqual(
            new Set(['pending_approval', 'negotiating', 'in_progress', 'closing', 'closed']),
          );

          const filtered = await ctx.app.inject({
            method: 'GET',
            url: '/platform/projects?status=closing&page=1&pageSize=50',
            headers,
          });
          const filteredBody = filtered.json<PlatformListBody>();
          expect(filteredBody.items.map((item) => item.id)).toEqual([ctx.projects.closingA]);

          const invalidFilter = await ctx.app.inject({
            method: 'GET',
            url: '/platform/projects?status=unknown',
            headers,
          });
          expect(invalidFilter.statusCode).toBe(400);
          expect(invalidFilter.json<{ code: string }>().code).toBe('INVALID_REQUEST');

          const detail = await ctx.app.inject({
            method: 'GET',
            url: `/platform/projects/${ctx.projects.negotiatingA}`,
            headers,
          });
          expect(detail.statusCode).toBe(200);
          const detailBody = detail.json<{
            code: string;
            status: string;
            events: { fromStatus: string; toStatus: string; actorScope: string }[];
          }>();
          expect(detailBody.code).toBe('测试-F89-商议中');
          expect(detailBody.status).toBe('negotiating');
          expect(detailBody.events.map((event) => `${event.fromStatus}->${event.toStatus}`)).toEqual([
            'pending_approval->negotiating',
          ]);
          expect(detailBody.events[0]?.actorScope).toBe('tenant');

          const missing = await ctx.app.inject({
            method: 'GET',
            url: '/platform/projects/00000000-0000-4000-8000-000000000000',
            headers,
          });
          expect(missing.statusCode).toBe(404);
          expect(missing.json<{ code: string }>().code).toBe('PROJECT_NOT_FOUND');
        } finally {
          await ctx.close();
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '平台同意/商议/结束同意按转换表写状态与事件；错误状态 409；公司侧两步审批 403',
      async () => {
        const ctx = await setup(config, 'decision');
        try {
          const headers = bearer(ctx.tokens.platform);
          const decide = (projectId: string, queue: string, action: string) =>
            ctx.app.inject({
              method: 'POST',
              url: `/platform/project-approvals/${projectId}/decision`,
              headers,
              payload: { queue, action },
            });

          const approveNew = await decide(ctx.projects.pendingA, 'new', 'approve');
          expect(approveNew.statusCode).toBe(200);
          expect(approveNew.json()).toMatchObject({
            project: { id: ctx.projects.pendingA, status: 'in_progress' },
            event: {
              fromStatus: 'pending_approval',
              toStatus: 'in_progress',
              actorUserId: ctx.fixture.users.platformAdmin.id,
              actorScope: 'platform',
              reason: '平台审批：同意新增项目申请',
            },
          });
          const afterApprove = await ctx.db.query<{ status: string }>(
            `SELECT status FROM projects WHERE id = $1`,
            [ctx.projects.pendingA],
          );
          expect(afterApprove.rows[0]?.status).toBe('in_progress');

          const negotiateNew = await decide(ctx.projects.pendingB, 'new', 'negotiate');
          expect(negotiateNew.statusCode).toBe(200);
          expect(negotiateNew.json()).toMatchObject({
            project: { id: ctx.projects.pendingB, status: 'negotiating' },
            event: { fromStatus: 'pending_approval', toStatus: 'negotiating', actorScope: 'platform' },
          });

          const approvePrice = await decide(ctx.projects.negotiatingA, 'price', 'approve');
          expect(approvePrice.statusCode).toBe(200);
          expect(approvePrice.json()).toMatchObject({
            project: { id: ctx.projects.negotiatingA, status: 'in_progress' },
            event: { fromStatus: 'negotiating', toStatus: 'in_progress' },
          });

          const approveClose = await decide(ctx.projects.closingA, 'close', 'approve');
          expect(approveClose.statusCode).toBe(200);
          expect(approveClose.json()).toMatchObject({
            project: { id: ctx.projects.closingA, status: 'closed' },
            event: { fromStatus: 'closing', toStatus: 'closed' },
          });

          // 商议中阶段的「商议」规格未采集（PC-7）：明确报错且不改状态。
          const negotiatePrice = await decide(ctx.projects.negotiatingA, 'price', 'negotiate');
          expect(negotiatePrice.statusCode).toBe(409);
          expect(negotiatePrice.json<{ code: string; message: string }>().code).toBe(
            'TRANSITION_NOT_ALLOWED',
          );
          expect(negotiatePrice.json<{ message: string }>().message).toContain('PC-7');
          const priceStatus = await ctx.db.query<{ status: string }>(
            `SELECT status FROM projects WHERE id = $1`,
            [ctx.projects.negotiatingA],
          );
          expect(priceStatus.rows[0]?.status).toBe('in_progress');

          // 结束申请没有「商议」按钮。
          const negotiateClose = await decide(ctx.projects.closingA, 'close', 'negotiate');
          expect(negotiateClose.statusCode).toBe(400);
          expect(negotiateClose.json<{ code: string }>().code).toBe('INVALID_REQUEST');

          // 状态已变：同一待审批项目再次同意返回明确的冲突错误。
          const stale = await decide(ctx.projects.pendingA, 'new', 'approve');
          expect(stale.statusCode).toBe(409);
          expect(stale.json<{ code: string; message: string }>().code).toBe('TRANSITION_NOT_ALLOWED');
          expect(stale.json<{ message: string }>().message).toContain('已变化');

          // 直接拿已进行中的项目走结束队列：队列期望状态不符，同样 409。
          const wrongQueue = await decide(ctx.projects.inProgressA, 'close', 'approve');
          expect(wrongQueue.statusCode).toBe(409);

          const platformEvents = await ctx.db.query<{
            actor_scope: string;
            actor_user_id: string | null;
            reason: string;
          }>(
            `SELECT actor_scope, actor_user_id, reason FROM project_status_events
             WHERE project_id = $1 ORDER BY at, id`,
            [ctx.projects.pendingA],
          );
          expect(platformEvents.rows).toHaveLength(1);
          expect(platformEvents.rows[0]).toMatchObject({
            actor_scope: 'platform',
            actor_user_id: ctx.fixture.users.platformAdmin.id,
            reason: '平台审批：同意新增项目申请',
          });

          // 双向权限：公司管理员（主）不能再走公司接口做立项审批两步。
          const companyHeaders = tenantHeaders(ctx.tokens.companyAdmin, ctx.tenantA.tenantId);
          const companyProject = await createProject(ctx.db, tScope(ctx.tenantA.tenantId), {
            code: '测试-F89-公司收口',
            name: '测试-F89-公司收口（演示）',
            startDate: '2026-10-01',
          });
          const pendingToNegotiating = await ctx.app.inject({
            method: 'POST',
            url: `/company/projects/${companyProject.id}/transitions`,
            headers: companyHeaders,
            payload: { to: 'negotiating' },
          });
          expect(pendingToNegotiating.statusCode).toBe(403);
          expect(pendingToNegotiating.json<{ code: string }>().code).toBe('FORBIDDEN');

          const pendingToInProgress = await ctx.app.inject({
            method: 'POST',
            url: `/company/projects/${companyProject.id}/transitions`,
            headers: companyHeaders,
            payload: { to: 'in_progress' },
          });
          expect(pendingToInProgress.statusCode).toBe(403);

          const untouched = await ctx.db.query<{ status: string }>(
            `SELECT status FROM projects WHERE id = $1`,
            [companyProject.id],
          );
          expect(untouched.rows[0]?.status).toBe('pending_approval');

          const advancing = await createProject(ctx.db, tScope(ctx.tenantA.tenantId), {
            code: '测试-F89-公司收口2',
            name: '测试-F89-公司收口二（演示）',
            startDate: '2026-10-02',
          });
          await advanceTo(ctx.db, ctx.tenantA.tenantId, advancing.id, ctx.tenantA.ownerMemberId, 'negotiating');
          const negotiatingToInProgress = await ctx.app.inject({
            method: 'POST',
            url: `/company/projects/${advancing.id}/transitions`,
            headers: companyHeaders,
            payload: { to: 'in_progress' },
          });
          expect(negotiatingToInProgress.statusCode).toBe(403);
          const stillNegotiating = await ctx.db.query<{ status: string }>(
            `SELECT status FROM projects WHERE id = $1`,
            [advancing.id],
          );
          expect(stillNegotiating.rows[0]?.status).toBe('negotiating');

          // 公司侧原有行为不回退：进行中 → 结束申请仍可用。
          const toClosing = await ctx.app.inject({
            method: 'POST',
            url: `/company/projects/${ctx.projects.inProgressA}/transitions`,
            headers: companyHeaders,
            payload: { to: 'closing' },
          });
          expect(toClosing.statusCode).toBe(200);
          expect(toClosing.json()).toMatchObject({ project: { status: 'closing' } });

          // 平台看全租户详情：事件里同时有公司侧与平台侧操作者。
          const detail = await ctx.app.inject({
            method: 'GET',
            url: `/platform/projects/${ctx.projects.pendingA}`,
            headers,
          });
          const detailEvents = detail.json<{
            events: { actorScope: string; actorName: string | null }[];
          }>().events;
          expect(detailEvents.length).toBeGreaterThan(0);
          expect(detailEvents.at(-1)).toMatchObject({
            actorScope: 'platform',
            actorName: '测试-平台管理员（演示）',
          });
        } finally {
          await ctx.close();
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});