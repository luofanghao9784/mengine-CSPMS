/**
 * F-96g3（CSP-249）监理费进度款更新接口与总览读出的集成用例。
 *
 * 本机没有数据库时由 `registerDatabaseSuite` 明确跳过；CI 用真实库执行。
 * 所有造数名称以「（测试）」开头。
 */

import { randomUUID } from 'node:crypto';

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import type { Db } from '../data/db.ts';
import { createDb } from '../data/db.ts';
import { createParty } from '../data/parties.ts';
import { addProjectMember } from '../data/project-members.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import {
  createProject,
  findProjectById,
  SUPERVISION_FEE_PROGRESS_MAX,
} from '../data/projects.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import {
  addTenantMember,
  findRoleIdByCode,
  provisionTenantOwnerMember,
} from '../data/tenant-members.ts';
import { createTenant } from '../data/tenants.ts';
import { createUser, setUserActive } from '../data/users.ts';
import type { ProjectStatus } from '../data/types.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  DATABASE_INTEGRATION_TIMEOUT_MS,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
import { ACCESS_TEST_PASSWORD, loginToken } from './access-test-seed.ts';

const ALL_TENANT_PERMISSIONS: readonly string[] = [...TENANT_PERMISSION_CODES];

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

interface Fixture {
  readonly tenantAId: string;
  readonly tenantBId: string;
  readonly adminAToken: string;
  readonly adminBToken: string;
  readonly plainToken: string;
  readonly readonlyToken: string;
  readonly specialToken: string;
  readonly externalToken: string;
  readonly inactiveToken: string;
  readonly projectInProgressId: string;
  readonly projectClosedId: string;
  readonly projectWithoutValueId: string;
  readonly tenantBProjectId: string;
}

interface TestContext {
  readonly schema: string;
  readonly db: Db;
  readonly app: Awaited<ReturnType<typeof buildApp>>['app'];
  readonly fixture: Fixture;
  close(): Promise<void>;
}

interface OverviewProjectBody {
  readonly id: string;
  readonly supervisionFeeProgress: string | null;
  readonly contractAmount: null;
  readonly pendingMetrics: readonly string[];
}

interface OverviewBody {
  readonly projects: readonly OverviewProjectBody[];
}

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  return url;
}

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
    if (loaded === null) throw new Error('（测试）项目不存在');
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
    throw new Error(`（测试）无法推进到目标状态 ${target}，当前 ${final?.status ?? 'missing'}`);
  }
}

