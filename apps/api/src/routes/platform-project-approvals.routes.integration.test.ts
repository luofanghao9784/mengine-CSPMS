/** 平台仅可查看收费信息、登记实收及查询统计，项目流转由公司办理。 */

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
  target: 'in_progress' | 'closing' | 'closed',
): Promise<void> {
  const chain = [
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
    readonly activeA: string;
    readonly quotedA: string;
    readonly inProgressA: string;
    readonly closingA: string;
    readonly closedA: string;
    readonly activeB: string;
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

    // 两家公司覆盖全部三种项目状态。
    const make = async (tenant: TenantActor, code: string) => {
      const project = await createProject(db, tScope(tenant.tenantId), {
        code: `测试-${code}`,
        name: `测试-${code}（演示）`,
        startDate: '2026-09-01',
      });
      return project.id;
    };
    const activeA = await make(tenantA, 'F89-项目甲');
    const quotedA = await make(tenantA, 'F89-有报价');
    const inProgressA = await make(tenantA, 'F89-进行中');
    const closingA = await make(tenantA, 'F89-结束申请');
    const closedA = await make(tenantA, 'F89-已结束');
    const activeB = await make(tenantB, 'F89-他租户');

    await advanceTo(db, tenantA.tenantId, closingA, ownerAMemberId, 'closing');
    await advanceTo(db, tenantA.tenantId, closedA, ownerAMemberId, 'closed');

    // 费用字段（立达 cost / apply_cost）只在平台详情展示，测试里直接写入假值。
    await db.query(
      `UPDATE projects SET cost = 100.00, apply_cost = 80.00, apply_remark = '测试-申请说明（演示）'
       WHERE tenant_id = $1 AND id = $2`,
      [tenantA.tenantId, quotedA],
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
      projects: { activeA, quotedA, inProgressA, closingA, closedA, activeB },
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
}

describe('公司项目管理与平台收费', () => {
  registerDatabaseSuite('平台收费双向权限与跨租户', (database: DatabaseSuite) => {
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
            { method: 'GET', url: '/platform/home/price-stats?companyPage=1' },
            { method: 'GET', url: '/platform/home/price-stats?historyPage=1' },
            { method: 'GET', url: '/platform/projects' },
            { method: 'GET', url: `/platform/projects/${ctx.projects.activeA}` },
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

          // 查看收费信息不会改变项目状态。
          const status = await ctx.db.query<{ status: string }>(
            `SELECT status FROM projects WHERE id = $1`,
            [ctx.projects.activeA],
          );
          expect(status.rows[0]?.status).toBe('in_progress');
        } finally {
          await ctx.close();
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '收费列表三态筛选、跨租户全量、详情只读且手机号脱敏',
      async () => {
        const ctx = await setup(config, 'list');
        try {
          const headers = bearer(ctx.tokens.platform);

          const activeList = await ctx.app.inject({
            method: 'GET',
            url: '/platform/projects?status=in_progress&page=1&pageSize=50',
            headers,
          });
          expect(activeList.statusCode).toBe(200);
          const newBody = activeList.json<PlatformListBody>();
          expect(newBody.items.map((item) => item.id).sort()).toEqual(
            [
              ctx.projects.activeA,
              ctx.projects.quotedA,
              ctx.projects.inProgressA,
              ctx.projects.activeB,
              ctx.fixture.tenantA.projectAId,
              ctx.fixture.tenantA.projectBId,
              ctx.fixture.tenantB.projectId,
            ].sort(),
          );
          expect(newBody.total).toBe(7);

          // 跨租户：平台能看到他公司项目；公司账号看不到平台接口（上面已覆盖 403）。
          const tenantNames = new Set(newBody.items.map((item) => item.tenantName));
          expect(tenantNames.has(ctx.fixture.tenantA.tenantName)).toBe(true);
          expect(newBody.items.some((item) => item.tenantId === ctx.tenantB.tenantId)).toBe(true);

          const sample = newBody.items.find((item) => item.id === ctx.projects.activeA);
          expect(sample?.contactName).toBe('测试-租户甲主管理（演示）');
          expect(sample?.contactPhone).toMatch(PHONE_MASKED_PATTERN);
          expect(sample?.contactPhone).not.toBe(ctx.fixture.tenantA.ownerPhone);

          for (const status of ['negotiating', 'pending_approval']) {
            const retired = await ctx.app.inject({ url: `/platform/projects?status=${status}`, headers });
            expect(retired.statusCode).toBe(400);
            expect(retired.json().code).toBe('INVALID_REQUEST');
          }
          const priceSample = newBody.items.find((item) => item.id === ctx.projects.quotedA);
          expect(priceSample?.status).toBe('in_progress');
          expect(priceSample?.cost).toBe('100.00');
          expect(priceSample?.applyCost).toBe('80.00');
          expect(priceSample?.applyRemark).toBe('测试-申请说明（演示）');

          const closingList = await ctx.app.inject({
            method: 'GET',
            url: '/platform/projects?status=closing&page=1&pageSize=50',
            headers,
          });
          const closeBody = closingList.json<PlatformListBody>();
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
            new Set(['in_progress', 'closing', 'closed']),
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
            url: `/platform/projects/${ctx.projects.closingA}`,
            headers,
          });
          expect(detail.statusCode).toBe(200);
          const detailBody = detail.json<{
            code: string;
            status: string;
            events: { fromStatus: string; toStatus: string; actorScope: string }[];
          }>();
          expect(detailBody.code).toBe('测试-F89-结束申请');
          expect(detailBody.status).toBe('closing');
          expect(detailBody.events.map((event) => `${event.fromStatus}->${event.toStatus}`)).toEqual([
            'in_progress->closing',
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

    it('公司与项目跨页统计一致，零实收、零核准、未登记和停用公司分别处理', async () => {
      const ctx = await setup(config, 'operations');
      try {
        const headers = bearer(ctx.tokens.platform);
        const get = async (url: string) => {
          const response = await ctx.app.inject({ method: 'GET', url, headers });
          expect(response.statusCode).toBe(200);
          return response.json();
        };
        const stats = '/platform/home/price-stats?q=F89-&pageSize=1';
        const { inProgressA, closingA, closedA, activeB } = ctx.projects;
        await ctx.db.query(
          `UPDATE projects SET approved_cost = CASE id
             WHEN $1 THEN 1000 WHEN $2 THEN 500 WHEN $3 THEN 0 WHEN $4 THEN 300 END,
             collected_fee = CASE id WHEN $1 THEN 0 WHEN $2 THEN 600.01 WHEN $3 THEN 10 END
           WHERE id IN ($1,$2,$3,$4)`, [inProgressA, closingA, closedA, activeB],
        );
        const first = await get(stats + '&companyPage=1');
        const second = await get(stats + '&companyPage=2&page=2');
        expect(first.items).toHaveLength(1);
        expect(first.summary).toMatchObject({
          totalProjectCount: 6, companyCount: 2,
          inProgress: 4, closing: 1, closed: 1, missing: 1, below: 1, above: 2, matched: 0,
          totalCost: '1800.00', totalAllCost: '610.01', pairedCount: 2,
          pairedCost: '1500.00', pairedFee: '600.01', collectionRate: '40.00',
        });
        expect(second.summary).toEqual(first.summary);
        expect(first.byCompany).toMatchObject([{ id: ctx.tenantA.tenantId, totalProjectCount: 5, missing: 0 }]);
        expect(second.byCompany).toMatchObject([{ id: ctx.tenantB.tenantId, totalProjectCount: 1, missing: 1 }]);
        const missing = await get(stats + '&billing=missing');
        expect(missing.items).toMatchObject([{ id: activeB, totalFee: null, remaining: null }]);
        expect(missing.summary.remaining).toBeNull();
        expect(missing.summary.unverified).toBe(1);
        expect(missing.summary.unverifiedCost).toBe(missing.items[0].approvedCost);
        expect(first.summary.remaining).toBe('1000.00');
        const zero = await get(stats + '&billing=below&status=in_progress');
        expect(zero.summary.collectionRate).toBe('0.00');
        expect(zero.items).toMatchObject([{ id: inProgressA, totalFee: '0.00' }]);
        const above = await get(stats + '&billing=above&status=closed');
        expect(above.items).toMatchObject([{ id: closedA }]);
        expect(above.summary.collectionRate).toBeNull();
        await ctx.db.query('UPDATE tenants SET is_active=false WHERE id=$1', [ctx.tenantB.tenantId]);
        expect((await get(stats + '&billing=missing')).total).toBe(1);
        expect((await get('/platform/home/overview')).missing).toBe(1);
        const disabled = await get(`/platform/projects/${activeB}`);
        expect(disabled.tenantActive).toBe(false);
        expect(disabled.canSettle).toBe(true);
        const billing = await ctx.app.inject({
          method: 'POST', url: `/platform/projects/${activeB}/fees`, headers,
          payload: { kind: 'billing', amount: 100, feePerDay: null, note: '测试-停用公司', reviewVersion: disabled.reviewVersion },
        });
        expect(billing.statusCode).toBe(409);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('先收款后核价、公司改价和沿用原价均能按项目回查，核价不能重复计入实收', async () => {
      const ctx = await setup(config, 'price_review');
      try {
        const headers = bearer(ctx.tokens.platform);
        const company = tenantHeaders(ctx.tokens.companyAdmin, ctx.tenantA.tenantId);
        const id = ctx.projects.inProgressA;
        const url = `/platform/projects/${id}`;
        const read = async (path = url) => {
          const result = await ctx.app.inject({ method: 'GET', url: path, headers });
          expect(result.statusCode).toBe(200);
          return result.json();
        };
        const stats = `/platform/home/price-stats?tenantId=${ctx.tenantA.tenantId}&historyPage=1`;
        const update = (cost: number) => ctx.app.inject({
          method: 'PATCH', url: `/company/projects/${id}`, headers: company, payload: { cost },
        });
        const save = (reviewVersion: string, data: Record<string, number>, auth = headers) => ctx.app.inject({
          method: 'POST', url: url + '/fees', headers: auth,
          payload: { kind: 'billing', reviewVersion, note: '测试-内部核价', ...data },
        });
        expect((await save((await read()).reviewVersion, { amount: 150000 })).statusCode).toBe(200);
        const before = await read();
        expect((await read(stats + '&billing=review')).items).toContainEqual(expect.objectContaining({
          id, approvedCost: null, totalFee: '1500.00', remaining: null,
        }));
        expect((await save(before.reviewVersion, { approvedCost: 100000 }, company)).statusCode).toBe(403);
        expect((await save(before.reviewVersion, { approvedCost: 100000 })).statusCode).toBe(200);
        const priced = await read();
        expect(priced.priceReviewRequired).toBe(false);
        expect((await update(150000)).statusCode).toBe(200);
        expect((await save(priced.reviewVersion, { approvedCost: 150000 })).statusCode).toBe(409);
        const changed = await read();
        expect(changed).toMatchObject({ cost: '1500.00', approvedCost: '1000.00', priceReviewRequired: true });
        expect((await save(changed.reviewVersion, { approvedCost: 100000 })).statusCode).toBe(200);
        expect((await read()).priceReviewRequired).toBe(false);
        expect((await update(170001)).statusCode).toBe(200);
        expect((await save((await read()).reviewVersion, { approvedCost: 170001 })).statusCode).toBe(200);
        const final = await read();
        expect(final.fees[0]).toMatchObject({ kind: 'approved', amount: '1700.01', previousAmount: '1000.00' });
        const totals = await read(stats + '&billing=below');
        expect(totals.summary).toMatchObject({ remaining: '200.01', totalAllCost: '1500.00', review: 0 });
        expect(totals.history.total).toBe(1);
        const companyView = await ctx.app.inject({ method: 'GET', url: `/company/projects/${id}/prices`, headers: company });
        expect(companyView.json().fees.map((row: { note: string | null }) => row.note)).toEqual([null, null, null]);
        expect((await save(final.reviewVersion, { approvedCost: 0, amount: 0 })).statusCode).toBe(200);
        expect((await read(stats + '&billing=matched')).items).toContainEqual(expect.objectContaining({
          id, approvedCost: '0.00', totalFee: '0.00', remaining: '0.00',
        }));
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('按每期未收余额划分账龄，承诺按真实收退核销，换约、催收和账目变动保留历史', async () => {
      const ctx = await setup(config, 'fee_promises');
      try {
        const id = ctx.projects.inProgressA;
        const headers = bearer(ctx.tokens.platform);
        const company = tenantHeaders(ctx.tokens.companyAdmin, ctx.tenantA.tenantId);
        const url = `/platform/projects/${id}`;
        const stats = `/platform/home/price-stats?tenantId=${ctx.tenantA.tenantId}&collection=`;
        const home = '/platform/home/overview';
        const read = async (path = url) => {
          const result = await ctx.app.inject({ method: 'GET', url: path, headers });
          expect(result.statusCode).toBe(200);
          return result.json();
        };
        const save = (version: string, data: Record<string, unknown>, auth = headers) =>
          ctx.app.inject({ method: 'POST', url: url+'/fees', headers: auth,
            payload: { reviewVersion: version, note: '测试-分期催收', ...data } });
        const initial = await read();
        const today = initial.account.today;
        const day = (offset: number) => new Date(Date.parse(today)+offset*86400000).toISOString().slice(0,10);
        const terms = [-91,-90,-61,-60,-31,-30,-1,0,7,8].map((offset) => ({ dueDate: day(offset), amount: 10000 }));
        expect((await save(initial.reviewVersion, { kind: 'billing', terms, approvedCost: 100000, amount: 2601 })).statusCode).toBe(200);
        // 模拟昨天登记承诺，核价与初始账期应早于承诺。
        await ctx.db.query("UPDATE project_fee_records SET created_at=created_at-interval '2 days' WHERE project_id=$1",[id]);
        const first = await read();
        const before = await read(stats+'outstanding');
        expect(before.analysis.aging).toEqual({
          notDue: { count: 1, amount: '300.00' }, age30: { count: 1, amount: '200.00' },
          age60: { count: 1, amount: '200.00' }, age90: { count: 1, amount: '200.00' },
          over90: { count: 1, amount: '73.99' },
        });
        expect(before.analysis).toMatchObject({ remaining: '973.99', overdue: '673.99', upcoming: '100.00', dueToday: '100.00' });
        const inMonth = terms.filter((t) => t.dueDate.slice(0,7) === today.slice(0,7)).length;
        expect(before.analysis.monthDue).toBe((inMonth*100).toFixed(2));
        expect(before.analysis.monthLeft).toBe(before.analysis.monthDue);
        expect(before.analysis.nextMonth).toBe(((3-terms.slice(-3).filter((t) => t.dueDate.slice(0,7) === today.slice(0,7)).length)*100).toFixed(2));
        const range = await read(stats+'over90');
        expect(range.items[0]).toMatchObject({ id, rangeAmount: '73.99', remaining: '973.99' });
        expect(range.analysis).toEqual(before.analysis);
        expect((await read(stats+'chase')).total).toBe(1);
        const next = (item: typeof first) => ({ kind: 'contact', asOf: today,
          revision: item.account.contacts[0]?.id ?? null, reviewOn: day(1) });
        const promise = { on: today, amount: 15001 };
        const contact = { ...next(first), promise };
        expect((await save(first.reviewVersion,contact,company)).statusCode).toBe(403);
        expect((await ctx.app.inject({ method: 'GET', url: stats+'broken', headers: company })).statusCode).toBe(403);
        expect((await save(first.reviewVersion,{ ...contact, reviewOn: undefined })).statusCode).toBe(400);
        expect((await save(first.reviewVersion,{ ...contact, promise: { ...promise, amount: 97400 } })).statusCode).toBe(409);
        expect((await save(first.reviewVersion,{ ...contact, promise: { ...promise, on: day(-1) } })).statusCode).toBe(409);
        const writes = await Promise.all([save(first.reviewVersion,contact),save(first.reviewVersion,contact)]);
        expect(writes.map((r) => r.statusCode).sort()).toEqual([200,409]);
        const promised = await read();
        expect(promised.fees).toEqual(first.fees);
        expect(promised.account).toMatchObject({ promiseOn: today, promiseState: 'pending', promiseLeft: '150.01' });
        expect((await read(stats+'chase')).total).toBe(0);
        expect((await read(stats+'promised')).summary.monthNet).toBe('0.00');
        expect((await read(home)).broken).toBe(0);
        const receive = { kind: 'receipt', occurredOn: today, amount: 10000 };
        expect((await save(promised.reviewVersion,receive)).statusCode).toBe(200);
        const partial = await read();
        expect(partial.account).toMatchObject({ promiseState: 'partial', promiseLeft: '50.01' });
        expect((await read(stats+'over90')).total).toBe(0);
        expect((await read(stats+'age90')).items[0].rangeAmount).toBe('173.99');
        const refund = { kind: 'refund', occurredOn: today, amount: 2000, refundOf: partial.fees[0].id };
        expect((await save(partial.reviewVersion,refund)).statusCode).toBe(200);
        await ctx.db.query("UPDATE project_fee_contacts SET promise_on=$2,review_on=$3,created_at=created_at-interval '1 day' WHERE project_id=$1",
          [id,day(-1),today]);
        const late = await read();
        expect(late.account).toMatchObject({ promiseLeft: '70.01', promiseState: 'broken' });
        const missed = await read(stats+'broken');
        expect(missed.total).toBe(1);
        expect(missed.analysis).toMatchObject({ promised: '150.01', promiseLeft: '70.01', broken: '70.01' });
        expect((await read(home)).broken).toBe(missed.total);
        expect((await read(home)).brokenDue).toBe(1);
        expect((await read(stats+'chase')).total).toBe(1);
        expect((await save(late.reviewVersion,next(late))).statusCode).toBe(200);
        const reminded = await read();
        expect(reminded.account.promiseLeft).toBe('70.01');
        expect((await read(stats+'chase')).total).toBe(0);
        expect((await read(home)).brokenDue).toBe(0);
        expect((await read(stats+'review')).total).toBe(0);
        expect((await save(reminded.reviewVersion,{ ...receive, amount: 7001 })).statusCode).toBe(200);
        const paid = await read();
        expect(paid.account.contacts[1].promiseState).toBe('paidLate');
        expect(paid.account.reviewOn).toBeNull();
        expect((await read(home)).broken).toBe(0);
        expect((await save(paid.reviewVersion,{ ...refund, refundOf: paid.fees[0].id })).statusCode).toBe(200);
        const reopened = await read();
        expect(reopened.account.promiseOn).toBeNull();
        expect((await read(stats+'chase')).total).toBe(1);
        expect((await save(reopened.reviewVersion,{ ...next(reopened), promise })).statusCode).toBe(200);
        const renew = await read();
        expect((await save(renew.reviewVersion,{ ...next(renew), promise: { on: day(3), amount: 11000 } })).statusCode).toBe(200);
        const changed = await read();
        expect(changed.account.contacts[1].promiseState).toBe('replaced');
        expect((await read(stats+'promised')).analysis.promised).toBe('110.00');
        expect((await save(changed.reviewVersion,{ ...next(changed), withdrawPromise: true })).statusCode).toBe(200);
        const withdrawn = await read();
        expect(withdrawn.account.contacts[1].promiseState).toBe('withdrawn');
        expect(withdrawn.account.promiseOn).toBeNull();
        expect((await save(withdrawn.reviewVersion,{ ...next(withdrawn), promise })).statusCode).toBe(200);
        expect((await save(withdrawn.reviewVersion,{ kind: 'billing', amount: 95000 })).statusCode).toBe(200);
        const adjusted = await read();
        expect(adjusted.account.contacts[0]).toMatchObject({ promiseState: 'changed', promisePaid: '0.00' });
        expect(adjusted.account.promiseOn).toBeNull();
        const monthly = (await read(stats+'month')).analysis;
        expect(Number(monthly.monthLeft)+Number(monthly.monthSettled)).toBe(inMonth*100);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('应收跟进按期核销，部分到账保留约定，结清后退款重算且不恢复旧约定，对账只限平台', async () => {
      const ctx = await setup(config, 'fee_contacts');
      try {
        const id = ctx.projects.inProgressA;
        const headers = bearer(ctx.tokens.platform);
        const company = tenantHeaders(ctx.tokens.companyAdmin, ctx.tenantA.tenantId);
        const url = `/platform/projects/${id}`;
        const stats = `/platform/home/price-stats?tenantId=${ctx.tenantA.tenantId}&collection=`;
        const read = async (path = url) => {
          const result = await ctx.app.inject({ method: 'GET', url: path, headers });
          expect(result.statusCode).toBe(200);
          return result.json();
        };
        const save = (reviewVersion: string, data: Record<string, unknown>, auth = headers) =>
          ctx.app.inject({ method: 'POST', url: url+'/fees', headers: auth,
            payload: { reviewVersion, note: '测试-客户对账', ...data } });
        const first = await read();
        const today = first.account.today;
        const plan = { kind: 'billing', approvedCost: 1000000, terms: [
          { dueDate: '2000-01-01', amount: 400000 }, { dueDate: today, amount: 600000 },
        ] };
        expect((await save(first.reviewVersion, plan)).statusCode).toBe(200);
        const planned = await read();
        const receipt = { kind: 'receipt', occurredOn: today, amount: 300000 };
        expect((await save(planned.reviewVersion, receipt)).statusCode).toBe(200);
        const before = await read();
        const overdue = await read(stats+'overdue');
        expect(overdue.summary).toMatchObject({
          overdueAmount: '1000.00', remaining: '7000.00', monthApproved: '10000.00',
          monthDue: '6000.00', monthNet: '3000.00', dueToday: '6000.00',
        });
        expect((await read(stats+'today')).items[0]).toMatchObject({ id, nextAmount: '1000.00', dueToday: '6000.00' });
        expect((await read(stats+'upcoming')).total).toBe(0);
        expect((await ctx.app.inject({ method: 'GET', url: stats+'today', headers: company })).statusCode).toBe(403);
        const follow = { kind: 'contact', asOf: today, revision: null, reviewOn: '2099-01-01' };
        const version = before.reviewVersion;
        expect((await save(version, follow, company)).statusCode).toBe(403);
        expect((await save(version, { ...follow, amount: 10 })).statusCode).toBe(400);
        expect((await save(version, { ...follow, reviewOn: today })).statusCode).toBe(409);
        expect((await Promise.all([save(version,follow),save(version,follow)])).map(r => r.statusCode).sort()).toEqual([200,409]);
        const contacted = await read();
        expect(contacted.fees).toEqual(before.fees);
        expect(contacted.reviewVersion).toBe(version);
        expect(contacted.account.contacts[0]).toMatchObject({ remaining: '7000.00', overdue: '1000.00', reviewOn: follow.reviewOn });
        expect((await read(stats+'scheduled')).total).toBe(1);
        expect((await save(version,receipt)).statusCode).toBe(200);
        const partial = await read();
        expect(partial.account.reviewOn).toBe(follow.reviewOn);
        expect(partial.account.overdue).toBe('0.00');
        expect((await save(version, { ...follow, revision: contacted.account.contacts[0].id })).statusCode).toBe(409);
        expect((await save(partial.reviewVersion, { ...receipt, amount: 400000 })).statusCode).toBe(200);
        const paid = await read();
        expect(paid.account).toMatchObject({ settled: true, reviewOn: null, checked: false });
        expect((await read(stats+'outstanding')).total).toBe(0);
        expect((await read(stats+'settled')).items[0].id).toBe(id);
        const check = { kind: 'contact', asOf: today, revision: contacted.account.contacts[0].id };
        expect((await save(paid.reviewVersion, { ...follow, revision: check.revision })).statusCode).toBe(409);
        expect((await save(paid.reviewVersion, check)).statusCode).toBe(200);
        expect((await read(stats+'checked')).total).toBe(1);
        expect((await save(paid.reviewVersion, { kind: 'refund', occurredOn: today, amount: 30000, refundOf: paid.fees[0].id })).statusCode).toBe(200);
        const reopened = await read();
        expect(reopened.account).toMatchObject({ settled: false, checked: false, reviewOn: null, remaining: '300.00' });
        expect(reopened.account.contacts).toHaveLength(2);
        expect((await read(stats+'today')).summary).toMatchObject({ monthNet: '9700.00', dueToday: '300.00' });
        const visible = await ctx.app.inject({ method: 'GET', url: `/company/projects/${id}/prices`, headers: company });
        expect(visible.statusCode).toBe(200);
        expect(visible.json()).not.toHaveProperty('account');
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('平台逐笔收退、跨期核销、调账和逾期统计一致，公司端不暴露流水', async () => {
      const ctx = await setup(config, 'fee_ledger');
      try {
        const id = ctx.projects.inProgressA;
        const headers = bearer(ctx.tokens.platform);
        const company = tenantHeaders(ctx.tokens.companyAdmin, ctx.tenantA.tenantId);
        const url = `/platform/projects/${id}`;
        const stats = `/platform/home/price-stats?tenantId=${ctx.tenantA.tenantId}&historyPage=1&pageSize=1`;
        const read = async (path = url) => {
          const result = await ctx.app.inject({ method: 'GET', url: path, headers });
          expect(result.statusCode).toBe(200);
          return result.json();
        };
        const save = (reviewVersion: string, data: Record<string, unknown>, auth = headers) =>
          ctx.app.inject({ method: 'POST', url: url+'/fees', headers: auth,
            payload: { reviewVersion, note: '测试-账期流水', ...data } });
        const first = await read();
        const plan = { kind: 'billing', approvedCost: 100000, terms: [
          { dueDate: '2001-02-01', amount: 40000 }, { dueDate: '2099-01-01', amount: 60000 },
        ] };
        expect((await save(first.reviewVersion, plan, company)).statusCode).toBe(403);
        expect((await save(first.reviewVersion, { ...plan, approvedCost: 99999 })).statusCode).toBe(409);
        expect((await save(first.reviewVersion, plan)).statusCode).toBe(200);
        const planned = await read();
        expect(planned.collectedFee).toBeNull();
        expect((await save(planned.reviewVersion, { kind: 'billing', terms: [
          { dueDate: '2001-02-01', amount: 40000 }, { dueDate: '2001-02-01', amount: 60000 },
        ] })).statusCode).toBe(409);
        expect(planned.account.terms).toMatchObject([
          { remaining: '400.00', overdue: true }, { remaining: '600.00', overdue: false },
        ]);
        expect((await read(stats+'&billing=overdue')).summary).toMatchObject({
          overdueAmount: '400.00', remaining: '1000.00', overdue: 1,
        });
        const overviewUrl = '/platform/home/overview';
        const dashboard = await read(overviewUrl);
        expect(dashboard.overdueAmount).toBe('400.00');
        expect(dashboard.overdue).toBe(1);
        expect(dashboard.trend[5].approved).toBe('1000.00');
        const receipt = { kind: 'receipt', occurredOn: '2001-03-01', amount: 65001 };
        expect((await save(planned.reviewVersion, receipt, company)).statusCode).toBe(403);
        expect((await save(planned.reviewVersion, { ...receipt, amount: 0 })).statusCode).toBe(400);
        expect((await save(planned.reviewVersion, { ...receipt, occurredOn: '9999-01-01' })).statusCode).toBe(409);
        expect((await save(planned.reviewVersion, { ...receipt, status: 'closed' })).statusCode).toBe(400);
        const concurrent = await Promise.all([save(planned.reviewVersion, receipt), save(planned.reviewVersion, receipt)]);
        expect(concurrent.map((item) => item.statusCode).sort()).toEqual([200,409]);
        const paid = await read();
        expect(paid.collectedFee).toBe('650.01');
        const afterReceipt = await read(overviewUrl);
        expect(afterReceipt.overdue).toBe(0);
        expect(Number(afterReceipt.trend[5].net)).toBe(0);
        expect(paid.account.terms).toMatchObject([{ remaining: '0.00', overdue: false }, { remaining: '349.99' }]);
        expect((await read(stats+'&billing=overdue')).total).toBe(0);
        const refund = { kind: 'refund', occurredOn: '2001-03-02', amount: 30000, refundOf: paid.fees[0].id };
        expect((await save(paid.reviewVersion, refund, company)).statusCode).toBe(403);
        for (const invalid of [{ refundOf: null }, { refundOf: ctx.projects.activeB }, { amount: 65002 }, { occurredOn: '2001-02-28' }]) {
          expect((await save(paid.reviewVersion, { ...refund, ...invalid })).statusCode).toBe(409);
        }
        expect((await save(paid.reviewVersion, refund)).statusCode).toBe(200);
        const reopened = await read();
        expect(reopened.account.terms).toMatchObject([{ remaining: '49.99', overdue: true }, { remaining: '600.00' }]);
        expect(reopened.account.refundSources).toMatchObject([{ available: '350.01' }]);
        expect(reopened.fees[0]).toMatchObject({ operation: 'refund', delta: '-300.00', amount: '350.01', refundOf: refund.refundOf });
        const period = await read(stats+'&from=2001-03-01&to=2001-03-02');
        expect(period.history).toMatchObject({ total: 2, received: '650.01', refunded: '300.00', net: '350.01', adjusted: '0.00' });
        expect(period.history.items).toMatchObject([{
          projectId: id, operation: 'refund', sourceDate: '2001-03-01', sourceAmount: '650.01', sourceNote: '测试-账期流水',
        }]);
        const companies = await read(`/platform/home/price-stats?tenantId=${ctx.tenantA.tenantId}&companyPage=1`);
        expect(companies.byCompany[0]).toMatchObject({ totalAllCost: '350.01', remaining: '649.99', overdueAmount: '49.99' });
        expect((await save(reopened.reviewVersion, { kind: 'billing', approvedCost: 20000 })).statusCode).toBe(409);
        expect((await save(reopened.reviewVersion, { kind: 'billing', amount: 100002 })).statusCode).toBe(200);
        const adjusted = await read();
        expect(adjusted.account.terms).toMatchObject([{ remaining: '0.00' }, { remaining: '0.00' }]);
        expect((await read(stats)).history.adjusted).toBe('650.01');
        expect((await save(adjusted.reviewVersion, { ...refund, amount: 35002 })).statusCode).toBe(409);
        expect((await save(adjusted.reviewVersion, { ...refund, refundOf: null, amount: 65001 })).statusCode).toBe(200);
        const latest = await read();
        expect((await save(latest.reviewVersion, { kind: 'billing', terms: [] })).statusCode).toBe(200);
        const cleared = await read();
        expect(cleared.account.terms).toEqual([]);
        expect((await save(latest.reviewVersion, receipt)).statusCode).toBe(409);
        expect((await read(stats + '&billing=overdue')).total).toBe(0);
        expect(cleared.status).toBe('in_progress');
        expect(cleared.collectedFee).toBe('350.01');
        const visible = await ctx.app.inject({ method: 'GET', url: `/company/projects/${id}/prices`, headers: company });
        expect(visible.statusCode).toBe(200);
        expect(visible.json().fees).toMatchObject([{ kind: 'approved', note: null }]);
        expect(visible.json()).not.toHaveProperty('account');
        await ctx.db.query('UPDATE tenants SET is_active=false WHERE id=$1', [ctx.tenantA.tenantId]);
        expect((await save(cleared.reviewVersion, receipt)).statusCode).toBe(409);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('收费留痕保护：主管理员不能单删或批量删除已登记收费的办结项目', async () => {
      const ctx = await setup(config, 'protect_billing');
      try {
        const platform = bearer(ctx.tokens.platform);
        const owner = tenantHeaders(ctx.tokens.companyAdmin, ctx.tenantA.tenantId);
        const user = tenantHeaders(ctx.tokens.companyUser, ctx.tenantA.tenantId);
        const id = ctx.projects.closedA;
        const url = `/company/projects/${id}`;
        const platformUrl = `/platform/projects/${id}`;
        const before = await ctx.app.inject({ method: 'GET', url: platformUrl, headers: platform });
        const bill = await ctx.app.inject({
          method: 'POST',
          url: platformUrl + '/fees',
          headers: platform,
          payload: {
            kind: 'billing', amount: 310, feePerDay: null, note: '测试-办结后登记',
            reviewVersion: before.json<{ reviewVersion: string }>().reviewVersion,
          },
        });
        expect(bill.statusCode).toBe(200);
        const forbidden = await ctx.app.inject({ method: 'DELETE', url, headers: user });
        expect(forbidden.statusCode).toBe(403);
        const single = await ctx.app.inject({ method: 'DELETE', url, headers: owner });
        expect(single.statusCode).toBe(409);
        expect(single.json().code).toBe('PROJECT_DELETE_NOT_ALLOWED');
        const batch = await ctx.app.inject({
          method: 'POST', url: '/company/projects/batch-delete', headers: owner, payload: { ids: [id] },
        });
        expect(batch.json().results).toEqual([
          { id, ok: false, code: 'PROJECT_DELETE_NOT_ALLOWED', message: '项目已有平台收费登记，不能删除' },
        ]);
        const detail = await ctx.app.inject({ method: 'GET', url, headers: owner });
        expect(detail.json().canDelete).toBe(false);
        const list = await ctx.app.inject({ method: 'GET', url: '/company/projects?status=closed', headers: owner });
        expect(list.json().items).toContainEqual(expect.objectContaining({ id, canDelete: false }));
        const after = await ctx.app.inject({ method: 'GET', url: platformUrl, headers: platform });
        expect(after.json().collectedFee).toBe('3.10');
        expect(after.json().fees[0].kind).toBe('billing');
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('公司驳回结束申请，平台登记累计实收，历史费用、过期和越权保护不变', async () => {
      const ctx = await setup(config, 'pricing');
      try {
        const platform = bearer(ctx.tokens.platform);
        const company = tenantHeaders(ctx.tokens.companyAdmin, ctx.tenantA.tenantId);
        const plain = tenantHeaders(ctx.tokens.companyUser, ctx.tenantA.tenantId);
        const id = ctx.projects.quotedA;
        const url = `/platform/projects/${id}`;
        const prices = `/company/projects/${id}/prices`;
        const decision = `/platform/project-approvals/${id}/decision`;
        const read = async () => {
          const res = await ctx.app.inject({ method: 'GET', url, headers: platform });
          expect(res.statusCode).toBe(200);
          return res.json<{ reviewVersion: string; approvedCost: string | null; fees: {kind: string}[] }>();
        };
        const post = (path: string, headers: Record<string, string>, payload: Record<string, unknown>) =>
          ctx.app.inject({ method: 'POST', url: path, headers, payload });
        const get = async (url: string) => {
          const response = await ctx.app.inject({ method: 'GET', url, headers: platform });
          expect(response.statusCode).toBe(200);
          return response.json();
        };
        // 历史记录包含报价、回价和核准价，停用旧接口后仍可核查。
        await ctx.db.query(
          `UPDATE projects SET approved_cost=99.99 WHERE id=$1`, [id],
        );
        await ctx.db.query(
          `INSERT INTO project_fee_records (tenant_id, project_id, kind, amount, actor_user_id, created_at)
           VALUES ($1,$2,'platform_offer',123.45,$3,now()-interval '3 days'),
                  ($1,$2,'company_offer',99.99,$4,now()-interval '2 days'),
                  ($1,$2,'approved',99.99,$3,now()-interval '1 day')`,
          [ctx.tenantA.tenantId, id, ctx.fixture.users.platformAdmin.id, ctx.fixture.tenantA.ownerUserId],
        );
        const offer = { kind: 'offer', amount: 12345, reviewVersion: (await read()).reviewVersion };
        expect((await post(url + '/fees', company, offer)).statusCode).toBe(403);
        expect((await post(url + '/fees', platform, offer)).statusCode).toBe(400);
        expect((await post(prices, company, { amount: 9999, reviewVersion: offer.reviewVersion })).statusCode).toBe(404);
        const transition = `/company/projects/${id}/transitions`;
        expect((await post(transition, plain, { to: 'closing' })).statusCode).toBe(403);
        const other = `/company/projects/${ctx.projects.activeB}/transitions`;
        expect((await post(other, company, { to: 'closing' })).statusCode).toBe(404);
        expect((await post(transition, company, { to: 'closing' })).statusCode).toBe(200);
        expect((await post(transition, company, { to: 'in_progress' })).statusCode).toBe(200);
        const approved = await read();
        expect(approved).toMatchObject({ approvedCost: '99.99', status: 'in_progress' });
        const bill = { kind: 'billing', amount: 0, feePerDay: 125, note: '测试-首次核对',
          reviewVersion: approved.reviewVersion };
        expect((await post(url + '/fees', company, bill)).statusCode).toBe(403);
        expect((await post(url + '/fees', platform, { ...bill, amount: -1 })).statusCode).toBe(400);
        expect((await post(url + '/fees', platform, bill)).statusCode).toBe(200);
        expect((await post(url + '/fees', platform, bill)).statusCode).toBe(409);
        for (const amount of [300, 310]) {
          const entry = { ...bill, amount, reviewVersion: (await read()).reviewVersion };
          expect((await post(url + '/fees', platform, entry)).statusCode).toBe(200);
        }
        expect((await read()).fees.map((f) => f.kind)).toEqual([
          'billing', 'billing', 'billing', 'approved', 'company_offer', 'platform_offer',
        ]);
        const records = `/platform/home/price-stats?tenantId=${ctx.tenantA.tenantId}&historyPage=1&pageSize=2`;
        const history = await get(records);
        expect(history.history.total).toBe(3);
        expect(history.history.items).toMatchObject([
          { previousAmount: '3.00', amount: '3.10' }, { previousAmount: '0.00', amount: '3.00' },
        ]);
        expect(history.summary.totalAllCost).toBe('3.10');
        expect((await get(records + '&from=2099-01-01')).history.total).toBe(0);
        expect((await get(records + '&billing=above')).history.total).toBe(0);
        expect((await get(records.replace(ctx.tenantA.tenantId, ctx.tenantB.tenantId))).history.total).toBe(0);
        const reversed = await ctx.app.inject({
          method: 'GET', url: records + '&from=2026-02-01&to=2026-01-31', headers: platform,
        });
        expect(reversed.statusCode).toBe(400);
        const companyHistory = await ctx.app.inject({ method: 'GET', url: prices, headers: company });
        expect(companyHistory.json<{fees: {kind: string}[]}>().fees.map((f) => f.kind))
          .toEqual(['approved', 'company_offer', 'platform_offer']);
        const totals = await ctx.app.inject({
          method: 'GET', url: `/platform/home/price-stats?tenantId=${ctx.tenantA.tenantId}&pageSize=1`, headers: platform,
        });
        expect(totals.json()).toMatchObject({
          summary: { totalCost: '99.99', totalAllCost: '3.10', approvedCount: 1, collectedCount: 1 },
        });
        const tenant = await ctx.app.inject({
          method: 'GET', url: `/platform/tenants/${ctx.tenantA.tenantId}`, headers: platform,
        });
        expect(tenant.json()).toMatchObject({ totalFee: '3.10' });

        expect((await post(transition, company, { to: 'closing' })).statusCode).toBe(200);
        const close = { queue: 'close', action: 'approve', reviewVersion: (await read()).reviewVersion };
        expect((await post(decision, platform, close)).statusCode).toBe(404);
        expect(await read()).toMatchObject({ status: 'closing' });
        const competing = await Promise.all([
          post(transition, company, { to: 'closed' }),
          post(transition, company, { to: 'closed' }),
        ]);
        expect(competing.map((r) => r.statusCode).sort()).toEqual([200, 409]);
        const events = await ctx.db.query<{ total: number }>(
          `SELECT COUNT(*)::int AS total FROM project_status_events
           WHERE project_id=$1 AND from_status='closing' AND to_status='closed'`, [id],
        );
        expect(events.rows[0]?.total).toBe(1);
        expect((await post(transition, company, { to: 'pending_approval' })).statusCode).toBe(400);
        expect((await post(transition, company, { to: 'in_progress' })).statusCode).toBe(200);
        expect((await get(records)).summary).toMatchObject({
          totalAllCost: '3.10', pairedCount: 1, totalCost: '99.99',
        });
        expect((await post(transition, company, { to: 'closing' })).statusCode).toBe(200);
        expect((await post(decision, platform, { ...close, action: 'reject', reason: '测试-不允许' })).statusCode).toBe(404);
        expect((await post(transition, company, { to: 'in_progress', reason: '测试-资料待补' })).statusCode).toBe(200);
        expect(await read()).toMatchObject({ approvedCost: '99.99', collectedFee: '3.10', status: 'in_progress' });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('平台不能通过旧链接或公司接口审批、变更状态，收费参数不得夹带状态', async () => {
      const ctx = await setup(config, 'company_only');
      try {
        const headers = bearer(ctx.tokens.platform);
        const snapshot = async () => (await ctx.db.query(
          'SELECT id, status, review_version, cost, collected_fee FROM projects ORDER BY id',
        )).rows;
        const before = await snapshot();
        for (const path of ['tasks', '?queue=new', '?queue=price', '?queue=close']) {
          const url = '/platform/project-approvals' + (path === 'tasks' ? '/tasks' : path);
          expect((await ctx.app.inject({ url, headers })).statusCode).toBe(404);
        }
        for (const [id, queue, action, to] of [
          [ctx.projects.activeA, 'new', 'approve', 'in_progress'],
          [ctx.projects.activeB, 'new', 'negotiate', 'negotiating'],
          [ctx.projects.quotedA, 'price', 'approve', 'in_progress'],
          [ctx.projects.inProgressA, 'close', 'approve', 'closing'],
          [ctx.projects.closingA, 'close', 'approve', 'closed'],
          [ctx.projects.closingA, 'close', 'reject', 'in_progress'],
          [ctx.projects.closedA, 'new', 'approve', 'in_progress'],
        ] as const) {
          const decision = await ctx.app.inject({
            method: 'POST', url: `/platform/project-approvals/${id}/decision`,
            headers, payload: { queue, action, reason: '测试-越权（演示）' },
          });
          expect(decision.statusCode).toBe(404);
          const transition = await ctx.app.inject({
            method: 'POST', url: `/company/projects/${id}/transitions`,
            headers: tenantHeaders(ctx.tokens.platform, ctx.tenantA.tenantId), payload: { to },
          });
          expect(transition.statusCode).toBe(403);
        }
        const url = `/platform/projects/${ctx.projects.inProgressA}`;
        const detail = await ctx.app.inject({ url, headers });
        const invalid = await ctx.app.inject({
          method: 'POST', url: url + '/fees', headers,
          payload: {
            kind: 'billing', amount: 10, feePerDay: null, reviewVersion: detail.json().reviewVersion,
            note: '测试-非法字段', status: 'closed',
          },
        });
        expect(invalid.statusCode).toBe(400);
        expect(await snapshot()).toEqual(before);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);
  });
});
