/**
 * F-88 平台级监理公司（租户）管理集成用例。
 *
 * 覆盖：平台门闸双向权限、列表/分页、开通首任主管理员与初始口令一次性、
 * 手机号/公司名冲突、编辑与启停、停用后会话立即失效与禁止登录、删除规则。
 */

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import type { PlatformAdminScope } from '../data/platform-scope.ts';
import { findActiveProjectMemberForUser } from '../data/project-access.ts';
import { addProjectMember } from '../data/project-members.ts';
import {
  listProjectStatusEvents,
  transitionProjectStatus,
  transitionProjectStatusAsPlatform,
} from '../data/project-status.ts';
import { createProject } from '../data/projects.ts';
import { addTenantMember, findRoleIdByCode } from '../data/tenant-members.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { createSchema, dropSchema, withSchema } from '../db/test-database.ts';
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
import { ACCESS_TEST_PASSWORD, seedAccessFixture, type AccessFixture } from './access-test-seed.ts';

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
  readonly database: AppHandle['database'];
  readonly appDb: Db;
  readonly fixture: AccessFixture;
  readonly logs: string[];
}

interface LoginBody {
  token?: string;
  code?: string;
  message?: string;
  mustChangePassword?: boolean;
}

async function login(
  app: Harness['app'],
  phone: string,
  password: string,
): Promise<{ statusCode: number; body: LoginBody }> {
  const response = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { phone, password },
  });
  return { statusCode: response.statusCode, body: response.json<LoginBody>() };
}

async function loginToken(app: Harness['app'], phone: string, password: string): Promise<string> {
  const result = await login(app, phone, password);
  if (result.statusCode !== 200 || result.body.token === undefined) {
    throw new Error(`登录失败：${result.statusCode}`);
  }
  return result.body.token;
}

/** F-94e：新开通公司的主管理员首登必须先强制改密，换取可用的新会话令牌。 */
async function forceChangeInitialPassword(
  app: Harness['app'],
  token: string,
  oldPassword: string,
  newPassword: string,
): Promise<string> {
  const changed = await app.inject({
    method: 'POST',
    url: '/auth/change_password',
    headers: { authorization: `Bearer ${token}` },
    payload: { oldPassword, newPassword, confirmPassword: newPassword },
  });
  expect(changed.statusCode).toBe(200);
  const body = changed.json<{ token?: string; mustChangePassword?: boolean }>();
  expect(body.mustChangePassword).toBe(false);
  if (body.token === undefined) {
    throw new Error('强制改密后没有返回新会话令牌');
  }
  return body.token;
}

async function platformToken(app: Harness['app'], fixture: AccessFixture): Promise<string> {
  const raw = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { phone: fixture.users.platformAdmin.phone, password: ACCESS_TEST_PASSWORD },
  });
  const token = raw.json<LoginBody>().token;
  if (raw.statusCode !== 200 || token === undefined) {
    throw new Error('平台管理员登录失败');
  }
  return token;
}

const ALL_TENANT_PERMISSIONS: readonly string[] = [...TENANT_PERMISSION_CODES];
/** F-94e：平台开通的首任主管理员强制改密时使用的新口令。 */
const FORCED_PASSWORD_NEW = '测试-首登新口令-仅用例';

async function findOwnerMemberId(db: Db, tenantId: string): Promise<string> {
  const result = await db.query<{ id: string }>(
    `SELECT id FROM tenant_members
     WHERE tenant_id = $1 AND is_owner = TRUE AND is_active = TRUE
     LIMIT 1`,
    [tenantId],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) {
    throw new Error('测试公司缺少主管理员');
  }
  return id;
}

/**
 * 用真实业务流转把新建项目推进到「已结束」：先由平台管理员审批到商议中，
 * 再由公司主管理员完成商议中 → 进行中 → 申请结束 → 已结束。
 * 这样事件表里同时有平台操作者事件和公司成员操作者事件，不能再用直接 UPDATE 绕过。
 */
async function createClosedProjectWithRealEvents(
  h: Harness,
  input: {
    readonly tenantId: string;
    readonly ownerMemberId: string;
    readonly platformUserId: string;
    readonly code: string;
    readonly name: string;
  },
): Promise<{ readonly projectId: string }> {
  const project = await createProject(h.appDb, tScope(input.tenantId), {
    code: input.code,
    name: input.name,
    startDate: '2026-03-01',
  });
  const platformScope: PlatformAdminScope = {
    kind: 'platform-admin',
    userId: input.platformUserId,
  };
  await transitionProjectStatusAsPlatform(h.appDb, platformScope, {
    projectId: project.id,
    toStatus: 'negotiating',
    expectedFromStatus: 'pending_approval',
    reason: '测试-平台审批通过立项（测试）',
  });

  const chain = [
    ['negotiating', 'in_progress'],
    ['in_progress', 'closing'],
    ['closing', 'closed'],
  ] as const;
  for (const [from, to] of chain) {
    await transitionProjectStatus(h.appDb, tScope(input.tenantId), {
      projectId: project.id,
      toStatus: to,
      actorMemberId: input.ownerMemberId,
      actorPermissions: ALL_TENANT_PERMISSIONS,
      expectedFromStatus: from,
      reason: '测试-公司侧真实流转（测试）',
    });
  }

  return { projectId: project.id };
}

interface TenantDataCounts {
  readonly tenants: number;
  readonly members: number;
  readonly projects: number;
  readonly events: number;
}