async function setup(
  config: DatabaseSuite['config'],
  suffix: string,
  options: { readonly logSink?: { readonly write: (chunk: string) => void } } = {},
): Promise<TestContext> {
  const schema = `${config.schema}_${suffix}`;
  const url = await migrateFreshSchema(config.migrationUrl, schema);
  const db = createDb(url);
  const handle = buildApp({ env: BASE_ENV, db, sink: options.logSink ?? { write: () => {} } });
  await handle.app.ready();

  const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
  const adminRoleId = await findRoleIdByCode(db, 'company_admin');
  const userRoleId = await findRoleIdByCode(db, 'company_user');
  const readonlyRoleId = await findRoleIdByCode(db, 'company_readonly');
  const specialRoleId = await findRoleIdByCode(db, 'company_special');

  const addUser = (displayName: string) =>
    createUser(db, { phone: nextUniqueTestPhone(), displayName, passwordHash });

  const adminAUser = await addUser('（测试）监理费管理员甲');
  const adminBUser = await addUser('（测试）监理费管理员乙');
  const plainUser = await addUser('（测试）监理费普通用户');
  const readonlyUser = await addUser('（测试）监理费只读用户');
  const specialUser = await addUser('（测试）监理费特殊用户');
  const externalUser = await addUser('（测试）监理费外部联系人');
  const inactiveUser = await addUser('（测试）监理费停用用户');

  const tenantA = await createTenant(db, `（测试）监理费公司甲-${Date.now()}`);
  const adminA = await provisionTenantOwnerMember(db, {
    tenantId: tenantA.id,
    userId: adminAUser.id,
    adminRoleId,
  });
  const plainMember = await addTenantMember(db, tScope(tenantA.id), {
    userId: plainUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const readonlyMember = await addTenantMember(db, tScope(tenantA.id), {
    userId: readonlyUser.id,
    kind: 'staff',
    roleId: readonlyRoleId,
  });
  const specialMember = await addTenantMember(db, tScope(tenantA.id), {
    userId: specialUser.id,
    kind: 'staff',
    roleId: specialRoleId,
  });
  await addTenantMember(db, tScope(tenantA.id), {
    userId: inactiveUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const externalParty = await createParty(db, tScope(tenantA.id), {
    type: 'contractor',
    name: '（测试）监理费外部单位',
  });
  await addTenantMember(db, tScope(tenantA.id), {
    userId: externalUser.id,
    kind: 'external',
    partyId: externalParty.id,
  });

  const projectInProgress = await createProject(db, tScope(tenantA.id), {
    code: `（测试）-FEE-进行-${suffix}`,
    name: '（测试）监理费项目-进行中',
    startDate: '2026-01-01',
  });
  const projectClosed = await createProject(db, tScope(tenantA.id), {
    code: `（测试）-FEE-结束-${suffix}`,
    name: '（测试）监理费项目-已结束',
    startDate: '2026-02-01',
  });
  const projectWithoutValue = await createProject(db, tScope(tenantA.id), {
    code: `（测试）-FEE-未填-${suffix}`,
    name: '（测试）监理费项目-未填值',
    startDate: '2026-03-01',
  });

  for (const member of [plainMember, readonlyMember, specialMember]) {
    await addProjectMember(db, pScope(tenantA.id, projectInProgress.id), {
      tenantMemberId: member.id,
      position: 'inspector',
    });
  }

  await advanceTo(db, tenantA.id, projectInProgress.id, adminA.id, 'in_progress');
  await advanceTo(db, tenantA.id, projectClosed.id, adminA.id, 'closed');
  await advanceTo(db, tenantA.id, projectWithoutValue.id, adminA.id, 'in_progress');

  const tenantB = await createTenant(db, `（测试）监理费公司乙-${Date.now() + 1}`);
  const adminB = await provisionTenantOwnerMember(db, {
    tenantId: tenantB.id,
    userId: adminBUser.id,
    adminRoleId,
  });
  const tenantBProject = await createProject(db, tScope(tenantB.id), {
    code: `（测试）-FEE-乙司-${suffix}`,
    name: '（测试）监理费项目-乙公司',
    startDate: '2026-04-01',
  });
  await advanceTo(db, tenantB.id, tenantBProject.id, adminB.id, 'in_progress');

  const adminAToken = await loginToken(handle.app, adminAUser.phone);
  const adminBToken = await loginToken(handle.app, adminBUser.phone);
  const plainToken = await loginToken(handle.app, plainUser.phone);
  const readonlyToken = await loginToken(handle.app, readonlyUser.phone);
  const specialToken = await loginToken(handle.app, specialUser.phone);
  const externalToken = await loginToken(handle.app, externalUser.phone);
  const inactiveToken = await loginToken(handle.app, inactiveUser.phone);
  // 登录签发令牌后再停用用户账号，验证已发令牌立即失效（而非登录被拒）。
  await setUserActive(db, inactiveUser.id, false);

  return {
    schema,
    db,
    app: handle.app,
    fixture: {
      tenantAId: tenantA.id,
      tenantBId: tenantB.id,
      adminAToken,
      adminBToken,
      plainToken,
      readonlyToken,
      specialToken,
      externalToken,
      inactiveToken,
      projectInProgressId: projectInProgress.id,
      projectClosedId: projectClosed.id,
      projectWithoutValueId: projectWithoutValue.id,
      tenantBProjectId: tenantBProject.id,
    },
    async close() {
      await handle.app.close();
      await handle.database.close();
      await db.close();
      await dropSchema(config.migrationUrl, schema);
    },
  };
}

function auth(token: string, tenantId: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId };
}

function feePath(projectId: string): string {
  return `/company/projects/${projectId}/supervision-fee-progress`;
}

async function storedFee(db: Db, tenantId: string, projectId: string): Promise<string | null> {
  const result = await db.query<{ value: string | null }>(
    `SELECT supervision_fee_progress::text AS value
     FROM projects WHERE tenant_id = $1 AND id = $2`,
    [tenantId, projectId],
  );
  return result.rows[0]?.value ?? null;
}

async function overview(
  app: TestContext['app'],
  token: string,
  tenantId: string,
): Promise<OverviewBody> {
  const response = await app.inject({
    method: 'GET',
    url: '/company/overview?pageSize=50',
    headers: auth(token, tenantId),
  });
  expect(response.statusCode).toBe(200);
  return response.json<OverviewBody>();
}

function projectCard(body: OverviewBody, projectId: string): OverviewProjectBody | undefined {
  return body.projects.find((project) => project.id === projectId);
}

function expectNoSqlOrStack(text: string): void {
  const lower = text.toLowerCase();
  expect(lower).not.toContain('select');
  expect(lower).not.toContain('postgres');
  expect(lower).not.toContain('stack');
}

describe('F-96g3 监理费进度款更新接口与总览读出', () => {
  registerDatabaseSuite('监理费进度款更新与总览', (database: DatabaseSuite) => {
    const { config } = database;

    it('验收1：合法值保存后总览回读一致；上限按列定义；未填的合同金额保持为空', async () => {
      const ctx = await setup(config, 'values');
      try {
        const { tenantAId, adminAToken, projectInProgressId, projectWithoutValueId } = ctx.fixture;
        const headers = auth(adminAToken, tenantAId);

        const patch = (payload: Record<string, unknown>) =>
          ctx.app.inject({ method: 'PATCH', url: feePath(projectInProgressId), headers, payload });

        const first = await patch({ supervisionFeeProgress: 1234.5 });
        expect(first.statusCode).toBe(200);
        expect(first.json()).toEqual({ supervisionFeeProgress: '1234.50' });
        expect(await storedFee(ctx.db, tenantAId, projectInProgressId)).toBe('1234.50');

        const asString = await patch({ supervisionFeeProgress: '1234.5' });
        expect(asString.statusCode).toBe(200);
        expect(asString.json()).toEqual({ supervisionFeeProgress: '1234.50' });

        expect((await patch({ supervisionFeeProgress: 0.5 })).json()).toEqual({
          supervisionFeeProgress: '0.50',
        });
        expect((await patch({ supervisionFeeProgress: 0 })).json()).toEqual({
          supervisionFeeProgress: '0.00',
        });

        const atMax = await patch({ supervisionFeeProgress: SUPERVISION_FEE_PROGRESS_MAX });
        expect(atMax.statusCode).toBe(200);
        expect(atMax.json()).toEqual({ supervisionFeeProgress: SUPERVISION_FEE_PROGRESS_MAX });

        const overMax = await patch({ supervisionFeeProgress: '1000000000000.00' });
        expect(overMax.statusCode).toBe(400);
        expect(overMax.json()).toMatchObject({ code: 'INVALID_REQUEST' });

        // 原始 JSON 数字字面量同样按原文校验：大数不丢精度，超上限被拒。
        const rawAtMax = await ctx.app.inject({
          method: 'PATCH',
          url: feePath(projectInProgressId),
          headers: { ...headers, 'content-type': 'application/json' },
          payload: '{"supervisionFeeProgress":999999999999.99}',
        });
        expect(rawAtMax.statusCode).toBe(200);
        expect(rawAtMax.json()).toEqual({ supervisionFeeProgress: '999999999999.99' });

        const rawOverMax = await ctx.app.inject({
          method: 'PATCH',
          url: feePath(projectInProgressId),
          headers: { ...headers, 'content-type': 'application/json' },
          payload: '{"supervisionFeeProgress":99999999999999.99}',
        });
        expect(rawOverMax.statusCode).toBe(400);
        expect(rawOverMax.json()).toMatchObject({ code: 'INVALID_REQUEST' });
        expect(await storedFee(ctx.db, tenantAId, projectInProgressId)).toBe(
          '999999999999.99',
        );

        // 管理员总览回读与写入一致；未填项目为 null。
        const adminBody = await overview(ctx.app, adminAToken, tenantAId);
        expect(projectCard(adminBody, projectInProgressId)?.supervisionFeeProgress).toBe(
          '999999999999.99',
        );
        expect(projectCard(adminBody, projectWithoutValueId)?.supervisionFeeProgress).toBeNull();

        // 监理费进度款已接入：不再有待接入的 feeProgress 键；未填的合同金额保持为空。
        const card = projectCard(adminBody, projectInProgressId);
        expect(card?.supervisionFeeProgress).toBe('999999999999.99');
        expect(card).not.toHaveProperty('feeProgress');
        expect(card?.contractAmount).toBeNull();
        expect(card?.pendingMetrics).not.toContain('feeProgress');
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('合同与进度款相互独立，汇总跨页、按项目可见范围筛选，并区分未填和零', async () => {
      const ctx = await setup(config, 'contract');
      try {
        const { adminAToken, plainToken, tenantAId, projectInProgressId, projectWithoutValueId,
          projectClosedId, tenantBProjectId } = ctx.fixture;
        const save = (id: string, contractAmount: string | null, token = adminAToken) => ctx.app.inject({
          method: 'PATCH', url: `/company/projects/${id}/contract-amount`,
          headers: auth(token, tenantAId), payload: { contractAmount },
        });
        const totals = async (token: string, query = '') => {
          const response = await ctx.app.inject({
            method: 'GET', url: '/company/overview?pageSize=1' + query, headers: auth(token, tenantAId),
          });
          expect(response.statusCode).toBe(200);
          return response.json<{ summary: { contractCount: number; contractTotal: string | null } }>().summary;
        };
        expect((await save(projectInProgressId, '5', plainToken)).statusCode).toBe(403);
        expect((await save(tenantBProjectId, '1')).statusCode).toBe(404);
        expect((await save(projectClosedId, '2')).statusCode).toBe(409);
        expect((await save(projectInProgressId, '3.456')).statusCode).toBe(400);
        expect((await save(projectInProgressId, '12.34')).statusCode).toBe(200);
        expect((await save(projectWithoutValueId, '0')).statusCode).toBe(200);
        expect(await totals(adminAToken)).toMatchObject({ contractTotal: '12.34', contractCount: 2 });
        expect(await totals(plainToken)).toMatchObject({ contractTotal: '12.34', contractCount: 1 });
        const onlyZero = '&q=' + encodeURIComponent('未填值');
        expect(await totals(adminAToken, onlyZero)).toMatchObject({ contractTotal: '0.00', contractCount: 1 });
        expect((await save(projectWithoutValueId, null)).statusCode).toBe(200);
        expect(await totals(adminAToken, onlyZero)).toMatchObject({ contractTotal: null, contractCount: 0 });
        expect(await storedFee(ctx.db, tenantAId, projectInProgressId)).toBeNull();
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收2：null 清空；总览回读 null，库中为 NULL', async () => {
      const ctx = await setup(config, 'clear');
      try {
        const { tenantAId, adminAToken, projectInProgressId } = ctx.fixture;
        const headers = auth(adminAToken, tenantAId);

        const set = await ctx.app.inject({
          method: 'PATCH',
          url: feePath(projectInProgressId),
          headers,
          payload: { supervisionFeeProgress: '1234.50' },
        });
        expect(set.statusCode).toBe(200);

        const cleared = await ctx.app.inject({
          method: 'PATCH',
          url: feePath(projectInProgressId),
          headers,
          payload: { supervisionFeeProgress: null },
        });
        expect(cleared.statusCode).toBe(200);
        expect(cleared.json()).toEqual({ supervisionFeeProgress: null });
        expect(await storedFee(ctx.db, tenantAId, projectInProgressId)).toBeNull();

        const body = await overview(ctx.app, adminAToken, tenantAId);
        expect(projectCard(body, projectInProgressId)?.supervisionFeeProgress).toBeNull();
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收3：非法值 400 且库值不变；响应与日志不含 SQL、堆栈', async () => {
      const logLines: string[] = [];
      const ctx = await setup(config, 'invalid', {
        logSink: { write: (chunk) => logLines.push(chunk) },
      });
      try {
        const { tenantAId, adminAToken, projectInProgressId } = ctx.fixture;
        const headers = auth(adminAToken, tenantAId);
        const seed = await ctx.app.inject({
          method: 'PATCH',
          url: feePath(projectInProgressId),
          headers,
          payload: { supervisionFeeProgress: '1234.50' },
        });
        expect(seed.statusCode).toBe(200);

        const invalidBodies: readonly Record<string, unknown>[] = [
          { supervisionFeeProgress: 'abc' },
          { supervisionFeeProgress: '-1' },
          { supervisionFeeProgress: '-0' },
          { supervisionFeeProgress: '1e3' },
          { supervisionFeeProgress: 'NaN' },
          { supervisionFeeProgress: 'Infinity' },
          { supervisionFeeProgress: '1.234' },
          { supervisionFeeProgress: '.5' },
          { supervisionFeeProgress: '5.' },
          { supervisionFeeProgress: '' },
          { supervisionFeeProgress: '   ' },
          { supervisionFeeProgress: '1000000000000.00' },
          { supervisionFeeProgress: '999999999999999999999' },
          { supervisionFeeProgress: -1 },
          { supervisionFeeProgress: 1.234 },
          { supervisionFeeProgress: true },
          {},
          { supervisionFeeProgress: '1', extra: true },
        ];
        for (const payload of invalidBodies) {
          const response = await ctx.app.inject({
            method: 'PATCH',
            url: feePath(projectInProgressId),
            headers,
            payload,
          });
          expect(response.statusCode).toBe(400);
          expect(response.json()).toMatchObject({ code: 'INVALID_REQUEST' });
          expectNoSqlOrStack(response.body);
        }

        // 原始 JSON 数字字面量：指数、超两位小数、负数、超上限都拒绝。
        for (const rawPayload of [
          '{"supervisionFeeProgress":1e3}',
          '{"supervisionFeeProgress":1.234}',
          '{"supervisionFeeProgress":-1}',
          '{"supervisionFeeProgress":-0}',
          '{"supervisionFeeProgress":99999999999999.99}',
        ]) {
          const response = await ctx.app.inject({
            method: 'PATCH',
            url: feePath(projectInProgressId),
            headers: { ...headers, 'content-type': 'application/json' },
            payload: rawPayload,
          });
          expect(response.statusCode).toBe(400);
          expect(response.json()).toMatchObject({ code: 'INVALID_REQUEST' });
          expectNoSqlOrStack(response.body);
        }

        expect(await storedFee(ctx.db, tenantAId, projectInProgressId)).toBe('1234.50');
        expectNoSqlOrStack(logLines.join(''));
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收4：权限双向（管理员可改；其他角色/外部/未登录/停用 403/401；他公司 404/403）', async () => {
      const ctx = await setup(config, 'permissions');
      try {
        const {
          tenantAId,
          tenantBId,
          adminAToken,
          adminBToken,
          plainToken,
          readonlyToken,
          specialToken,
          externalToken,
          inactiveToken,
          projectInProgressId,
          projectClosedId,
        } = ctx.fixture;
        const payload = { supervisionFeeProgress: '1.00' };
        const patch = (token: string, tenantId: string, projectId = projectInProgressId) =>
          ctx.app.inject({
            method: 'PATCH',
            url: feePath(projectId),
            headers: auth(token, tenantId),
            payload,
          });

        const admin = await patch(adminAToken, tenantAId);
        expect(admin.statusCode).toBe(200);
        expect(admin.json()).toEqual({ supervisionFeeProgress: '1.00' });

        for (const token of [plainToken, readonlyToken, specialToken, externalToken]) {
          const denied = await patch(token, tenantAId);
          expect(denied.statusCode).toBe(403);
          expect(denied.json()).toMatchObject({ code: 'FORBIDDEN' });
        }

        const inactive = await patch(inactiveToken, tenantAId);
        expect(inactive.statusCode).toBe(401);
        expect(inactive.json()).toMatchObject({ code: 'UNAUTHENTICATED' });

        const anonymous = await ctx.app.inject({
          method: 'PATCH',
          url: feePath(projectInProgressId),
          headers: { 'x-tenant-id': tenantAId },
          payload,
        });
        expect(anonymous.statusCode).toBe(401);
        expect(anonymous.json()).toMatchObject({ code: 'UNAUTHENTICATED' });

        // 他公司管理员：用自家租户头改甲公司项目 → 404，不泄露存在性。
        const crossCompany = await patch(adminBToken, tenantBId);
        expect(crossCompany.statusCode).toBe(404);
        expect(crossCompany.json()).toMatchObject({ code: 'PROJECT_NOT_FOUND' });
        // 用甲公司租户头但不是甲成员 → 403。
        const wrongTenant = await patch(adminBToken, tenantAId);
        expect(wrongTenant.statusCode).toBe(403);
        const forgedTenant = await patch(adminAToken, tenantBId);
        expect(forgedTenant.statusCode).toBe(403);

        // 已结束项目沿用 updateProjectWithChief 规则：不可编辑，返回 409。
        const closed = await patch(adminAToken, tenantAId, projectClosedId);
        expect(closed.statusCode).toBe(409);
        expect(closed.json()).toMatchObject({ code: 'PROJECT_NOT_EDITABLE' });

        const missing = await patch(adminAToken, tenantAId, randomUUID());
        expect(missing.statusCode).toBe(404);
        expect(missing.json()).toMatchObject({ code: 'PROJECT_NOT_FOUND' });

        const invalidId = await ctx.app.inject({
          method: 'PATCH',
          url: feePath('not-a-uuid'),
          headers: auth(adminAToken, tenantAId),
          payload,
        });
        expect(invalidId.statusCode).toBe(400);
        expect(invalidId.json()).toMatchObject({ code: 'INVALID_REQUEST' });

        expect(await storedFee(ctx.db, tenantAId, projectInProgressId)).toBe('1.00');
        expect(await storedFee(ctx.db, tenantAId, projectClosedId)).toBeNull();
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收5：非管理员但能看到项目的账号在总览能读到该值；外部账号 403', async () => {
      const ctx = await setup(config, 'overview_access');
      try {
        const { tenantAId, adminAToken, plainToken, readonlyToken, specialToken, externalToken, projectInProgressId } =
          ctx.fixture;
        const set = await ctx.app.inject({
          method: 'PATCH',
          url: feePath(projectInProgressId),
          headers: auth(adminAToken, tenantAId),
          payload: { supervisionFeeProgress: '1234.5' },
        });
        expect(set.statusCode).toBe(200);

        for (const token of [plainToken, readonlyToken, specialToken]) {
          const body = await overview(ctx.app, token, tenantAId);
          expect(projectCard(body, projectInProgressId)?.supervisionFeeProgress).toBe('1234.50');
        }

        const external = await ctx.app.inject({
          method: 'GET',
          url: '/company/overview?pageSize=50',
          headers: auth(externalToken, tenantAId),
        });
        expect(external.statusCode).toBe(403);
        expect(external.json()).toMatchObject({ code: 'FORBIDDEN' });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);
  });
});