async function countTenantData(db: Db, tenantId: string): Promise<TenantDataCounts> {
  const result = await db.query<TenantDataCounts>(
    `SELECT
       (SELECT count(*)::int FROM tenants WHERE id = $1) AS tenants,
       (SELECT count(*)::int FROM tenant_members WHERE tenant_id = $1) AS members,
       (SELECT count(*)::int FROM projects WHERE tenant_id = $1) AS projects,
       (SELECT count(*)::int FROM project_status_events WHERE tenant_id = $1) AS events`,
    [tenantId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('统计公司数据失败：没有返回行');
  }
  return row;
}

interface CreatedBody {
  tenant: {
    id: string;
    name: string;
    contactName: string;
    contactPhoneMasked: string;
    remark: string | null;
    projectCount: number;
    totalFee: number | null;
    isActive: boolean;
    createdAt: string;
  };
  initialPassword: string;
}

async function createTenant(
  h: Harness,
  token: string,
  input: {
    name: string;
    contactName: string;
    contactPhone: string;
    remark?: string;
    isActive?: boolean;
  },
): Promise<CreatedBody> {
  const response = await h.app.inject({
    method: 'POST',
    url: '/platform/tenants',
    headers: { authorization: `Bearer ${token}` },
    payload: { ...input },
  });
  expect(response.statusCode).toBe(201);
  return response.json<CreatedBody>();
}

describe('F-88 平台监理公司管理接口', () => {
  registerDatabaseSuite('平台监理公司管理', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(
      tag: string,
      run: (harness: Harness) => Promise<void>,
    ): Promise<void> {
      const schema = `${config.schema}_${tag}`;
      const url = withSchema(config.migrationUrl, schema);
      await createSchema(config.migrationUrl, schema);
      expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
      const db = createDb(url);
      const logs: string[] = [];
      const handle = buildApp({
        env: BASE_ENV,
        db,
        sink: {
          write: (chunk) => {
            logs.push(chunk);
          },
        },
      });
      await handle.app.ready();
      try {
        const fixture = await seedAccessFixture(db);
        await run({ app: handle.app, database: handle.database, appDb: db, fixture, logs });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    }

    it(
      '双向权限：平台管理员可用；公司管理员/普通/只读/外部与未登录 403/401，且带 X-Tenant-Id 也不能越权',
      async () => {
        await withHarness('tenant_auth', async (h) => {
          const anonymous = await h.app.inject({ method: 'GET', url: '/platform/tenants' });
          expect(anonymous.statusCode).toBe(401);

          const anonymousWrite = await h.app.inject({
            method: 'POST',
            url: '/platform/tenants',
            payload: {
              name: '测试-匿名开通（测试）',
              contactName: '测试-匿名',
              contactPhone: nextUniqueTestPhone(),
            },
          });
          expect(anonymousWrite.statusCode).toBe(401);

          const deniedTokens = await Promise.all([
            loginToken(h.app, h.fixture.tenantA.ownerPhone, ACCESS_TEST_PASSWORD),
            loginToken(h.app, h.fixture.users.plainUser.phone, ACCESS_TEST_PASSWORD),
            loginToken(h.app, h.fixture.users.readonlyInspector.phone, ACCESS_TEST_PASSWORD),
            loginToken(h.app, h.fixture.users.extContractor.phone, ACCESS_TEST_PASSWORD),
          ]);
          const tenantHeaders = { 'x-tenant-id': h.fixture.tenantA.tenantId };

          for (const token of deniedTokens) {
            const list = await h.app.inject({
              method: 'GET',
              url: '/platform/tenants',
              headers: { authorization: `Bearer ${token}`, ...tenantHeaders },
            });
            expect(list.statusCode).toBe(403);
            expect(list.json<{ code: string }>().code).toBe('FORBIDDEN');

            const create = await h.app.inject({
              method: 'POST',
              url: '/platform/tenants',
              headers: { authorization: `Bearer ${token}`, ...tenantHeaders },
              payload: {
                name: '测试-越权开通（测试）',
                contactName: '测试-越权',
                contactPhone: nextUniqueTestPhone(),
              },
            });
            expect(create.statusCode).toBe(403);

            const update = await h.app.inject({
              method: 'PATCH',
              url: `/platform/tenants/${h.fixture.tenantB.tenantId}`,
              headers: { authorization: `Bearer ${token}`, ...tenantHeaders },
              payload: {
                name: '测试-越权改名（测试）',
                contactName: '测试-越权',
                contactPhone: nextUniqueTestPhone(),
                isActive: false,
              },
            });
            expect(update.statusCode).toBe(403);

            const deactivate = await h.app.inject({
              method: 'POST',
              url: `/platform/tenants/${h.fixture.tenantB.tenantId}/deactivate`,
              headers: { authorization: `Bearer ${token}`, ...tenantHeaders },
            });
            expect(deactivate.statusCode).toBe(403);

            const remove = await h.app.inject({
              method: 'DELETE',
              url: `/platform/tenants/${h.fixture.tenantC.tenantId}`,
              headers: { authorization: `Bearer ${token}`, ...tenantHeaders },
            });
            expect(remove.statusCode).toBe(403);
          }

          const stillThere = await h.appDb.query<{ count: string }>(
            `SELECT count(*)::text AS count FROM tenants WHERE id = $1`,
            [h.fixture.tenantC.tenantId],
          );
          expect(stillThere.rows[0]?.count).toBe('1');

          const adminToken = await platformToken(h.app, h.fixture);
          const allowed = await h.app.inject({
            method: 'GET',
            url: '/platform/tenants',
            headers: { authorization: `Bearer ${adminToken}` },
          });
          expect(allowed.statusCode).toBe(200);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '列表：列字段与分页；联系方式脱敏，不返回完整电话/口令',
      async () => {
        await withHarness('tenant_list', async (h) => {
          const token = await platformToken(h.app, h.fixture);

          const page1 = await h.app.inject({
            method: 'GET',
            url: '/platform/tenants?page=1&pageSize=2',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(page1.statusCode).toBe(200);
          const body1 = page1.json<{
            items: Record<string, unknown>[];
            total: number;
            page: number;
            pageSize: number;
          }>();
          expect(body1.total).toBe(3);
          expect(body1.page).toBe(1);
          expect(body1.pageSize).toBe(2);
          expect(body1.items).toHaveLength(2);
          for (const item of body1.items) {
            expect(Object.keys(item).sort()).toEqual(
              [
                'contactName',
                'contactPhoneMasked',
                'createdAt',
                'id',
                'isActive',
                'name',
                'projectCount',
                'remark',
                'totalFee',
              ].sort(),
            );
          }
          const tenantB = body1.items.find((item) => item.id === h.fixture.tenantB.tenantId);
          expect(tenantB?.name).toBeDefined();
          expect(tenantB?.contactPhoneMasked).toBe('');
          expect(tenantB?.projectCount).toBe(1);
          expect(tenantB?.totalFee).toBeNull();
          expect(JSON.stringify(body1)).not.toMatch(/password_hash|initialPassword/u);

          const page2 = await h.app.inject({
            method: 'GET',
            url: '/platform/tenants?page=2&pageSize=2',
            headers: { authorization: `Bearer ${token}` },
          });
          const body2 = page2.json<{
            items: { id: string; projectCount: number; name: string }[];
          }>();
          expect(body2.items).toHaveLength(1);
          expect(body2.items[0]?.id).toBe(h.fixture.tenantA.tenantId);
          expect(body2.items[0]?.name).toBe(h.fixture.tenantA.tenantName);
          expect(body2.items[0]?.projectCount).toBe(2);

          const invalid = await h.app.inject({
            method: 'GET',
            url: '/platform/tenants?page=0',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(invalid.statusCode).toBe(400);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '开通：首任主管理员用初始口令登录；口令只返回一次且不进日志/列表；手机号与公司名撞号返回明确错误',
      async () => {
        await withHarness('tenant_create', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const phone = nextUniqueTestPhone();
          const name = `测试-平台开通甲（测试）-${Date.now()}`;
          const created = await createTenant(h, token, {
            name,
            contactName: '测试-首任主管理（测试）',
            contactPhone: phone,
            remark: '测试-备注（测试）',
          });

          expect(created.initialPassword).toHaveLength(20);
          expect(created.tenant.name).toBe(name);
          expect(created.tenant.contactName).toBe('测试-首任主管理（测试）');
          expect(created.tenant.contactPhoneMasked).toMatch(/^\d{3}\*+\d{4}$/u);
          expect(created.tenant.contactPhoneMasked).not.toBe(phone);
          expect(created.tenant.projectCount).toBe(0);
          expect(created.tenant.isActive).toBe(true);
          expect(JSON.stringify(created)).not.toMatch(/password_hash|passwordHash/u);

          const loggedIn = await login(h.app, phone, created.initialPassword);
          expect(loggedIn.statusCode).toBe(200);
          const companyToken = loggedIn.body.token ?? '';

          const me = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${companyToken}` },
          });
          expect(me.statusCode).toBe(200);
          const meBody = me.json<{ tenants: { tenantName: string; isOwner?: boolean }[] }>();
          expect(meBody.tenants.some((tenant) => tenant.tenantName === name)).toBe(true);

          const detail = await h.app.inject({
            method: 'GET',
            url: `/platform/tenants/${created.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(detail.statusCode).toBe(200);
          const detailBody = detail.json<{
            contactPhone: string;
            remark: string;
            initialPassword?: string;
          }>();
          expect(detailBody.contactPhone).toBe(phone);
          expect(detailBody.remark).toBe('测试-备注（测试）');
          expect(detailBody.initialPassword).toBeUndefined();
          expect(JSON.stringify(detailBody)).not.toMatch(/password_hash/u);

          const list = await h.app.inject({
            method: 'GET',
            url: '/platform/tenants',
            headers: { authorization: `Bearer ${token}` },
          });
          const listBody = list.json<{ items: { id: string; contactPhoneMasked: string; initialPassword?: string }[] }>();
          const listed = listBody.items.find((item) => item.id === created.tenant.id);
          expect(listed?.contactPhoneMasked).toBe(created.tenant.contactPhoneMasked);
          expect(listed?.initialPassword).toBeUndefined();
          expect(JSON.stringify(listBody)).not.toContain(created.initialPassword);
          expect(h.logs.join('')).not.toContain(created.initialPassword);

          const duplicatePhone = await h.app.inject({
            method: 'POST',
            url: '/platform/tenants',
            headers: { authorization: `Bearer ${token}` },
            payload: {
              name: `测试-平台开通乙（测试）-${Date.now()}`,
              contactName: '测试-撞号（测试）',
              contactPhone: phone,
            },
          });
          expect(duplicatePhone.statusCode).toBe(409);
          const duplicateBody = duplicatePhone.json<{ code: string; message: string }>();
          expect(duplicateBody.code).toBe('TENANT_PHONE_EXISTS');
          expect(duplicateBody.message).toContain('手机号已被使用');
          expect(duplicateBody.message).not.toContain(name);
          expect(duplicateBody.message).not.toContain('测试-首任主管理（测试）');

          const duplicateName = await h.app.inject({
            method: 'POST',
            url: '/platform/tenants',
            headers: { authorization: `Bearer ${token}` },
            payload: {
              name,
              contactName: '测试-同名（测试）',
              contactPhone: nextUniqueTestPhone(),
            },
          });
          expect(duplicateName.statusCode).toBe(409);
          expect(duplicateName.json<{ code: string }>().code).toBe('TENANT_NAME_EXISTS');

          const invalid = await h.app.inject({
            method: 'POST',
            url: '/platform/tenants',
            headers: { authorization: `Bearer ${token}` },
            payload: { name: '', contactName: '', contactPhone: '1' },
          });
          expect(invalid.statusCode).toBe(400);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '首任主管理员首登强制改密：改密前业务接口 403，改密后可用；平台开通的已有电话仍 409',
      async () => {
        await withHarness('tenant_owner_force_change', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const phone = nextUniqueTestPhone();
          const name = `测试-首登强制改密（测试）-${Date.now()}`;
          const created = await createTenant(h, token, {
            name,
            contactName: '测试-首登改密管理员（测试）',
            contactPhone: phone,
          });

          const loggedIn = await login(h.app, phone, created.initialPassword);
          expect(loggedIn.statusCode).toBe(200);
          expect(loggedIn.body.mustChangePassword).toBe(true);
          const initialToken = loggedIn.body.token ?? '';

          const me = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${initialToken}` },
          });
          expect(me.statusCode).toBe(200);
          expect(
            me.json<{ user: { mustChangePassword: boolean } }>().user.mustChangePassword,
          ).toBe(true);

          const blocked = await h.app.inject({
            method: 'GET',
            url: '/company/members',
            headers: {
              authorization: `Bearer ${initialToken}`,
              'x-tenant-id': created.tenant.id,
            },
          });
          expect(blocked.statusCode).toBe(403);
          expect(blocked.json<{ code: string }>().code).toBe('PASSWORD_CHANGE_REQUIRED');

          const companyToken = await forceChangeInitialPassword(
            h.app,
            initialToken,
            created.initialPassword,
            FORCED_PASSWORD_NEW,
          );

          const oldToken = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${initialToken}` },
          });
          expect(oldToken.statusCode).toBe(401);

          const meAfterChange = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${companyToken}` },
          });
          expect(meAfterChange.statusCode).toBe(200);
          expect(
            meAfterChange.json<{ user: { mustChangePassword: boolean } }>().user
              .mustChangePassword,
          ).toBe(false);

          const members = await h.app.inject({
            method: 'GET',
            url: '/company/members',
            headers: {
              authorization: `Bearer ${companyToken}`,
              'x-tenant-id': created.tenant.id,
            },
          });
          expect(members.statusCode).toBe(200);

          const duplicatePhone = await h.app.inject({
            method: 'POST',
            url: '/platform/tenants',
            headers: { authorization: `Bearer ${token}` },
            payload: {
              name: `测试-首登强制改密撞号（测试）-${Date.now()}`,
              contactName: '测试-撞号（测试）',
              contactPhone: phone,
            },
          });
          expect(duplicatePhone.statusCode).toBe(409);
          expect(duplicatePhone.json<{ code: string }>().code).toBe('TENANT_PHONE_EXISTS');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '编辑与启停：停用立即吊销全部成员会话并禁止登录；启用后可重新登录；改名撞名 409',
      async () => {
        await withHarness('tenant_active', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const phone = nextUniqueTestPhone();
          const name = `测试-平台启停（测试）-${Date.now()}`;
          const created = await createTenant(h, token, {
            name,
            contactName: '测试-启停管理员（测试）',
            contactPhone: phone,
          });
          const initialLogin = await login(h.app, phone, created.initialPassword);
          expect(initialLogin.statusCode).toBe(200);
          expect(initialLogin.body.mustChangePassword).toBe(true);
          const companyToken = await forceChangeInitialPassword(
            h.app,
            initialLogin.body.token ?? '',
            created.initialPassword,
            FORCED_PASSWORD_NEW,
          );

          const memberPhone = nextUniqueTestPhone();
          const memberCreated = await h.app.inject({
            method: 'POST',
            url: '/company/members',
            headers: {
              authorization: `Bearer ${companyToken}`,
              'x-tenant-id': created.tenant.id,
            },
            payload: {
              phone: memberPhone,
              name: '测试-启停成员（测试）',
              roleCode: 'company_user',
              isActive: true,
            },
          });
          expect(memberCreated.statusCode).toBe(201);
          // F-94b：新建成员由系统生成一次性临时口令，仅在 201 响应里返回一次。
          const memberCreatedBody = memberCreated.json<{ temporaryPassword?: string }>();
          const memberTemporaryPassword = memberCreatedBody.temporaryPassword ?? '';
          expect(typeof memberCreatedBody.temporaryPassword).toBe('string');
          expect(memberTemporaryPassword).not.toBe('');
          const memberTempToken = await loginToken(h.app, memberPhone, memberTemporaryPassword);
          // 首次登录处于强制改密状态，先完成改密，再用新密码与重签发的令牌继续原断言。
          const memberPasswordChanged = await h.app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: { authorization: `Bearer ${memberTempToken}` },
            payload: {
              oldPassword: memberTemporaryPassword,
              newPassword: ACCESS_TEST_PASSWORD,
              confirmPassword: ACCESS_TEST_PASSWORD,
            },
          });
          expect(memberPasswordChanged.statusCode).toBe(200);
          const memberChangedBody = memberPasswordChanged.json<{
            token?: string;
            mustChangePassword: boolean;
          }>();
          expect(memberChangedBody.mustChangePassword).toBe(false);
          const memberToken = memberChangedBody.token ?? '';
          expect(memberToken).not.toBe('');

          const before = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${companyToken}` },
          });
          expect(before.statusCode).toBe(200);

          const updated = await h.app.inject({
            method: 'PATCH',
            url: `/platform/tenants/${created.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
            payload: {
              name,
              contactName: '测试-改名联系人（测试）',
              contactPhone: phone,
              remark: '测试-编辑备注（测试）',
              isActive: true,
            },
          });
          expect(updated.statusCode).toBe(200);
          const updatedBody = updated.json<{
            contactName: string;
            remark: string;
            isActive: boolean;
          }>();
          expect(updatedBody.contactName).toBe('测试-改名联系人（测试）');
          expect(updatedBody.remark).toBe('测试-编辑备注（测试）');
          expect(updatedBody.isActive).toBe(true);

          const renamed = await h.app.inject({
            method: 'PATCH',
            url: `/platform/tenants/${created.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
            payload: {
              name: h.fixture.tenantA.tenantName,
              contactName: '测试-改名联系人（测试）',
              contactPhone: phone,
              isActive: true,
            },
          });
          expect(renamed.statusCode).toBe(409);
          expect(renamed.json<{ code: string }>().code).toBe('TENANT_NAME_EXISTS');

          const deactivated = await h.app.inject({
            method: 'POST',
            url: `/platform/tenants/${created.tenant.id}/deactivate`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(deactivated.statusCode).toBe(200);
          expect(deactivated.json<{ isActive: boolean }>().isActive).toBe(false);

          const sessionAfterDeactivate = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${companyToken}` },
          });
          expect(sessionAfterDeactivate.statusCode).toBe(401);

          const memberSessionAfterDeactivate = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${memberToken}` },
          });
          expect(memberSessionAfterDeactivate.statusCode).toBe(401);

          const memberLoginWhileDisabled = await login(h.app, memberPhone, ACCESS_TEST_PASSWORD);
          expect(memberLoginWhileDisabled.statusCode).toBe(403);
          expect(memberLoginWhileDisabled.body.code).toBe('TENANT_DISABLED');

          const loginWhileDisabled = await login(h.app, phone, FORCED_PASSWORD_NEW);
          expect(loginWhileDisabled.statusCode).toBe(403);
          expect(loginWhileDisabled.body.code).toBe('TENANT_DISABLED');

          const activated = await h.app.inject({
            method: 'POST',
            url: `/platform/tenants/${created.tenant.id}/activate`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(activated.statusCode).toBe(200);
          expect(activated.json<{ isActive: boolean }>().isActive).toBe(true);

          const loginAfterActivate = await login(h.app, phone, FORCED_PASSWORD_NEW);
          expect(loginAfterActivate.statusCode).toBe(200);
          expect(loginAfterActivate.body.token).toBeDefined();

          const memberLoginAfterActivate = await login(h.app, memberPhone, ACCESS_TEST_PASSWORD);
          expect(memberLoginAfterActivate.statusCode).toBe(200);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '删除规则：有未结束项目不可删；无项目可删且成员会话失效、孤儿账号停用；不存在 404',
      async () => {
        await withHarness('tenant_delete', async (h) => {
          const token = await platformToken(h.app, h.fixture);

          const blocked = await h.app.inject({
            method: 'DELETE',
            url: `/platform/tenants/${h.fixture.tenantA.tenantId}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(blocked.statusCode).toBe(409);
          expect(blocked.json<{ code: string }>().code).toBe('TENANT_HAS_UNFINISHED_PROJECTS');
          const stillThere = await h.appDb.query<{ count: string }>(
            `SELECT count(*)::text AS count FROM tenants WHERE id = $1`,
            [h.fixture.tenantA.tenantId],
          );
          expect(stillThere.rows[0]?.count).toBe('1');

          const phone = nextUniqueTestPhone();
          const name = `测试-平台删除（测试）-${Date.now()}`;
          const created = await createTenant(h, token, {
            name,
            contactName: '测试-删除管理员（测试）',
            contactPhone: phone,
          });
          const companyToken = await loginToken(h.app, phone, created.initialPassword);

          const deleted = await h.app.inject({
            method: 'DELETE',
            url: `/platform/tenants/${created.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(deleted.statusCode).toBe(204);

          const detailGone = await h.app.inject({
            method: 'GET',
            url: `/platform/tenants/${created.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(detailGone.statusCode).toBe(404);
          expect(detailGone.json<{ code: string }>().code).toBe('TENANT_NOT_FOUND');

          const sessionGone = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${companyToken}` },
          });
          expect(sessionGone.statusCode).toBe(401);

          const loginAfterDelete = await login(h.app, phone, created.initialPassword);
          expect(loginAfterDelete.statusCode).toBe(403);
          expect(loginAfterDelete.body.code).toBe('ACCOUNT_DISABLED');

          const owner = await h.appDb.query<{ is_active: boolean; token_version: number }>(
            `SELECT is_active, token_version FROM users WHERE phone = $1`,
            [phone],
          );
          expect(owner.rows[0]?.is_active).toBe(false);

          const missing = await h.app.inject({
            method: 'DELETE',
            url: '/platform/tenants/00000000-0000-4000-8000-000000000000',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(missing.statusCode).toBe(404);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '已结束项目的公司可以删除；启用状态下也可删除，但未结束项目一律拒绝',
      async () => {
        await withHarness('tenant_delete_closed', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const phone = nextUniqueTestPhone();
          const name = `测试-已结束项目公司（测试）-${Date.now()}`;
          const created = await createTenant(h, token, {
            name,
            contactName: '测试-已结束公司管理员（测试）',
            contactPhone: phone,
          });

          await h.appDb.query(
            `INSERT INTO projects (tenant_id, code, name, status, start_date)
             VALUES ($1, $2, $3, 'pending_approval', '2026-01-01')`,
            [created.tenant.id, '测试-CLOSED-01', '测试-已结束项目（测试）'],
          );
          for (const nextStatus of ['negotiating', 'in_progress', 'closing', 'closed']) {
            await h.appDb.query(`UPDATE projects SET status = $2 WHERE tenant_id = $1`, [
              created.tenant.id,
              nextStatus,
            ]);
          }

          const deleted = await h.app.inject({
            method: 'DELETE',
            url: `/platform/tenants/${created.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(deleted.statusCode).toBe(204);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '删除公司：真实流转留下公司与平台状态事件后仍返回 204，公司/成员/项目/事件全部清理',
      async () => {
        await withHarness('tenant_delete_real_events', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const phone = nextUniqueTestPhone();
          const created = await createTenant(h, token, {
            name: `测试-真实流转已结束公司（测试）-${Date.now()}`,
            contactName: '测试-真实流转管理员（测试）',
            contactPhone: phone,
          });
          const ownerMemberId = await findOwnerMemberId(h.appDb, created.tenant.id);
          const { projectId } = await createClosedProjectWithRealEvents(h, {
            tenantId: created.tenant.id,
            ownerMemberId,
            platformUserId: h.fixture.users.platformAdmin.id,
            code: '测试-EVT-CLOSED-01',
            name: '测试-真实流转已结束项目（测试）',
          });

          const eventsBefore = await listProjectStatusEvents(
            h.appDb,
            pScope(created.tenant.id, projectId),
          );
          expect(eventsBefore).toHaveLength(4);
          expect(eventsBefore.map((event) => event.actorScope).sort()).toEqual([
            'platform',
            'tenant',
            'tenant',
            'tenant',
          ]);
          expect(
            eventsBefore
              .filter((event) => event.actorScope === 'tenant')
              .every((event) => event.actorMemberId === ownerMemberId),
          ).toBe(true);
          expect(
            eventsBefore.some(
              (event) =>
                event.actorScope === 'platform' &&
                event.actorUserId === h.fixture.users.platformAdmin.id,
            ),
          ).toBe(true);
          expect(await countTenantData(h.appDb, created.tenant.id)).toEqual({
            tenants: 1,
            members: 1,
            projects: 1,
            events: 4,
          });

          const deleted = await h.app.inject({
            method: 'DELETE',
            url: `/platform/tenants/${created.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(deleted.statusCode).toBe(204);

          expect(await countTenantData(h.appDb, created.tenant.id)).toEqual({
            tenants: 0,
            members: 0,
            projects: 0,
            events: 0,
          });
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '跨租户反例：删除有真实流转与共享成员的甲公司后，乙公司项目/事件/成员与共享账号均不变',
      async () => {
        await withHarness('tenant_delete_cross_tenant', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const createdA = await createTenant(h, token, {
            name: `测试-跨租户甲公司（测试）-${Date.now()}`,
            contactName: '测试-跨租户甲管理员（测试）',
            contactPhone: nextUniqueTestPhone(),
          });
          const createdB = await createTenant(h, token, {
            name: `测试-跨租户乙公司（测试）-${Date.now()}`,
            contactName: '测试-跨租户乙管理员（测试）',
            contactPhone: nextUniqueTestPhone(),
          });

          const companyUserRoleId = await findRoleIdByCode(h.appDb, 'company_user');
          const sharedUser = h.fixture.users.plainUser;
          await addTenantMember(h.appDb, tScope(createdA.tenant.id), {
            userId: sharedUser.id,
            kind: 'staff',
            roleId: companyUserRoleId,
          });
          await addTenantMember(h.appDb, tScope(createdB.tenant.id), {
            userId: sharedUser.id,
            kind: 'staff',
            roleId: companyUserRoleId,
          });

          const projectA = await createClosedProjectWithRealEvents(h, {
            tenantId: createdA.tenant.id,
            ownerMemberId: await findOwnerMemberId(h.appDb, createdA.tenant.id),
            platformUserId: h.fixture.users.platformAdmin.id,
            code: '测试-EVT-CROSS-A',
            name: '测试-跨租户甲公司已结束项目（测试）',
          });
          const projectB = await createClosedProjectWithRealEvents(h, {
            tenantId: createdB.tenant.id,
            ownerMemberId: await findOwnerMemberId(h.appDb, createdB.tenant.id),
            platformUserId: h.fixture.users.platformAdmin.id,
            code: '测试-EVT-CROSS-B',
            name: '测试-跨租户乙公司已结束项目（测试）',
          });

          const beforeB = await countTenantData(h.appDb, createdB.tenant.id);
          expect(beforeB).toEqual({ tenants: 1, members: 2, projects: 1, events: 4 });

          const deleted = await h.app.inject({
            method: 'DELETE',
            url: `/platform/tenants/${createdA.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(deleted.statusCode).toBe(204);

          expect(await countTenantData(h.appDb, createdA.tenant.id)).toEqual({
            tenants: 0,
            members: 0,
            projects: 0,
            events: 0,
          });
          expect(await countTenantData(h.appDb, createdB.tenant.id)).toEqual(beforeB);

          const projectAAfter = await h.appDb.query<{ status: string }>(
            `SELECT status FROM projects WHERE tenant_id = $1 AND id = $2`,
            [createdA.tenant.id, projectA.projectId],
          );
          expect(projectAAfter.rows).toHaveLength(0);
          const projectBAfter = await h.appDb.query<{ status: string }>(
            `SELECT status FROM projects WHERE tenant_id = $1 AND id = $2`,
            [createdB.tenant.id, projectB.projectId],
          );
          expect(projectBAfter.rows[0]?.status).toBe('closed');

          const sharedUserRow = await h.appDb.query<{ is_active: boolean }>(
            `SELECT is_active FROM users WHERE id = $1`,
            [sharedUser.id],
          );
          expect(sharedUserRow.rows[0]?.is_active).toBe(true);

          const sharedLogin = await login(h.app, sharedUser.phone, ACCESS_TEST_PASSWORD);
          expect(sharedLogin.statusCode).toBe(200);
          expect(sharedLogin.body.token).toBeDefined();
          const me = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${sharedLogin.body.token ?? ''}` },
          });
          expect(me.statusCode).toBe(200);
          const meBody = me.json<{ tenants: { tenantId: string }[] }>();
          expect(meBody.tenants.map((tenant) => tenant.tenantId)).toContain(createdB.tenant.id);
          expect(meBody.tenants.map((tenant) => tenant.tenantId)).not.toContain(
            createdA.tenant.id,
          );
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '停用公司后，多公司成员重新登录不再看到该公司项目，原项目访问被拒',
      async () => {
        await withHarness('tenant_disabled_projects', async (h) => {
          const companyUserRoleId = await findRoleIdByCode(h.appDb, 'company_user');
          const memberB = await addTenantMember(h.appDb, tScope(h.fixture.tenantB.tenantId), {
            userId: h.fixture.users.plainUser.id,
            kind: 'staff',
            roleId: companyUserRoleId,
          });
          await addProjectMember(
            h.appDb,
            pScope(h.fixture.tenantB.tenantId, h.fixture.tenantB.projectId),
            { tenantMemberId: memberB.id, position: 'prof_supervisor' },
          );

          const platform = await platformToken(h.app, h.fixture);
          const beforeDisable = await findActiveProjectMemberForUser(
            h.appDb,
            h.fixture.users.plainUser.id,
            h.fixture.tenantA.projectAId,
          );
          expect(beforeDisable).not.toBeNull();

          const deactivated = await h.app.inject({
            method: 'POST',
            url: `/platform/tenants/${h.fixture.tenantA.tenantId}/deactivate`,
            headers: { authorization: `Bearer ${platform}` },
          });
          expect(deactivated.statusCode).toBe(200);

          const afterDisable = await findActiveProjectMemberForUser(
            h.appDb,
            h.fixture.users.plainUser.id,
            h.fixture.tenantA.projectAId,
          );
          expect(afterDisable).toBeNull();

          const relogin = await login(
            h.app,
            h.fixture.users.plainUser.phone,
            ACCESS_TEST_PASSWORD,
          );
          expect(relogin.statusCode).toBe(200);
          const reloginToken = relogin.body.token;
          expect(reloginToken).toBeDefined();

          const me = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${reloginToken}` },
          });
          expect(me.statusCode).toBe(200);
          const meBody = me.json<{
            tenants: { tenantId: string }[];
            projects: { projectId: string; tenantId: string }[];
          }>();
          expect(meBody.tenants.map((tenant) => tenant.tenantId)).toEqual([
            h.fixture.tenantB.tenantId,
          ]);
          expect(meBody.projects.map((project) => project.projectId)).toEqual([
            h.fixture.tenantB.projectId,
          ]);
          expect(
            meBody.projects.some((project) => project.projectId === h.fixture.tenantA.projectAId),
          ).toBe(false);
          expect(
            meBody.projects.some((project) => project.tenantId === h.fixture.tenantA.tenantId),
          ).toBe(false);

          const projectBAccess = await h.app.inject({
            method: 'GET',
            url: `/projects/${h.fixture.tenantB.projectId}/access`,
            headers: { authorization: `Bearer ${reloginToken}` },
          });
          expect(projectBAccess.statusCode).toBe(200);

          const projectAAccess = await h.app.inject({
            method: 'GET',
            url: `/projects/${h.fixture.tenantA.projectAId}/access`,
            headers: { authorization: `Bearer ${reloginToken}` },
          });
          expect(projectAAccess.statusCode).toBe(403);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '多公司成员：仍有启用公司时可重新登录；只剩停用公司且其他公司成员被停用时 403 TENANT_DISABLED',
      async () => {
        await withHarness('tenant_login_gate', async (h) => {
          const companyUserRoleId = await findRoleIdByCode(h.appDb, 'company_user');
          const memberB = await addTenantMember(h.appDb, tScope(h.fixture.tenantB.tenantId), {
            userId: h.fixture.users.plainUser.id,
            kind: 'staff',
            roleId: companyUserRoleId,
          });

          const platform = await platformToken(h.app, h.fixture);
          const deactivated = await h.app.inject({
            method: 'POST',
            url: `/platform/tenants/${h.fixture.tenantA.tenantId}/deactivate`,
            headers: { authorization: `Bearer ${platform}` },
          });
          expect(deactivated.statusCode).toBe(200);

          const stillHasActiveCompany = await login(
            h.app,
            h.fixture.users.plainUser.phone,
            ACCESS_TEST_PASSWORD,
          );
          expect(stillHasActiveCompany.statusCode).toBe(200);
          expect(stillHasActiveCompany.body.token).toBeDefined();

          const sessionToken = stillHasActiveCompany.body.token;
          const meBeforeDeactivate = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${sessionToken}` },
          });
          expect(meBeforeDeactivate.statusCode).toBe(200);

          const tenantBAdminToken = await loginToken(
            h.app,
            h.fixture.users.otherTenantAdmin.phone,
            ACCESS_TEST_PASSWORD,
          );
          const memberDeactivated = await h.app.inject({
            method: 'POST',
            url: `/company/members/${memberB.id}/deactivate`,
            headers: {
              authorization: `Bearer ${tenantBAdminToken}`,
              'x-tenant-id': h.fixture.tenantB.tenantId,
            },
          });
          expect(memberDeactivated.statusCode).toBe(200);

          const meAfterDeactivate = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${sessionToken}` },
          });
          expect(meAfterDeactivate.statusCode).toBe(401);
          expect(meAfterDeactivate.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

          const changePasswordAfterDeactivate = await h.app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: { authorization: `Bearer ${sessionToken}` },
            payload: {
              oldPassword: ACCESS_TEST_PASSWORD,
              newPassword: '测试-新口令-乙公司',
              confirmPassword: '测试-新口令-乙公司',
            },
          });
          expect(changePasswordAfterDeactivate.statusCode).toBe(401);
          expect(changePasswordAfterDeactivate.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

          const blocked = await login(
            h.app,
            h.fixture.users.plainUser.phone,
            ACCESS_TEST_PASSWORD,
          );
          expect(blocked.statusCode).toBe(403);
          expect(blocked.body.code).toBe('TENANT_DISABLED');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '多公司成员：甲公司停用、乙成员仍启用时，乙签发会话不被误伤（/auth/me 仍 200）',
      async () => {
        await withHarness('tenant_login_gate_keep', async (h) => {
          const companyUserRoleId = await findRoleIdByCode(h.appDb, 'company_user');
          await addTenantMember(h.appDb, tScope(h.fixture.tenantB.tenantId), {
            userId: h.fixture.users.plainUser.id,
            kind: 'staff',
            roleId: companyUserRoleId,
          });

          const platform = await platformToken(h.app, h.fixture);
          const deactivated = await h.app.inject({
            method: 'POST',
            url: `/platform/tenants/${h.fixture.tenantA.tenantId}/deactivate`,
            headers: { authorization: `Bearer ${platform}` },
          });
          expect(deactivated.statusCode).toBe(200);

          const relogin = await login(
            h.app,
            h.fixture.users.plainUser.phone,
            ACCESS_TEST_PASSWORD,
          );
          expect(relogin.statusCode).toBe(200);
          const reloginToken = relogin.body.token;
          expect(reloginToken).toBeDefined();

          const me = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${reloginToken}` },
          });
          expect(me.statusCode).toBe(200);
          const meBody = me.json<{ tenants: { tenantId: string }[] }>();
          expect(meBody.tenants.map((tenant) => tenant.tenantId)).toEqual([
            h.fixture.tenantB.tenantId,
          ]);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '开通与编辑联系人电话拒绝内部空白：400 且不新增公司/账号、不改原值',
      async () => {
        await withHarness('tenant_phone_space', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const countRows = async () => {
            const result = await h.appDb.query<{ tenants: string; users: string }>(
              `SELECT (SELECT count(*) FROM tenants)::text AS tenants,
                      (SELECT count(*) FROM users)::text AS users`,
            );
            return result.rows[0];
          };

          const before = await countRows();
          const validPhone = nextUniqueTestPhone();
          const spacedPhone = `${validPhone.slice(0, 4)} ${validPhone.slice(4)}`;
          const create = await h.app.inject({
            method: 'POST',
            url: '/platform/tenants',
            headers: { authorization: `Bearer ${token}` },
            payload: {
              name: `测试-空白电话（测试）-${Date.now()}`,
              contactName: '测试-空白联系人（测试）',
              contactPhone: spacedPhone,
            },
          });
          expect(create.statusCode).toBe(400);
          expect(create.json<{ code: string }>().code).toBe('INVALID_REQUEST');
          const afterCreate = await countRows();
          expect(afterCreate?.tenants).toBe(before?.tenants);
          expect(afterCreate?.users).toBe(before?.users);

          const created = await createTenant(h, token, {
            name: `测试-空白电话编辑（测试）-${Date.now()}`,
            contactName: '测试-空白电话编辑联系人（测试）',
            contactPhone: validPhone,
          });

          const update = await h.app.inject({
            method: 'PATCH',
            url: `/platform/tenants/${created.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
            payload: {
              name: created.tenant.name,
              contactName: created.tenant.contactName,
              contactPhone: spacedPhone,
              isActive: true,
            },
          });
          expect(update.statusCode).toBe(400);
          expect(update.json<{ code: string }>().code).toBe('INVALID_REQUEST');

          const detail = await h.app.inject({
            method: 'GET',
            url: `/platform/tenants/${created.tenant.id}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(detail.statusCode).toBe(200);
          expect(detail.json<{ contactPhone: string }>().contactPhone).toBe(validPhone);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});