/**
 * F-35 公司成员管理接口集成用例。
 */

import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';

import { redactIdCard, redactPhone } from '@mengine/shared';

import { buildApp, type AppHandle } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { findCompanyMemberProfile, type CompanyMemberDetail } from '../data/company-members.ts';
import { createDb, type Db } from '../data/db.ts';
import { createParty } from '../data/parties.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { tScope } from '../data/test-scope.ts';
import { addTenantMember, findRoleIdByCode } from '../data/tenant-members.ts';
import { createTenant } from '../data/tenants.ts';
import { createUser } from '../data/users.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  DATABASE_INTEGRATION_TIMEOUT_MS,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
import { createLogger } from '../logging.ts';
import { registerCompanyMemberRoutes } from './company-members.ts';
import { ACCESS_TEST_PASSWORD, type AccessFixture, loginToken, seedAccessFixture } from './access-test-seed.ts';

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
  readonly logs: readonly string[];
}

function headersFor(tenantId: string, token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId };
}

async function findMemberId(db: Db, tenantId: string, userId: string): Promise<string> {
  const result = await db.query<{ id: string }>(
    `SELECT id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
    [tenantId, userId],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) {
    throw new Error('测试成员不存在');
  }
  return id;
}

describe('F-35 公司成员管理接口', () => {
  registerDatabaseSuite('公司成员管理', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(
      tag: string,
      run: (harness: Harness) => Promise<void>,
    ): Promise<void> {
      const schema = `${config.schema}_${tag}`;
      const url = withSchema(config.migrationUrl, schema);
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
      '验收 1/2：公司管理员列表脱敏、排除外部联系人；无 view 权限 403',
      async () => {
        await withHarness('list_case', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const response = await app.inject({ method: 'GET', url: '/company/members', headers });
          expect(response.statusCode).toBe(200);
          const body = response.json<{
            items: Record<string, unknown>[];
            total: number;
            viewer: { isOwner: boolean; canManage: boolean };
          }>();
          expect(body.total).toBe(8);
          expect(body.items).toHaveLength(8);
          expect(body.viewer.isOwner).toBe(true);
          const owner = body.items.find((item) => item.name === '测试-租户甲主管理（演示）');
          expect(owner).toBeDefined();
          const rawPhone = fixture.tenantA.ownerPhone;
          const expectedMask = `${rawPhone.slice(0, 3)}${'*'.repeat(rawPhone.length - 7)}${rawPhone.slice(-4)}`;
          expect(owner?.phoneMasked).toBe(expectedMask);
          expect(owner?.phoneMasked).toMatch(/^\d{3}\*+\d{4}$/);
          expect(owner?.phoneMasked).not.toBe(rawPhone);
          expect(Object.keys(owner ?? {}).sort()).toEqual(
            [
              'canDelete',
              'createdAt',
              'employeeCode',
              'id',
              'isOwner',
              'isSelf',
              'name',
              'phoneMasked',
              'roleCode',
              'roleName',
              'status',
            ].sort(),
          );
          expect(owner?.employeeCode).toMatch(/^YG\d{4}$/);
          expect(JSON.stringify(body)).not.toMatch(/password|hash/iu);
          expect(body.items.map((item) => String(item.name))).not.toContain('测试-建设单位外部（演示）');
          expect(body.items.map((item) => String(item.name))).not.toContain('测试-主管部门外部（演示）');

          const filtered = await app.inject({
            method: 'GET',
            url: '/company/members?name=%E6%99%AE%E9%80%9A%E4%B8%93%E7%9B%91',
            headers,
          });
          const filteredBody = filtered.json<{ items: { name: string }[] }>();
          expect(filteredBody.items.map((item) => item.name)).toEqual(['测试-普通专监（演示）']);

          const byRole = await app.inject({
            method: 'GET',
            url: '/company/members?role=company_readonly',
            headers,
          });
          const byRoleBody = byRole.json<{ items: { name: string; roleName: string }[] }>();
          expect(byRoleBody.items.map((item) => item.name)).toEqual(['测试-只读监理员（演示）']);
          expect(byRoleBody.items[0]?.roleName).toBe('只读用户');

          for (const pattern of ['%25', '_']) {
            const literal = await app.inject({
              method: 'GET',
              url: `/company/members?name=${pattern}`,
              headers,
            });
            expect(literal.statusCode).toBe(200);
            const literalBody = literal.json<{ items: unknown[]; total: number }>();
            expect(literalBody.items).toHaveLength(0);
            expect(literalBody.total).toBe(0);
          }

          for (const user of [fixture.users.plainUser, fixture.users.readonlyInspector]) {
            const token = await loginToken(app, user.phone);
            const denied = await app.inject({
              method: 'GET',
              url: '/company/members',
              headers: headersFor(fixture.tenantA.tenantId, token),
            });
            expect(denied.statusCode).toBe(403);
            expect(denied.json<{ code: string }>().code).toBe('FORBIDDEN');
          }

          const plainToken = await loginToken(app, fixture.users.plainUser.phone);
          const readonlyToken = await loginToken(app, fixture.users.readonlyInspector.phone);
          const plainHeaders = headersFor(fixture.tenantA.tenantId, plainToken);
          const readonlyHeaders = headersFor(fixture.tenantA.tenantId, readonlyToken);
          const plainMemberId = await findMemberId(appDb, fixture.tenantA.tenantId, fixture.users.plainUser.id);
          const writeAttempts = [
            app.inject({
              method: 'POST',
              url: '/company/members',
              headers: plainHeaders,
              payload: { phone: nextUniqueTestPhone(), name: '测试-无权限新增（演示）', roleCode: 'company_user' },
            }),
            app.inject({
              method: 'PATCH',
              url: `/company/members/${plainMemberId}/role`,
              headers: plainHeaders,
              payload: { roleCode: 'company_user' },
            }),
            app.inject({
              method: 'POST',
              url: `/company/members/${plainMemberId}/deactivate`,
              headers: readonlyHeaders,
            }),
          ];
          for (const attempt of await Promise.all(writeAttempts)) {
            expect(attempt.statusCode).toBe(403);
            expect(attempt.json<{ code: string }>().code).toBe('FORBIDDEN');
          }
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'F-95c 验收：角色列表按查看/管理/主管理员返回可分配项，未登录与无 view 拒绝',
      async () => {
        await withHarness('roles_case', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);

          const ownerResponse = await app.inject({
            method: 'GET',
            url: '/company/members/roles',
            headers,
          });
          expect(ownerResponse.statusCode).toBe(200);
          const ownerBody = ownerResponse.json<{
            roles: { code: string; name: string; assignable: boolean }[];
          }>();
          expect(ownerBody.roles).toEqual([
            { code: 'company_admin', name: '公司管理员', assignable: true },
            { code: 'company_special', name: '特殊用户', assignable: true },
            { code: 'company_user', name: '普通用户', assignable: true },
            { code: 'company_readonly', name: '只读用户', assignable: true },
          ]);
          expect(JSON.stringify(ownerBody)).not.toMatch(/permissions|password|hash/iu);
          expect(ownerResponse.json<Record<string, unknown>>()).not.toHaveProperty('tenantId');

          // 非主管理员：先由主管理员把普通成员提为管理员，再用该账号读取。
          const plainMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.plainUser.id,
          );
          const promote = await app.inject({
            method: 'PATCH',
            url: `/company/members/${plainMemberId}/role`,
            headers,
            payload: { roleCode: 'company_admin' },
          });
          expect(promote.statusCode).toBe(200);
          const nonOwnerToken = await loginToken(app, fixture.users.plainUser.phone);
          const nonOwnerResponse = await app.inject({
            method: 'GET',
            url: '/company/members/roles',
            headers: headersFor(fixture.tenantA.tenantId, nonOwnerToken),
          });
          expect(nonOwnerResponse.statusCode).toBe(200);
          const nonOwnerRoles = nonOwnerResponse.json<{
            roles: { code: string; name: string; assignable: boolean }[];
          }>().roles;
          expect(nonOwnerRoles.map((role) => role.code)).toEqual([
            'company_admin',
            'company_special',
            'company_user',
            'company_readonly',
          ]);
          expect(nonOwnerRoles.find((role) => role.code === 'company_admin')?.assignable).toBe(false);
          for (const code of ['company_special', 'company_user', 'company_readonly']) {
            expect(nonOwnerRoles.find((role) => role.code === code)?.assignable).toBe(true);
          }

          // 无 view：只读角色不在成员查看权限内，拒绝口径与列表一致。
          const readonlyToken = await loginToken(app, fixture.users.readonlyInspector.phone);
          const readonlyDenied = await app.inject({
            method: 'GET',
            url: '/company/members/roles',
            headers: headersFor(fixture.tenantA.tenantId, readonlyToken),
          });
          expect(readonlyDenied.statusCode).toBe(403);
          expect(readonlyDenied.json<{ code: string }>().code).toBe('FORBIDDEN');

          const anonymous = await app.inject({ method: 'GET', url: '/company/members/roles' });
          expect(anonymous.statusCode).toBe(401);

          // 仅 view、无 manage：用最小应用注入访问上下文，验证四条 assignable 全为 false。
          const viewOnlyApp = Fastify();
          const viewOnlyMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.readonlyInspector.id,
          );
          viewOnlyApp.addHook('onRequest', async (request) => {
            request.access = {
              userId: fixture.users.readonlyInspector.id,
              tenantId: fixture.tenantA.tenantId,
              memberId: viewOnlyMemberId,
              permissions: ['company.member.view'],
            };
          });
          registerCompanyMemberRoutes(viewOnlyApp, {
            db: appDb,
            logger: createLogger('silent', { write: () => undefined }),
            env: BASE_ENV,
          });
          await viewOnlyApp.ready();
          try {
            const viewOnlyResponse = await viewOnlyApp.inject({
              method: 'GET',
              url: '/company/members/roles',
            });
            expect(viewOnlyResponse.statusCode).toBe(200);
            const viewOnlyRoles = viewOnlyResponse.json<{
              roles: { code: string; name: string; assignable: boolean }[];
            }>().roles;
            expect(viewOnlyRoles).toHaveLength(4);
            expect(viewOnlyRoles.every((role) => role.assignable === false)).toBe(true);
            expect(viewOnlyRoles.map((role) => role.name)).toEqual([
              '公司管理员',
              '特殊用户',
              '普通用户',
              '只读用户',
            ]);
          } finally {
            await viewOnlyApp.close();
          }
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 3：新增成功并可登录、重复成员 409、非主管理员不能指定公司管理员',
      async () => {
        await withHarness('create_case', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const phone = nextUniqueTestPhone();
          const created = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers,
            payload: {
              phone,
              name: '测试-新增成员（演示）',
              roleCode: 'company_user',
              isActive: true,
            },
          });
          expect(created.statusCode).toBe(201);
          const createdBody = created.json<{
            id: string;
            name: string;
            roleCode: string;
            phoneMasked: string;
            temporaryPassword?: string;
          }>();
          expect(createdBody.name).toBe('测试-新增成员（演示）');
          expect(createdBody.roleCode).toBe('company_user');
          expect(createdBody.phoneMasked).toBe(
            `${phone.slice(0, 3)}${'*'.repeat(phone.length - 7)}${phone.slice(-4)}`,
          );
          expect(createdBody.temporaryPassword).toBeDefined();
          const initialPassword = createdBody.temporaryPassword ?? '';
          expect(initialPassword.length).toBeGreaterThanOrEqual(12);
          expect(createdBody).not.toHaveProperty('password');
          expect(createdBody).not.toHaveProperty('passwordHash');
          expect(createdBody).not.toHaveProperty('password_hash');

          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: initialPassword },
          });
          expect(login.statusCode).toBe(200);
          const loginBody = login.json<{ token: string; mustChangePassword: boolean }>();
          expect(loginBody.mustChangePassword).toBe(true);
          const token = loginBody.token;
          const me = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(me.statusCode).toBe(200);
          const meBody = me.json<{
            tenants: { tenantId: string }[];
            user: { mustChangePassword: boolean };
          }>();
          expect(meBody.tenants.map((tenant) => tenant.tenantId)).toEqual([fixture.tenantA.tenantId]);
          expect(meBody.user.mustChangePassword).toBe(true);

          // 未改密前业务接口被守卫拒绝，改密后标志清除、新密码可登录。
          const blocked = await app.inject({
            method: 'GET',
            url: '/company/members',
            headers: headersFor(fixture.tenantA.tenantId, token),
          });
          expect(blocked.statusCode).toBe(403);
          expect(blocked.json<{ code: string }>().code).toBe('PASSWORD_CHANGE_REQUIRED');
          const newPassword = '测试-改密后口令-甲乙';
          const changed = await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: { authorization: `Bearer ${token}` },
            payload: { oldPassword: initialPassword, newPassword, confirmPassword: newPassword },
          });
          expect(changed.statusCode).toBe(200);
          const changedBody = changed.json<{
            token: string;
            mustChangePassword: boolean;
            user: { id: string; displayName: string };
          }>();
          expect(changedBody.token).toBeTruthy();
          expect(changedBody.mustChangePassword).toBe(false);
          expect(changedBody.user.displayName).toBe('测试-新增成员（演示）');
          expect(JSON.stringify(changedBody)).not.toContain(initialPassword);
          expect(JSON.stringify(changedBody)).not.toContain(newPassword);

          // 强制改密成功后旧临时令牌立即失效，响应里的新令牌可直接使用。
          const oldTokenAfterChange = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(oldTokenAfterChange.statusCode).toBe(401);
          const newTokenMe = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${changedBody.token}` },
          });
          expect(newTokenMe.statusCode).toBe(200);
          expect(
            newTokenMe.json<{ user: { mustChangePassword: boolean } }>().user.mustChangePassword,
          ).toBe(false);

          const oldTempLogin = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: initialPassword },
          });
          expect(oldTempLogin.statusCode).toBe(401);
          const relogin = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: newPassword },
          });
          expect(relogin.statusCode).toBe(200);
          expect(relogin.json<{ mustChangePassword: boolean }>().mustChangePassword).toBe(false);

          const afterCreateList = await app.inject({
            method: 'GET',
            url: '/company/members?name=%E6%96%B0%E5%A2%9E%E6%88%90%E5%91%98',
            headers,
          });
          expect(afterCreateList.statusCode).toBe(200);
          expect(JSON.stringify(afterCreateList.json())).not.toContain(initialPassword);
          expect(afterCreateList.json<{ items: Record<string, unknown>[] }>().items[0]).not.toHaveProperty(
            'temporaryPassword',
          );

          const duplicate = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers,
            payload: {
              phone,
              name: '测试-重复成员（演示）',
              roleCode: 'company_user',
              isActive: true,
            },
          });
          expect(duplicate.statusCode).toBe(409);
          expect(duplicate.json<{ code: string }>().code).toBe('MEMBER_ALREADY_EXISTS');

          const customPhone = nextUniqueTestPhone();
          const customPassword = `测试-${crypto.randomUUID()}`;
          const createCustom = (initialPassword: string) => app.inject({
            method: 'POST', url: '/company/members', headers,
            payload: { phone: customPhone, name: '测试-自设口令', roleCode: 'company_user', initialPassword },
          });
          expect((await createCustom('测试-短')).statusCode).toBe(400);
          const custom = await createCustom(customPassword);
          expect(custom.statusCode).toBe(201);
          expect(custom.json().customCredentialSet).toBe(true);
          expect(custom.json()).not.toHaveProperty('temporaryPassword');
          expect(custom.body).not.toContain(customPassword);
          const firstLogin = await app.inject({
            method: 'POST', url: '/auth/login', payload: { phone: customPhone, password: customPassword },
          });
          expect(firstLogin.statusCode).toBe(200);
          expect(firstLogin.json().mustChangePassword).toBe(true);

          const existingPhone = fixture.users.otherTenantAdmin.phone;
          const linked = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers,
            payload: {
              phone: existingPhone,
              initialPassword: '测试-不应生效口令',
              name: '测试-关联既有用户（演示）',
              roleCode: 'company_readonly',
              isActive: true,
            },
          });
          expect(linked.statusCode).toBe(201);
          expect(linked.json<{ temporaryPassword?: string }>().temporaryPassword).toBeUndefined();
          const oldPasswordLogin = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone: existingPhone, password: ACCESS_TEST_PASSWORD },
          });
          expect(oldPasswordLogin.statusCode).toBe(200);
          const ignoredPasswordLogin = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone: existingPhone, password: '测试-不应生效口令' },
          });
          expect(ignoredPasswordLogin.statusCode).toBe(401);

          const directAdminPhone = nextUniqueTestPhone();
          const directAdmin = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers,
            payload: {
              phone: directAdminPhone,
              name: '测试-主管理员直接新增管理员（演示）',
              roleCode: 'company_admin',
              isActive: true,
            },
          });
          expect(directAdmin.statusCode).toBe(201);
          const directAdminBody = directAdmin.json<{ roleCode: string; isOwner: boolean; status: string; temporaryPassword?: string }>();
          expect(directAdminBody.roleCode).toBe('company_admin');
          expect(directAdminBody.isOwner).toBe(false);
          expect(directAdminBody.status).toBe('active');
          expect(directAdminBody.temporaryPassword).toBeDefined();

          const plainMemberId = await findMemberId(appDb, fixture.tenantA.tenantId, fixture.users.plainUser.id);
          const promote = await app.inject({
            method: 'PATCH',
            url: `/company/members/${plainMemberId}/role`,
            headers,
            payload: { roleCode: 'company_admin' },
          });
          expect(promote.statusCode).toBe(200);
          expect(promote.json<{ roleCode: string; isOwner: boolean }>().roleCode).toBe('company_admin');
          expect(promote.json<{ isOwner: boolean }>().isOwner).toBe(false);

          const nonOwnerAdminToken = await loginToken(app, fixture.users.plainUser.phone);
          const denied = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers: headersFor(fixture.tenantA.tenantId, nonOwnerAdminToken),
            payload: {
              phone: nextUniqueTestPhone(),
              name: '测试-副管理员新增管理员（演示）',
              roleCode: 'company_admin',
              isActive: true,
            },
          });
          expect(denied.statusCode).toBe(403);
          expect(denied.json<{ code: string; message: string }>()).toMatchObject({
            code: 'FORBIDDEN',
            message: '仅主管理员（首个公司管理员）可创建/修改公司管理员',
          });
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'F-97-2 验收 1/2/3/4：外部账号号码不得按同号加入员工名册；纯员工复用与全新号码原行为不变',
      async () => {
        await withHarness('external_guard', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);

          async function readState(userId: string): Promise<{
            users: readonly { display_name: string; password_hash: string; token_version: number }[];
            memberships: readonly { tenant_id: string; kind: string; is_active: boolean }[];
            totals: readonly { members: number; project_members: number }[];
          }> {
            const users = await appDb.query<{
              display_name: string;
              password_hash: string;
              token_version: number;
            }>(`SELECT display_name, password_hash, token_version FROM users WHERE id = $1`, [userId]);
            const memberships = await appDb.query<{
              tenant_id: string;
              kind: string;
              is_active: boolean;
            }>(
              `SELECT tenant_id, kind, is_active FROM tenant_members
               WHERE user_id = $1 ORDER BY tenant_id`,
              [userId],
            );
            const totals = await appDb.query<{ members: number; project_members: number }>(
              `SELECT (SELECT count(*)::int FROM tenant_members) AS members,
                      (SELECT count(*)::int FROM project_members) AS project_members`,
            );
            return { users: users.rows, memberships: memberships.rows, totals: totals.rows };
          }

          async function expectRejected(
            phone: string,
            userId: string,
            forbiddenTexts: readonly string[],
          ): Promise<void> {
            const before = await readState(userId);
            const response = await app.inject({
              method: 'POST',
              url: '/company/members',
              headers,
              payload: {
                phone,
                name: '测试-外部账号转员工（测试）',
                roleCode: 'company_user',
                isActive: true,
              },
            });
            expect(response.statusCode).toBe(409);
            expect(response.json<{ code: string; message: string }>()).toMatchObject({
              code: 'MEMBER_PHONE_EXISTS',
              message: '手机号已存在',
            });
            const rawBody = JSON.stringify(response.json());
            expect(rawBody).not.toContain(phone);
            expect(rawBody).not.toMatch(/password|hash|tenant|party/iu);
            for (const text of forbiddenTexts) {
              expect(rawBody).not.toContain(text);
            }
            // 零写入：姓名、口令摘要、令牌版本、成员/项目关系行数全部不变。
            expect(await readState(userId)).toEqual(before);
          }

          // ① 本公司已有的外部单位联系人账号。
          await expectRejected(fixture.users.extOwner.phone, fixture.users.extOwner.id, [
            '测试-建设单位（演示）',
            '测试-建设单位外部（演示）',
          ]);

          // ② 他公司外部账号（含已停用）。
          const otherTenant = await createTenant(appDb, `测试-他公司租户（测试）-${Date.now()}`);
          const party = await createParty(appDb, tScope(otherTenant.id), {
            type: 'contractor',
            name: '测试-他公司单位（测试）',
          });
          const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
          const externalActive = await createUser(appDb, {
            phone: nextUniqueTestPhone(),
            displayName: '测试-他公司外部甲（测试）',
            passwordHash,
          });
          await addTenantMember(appDb, tScope(otherTenant.id), {
            userId: externalActive.id,
            kind: 'external',
            partyId: party.id,
          });
          const externalInactive = await createUser(appDb, {
            phone: nextUniqueTestPhone(),
            displayName: '测试-他公司外部乙（测试）',
            passwordHash,
          });
          await addTenantMember(appDb, tScope(otherTenant.id), {
            userId: externalInactive.id,
            kind: 'external',
            partyId: party.id,
            isActive: false,
          });

          for (const externalUser of [externalActive, externalInactive]) {
            await expectRejected(externalUser.phone, externalUser.id, [
              '测试-他公司租户（测试）',
              '测试-他公司单位（测试）',
              '测试-他公司外部甲（测试）',
              '测试-他公司外部乙（测试）',
            ]);
            const relation = await appDb.query<{ kind: string; is_active: boolean }>(
              `SELECT kind, is_active FROM tenant_members WHERE user_id = $1`,
              [externalUser.id],
            );
            expect(relation.rows).toHaveLength(1);
            expect(relation.rows[0]).toMatchObject({
              kind: 'external',
              is_active: externalUser.id === externalActive.id,
            });
            const relationInA = await appDb.query<{ count: number }>(
              `SELECT count(*)::int AS count FROM tenant_members
               WHERE tenant_id = $1 AND user_id = $2`,
              [fixture.tenantA.tenantId, externalUser.id],
            );
            expect(relationInA.rows[0]?.count).toBe(0);
          }

          // ③ 他公司纯 staff 用户仍可按原行为加入本公司。
          const userRoleId = await findRoleIdByCode(appDb, 'company_user');
          const pureStaff = await createUser(appDb, {
            phone: nextUniqueTestPhone(),
            displayName: '测试-他公司纯员工（测试）',
            passwordHash,
          });
          await addTenantMember(appDb, tScope(otherTenant.id), {
            userId: pureStaff.id,
            kind: 'staff',
            roleId: userRoleId,
          });
          const joined = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers,
            payload: {
              phone: pureStaff.phone,
              name: '测试-纯员工跨公司复用（测试）',
              roleCode: 'company_readonly',
              isActive: true,
            },
          });
          expect(joined.statusCode).toBe(201);
          const joinedBody = joined.json<{ roleCode: string; temporaryPassword?: string }>();
          expect(joinedBody.roleCode).toBe('company_readonly');
          expect(joinedBody).not.toHaveProperty('temporaryPassword');
          const joinedRelation = await appDb.query<{ kind: string; is_active: boolean }>(
            `SELECT kind, is_active FROM tenant_members
             WHERE tenant_id = $1 AND user_id = $2`,
            [fixture.tenantA.tenantId, pureStaff.id],
          );
          expect(joinedRelation.rows[0]).toMatchObject({ kind: 'staff', is_active: true });
          const joinedLogin = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone: pureStaff.phone, password: ACCESS_TEST_PASSWORD },
          });
          expect(joinedLogin.statusCode).toBe(200);

          // ④ 全新号码仍走一次性口令 + 首登强制改密。
          const freshPhone = nextUniqueTestPhone();
          const created = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers,
            payload: {
              phone: freshPhone,
              name: '测试-全新号码（测试）',
              roleCode: 'company_user',
              isActive: true,
            },
          });
          expect(created.statusCode).toBe(201);
          const createdBody = created.json<{ temporaryPassword?: string }>();
          expect(createdBody.temporaryPassword).toBeDefined();
          const freshLogin = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone: freshPhone, password: createdBody.temporaryPassword ?? '' },
          });
          expect(freshLogin.statusCode).toBe(200);
          expect(freshLogin.json<{ mustChangePassword: boolean }>().mustChangePassword).toBe(true);

          // ⑤ 双向权限回归：无 manage 权限的角色不可调，未登录 401。
          for (const user of [
            fixture.users.specialUser,
            fixture.users.plainUser,
            fixture.users.readonlyInspector,
            fixture.users.extOwner,
          ]) {
            const token = await loginToken(app, user.phone);
            const denied = await app.inject({
              method: 'POST',
              url: '/company/members',
              headers: headersFor(fixture.tenantA.tenantId, token),
              payload: {
                phone: nextUniqueTestPhone(),
                name: '测试-无权限新增（测试）',
                roleCode: 'company_user',
              },
            });
            expect(denied.statusCode).toBe(403);
            expect(denied.json<{ code: string }>().code).toBe('FORBIDDEN');
          }
          const unauthenticated = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers: { 'x-tenant-id': fixture.tenantA.tenantId },
            payload: {},
          });
          expect(unauthenticated.statusCode).toBe(401);
          expect(unauthenticated.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'F-94 验收 1/2/4：管理员重置 → 旧令牌 401、旧密码不能登录、临时口令只能改密；改密后标志清除；审计不含口令',
      async () => {
        await withHarness('reset_password', async ({ app, appDb, fixture, logs }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const targetMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.readonlyInspector.id,
          );
          const oldToken = await loginToken(app, fixture.users.readonlyInspector.phone);
          const before = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${oldToken}` },
          });
          expect(before.statusCode).toBe(200);

          const reset = await app.inject({
            method: 'POST',
            url: `/company/members/${targetMemberId}/reset-password`,
            headers,
          });
          expect(reset.statusCode).toBe(200);
          const resetBody = reset.json<{ temporaryPassword: string }>();
          expect(resetBody.temporaryPassword).toHaveLength(20);
          expect(resetBody.temporaryPassword).toMatch(/^[A-Za-z2-9]+$/u);

          const oldTokenAfter = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${oldToken}` },
          });
          expect(oldTokenAfter.statusCode).toBe(401);

          const oldPasswordLogin = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone: fixture.users.readonlyInspector.phone, password: ACCESS_TEST_PASSWORD },
          });
          expect(oldPasswordLogin.statusCode).toBe(401);

          const tempLogin = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: {
              phone: fixture.users.readonlyInspector.phone,
              password: resetBody.temporaryPassword,
            },
          });
          expect(tempLogin.statusCode).toBe(200);
          const tempBody = tempLogin.json<{ token: string; mustChangePassword: boolean }>();
          expect(tempBody.mustChangePassword).toBe(true);

          const blocked = await app.inject({
            method: 'GET',
            url: '/company/members',
            headers: headersFor(fixture.tenantA.tenantId, tempBody.token),
          });
          expect(blocked.statusCode).toBe(403);
          expect(blocked.json<{ code: string }>().code).toBe('PASSWORD_CHANGE_REQUIRED');

          const me = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${tempBody.token}` },
          });
          expect(me.statusCode).toBe(200);
          expect(me.json<{ user: { mustChangePassword: boolean } }>().user.mustChangePassword).toBe(true);

          const newPassword = '测试-重置后新口令-甲乙';
          const changed = await app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: { authorization: `Bearer ${tempBody.token}` },
            payload: {
              oldPassword: resetBody.temporaryPassword,
              newPassword,
              confirmPassword: newPassword,
            },
          });
          expect(changed.statusCode).toBe(200);
          const changedBody = changed.json<{
            token: string;
            mustChangePassword: boolean;
            user: { id: string; displayName: string };
          }>();
          expect(changedBody.token).toBeTruthy();
          expect(changedBody.mustChangePassword).toBe(false);
          expect(changedBody.user.id).toBe(fixture.users.readonlyInspector.id);
          expect(JSON.stringify(changedBody)).not.toContain(resetBody.temporaryPassword);
          expect(JSON.stringify(changedBody)).not.toContain(newPassword);

          // 强制改密成功后旧临时令牌立即失效，响应里的新令牌可直接使用。
          const oldTempMeAfterChange = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${tempBody.token}` },
          });
          expect(oldTempMeAfterChange.statusCode).toBe(401);
          const newTokenMe = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${changedBody.token}` },
          });
          expect(newTokenMe.statusCode).toBe(200);
          expect(
            newTokenMe.json<{ user: { mustChangePassword: boolean } }>().user.mustChangePassword,
          ).toBe(false);

          const relogin = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone: fixture.users.readonlyInspector.phone, password: newPassword },
          });
          expect(relogin.statusCode).toBe(200);
          expect(relogin.json<{ mustChangePassword: boolean }>().mustChangePassword).toBe(false);

          const audit = await appDb.query<{
            event_type: string;
            actor_user_id: string | null;
            target_user_id: string;
            ip_address: string | null;
          }>(
            `SELECT event_type, actor_user_id, target_user_id, ip_address
             FROM auth_events WHERE target_user_id = $1
             ORDER BY created_at`,
            [fixture.users.readonlyInspector.id],
          );
          expect(audit.rows.map((row) => row.event_type)).toEqual([
            'password_reset',
            'password_change',
          ]);
          expect(audit.rows[0]?.actor_user_id).toBe(fixture.tenantA.ownerUserId);
          expect(audit.rows[0]?.target_user_id).toBe(fixture.users.readonlyInspector.id);
          expect(audit.rows[0]?.ip_address).toBeTruthy();
          expect(JSON.stringify(audit.rows)).not.toContain(resetBody.temporaryPassword);
          expect(JSON.stringify(audit.rows)).not.toContain(newPassword);
          expect(logs.join('')).not.toContain(resetBody.temporaryPassword);
          expect(logs.join('')).not.toContain(newPassword);

          // 列表接口不回传一次性口令。
          const list = await app.inject({ method: 'GET', url: '/company/members', headers });
          expect(list.statusCode).toBe(200);
          expect(JSON.stringify(list.json())).not.toContain(resetBody.temporaryPassword);
          expect(JSON.stringify(list.json())).not.toContain('temporaryPassword');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'F-94 双向权限：主管理员可重置管理员；非主管理员重置管理员 403；不能重置自己；普通/只读/外部/未登录/他公司 401/403',
      async () => {
        await withHarness('reset_permissions', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const ownerHeaders = headersFor(fixture.tenantA.tenantId, ownerToken);
          const ownerMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.tenantA.ownerUserId,
          );
          const plainMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.plainUser.id,
          );
          const readonlyMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.readonlyInspector.id,
          );

          // 不能重置自己（主管理员走改密）。
          const self = await app.inject({
            method: 'POST',
            url: `/company/members/${ownerMemberId}/reset-password`,
            headers: ownerHeaders,
          });
          expect(self.statusCode).toBe(409);
          expect(self.json<{ code: string }>().code).toBe('CANNOT_MODIFY_SELF');

          const normalMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.inspectorStaff.id,
          );
          // 只读用户在提升为管理员之前先测一次：无 manage 权限 → 403。
          const readonlyTokenBefore = await loginToken(app, fixture.users.readonlyInspector.phone);
          const readonlyDenied = await app.inject({
            method: 'POST',
            url: `/company/members/${normalMemberId}/reset-password`,
            headers: headersFor(fixture.tenantA.tenantId, readonlyTokenBefore),
          });
          expect(readonlyDenied.statusCode).toBe(403);
          expect(readonlyDenied.json<{ code: string }>().code).toBe('FORBIDDEN');

          // 主管理员可把普通成员提升为管理员，并重置该管理员。
          const promotePlain = await app.inject({
            method: 'PATCH',
            url: `/company/members/${plainMemberId}/role`,
            headers: ownerHeaders,
            payload: { roleCode: 'company_admin' },
          });
          expect(promotePlain.statusCode).toBe(200);
          const promoteReadonly = await app.inject({
            method: 'PATCH',
            url: `/company/members/${readonlyMemberId}/role`,
            headers: ownerHeaders,
            payload: { roleCode: 'company_admin' },
          });
          expect(promoteReadonly.statusCode).toBe(200);

          const plainAdminToken = await loginToken(app, fixture.users.plainUser.phone);
          const plainAdminHeaders = headersFor(fixture.tenantA.tenantId, plainAdminToken);
          const adminDenied = await app.inject({
            method: 'POST',
            url: `/company/members/${readonlyMemberId}/reset-password`,
            headers: plainAdminHeaders,
          });
          expect(adminDenied.statusCode).toBe(403);
          expect(adminDenied.json<{ code: string }>().code).toBe('FORBIDDEN');

          const ownerDenied = await app.inject({
            method: 'POST',
            url: `/company/members/${ownerMemberId}/reset-password`,
            headers: plainAdminHeaders,
          });
          expect(ownerDenied.statusCode).toBe(403);
          expect(ownerDenied.json<{ code: string }>().code).toBe('FORBIDDEN');

          // 非主管理员可以重置非管理员。
          const nonOwnerAllowed = await app.inject({
            method: 'POST',
            url: `/company/members/${normalMemberId}/reset-password`,
            headers: plainAdminHeaders,
          });
          expect(nonOwnerAllowed.statusCode).toBe(200);
          expect(nonOwnerAllowed.json<{ temporaryPassword: string }>().temporaryPassword).toHaveLength(20);

          // 主管理员可以重置管理员（非主管理员）。
          const ownerAllowed = await app.inject({
            method: 'POST',
            url: `/company/members/${readonlyMemberId}/reset-password`,
            headers: ownerHeaders,
          });
          expect(ownerAllowed.statusCode).toBe(200);

          // 普通、只读、外部、未登录、他公司管理员均被拒。
          const normalRoleToken = await loginToken(app, fixture.users.safetySupervisor.phone);
          const specialToken = await loginToken(app, fixture.users.specialUser.phone);
          const externalToken = await loginToken(app, fixture.users.extOwner.phone);
          const otherTenantToken = await loginToken(app, fixture.users.otherTenantAdmin.phone);
          const deniedCases = [
            {
              token: normalRoleToken,
              tenantId: fixture.tenantA.tenantId,
              expected: 403,
            },
            {
              token: specialToken,
              tenantId: fixture.tenantA.tenantId,
              expected: 403,
            },
            {
              token: externalToken,
              tenantId: fixture.tenantA.tenantId,
              expected: 403,
            },
            {
              token: otherTenantToken,
              tenantId: fixture.tenantA.tenantId,
              expected: 403,
            },
          ];
          for (const entry of deniedCases) {
            const response = await app.inject({
              method: 'POST',
              url: `/company/members/${normalMemberId}/reset-password`,
              headers: headersFor(entry.tenantId, entry.token),
            });
            expect(response.statusCode).toBe(entry.expected);
            expect(response.json<{ code: string }>().code).toBe('FORBIDDEN');
          }
          const anonymous = await app.inject({
            method: 'POST',
            url: `/company/members/${normalMemberId}/reset-password`,
            headers: { 'x-tenant-id': fixture.tenantA.tenantId },
          });
          expect(anonymous.statusCode).toBe(401);
          expect(anonymous.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

          // 停用用户：旧令牌立即 401。
          const disabledToken = await loginToken(app, fixture.users.multi.phone);
          await appDb.query(`UPDATE users SET is_active = FALSE WHERE id = $1`, [fixture.users.multi.id]);
          const disabled = await app.inject({
            method: 'POST',
            url: `/company/members/${normalMemberId}/reset-password`,
            headers: headersFor(fixture.tenantA.tenantId, disabledToken),
          });
          expect(disabled.statusCode).toBe(401);
          expect(disabled.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

          // 他公司管理员用本公司租户头重置别家成员：404，不泄露存在性。
          const crossTenant = await app.inject({
            method: 'POST',
            url: `/company/members/${normalMemberId}/reset-password`,
            headers: headersFor(fixture.tenantB.tenantId, otherTenantToken),
          });
          expect(crossTenant.statusCode).toBe(404);
          expect(crossTenant.json<{ code: string }>().code).toBe('NOT_FOUND');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'F-94b：停用成员（成员行或用户账号停用）重置密码 409，且不写哈希/令牌版本/强制改密/会话/审计；重新启用后可重置',
      async () => {
        await withHarness('reset_disabled', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);

          const snapshotUser = async (userId: string) => {
            const user = await appDb.query<{
              password_hash: string;
              token_version: number;
              must_change_password: boolean;
            }>(
              `SELECT password_hash, token_version, must_change_password FROM users WHERE id = $1`,
              [userId],
            );
            const sessions = await appDb.query<{ id: string; revoked_at: Date | null }>(
              `SELECT id, revoked_at FROM auth_sessions WHERE user_id = $1 ORDER BY id`,
              [userId],
            );
            const audit = await appDb.query<{ count: string }>(
              `SELECT COUNT(*)::text AS count FROM auth_events WHERE target_user_id = $1`,
              [userId],
            );
            return {
              user: user.rows[0],
              sessions: sessions.rows,
              auditCount: audit.rows[0]?.count,
            };
          };

          // 一、成员行停用：先建立会话行，确保「会话行不变」有实际内容可对比。
          const inspector = fixture.users.inspectorStaff;
          const inspectorMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            inspector.id,
          );
          await loginToken(app, inspector.phone);

          const deactivated = await app.inject({
            method: 'POST',
            url: `/company/members/${inspectorMemberId}/deactivate`,
            headers,
          });
          expect(deactivated.statusCode).toBe(200);
          const memberDisabledBaseline = await snapshotUser(inspector.id);

          const blockedByMember = await app.inject({
            method: 'POST',
            url: `/company/members/${inspectorMemberId}/reset-password`,
            headers,
          });
          expect(blockedByMember.statusCode).toBe(409);
          expect(blockedByMember.json<{ code: string; message: string }>()).toMatchObject({
            code: 'ACCOUNT_DISABLED',
            message: '该成员已停用，请先启用后再重置密码',
          });
          expect(blockedByMember.json()).not.toHaveProperty('temporaryPassword');
          expect(await snapshotUser(inspector.id)).toEqual(memberDisabledBaseline);

          const activated = await app.inject({
            method: 'POST',
            url: `/company/members/${inspectorMemberId}/activate`,
            headers,
          });
          expect(activated.statusCode).toBe(200);
          const afterActivate = await app.inject({
            method: 'POST',
            url: `/company/members/${inspectorMemberId}/reset-password`,
            headers,
          });
          expect(afterActivate.statusCode).toBe(200);
          expect(afterActivate.json<{ temporaryPassword: string }>().temporaryPassword).toHaveLength(20);
          expect((await snapshotUser(inspector.id)).user?.must_change_password).toBe(true);

          // 二、用户账号停用（成员行仍启用）。
          const plain = fixture.users.plainUser;
          const plainMemberId = await findMemberId(appDb, fixture.tenantA.tenantId, plain.id);
          await loginToken(app, plain.phone);
          await appDb.query(`UPDATE users SET is_active = FALSE WHERE id = $1`, [plain.id]);
          const userDisabledBaseline = await snapshotUser(plain.id);

          const blockedByUser = await app.inject({
            method: 'POST',
            url: `/company/members/${plainMemberId}/reset-password`,
            headers,
          });
          expect(blockedByUser.statusCode).toBe(409);
          expect(blockedByUser.json<{ code: string }>().code).toBe('ACCOUNT_DISABLED');
          expect(blockedByUser.json()).not.toHaveProperty('temporaryPassword');
          expect(await snapshotUser(plain.id)).toEqual(userDisabledBaseline);

          await appDb.query(`UPDATE users SET is_active = TRUE WHERE id = $1`, [plain.id]);
          const afterUserEnable = await app.inject({
            method: 'POST',
            url: `/company/members/${plainMemberId}/reset-password`,
            headers,
          });
          expect(afterUserEnable.statusCode).toBe(200);
          expect(afterUserEnable.json<{ temporaryPassword: string }>().temporaryPassword).toHaveLength(20);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'F-94b 审核修复：仅本公司成员可重置；跨公司/平台管理员 403 且零写入；跨公司且停用仍 409 且零写入',
      async () => {
        await withHarness('reset_global_scope_guard', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const blockedMessage = '该账号不能由公司管理员重置，请联系平台管理员';

          const snapshotUser = async (userId: string) => {
            const user = await appDb.query<{
              password_hash: string;
              token_version: number;
              must_change_password: boolean;
            }>(
              `SELECT password_hash, token_version, must_change_password FROM users WHERE id = $1`,
              [userId],
            );
            const sessions = await appDb.query<{ id: string; revoked_at: Date | null }>(
              `SELECT id, revoked_at FROM auth_sessions WHERE user_id = $1 ORDER BY id`,
              [userId],
            );
            const audit = await appDb.query<{ count: string }>(
              `SELECT COUNT(*)::text AS count FROM auth_events WHERE target_user_id = $1`,
              [userId],
            );
            return {
              user: user.rows[0],
              sessions: sessions.rows,
              auditCount: audit.rows[0]?.count,
            };
          };

          // 双向对照：仅属于本公司的普通成员，公司管理员仍可重置并拿到一次性口令。
          const localMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.inspectorStaff.id,
          );
          const localAllowed = await app.inject({
            method: 'POST',
            url: `/company/members/${localMemberId}/reset-password`,
            headers,
          });
          expect(localAllowed.statusCode).toBe(200);
          expect(localAllowed.json<{ temporaryPassword: string }>().temporaryPassword).toHaveLength(20);

          // 反向 1：目标同时是丙公司成员（tenantA + tenantC），重置全局口令会影响其另一公司会话。
          const multi = fixture.users.multi;
          const multiMemberId = await findMemberId(appDb, fixture.tenantA.tenantId, multi.id);
          const otherMembership = await appDb.query<{ exists: boolean }>(
            `SELECT EXISTS (
               SELECT 1 FROM tenant_members
               WHERE user_id = $1 AND tenant_id <> $2
             ) AS exists`,
            [multi.id, fixture.tenantA.tenantId],
          );
          expect(otherMembership.rows[0]?.exists).toBe(true);
          await loginToken(app, multi.phone);
          const multiBaseline = await snapshotUser(multi.id);
          expect(multiBaseline.sessions.length).toBeGreaterThan(0);
          expect(multiBaseline.sessions.every((session) => session.revoked_at === null)).toBe(true);

          const crossCompanyDenied = await app.inject({
            method: 'POST',
            url: `/company/members/${multiMemberId}/reset-password`,
            headers,
          });
          expect(crossCompanyDenied.statusCode).toBe(403);
          expect(crossCompanyDenied.json<{ code: string; message: string }>()).toMatchObject({
            code: 'FORBIDDEN',
            message: blockedMessage,
          });
          expect(crossCompanyDenied.json()).not.toHaveProperty('temporaryPassword');
          expect(await snapshotUser(multi.id)).toEqual(multiBaseline);

          // 反向 2：目标本身是平台管理员，同时被加为甲公司成员；公司管理员不得重置。
          const platformAdmin = fixture.users.platformAdmin;
          const linkedPlatformAdmin = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers,
            payload: {
              phone: platformAdmin.phone,
              name: '测试-平台管理员兼公司成员（演示）',
              roleCode: 'company_user',
              isActive: true,
            },
          });
          expect(linkedPlatformAdmin.statusCode).toBe(201);
          const platformAdminMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            platformAdmin.id,
          );
          await loginToken(app, platformAdmin.phone);
          const platformAdminBaseline = await snapshotUser(platformAdmin.id);
          expect(platformAdminBaseline.sessions.length).toBeGreaterThan(0);
          expect(platformAdminBaseline.sessions.every((session) => session.revoked_at === null)).toBe(true);

          const platformAdminDenied = await app.inject({
            method: 'POST',
            url: `/company/members/${platformAdminMemberId}/reset-password`,
            headers,
          });
          expect(platformAdminDenied.statusCode).toBe(403);
          expect(platformAdminDenied.json<{ code: string; message: string }>()).toMatchObject({
            code: 'FORBIDDEN',
            message: blockedMessage,
          });
          // 平台账号与跨公司账号返回同一文案，不披露具体归属。
          expect(platformAdminDenied.json<{ message: string }>().message).toBe(
            crossCompanyDenied.json<{ message: string }>().message,
          );
          expect(platformAdminDenied.json()).not.toHaveProperty('temporaryPassword');
          expect(await snapshotUser(platformAdmin.id)).toEqual(platformAdminBaseline);

          // 反向 3：目标属于其他公司且在本公司被停用。停用 409 保持原优先级，
          // 因此这里断言 409 ACCOUNT_DISABLED（而非跨公司 403），并确认同样零写入。
          const deactivated = await app.inject({
            method: 'POST',
            url: `/company/members/${multiMemberId}/deactivate`,
            headers,
          });
          expect(deactivated.statusCode).toBe(200);
          const disabledBaseline = await snapshotUser(multi.id);
          const disabledDenied = await app.inject({
            method: 'POST',
            url: `/company/members/${multiMemberId}/reset-password`,
            headers,
          });
          expect(disabledDenied.statusCode).toBe(409);
          expect(disabledDenied.json<{ code: string }>().code).toBe('ACCOUNT_DISABLED');
          expect(disabledDenied.json()).not.toHaveProperty('temporaryPassword');
          expect(await snapshotUser(multi.id)).toEqual(disabledBaseline);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'P2-2：新增公司管理员整体事务回滚，失败重试不再 409',
      async () => {
        await withHarness('create_transaction', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const phone = nextUniqueTestPhone();
          const payload = {
            phone,
            name: '测试-事务回滚成员（演示）',
            roleCode: 'company_admin',
            isActive: false,
          };

          await appDb.query(
            `CREATE FUNCTION test_fail_promotion() RETURNS trigger
             LANGUAGE plpgsql AS $$
             BEGIN
               IF NEW.role_id = (SELECT id FROM roles WHERE code = 'company_admin') THEN
                 RAISE EXCEPTION '测试-注入角色提升失败';
               END IF;
               RETURN NEW;
             END;
             $$`,
          );
          await appDb.query(
            `CREATE TRIGGER test_fail_promotion
             BEFORE UPDATE OF role_id ON tenant_members
             FOR EACH ROW EXECUTE FUNCTION test_fail_promotion()`,
          );
          try {
            const failed = await app.inject({ method: 'POST', url: '/company/members', headers, payload });
            expect(failed.statusCode).toBe(500);
          } finally {
            await appDb.query('DROP TRIGGER test_fail_promotion ON tenant_members');
            await appDb.query('DROP FUNCTION test_fail_promotion()');
          }

          const orphanUsers = await appDb.query<{ count: number }>(
            `SELECT count(*)::int AS count FROM users WHERE phone = $1`,
            [phone],
          );
          expect(orphanUsers.rows[0]?.count).toBe(0);
          const orphanMembers = await appDb.query<{ count: number }>(
            `SELECT count(*)::int AS count FROM tenant_members WHERE tenant_id = $1 AND user_id IN (
               SELECT id FROM users WHERE phone = $2
             )`,
            [fixture.tenantA.tenantId, phone],
          );
          expect(orphanMembers.rows[0]?.count).toBe(0);

          const retry = await app.inject({ method: 'POST', url: '/company/members', headers, payload });
          expect(retry.statusCode).toBe(201);
          const retryBody = retry.json<{ roleCode: string; isOwner: boolean; status: string }>();
          expect(retryBody.roleCode).toBe('company_admin');
          expect(retryBody.isOwner).toBe(false);
          expect(retryBody.status).toBe('inactive');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'P2-3：唯一约束冲突映射 409 且日志不写 DETAIL 里的电话',
      async () => {
        await withHarness('unique_conflict', async ({ app, appDb, fixture, logs }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const phone = nextUniqueTestPhone();
          const detailMarker = '19900001234';
          const payload = {
            phone,
            name: '测试-唯一冲突成员（演示）',
            roleCode: 'company_user',
            isActive: true,
          };

          await appDb.query(
            `CREATE FUNCTION test_unique_violation() RETURNS trigger
             LANGUAGE plpgsql AS $$
             BEGIN
               RAISE EXCEPTION USING
                 ERRCODE = '23505',
                 MESSAGE = 'duplicate key value violates unique constraint "tenant_members_tenant_user_key"',
                 DETAIL = 'Key (phone)=(${detailMarker}) already exists.';
               RETURN NEW;
             END;
             $$`,
          );
          await appDb.query(
            `CREATE TRIGGER test_unique_violation
             BEFORE INSERT ON tenant_members
             FOR EACH ROW EXECUTE FUNCTION test_unique_violation()`,
          );
          const conflict = await (async () => {
            try {
              return await app.inject({ method: 'POST', url: '/company/members', headers, payload });
            } finally {
              await appDb.query('DROP TRIGGER test_unique_violation ON tenant_members');
              await appDb.query('DROP FUNCTION test_unique_violation()');
            }
          })();

          expect(conflict.statusCode).toBe(409);
          const conflictBody = conflict.json<{ code: string; requestId: string }>();
          expect(conflictBody.code).toBe('MEMBER_ALREADY_EXISTS');
          const conflictLogs = logs.filter((line) => line.includes(conflictBody.requestId));
          expect(conflictLogs.some((line) => line.includes('unique constraint violation'))).toBe(true);
          for (const line of conflictLogs) {
            expect(line).not.toContain(detailMarker);
            expect(line).not.toContain('DETAIL');
            expect(line).not.toContain('already exists');
          }

          const orphanUsers = await appDb.query<{ count: number }>(
            `SELECT count(*)::int AS count FROM users WHERE phone = $1`,
            [phone],
          );
          expect(orphanUsers.rows[0]?.count).toBe(0);

          const retry = await app.inject({ method: 'POST', url: '/company/members', headers, payload });
          expect(retry.statusCode).toBe(201);
          expect(retry.json<{ roleCode: string }>().roleCode).toBe('company_user');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 4/5：不能改/停自己与主管理员；主管理员可提升普通用户，非主管理员不能动管理员',
      async () => {
        await withHarness('admin_rules', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const ownerMemberId = await findMemberId(appDb, fixture.tenantA.tenantId, fixture.tenantA.ownerUserId);
          const plainMemberId = await findMemberId(appDb, fixture.tenantA.tenantId, fixture.users.plainUser.id);
          const readonlyMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.readonlyInspector.id,
          );

          const selfRole = await app.inject({
            method: 'PATCH',
            url: `/company/members/${ownerMemberId}/role`,
            headers,
            payload: { roleCode: 'company_user' },
          });
          expect(selfRole.statusCode).toBe(409);
          expect(selfRole.json<{ code: string }>().code).toBe('CANNOT_MODIFY_SELF');

          const selfDeactivate = await app.inject({
            method: 'POST',
            url: `/company/members/${ownerMemberId}/deactivate`,
            headers,
          });
          expect(selfDeactivate.statusCode).toBe(409);
          expect(selfDeactivate.json<{ code: string }>().code).toBe('CANNOT_MODIFY_SELF');

          for (const memberId of [plainMemberId, readonlyMemberId]) {
            const promoted = await app.inject({
              method: 'PATCH',
              url: `/company/members/${memberId}/role`,
              headers,
              payload: { roleCode: 'company_admin' },
            });
            expect(promoted.statusCode).toBe(200);
            expect(promoted.json<{ roleCode: string }>().roleCode).toBe('company_admin');
          }

          const plainAdminToken = await loginToken(app, fixture.users.plainUser.phone);
          const plainAdminHeaders = headersFor(fixture.tenantA.tenantId, plainAdminToken);

          const ownerRole = await app.inject({
            method: 'PATCH',
            url: `/company/members/${ownerMemberId}/role`,
            headers: plainAdminHeaders,
            payload: { roleCode: 'company_user' },
          });
          expect(ownerRole.statusCode).toBe(409);
          expect(ownerRole.json<{ code: string }>().code).toBe('CANNOT_MODIFY_OWNER');

          const ownerDeactivate = await app.inject({
            method: 'POST',
            url: `/company/members/${ownerMemberId}/deactivate`,
            headers: plainAdminHeaders,
          });
          expect(ownerDeactivate.statusCode).toBe(409);
          expect(ownerDeactivate.json<{ code: string }>().code).toBe('CANNOT_MODIFY_OWNER');

          const peerRole = await app.inject({
            method: 'PATCH',
            url: `/company/members/${readonlyMemberId}/role`,
            headers: plainAdminHeaders,
            payload: { roleCode: 'company_user' },
          });
          expect(peerRole.statusCode).toBe(403);
          expect(peerRole.json<{ code: string; message: string }>()).toMatchObject({
            code: 'FORBIDDEN',
            message: '仅主管理员（首个公司管理员）可创建/修改公司管理员',
          });

          const peerDeactivate = await app.inject({
            method: 'POST',
            url: `/company/members/${readonlyMemberId}/deactivate`,
            headers: plainAdminHeaders,
          });
          expect(peerDeactivate.statusCode).toBe(403);
          expect(peerDeactivate.json<{ code: string }>().code).toBe('FORBIDDEN');

          const peer = await appDb.query<{ role_id: string; is_active: boolean }>(
            `SELECT m.role_id, m.is_active FROM tenant_members m WHERE m.tenant_id = $1 AND m.id = $2`,
            [fixture.tenantA.tenantId, readonlyMemberId],
          );
          const adminRole = await appDb.query<{ id: string }>(`SELECT id FROM roles WHERE code = 'company_admin'`);
          expect(peer.rows[0]?.role_id).toBe(adminRole.rows[0]?.id);
          expect(peer.rows[0]?.is_active).toBe(true);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 6：停用后旧令牌立即 401，启用后重新登录可用',
      async () => {
        await withHarness('deactivate_case', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const plainMemberId = await findMemberId(appDb, fixture.tenantA.tenantId, fixture.users.plainUser.id);
          const promoted = await app.inject({
            method: 'PATCH',
            url: `/company/members/${plainMemberId}/role`,
            headers,
            payload: { roleCode: 'company_admin' },
          });
          expect(promoted.statusCode).toBe(200);
          const plainToken = await loginToken(app, fixture.users.plainUser.phone);
          const plainHeaders = headersFor(fixture.tenantA.tenantId, plainToken);

          const before = await app.inject({ method: 'GET', url: '/company/members', headers: plainHeaders });
          expect(before.statusCode).toBe(200);

          const deactivated = await app.inject({
            method: 'POST',
            url: `/company/members/${plainMemberId}/deactivate`,
            headers,
          });
          expect(deactivated.statusCode).toBe(200);
          expect(deactivated.json<{ status: string }>().status).toBe('inactive');

          const oldToken = await app.inject({ method: 'GET', url: '/company/members', headers: plainHeaders });
          expect(oldToken.statusCode).toBe(401);
          expect(oldToken.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

          const activated = await app.inject({
            method: 'POST',
            url: `/company/members/${plainMemberId}/activate`,
            headers,
          });
          expect(activated.statusCode).toBe(200);
          expect(activated.json<{ status: string }>().status).toBe('active');

          const stillOld = await app.inject({ method: 'GET', url: '/company/members', headers: plainHeaders });
          expect(stillOld.statusCode).toBe(401);

          const freshToken = await loginToken(app, fixture.users.plainUser.phone);
          const fresh = await app.inject({
            method: 'GET',
            url: '/company/members',
            headers: headersFor(fixture.tenantA.tenantId, freshToken),
          });
          expect(fresh.statusCode).toBe(200);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'P2-1：停用本租户成员只影响本租户，另一公司旧令牌仍 200；本租户 403',
      async () => {
        await withHarness('multi_tenant_deactivate', async ({ app, appDb, fixture }) => {
          const bToken = await loginToken(app, fixture.users.otherTenantAdmin.phone);
          const bHeaders = headersFor(fixture.tenantB.tenantId, bToken);
          const aOwnerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const aHeaders = headersFor(fixture.tenantA.tenantId, aOwnerToken);

          const linked = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers: aHeaders,
            payload: {
              phone: fixture.users.otherTenantAdmin.phone,
              name: '测试-跨公司管理员（演示）',
              roleCode: 'company_admin',
              isActive: true,
            },
          });
          expect(linked.statusCode).toBe(201);
          const linkedBody = linked.json<{ id: string; roleCode: string; isOwner: boolean }>();
          expect(linkedBody.roleCode).toBe('company_admin');
          expect(linkedBody.isOwner).toBe(false);

          const beforeA = await app.inject({ method: 'GET', url: '/company/members', headers: {
            authorization: `Bearer ${bToken}`,
            'x-tenant-id': fixture.tenantA.tenantId,
          } });
          expect(beforeA.statusCode).toBe(200);

          const versionBefore = await appDb.query<{ token_version: number }>(
            `SELECT token_version FROM users WHERE id = $1`,
            [fixture.users.otherTenantAdmin.id],
          );

          const deactivated = await app.inject({
            method: 'POST',
            url: `/company/members/${linkedBody.id}/deactivate`,
            headers: aHeaders,
          });
          expect(deactivated.statusCode).toBe(200);
          expect(deactivated.json<{ status: string }>().status).toBe('inactive');

          const afterA = await app.inject({
            method: 'GET',
            url: '/company/members',
            headers: {
              authorization: `Bearer ${bToken}`,
              'x-tenant-id': fixture.tenantA.tenantId,
            },
          });
          expect(afterA.statusCode).toBe(403);
          expect(afterA.json<{ code: string }>().code).toBe('FORBIDDEN');

          const afterB = await app.inject({ method: 'GET', url: '/company/members', headers: bHeaders });
          expect(afterB.statusCode).toBe(200);
          expect(afterB.json<{ viewer: { isOwner: boolean } }>().viewer.isOwner).toBe(true);

          const versionAfter = await appDb.query<{ token_version: number }>(
            `SELECT token_version FROM users WHERE id = $1`,
            [fixture.users.otherTenantAdmin.id],
          );
          expect(versionAfter.rows[0]?.token_version).toBe(versionBefore.rows[0]?.token_version);

          const membership = await appDb.query<{ tenant_id: string; is_active: boolean }>(
            `SELECT tenant_id, is_active FROM tenant_members
             WHERE user_id = $1 ORDER BY tenant_id`,
            [fixture.users.otherTenantAdmin.id],
          );
          expect(membership.rows).toHaveLength(2);
          const byTenant = new Map(membership.rows.map((row) => [row.tenant_id, row.is_active]));
          expect(byTenant.get(fixture.tenantA.tenantId)).toBe(false);
          expect(byTenant.get(fixture.tenantB.tenantId)).toBe(true);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 7：跨公司 memberId 改角色/停用 404 且乙公司数据不变；乙管理员可正常操作',
      async () => {
        await withHarness('cross_tenant', async ({ app, appDb, fixture }) => {
          const bOwnerToken = await loginToken(app, fixture.users.otherTenantAdmin.phone);
          const bHeaders = headersFor(fixture.tenantB.tenantId, bOwnerToken);
          const bPhone = nextUniqueTestPhone();
          const created = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers: bHeaders,
            payload: {
              phone: bPhone,
              name: '测试-乙公司成员（演示）',
              roleCode: 'company_user',
              isActive: true,
            },
          });
          expect(created.statusCode).toBe(201);
          const bMemberId = created.json<{ id: string }>().id;

          const aOwnerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const aHeaders = headersFor(fixture.tenantA.tenantId, aOwnerToken);
          const aRole = await app.inject({
            method: 'PATCH',
            url: `/company/members/${bMemberId}/role`,
            headers: aHeaders,
            payload: { roleCode: 'company_readonly' },
          });
          expect(aRole.statusCode).toBe(404);
          expect(aRole.json<{ code: string }>().code).toBe('NOT_FOUND');
          const aDeactivate = await app.inject({
            method: 'POST',
            url: `/company/members/${bMemberId}/deactivate`,
            headers: aHeaders,
          });
          expect(aDeactivate.statusCode).toBe(404);
          expect(aDeactivate.json<{ code: string }>().code).toBe('NOT_FOUND');

          const externalMemberId = fixture.users.extOwner.memberId;
          const externalRole = await app.inject({
            method: 'PATCH',
            url: `/company/members/${externalMemberId}/role`,
            headers: aHeaders,
            payload: { roleCode: 'company_user' },
          });
          expect(externalRole.statusCode).toBe(404);
          expect(externalRole.json<{ code: string }>().code).toBe('NOT_FOUND');
          for (const action of ['deactivate', 'activate']) {
            const externalAction = await app.inject({
              method: 'POST',
              url: `/company/members/${externalMemberId}/${action}`,
              headers: aHeaders,
            });
            expect(externalAction.statusCode).toBe(404);
            expect(externalAction.json<{ code: string }>().code).toBe('NOT_FOUND');
          }
          const externalRow = await appDb.query<{ role_id: string | null; is_active: boolean }>(
            `SELECT role_id, is_active FROM tenant_members
             WHERE tenant_id = $1 AND id = $2`,
            [fixture.tenantA.tenantId, externalMemberId],
          );
          expect(externalRow.rows[0]?.role_id).toBeNull();
          expect(externalRow.rows[0]?.is_active).toBe(true);

          const unchanged = await appDb.query<{ role_id: string; is_active: boolean }>(
            `SELECT m.role_id, m.is_active FROM tenant_members m WHERE m.tenant_id = $1 AND m.id = $2`,
            [fixture.tenantB.tenantId, bMemberId],
          );
          const userRole = await appDb.query<{ id: string }>(`SELECT id FROM roles WHERE code = 'company_user'`);
          expect(unchanged.rows[0]?.role_id).toBe(userRole.rows[0]?.id);
          expect(unchanged.rows[0]?.is_active).toBe(true);

          const bUpdate = await app.inject({
            method: 'PATCH',
            url: `/company/members/${bMemberId}/role`,
            headers: bHeaders,
            payload: { roleCode: 'company_readonly' },
          });
          expect(bUpdate.statusCode).toBe(200);
          expect(bUpdate.json<{ roleCode: string }>().roleCode).toBe('company_readonly');

          const aList = await app.inject({ method: 'GET', url: '/company/members', headers: aHeaders });
          expect(aList.statusCode).toBe(200);
          expect(JSON.stringify(aList.json())).not.toContain(bPhone);
          expect(JSON.stringify(aList.json())).not.toContain('测试-乙公司成员（演示）');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 8：未登录访问公司成员接口 401 UNAUTHENTICATED',
      async () => {
        await withHarness('unauth_case', async ({ app, fixture }) => {
          const memberId = '00000000-0000-4000-8000-000000000000';
          const requests = [
            { method: 'GET' as const, url: '/company/members' },
            { method: 'POST' as const, url: '/company/members', payload: {} },
            {
              method: 'PATCH' as const,
              url: `/company/members/${memberId}/role`,
              payload: { roleCode: 'company_user' },
            },
            { method: 'POST' as const, url: `/company/members/${memberId}/deactivate` },
            { method: 'POST' as const, url: `/company/members/${memberId}/activate` },
          ];
          for (const request of requests) {
            const response = await app.inject({
              method: request.method,
              url: request.url,
              headers: { 'x-tenant-id': fixture.tenantA.tenantId },
              ...('payload' in request ? { payload: request.payload } : {}),
            });
            expect(response.statusCode).toBe(401);
            expect(response.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
          }
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-95a 详情：字段与列表一致、后 6 位按权限脱敏、无口令字段；不存在/他公司/越权按 404/403/401',
      async () => {
        await withHarness('member_detail_case', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const plainMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.plainUser.id,
          );
          const original = await appDb.query<{ display_name: string; id_card_last6: string | null }>(
            `SELECT display_name, id_card_last6 FROM users WHERE id = $1`,
            [fixture.users.plainUser.id],
          );
          await appDb.query(`UPDATE users SET id_card_last6 = '123456' WHERE id = $1`, [
            fixture.users.plainUser.id,
          ]);
          try {
            const detailResponse = await app.inject({
              method: 'GET',
              url: `/company/members/${plainMemberId}`,
              headers,
            });
            expect(detailResponse.statusCode).toBe(200);
            const detail = detailResponse.json<CompanyMemberDetail & { canEditProfile: boolean }>();
            expect(Object.keys(detail).sort()).toEqual(
              [
                'canDelete',
                'canEditProfile',
                'createdAt',
                'employeeCode',
                'hasSignature',
                'id',
                'idCardLast6',
                'isOwner',
                'isSelf',
                'name',
                'phoneMasked',
                'roleCode',
                'roleName',
                'status',
                'updatedAt',
              ].sort(),
            );
            expect(detail.canEditProfile).toBe(true);
            expect(detail.id).toBe(plainMemberId);
            expect(detail.name).toBe('测试-普通专监（演示）');
            expect(detail.roleCode).toBe('company_user');
            expect(detail.roleName).toBe('普通用户');
            expect(detail.employeeCode).toMatch(/^YG\d{4}$/);
            expect(detail.phoneMasked).toMatch(/^\d{3}\*+\d{4}$/);
            expect(detail.idCardLast6).toBe('123456');

            const updatedRow = await appDb.query<{ updated_at: Date }>(
              `SELECT updated_at FROM users WHERE id = $1`,
              [fixture.users.plainUser.id],
            );
            expect(detail.updatedAt).toBe(updatedRow.rows[0]?.updated_at.toISOString());

            const listResponse = await app.inject({ method: 'GET', url: '/company/members', headers });
            expect(listResponse.statusCode).toBe(200);
            const listBody = listResponse.json<{ items: CompanyMemberDetail[] }>();
            const fromList = listBody.items.find((item) => item.id === plainMemberId);
            expect(fromList).toBeDefined();
            expect({
              name: fromList?.name,
              employeeCode: fromList?.employeeCode,
              roleCode: fromList?.roleCode,
              phoneMasked: fromList?.phoneMasked,
              status: fromList?.status,
              createdAt: fromList?.createdAt,
            }).toEqual({
              name: detail.name,
              employeeCode: detail.employeeCode,
              roleCode: detail.roleCode,
              phoneMasked: detail.phoneMasked,
              status: detail.status,
              createdAt: detail.createdAt,
            });
            expect(JSON.stringify({ detail, listBody })).not.toMatch(/password|passwordHash|hash/iu);

            // 非管理员视角（canManage=false）：手机号与证件号都只能拿到公共函数脱敏后的值。
            const viewOnly = await findCompanyMemberProfile(
              appDb,
              tScope(fixture.tenantA.tenantId),
              plainMemberId,
              fixture.tenantA.ownerUserId,
              false,
            );
            const plainPhone = fixture.users.plainUser.phone;
            expect(viewOnly?.phoneMasked).toBe(redactPhone(plainPhone));
            expect(viewOnly?.phoneMasked).not.toBe(plainPhone);
            expect(viewOnly?.idCardLast6).toBe(redactIdCard('123456'));
            expect(viewOnly?.idCardLast6).not.toBe('123456');
            const managerView = await findCompanyMemberProfile(
              appDb,
              tScope(fixture.tenantA.tenantId),
              plainMemberId,
              fixture.tenantA.ownerUserId,
              true,
            );
            expect(managerView?.idCardLast6).toBe('123456');

            const otherTenantMemberId = await findMemberId(
              appDb,
              fixture.tenantB.tenantId,
              fixture.users.otherTenantAdmin.id,
            );
            for (const memberId of [otherTenantMemberId, '00000000-0000-4000-8000-000000000000']) {
              const missing = await app.inject({
                method: 'GET',
                url: `/company/members/${memberId}`,
                headers,
              });
              expect(missing.statusCode).toBe(404);
              const body = missing.json<{ code: string; message: string }>();
              expect(body.code).toBe('NOT_FOUND');
              expect(body.message).toBe('成员不存在');
            }

            const unauthenticated = await app.inject({
              method: 'GET',
              url: `/company/members/${plainMemberId}`,
              headers: { 'x-tenant-id': fixture.tenantA.tenantId },
            });
            expect(unauthenticated.statusCode).toBe(401);
            expect(unauthenticated.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

            for (const user of [
              fixture.users.plainUser,
              fixture.users.readonlyInspector,
              fixture.users.extOwner,
            ]) {
              const token = await loginToken(app, user.phone);
              const denied = await app.inject({
                method: 'GET',
                url: `/company/members/${plainMemberId}`,
                headers: headersFor(fixture.tenantA.tenantId, token),
              });
              expect(denied.statusCode).toBe(403);
              expect(denied.json<{ code: string }>().code).toBe('FORBIDDEN');
            }
          } finally {
            await appDb.query(
              `UPDATE users SET display_name = $2, id_card_last6 = $3 WHERE id = $1`,
              [fixture.users.plainUser.id, original.rows[0]?.display_name, original.rows[0]?.id_card_last6],
            );
          }
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-95a 资料编辑：姓名/手机/后 6 位成功且列表回读一致；撞号 409 不泄露他租户；不改角色',
      async () => {
        await withHarness('member_profile_update_case', async ({ app, appDb, fixture, logs }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const plainMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.plainUser.id,
          );
          const original = await appDb.query<{
            phone: string;
            display_name: string;
            id_card_last6: string | null;
            role_id: string;
          }>(
            `SELECT u.phone, u.display_name, u.id_card_last6, m.role_id
             FROM users u
             INNER JOIN tenant_members m ON m.user_id = u.id
             WHERE m.tenant_id = $1 AND m.id = $2`,
            [fixture.tenantA.tenantId, plainMemberId],
          );
          const newPhone = nextUniqueTestPhone();
          const newName = '演示-成员甲（测试）';
          const newIdCardLast6 = '654321';
          try {
            const before = await app.inject({
              method: 'GET',
              url: `/company/members/${plainMemberId}`,
              headers,
            });
            expect(before.statusCode).toBe(200);
            const beforeBody = before.json<CompanyMemberDetail>();

            const patched = await app.inject({
              method: 'PATCH',
              url: `/company/members/${plainMemberId}`,
              headers,
              payload: {
                name: newName,
                phone: newPhone,
                idCardLast6: newIdCardLast6,
                updatedAt: beforeBody.updatedAt,
              },
            });
            expect(patched.statusCode).toBe(200);
            const patchedBody = patched.json<CompanyMemberDetail>();
            expect(patchedBody.id).toBe(plainMemberId);
            expect(patchedBody.name).toBe(newName);
            expect(patchedBody.phoneMasked).toBe(
              `${newPhone.slice(0, 3)}${'*'.repeat(newPhone.length - 7)}${newPhone.slice(-4)}`,
            );
            expect(patchedBody.idCardLast6).toBe(newIdCardLast6);
            expect(Number.isNaN(Date.parse(patchedBody.updatedAt))).toBe(false);
            expect(JSON.stringify(patchedBody)).not.toMatch(/password|passwordHash|hash/iu);

            const stored = await appDb.query<{
              phone: string;
              display_name: string;
              id_card_last6: string | null;
              role_id: string;
            }>(
              `SELECT u.phone, u.display_name, u.id_card_last6, m.role_id
               FROM users u
               INNER JOIN tenant_members m ON m.user_id = u.id
               WHERE m.tenant_id = $1 AND m.id = $2`,
              [fixture.tenantA.tenantId, plainMemberId],
            );
            expect(stored.rows[0]?.phone).toBe(newPhone);
            expect(stored.rows[0]?.display_name).toBe(newName);
            expect(stored.rows[0]?.id_card_last6).toBe(newIdCardLast6);
            expect(stored.rows[0]?.role_id).toBe(original.rows[0]?.role_id);

            const list = await app.inject({ method: 'GET', url: '/company/members', headers });
            expect(list.statusCode).toBe(200);
            const listItem = list.json<{ items: CompanyMemberDetail[] }>().items.find(
              (item) => item.id === plainMemberId,
            );
            expect(listItem?.name).toBe(newName);
            expect(listItem?.phoneMasked).toBe(patchedBody.phoneMasked);

            const after = await app.inject({
              method: 'GET',
              url: `/company/members/${plainMemberId}`,
              headers,
            });
            expect(after.statusCode).toBe(200);
            const afterBody = after.json<CompanyMemberDetail>();
            expect(afterBody.name).toBe(newName);
            expect(afterBody.phoneMasked).toBe(patchedBody.phoneMasked);
            expect(afterBody.idCardLast6).toBe(newIdCardLast6);
            expect(afterBody.updatedAt).toBe(patchedBody.updatedAt);

            const foreignPhone = fixture.users.otherTenantAdmin.phone;
            const conflict = await app.inject({
              method: 'PATCH',
              url: `/company/members/${plainMemberId}`,
              headers,
              payload: { phone: foreignPhone },
            });
            expect(conflict.statusCode).toBe(409);
            const conflictBody = conflict.json<{ code: string; message: string }>();
            expect(conflictBody.code).toBe('MEMBER_PHONE_EXISTS');
            expect(conflictBody.message).toBe('手机号已存在');
            expect(new Set(['MEMBER_ALREADY_EXISTS', conflictBody.code, 'MEMBER_UPDATE_CONFLICT']).size).toBe(3);
            const conflictText = JSON.stringify(conflictBody);
            expect(conflictText).not.toContain(foreignPhone);
            expect(conflictText).not.toContain(fixture.tenantB.tenantId);
            expect(conflictText).not.toContain(fixture.users.otherTenantAdmin.id);
            const unchanged = await appDb.query<{ phone: string }>(
              `SELECT phone FROM users WHERE id = $1`,
              [fixture.users.plainUser.id],
            );
            expect(unchanged.rows[0]?.phone).toBe(newPhone);

            for (const payload of [{ idCardLast6: '12345A' }, { idCardLast6: '1234567' }]) {
              const invalid = await app.inject({
                method: 'PATCH',
                url: `/company/members/${plainMemberId}`,
                headers,
                payload,
              });
              expect(invalid.statusCode).toBe(400);
              expect(invalid.json<{ code: string; message: string }>()).toMatchObject({
                code: 'INVALID_REQUEST',
                message: '有字段未填写或格式错误！',
              });
            }

            const roleAttempt = await app.inject({
              method: 'PATCH',
              url: `/company/members/${plainMemberId}`,
              headers,
              payload: { name: newName, roleCode: 'company_admin' },
            });
            expect(roleAttempt.statusCode).toBe(200);
            const roleAfter = await appDb.query<{ role_id: string }>(
              `SELECT role_id FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
              [fixture.tenantA.tenantId, plainMemberId],
            );
            expect(roleAfter.rows[0]?.role_id).toBe(original.rows[0]?.role_id);

            expect(logs.join('\n')).not.toMatch(/password_hash/iu);
          } finally {
            await appDb.query(
              `UPDATE users SET phone = $2, display_name = $3, id_card_last6 = $4 WHERE id = $1`,
              [
                fixture.users.plainUser.id,
                original.rows[0]?.phone,
                original.rows[0]?.display_name,
                original.rows[0]?.id_card_last6,
              ],
            );
          }
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-95a 权限与并发：非主管理员编辑管理员 403、主管理员可编辑；过期 updatedAt 409；普通/只读/外部/未登录/他公司按 403/401/404',
      async () => {
        await withHarness('member_profile_permissions_case', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const ownerMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.tenantA.ownerUserId,
          );
          const plainMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.plainUser.id,
          );
          const readonlyMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.readonlyInspector.id,
          );
          const specialMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.specialUser.id,
          );
          const roles = await appDb.query<{ code: string; id: string }>(
            `SELECT code, id FROM roles WHERE code IN ('company_admin', 'company_user', 'company_readonly', 'company_special')`,
          );
          const roleIdByCode = new Map(roles.rows.map((row) => [row.code, row.id]));
          const originalRoles = await appDb.query<{ id: string; role_id: string | null }>(
            `SELECT id, role_id FROM tenant_members WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
            [
              fixture.tenantA.tenantId,
              [plainMemberId, readonlyMemberId, specialMemberId],
            ],
          );
          const originalRolesById = new Map(originalRoles.rows.map((row) => [row.id, row.role_id]));

          try {
            const readonlyToken = await loginToken(app, fixture.users.readonlyInspector.phone);
            const readonlyHeaders = headersFor(fixture.tenantA.tenantId, readonlyToken);
            for (const request of [
              { method: 'GET' as const, payload: undefined },
              { method: 'PATCH' as const, payload: { name: '演示-只读写（测试）' } },
            ]) {
              const denied = await app.inject({
                method: request.method,
                url: `/company/members/${plainMemberId}`,
                headers: readonlyHeaders,
                ...(request.payload !== undefined ? { payload: request.payload } : {}),
              });
              expect(denied.statusCode).toBe(403);
              expect(denied.json<{ code: string }>().code).toBe('FORBIDDEN');
            }

            const inspectorToken = await loginToken(app, fixture.users.inspectorStaff.phone);
            const inspectorHeaders = headersFor(fixture.tenantA.tenantId, inspectorToken);
            for (const request of [
              { method: 'GET' as const, payload: undefined },
              { method: 'PATCH' as const, payload: { name: '演示-普通写（测试）' } },
            ]) {
              const denied = await app.inject({
                method: request.method,
                url: `/company/members/${plainMemberId}`,
                headers: inspectorHeaders,
                ...(request.payload !== undefined ? { payload: request.payload } : {}),
              });
              expect(denied.statusCode).toBe(403);
              expect(denied.json<{ code: string }>().code).toBe('FORBIDDEN');
            }

            const extToken = await loginToken(app, fixture.users.extOwner.phone);
            const extHeaders = headersFor(fixture.tenantA.tenantId, extToken);
            for (const request of [
              { method: 'GET' as const, payload: undefined },
              { method: 'PATCH' as const, payload: { name: '演示-外部写（测试）' } },
            ]) {
              const denied = await app.inject({
                method: request.method,
                url: `/company/members/${plainMemberId}`,
                headers: extHeaders,
                ...(request.payload !== undefined ? { payload: request.payload } : {}),
              });
              expect(denied.statusCode).toBe(403);
              expect(denied.json<{ code: string }>().code).toBe('FORBIDDEN');
            }

            for (const request of [
              { method: 'GET' as const, payload: undefined },
              { method: 'PATCH' as const, payload: { name: '演示-未登录写（测试）' } },
            ]) {
              const unauthenticated = await app.inject({
                method: request.method,
                url: `/company/members/${plainMemberId}`,
                headers: { 'x-tenant-id': fixture.tenantA.tenantId },
                ...(request.payload !== undefined ? { payload: request.payload } : {}),
              });
              expect(unauthenticated.statusCode).toBe(401);
              expect(unauthenticated.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
            }

            for (const memberId of [plainMemberId, readonlyMemberId]) {
              const promoted = await app.inject({
                method: 'PATCH',
                url: `/company/members/${memberId}/role`,
                headers,
                payload: { roleCode: 'company_admin' },
              });
              expect(promoted.statusCode).toBe(200);
              expect(promoted.json<{ roleCode: string }>().roleCode).toBe('company_admin');
            }

            const plainAdminToken = await loginToken(app, fixture.users.plainUser.phone);
            const plainAdminHeaders = headersFor(fixture.tenantA.tenantId, plainAdminToken);

            const nonOwnerEditsAdmin = await app.inject({
              method: 'PATCH',
              url: `/company/members/${readonlyMemberId}`,
              headers: plainAdminHeaders,
              payload: { name: '演示-副管理员改管理员（测试）' },
            });
            expect(nonOwnerEditsAdmin.statusCode).toBe(403);
            expect(nonOwnerEditsAdmin.json<{ code: string; message: string }>()).toMatchObject({
              code: 'FORBIDDEN',
              message: '仅主管理员（首个公司管理员）可创建/修改公司管理员',
            });

            const nonOwnerEditsOwner = await app.inject({
              method: 'PATCH',
              url: `/company/members/${ownerMemberId}`,
              headers: plainAdminHeaders,
              payload: { name: '演示-副管理员改主管理员（测试）' },
            });
            expect(nonOwnerEditsOwner.statusCode).toBe(409);
            expect(nonOwnerEditsOwner.json<{ code: string }>().code).toBe('CANNOT_MODIFY_OWNER');

            const nonOwnerEditsSpecial = await app.inject({
              method: 'PATCH',
              url: `/company/members/${specialMemberId}`,
              headers: plainAdminHeaders,
              payload: { name: '演示-副管理员改特殊（测试）' },
            });
            expect(nonOwnerEditsSpecial.statusCode).toBe(200);
            expect(nonOwnerEditsSpecial.json<{ name: string }>().name).toBe('演示-副管理员改特殊（测试）');

            const ownerEditsAdmin = await app.inject({
              method: 'PATCH',
              url: `/company/members/${readonlyMemberId}`,
              headers,
              payload: { name: '演示-主管理员改管理员（测试）' },
            });
            expect(ownerEditsAdmin.statusCode).toBe(200);
            expect(ownerEditsAdmin.json<{ name: string }>().name).toBe('演示-主管理员改管理员（测试）');

            const afterRoles = await appDb.query<{ id: string; role_id: string | null }>(
              `SELECT id, role_id FROM tenant_members WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
              [fixture.tenantA.tenantId, [plainMemberId, readonlyMemberId, specialMemberId]],
            );
            const afterRolesById = new Map(afterRoles.rows.map((row) => [row.id, row.role_id]));
            expect(afterRolesById.get(plainMemberId)).toBe(roleIdByCode.get('company_admin'));
            expect(afterRolesById.get(readonlyMemberId)).toBe(roleIdByCode.get('company_admin'));
            expect(afterRolesById.get(specialMemberId)).toBe(roleIdByCode.get('company_special'));

            const beforeConflict = await app.inject({
              method: 'GET',
              url: `/company/members/${specialMemberId}`,
              headers,
            });
            expect(beforeConflict.statusCode).toBe(200);
            const beforeConflictBody = beforeConflict.json<CompanyMemberDetail>();
            const firstEdit = await app.inject({
              method: 'PATCH',
              url: `/company/members/${specialMemberId}`,
              headers,
              payload: {
                name: '演示-并发甲（测试）',
                updatedAt: beforeConflictBody.updatedAt,
              },
            });
            expect(firstEdit.statusCode).toBe(200);
            const staleEdit = await app.inject({
              method: 'PATCH',
              url: `/company/members/${specialMemberId}`,
              headers,
              payload: {
                name: '演示-并发乙（测试）',
                updatedAt: '2000-01-01T00:00:00.000Z',
              },
            });
            expect(staleEdit.statusCode).toBe(409);
            const staleBody = staleEdit.json<{ code: string; message: string }>();
            expect(staleBody.code).toBe('MEMBER_UPDATE_CONFLICT');
            expect(new Set(['MEMBER_ALREADY_EXISTS', 'MEMBER_PHONE_EXISTS', staleBody.code]).size).toBe(3);
            const specialAfterConflict = await appDb.query<{ display_name: string }>(
              `SELECT display_name FROM users WHERE id = $1`,
              [fixture.users.specialUser.id],
            );
            expect(specialAfterConflict.rows[0]?.display_name).toBe('演示-并发甲（测试）');

            const otherTenantMemberId = await findMemberId(
              appDb,
              fixture.tenantB.tenantId,
              fixture.users.otherTenantAdmin.id,
            );
            const crossTenantGet = await app.inject({
              method: 'GET',
              url: `/company/members/${otherTenantMemberId}`,
              headers,
            });
            expect(crossTenantGet.statusCode).toBe(404);
            expect(crossTenantGet.json<{ code: string }>().code).toBe('NOT_FOUND');
            const crossTenantPatch = await app.inject({
              method: 'PATCH',
              url: `/company/members/${otherTenantMemberId}`,
              headers,
              payload: { name: '演示-跨公司编辑（测试）' },
            });
            expect(crossTenantPatch.statusCode).toBe(404);
            expect(crossTenantPatch.json<{ code: string }>().code).toBe('NOT_FOUND');

            const inspectorAfter = await appDb.query<{ display_name: string }>(
              `SELECT display_name FROM users WHERE id = $1`,
              [fixture.users.inspectorStaff.id],
            );
            expect(inspectorAfter.rows[0]?.display_name).toBe('测试-普通监理员（演示）');
          } finally {
            for (const memberId of [plainMemberId, readonlyMemberId, specialMemberId]) {
              const roleId = originalRolesById.get(memberId);
              if (roleId !== undefined) {
                await appDb.query(
                  `UPDATE tenant_members SET role_id = $3 WHERE tenant_id = $1 AND id = $2`,
                  [fixture.tenantA.tenantId, memberId, roleId],
                );
              }
            }
            await appDb.query(
              `UPDATE users SET display_name = $2 WHERE id = $1`,
              [fixture.users.specialUser.id, '测试-特殊用户（演示）'],
            );
            await appDb.query(
              `UPDATE users SET display_name = $2 WHERE id = $1`,
              [fixture.users.readonlyInspector.id, '测试-只读监理员（演示）'],
            );
          }
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-95a 与 #149 锁定对齐：平台管理员、跨公司账号资料编辑 403 且零写入；详情仍可读本公司成员',
      async () => {
        await withHarness('member_profile_global_scope_guard', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const blockedMessage = '该账号不能由公司管理员修改，请联系平台管理员';

          const snapshotProfile = async (userId: string) => {
            const user = await appDb.query<{
              display_name: string;
              phone: string;
              id_card_last6: string | null;
              updated_at: Date;
              token_version: number;
            }>(
              `SELECT display_name, phone, id_card_last6, updated_at, token_version FROM users WHERE id = $1`,
              [userId],
            );
            return user.rows[0];
          };

          const localMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.inspectorStaff.id,
          );
          const localAllowed = await app.inject({
            method: 'PATCH',
            url: `/company/members/${localMemberId}`,
            headers,
            payload: { name: '演示-本公司可编辑（测试）' },
          });
          expect(localAllowed.statusCode).toBe(200);
          expect(localAllowed.json<{ name: string; canEditProfile: boolean }>()).toMatchObject({
            name: '演示-本公司可编辑（测试）',
            canEditProfile: true,
          });

          const multi = fixture.users.multi;
          const multiMemberId = await findMemberId(appDb, fixture.tenantA.tenantId, multi.id);
          const otherMembership = await appDb.query<{ exists: boolean }>(
            `SELECT EXISTS (
               SELECT 1 FROM tenant_members
               WHERE user_id = $1 AND tenant_id <> $2
             ) AS exists`,
            [multi.id, fixture.tenantA.tenantId],
          );
          expect(otherMembership.rows[0]?.exists).toBe(true);
          const multiBaseline = await snapshotProfile(multi.id);

          const crossGet = await app.inject({
            method: 'GET',
            url: `/company/members/${multiMemberId}`,
            headers,
          });
          expect(crossGet.statusCode).toBe(200);
          expect(crossGet.json<{ id: string; canEditProfile: boolean }>()).toMatchObject({
            id: multiMemberId,
            canEditProfile: false,
          });

          const crossDenied = await app.inject({
            method: 'PATCH',
            url: `/company/members/${multiMemberId}`,
            headers,
            payload: { name: '演示-跨公司改资料（测试）' },
          });
          expect(crossDenied.statusCode).toBe(403);
          expect(crossDenied.json<{ code: string; message: string }>()).toMatchObject({
            code: 'FORBIDDEN',
            message: blockedMessage,
          });
          expect(await snapshotProfile(multi.id)).toEqual(multiBaseline);

          const platformAdmin = fixture.users.platformAdmin;
          const linkedPlatformAdmin = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers,
            payload: {
              phone: platformAdmin.phone,
              name: '测试-平台管理员兼公司成员（演示）',
              roleCode: 'company_user',
              isActive: true,
            },
          });
          expect(linkedPlatformAdmin.statusCode).toBe(201);
          const platformAdminMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            platformAdmin.id,
          );
          const platformGet = await app.inject({
            method: 'GET',
            url: `/company/members/${platformAdminMemberId}`,
            headers,
          });
          expect(platformGet.statusCode).toBe(200);
          expect(platformGet.json<{ canEditProfile: boolean }>().canEditProfile).toBe(false);
          const platformBaseline = await snapshotProfile(platformAdmin.id);

          const platformDenied = await app.inject({
            method: 'PATCH',
            url: `/company/members/${platformAdminMemberId}`,
            headers,
            payload: { name: '演示-改平台管理员（测试）' },
          });
          expect(platformDenied.statusCode).toBe(403);
          expect(platformDenied.json<{ code: string; message: string }>()).toMatchObject({
            code: 'FORBIDDEN',
            message: blockedMessage,
          });
          expect(platformDenied.json<{ message: string }>().message).toBe(
            crossDenied.json<{ message: string }>().message,
          );
          expect(await snapshotProfile(platformAdmin.id)).toEqual(platformBaseline);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  it(
      '验收 F-95d canDelete：列表与详情随调用者角色和目标身份变化',
      async () => {
        await withHarness('member_can_delete', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const ownerMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.tenantA.ownerUserId,
          );
          const plainMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.plainUser.id,
          );
          const readonlyMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.readonlyInspector.id,
          );
          const specialMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.specialUser.id,
          );

          const readItems = async (token: string) => {
            const response = await app.inject({
              method: 'GET',
              url: '/company/members?pageSize=100',
              headers: headersFor(fixture.tenantA.tenantId, token),
            });
            expect(response.statusCode).toBe(200);
            return response.json<{
              items: { id: string; canDelete: boolean; roleCode: string }[];
              viewer: { isOwner: boolean; canManage: boolean };
            }>();
          };

          const ownerView = await readItems(ownerToken);
          const byId = (body: { items: { id: string; canDelete: boolean; roleCode: string }[] }, id: string) =>
            body.items.find((item) => item.id === id);
          expect(byId(ownerView, ownerMemberId)?.canDelete).toBe(false);
          expect(byId(ownerView, plainMemberId)?.canDelete).toBe(true);
          expect(byId(ownerView, readonlyMemberId)?.canDelete).toBe(true);
          expect(byId(ownerView, specialMemberId)?.canDelete).toBe(true);

          const ownerDetail = await app.inject({
            method: 'GET',
            url: `/company/members/${plainMemberId}`,
            headers,
          });
          expect(ownerDetail.statusCode).toBe(200);
          expect(ownerDetail.json<{ canDelete: boolean }>().canDelete).toBe(true);

          for (const memberId of [plainMemberId, readonlyMemberId]) {
            const promoted = await app.inject({
              method: 'PATCH',
              url: `/company/members/${memberId}/role`,
              headers,
              payload: { roleCode: 'company_admin' },
            });
            expect(promoted.statusCode).toBe(200);
            expect(promoted.json<{ roleCode: string }>().roleCode).toBe('company_admin');
          }

          const ownerAfterPromote = await readItems(ownerToken);
          expect(byId(ownerAfterPromote, plainMemberId)?.canDelete).toBe(true);
          expect(byId(ownerAfterPromote, readonlyMemberId)?.canDelete).toBe(true);

          const nonOwnerToken = await loginToken(app, fixture.users.readonlyInspector.phone);
          const nonOwnerView = await readItems(nonOwnerToken);
          expect(nonOwnerView.viewer).toEqual({ isOwner: false, canManage: true });
          expect(byId(nonOwnerView, ownerMemberId)?.canDelete).toBe(false);
          expect(byId(nonOwnerView, readonlyMemberId)?.canDelete).toBe(false);
          expect(byId(nonOwnerView, plainMemberId)?.canDelete).toBe(false);
          expect(byId(nonOwnerView, specialMemberId)?.canDelete).toBe(true);

          const adminDetail = await app.inject({
            method: 'GET',
            url: `/company/members/${plainMemberId}`,
            headers: headersFor(fixture.tenantA.tenantId, nonOwnerToken),
          });
          expect(adminDetail.statusCode).toBe(200);
          expect(adminDetail.json<{ canDelete: boolean }>().canDelete).toBe(false);

          const specialDetail = await app.inject({
            method: 'GET',
            url: `/company/members/${specialMemberId}`,
            headers: headersFor(fixture.tenantA.tenantId, nonOwnerToken),
          });
          expect(specialDetail.statusCode).toBe(200);
          expect(specialDetail.json<{ canDelete: boolean }>().canDelete).toBe(true);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-95d 单条删除：停用成员、旧令牌 401、移出全部项目；重复删除 409、跨租户 404',
      async () => {
        await withHarness('member_delete', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const ownerMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.tenantA.ownerUserId,
          );
          const specialMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.specialUser.id,
          );
          const specialToken = await loginToken(app, fixture.users.specialUser.phone);
          const specialHeaders = headersFor(fixture.tenantA.tenantId, specialToken);

          const before = await app.inject({
            method: 'GET',
            url: '/company/members',
            headers: specialHeaders,
          });
          expect(before.statusCode).toBe(403);

          const activeProjectsBefore = await appDb.query<{ count: number }>(
            `SELECT count(*)::int AS count
             FROM project_members pm
             INNER JOIN tenant_members tm
               ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
             WHERE pm.tenant_id = $1 AND tm.user_id = $2 AND pm.is_active = TRUE`,
            [fixture.tenantA.tenantId, fixture.users.specialUser.id],
          );
          expect(activeProjectsBefore.rows[0]?.count).toBe(1);

          const deleted = await app.inject({
            method: 'DELETE',
            url: `/company/members/${specialMemberId}`,
            headers,
          });
          expect(deleted.statusCode).toBe(200);
          expect(deleted.json<{ id: string; ok: boolean }>()).toEqual({
            id: specialMemberId,
            ok: true,
          });

          const memberRow = await appDb.query<{ is_active: boolean }>(
            `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
            [fixture.tenantA.tenantId, specialMemberId],
          );
          expect(memberRow.rows[0]?.is_active).toBe(false);

          const projectRows = await appDb.query<{ total: number; active: number }>(
            `SELECT count(*)::int AS total,
                    count(*) FILTER (WHERE pm.is_active)::int AS active
             FROM project_members pm
             INNER JOIN tenant_members tm
               ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
             WHERE pm.tenant_id = $1 AND tm.user_id = $2`,
            [fixture.tenantA.tenantId, fixture.users.specialUser.id],
          );
          expect(projectRows.rows[0]).toEqual({ total: 1, active: 0 });

          const oldToken = await app.inject({
            method: 'GET',
            url: '/company/members',
            headers: specialHeaders,
          });
          expect(oldToken.statusCode).toBe(401);
          expect(oldToken.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

          const repeated = await app.inject({
            method: 'DELETE',
            url: `/company/members/${specialMemberId}`,
            headers,
          });
          expect(repeated.statusCode).toBe(409);
          expect(repeated.json<{ code: string }>().code).toBe('MEMBER_ALREADY_INACTIVE');

          const selfDelete = await app.inject({
            method: 'DELETE',
            url: `/company/members/${ownerMemberId}`,
            headers,
          });
          expect(selfDelete.statusCode).toBe(409);
          expect(selfDelete.json<{ code: string }>().code).toBe('CANNOT_MODIFY_SELF');
          const ownerRow = await appDb.query<{ is_active: boolean }>(
            `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
            [fixture.tenantA.tenantId, ownerMemberId],
          );
          expect(ownerRow.rows[0]?.is_active).toBe(true);

          const otherTenantMemberId = await findMemberId(
            appDb,
            fixture.tenantB.tenantId,
            fixture.users.otherTenantAdmin.id,
          );
          for (const memberId of [otherTenantMemberId, fixture.users.extOwner.memberId]) {
            const missing = await app.inject({
              method: 'DELETE',
              url: `/company/members/${memberId}`,
              headers,
            });
            expect(missing.statusCode).toBe(404);
            expect(missing.json<{ code: string; message: string }>()).toMatchObject({
              code: 'NOT_FOUND',
              message: '成员不存在',
            });
          }

          const unauthenticated = await app.inject({
            method: 'DELETE',
            url: `/company/members/${specialMemberId}`,
            headers: { 'x-tenant-id': fixture.tenantA.tenantId },
          });
          expect(unauthenticated.statusCode).toBe(401);
          const unauthenticatedBatch = await app.inject({
            method: 'POST',
            url: '/company/members/batch-delete',
            headers: { 'x-tenant-id': fixture.tenantA.tenantId },
            payload: { ids: [specialMemberId] },
          });
          expect(unauthenticatedBatch.statusCode).toBe(401);

          const plainToken = await loginToken(app, fixture.users.plainUser.phone);
          const plainDelete = await app.inject({
            method: 'DELETE',
            url: `/company/members/${ownerMemberId}`,
            headers: headersFor(fixture.tenantA.tenantId, plainToken),
          });
          expect(plainDelete.statusCode).toBe(403);
          expect(plainDelete.json<{ code: string }>().code).toBe('FORBIDDEN');
          const externalToken = await loginToken(app, fixture.users.extOwner.phone);
          const externalDelete = await app.inject({
            method: 'DELETE',
            url: `/company/members/${ownerMemberId}`,
            headers: headersFor(fixture.tenantA.tenantId, externalToken),
          });
          expect(externalDelete.statusCode).toBe(403);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-95d 跨公司删除：只停用本公司关系，其他启用公司的令牌与会话不受影响',
      async () => {
        await withHarness('member_delete_cross_tenant', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const ownerHeaders = headersFor(fixture.tenantA.tenantId, ownerToken);

          // 让同一账号同时属于甲、乙两家启用公司。
          const userRoleId = await findRoleIdByCode(appDb, 'company_user');
          await addTenantMember(appDb, tScope(fixture.tenantB.tenantId), {
            userId: fixture.users.multi.id,
            kind: 'staff',
            roleId: userRoleId,
          });
          const multiMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.multi.id,
          );
          const multiToken = await loginToken(app, fixture.users.multi.phone);

          const beforeA = await app.inject({
            method: 'GET',
            url: '/company/projects',
            headers: headersFor(fixture.tenantA.tenantId, multiToken),
          });
          expect(beforeA.statusCode).toBe(200);
          const beforeB = await app.inject({
            method: 'GET',
            url: '/company/projects',
            headers: headersFor(fixture.tenantB.tenantId, multiToken),
          });
          expect(beforeB.statusCode).toBe(200);

          const snapshot = async (): Promise<{
            tokenVersion: number | undefined;
            sessions: { id: string; revoked_at: Date | null }[];
          }> => {
            const user = await appDb.query<{ token_version: number }>(
              `SELECT token_version FROM users WHERE id = $1`,
              [fixture.users.multi.id],
            );
            const sessions = await appDb.query<{ id: string; revoked_at: Date | null }>(
              `SELECT id, revoked_at FROM auth_sessions WHERE user_id = $1 ORDER BY id`,
              [fixture.users.multi.id],
            );
            return { tokenVersion: user.rows[0]?.token_version, sessions: [...sessions.rows] };
          };
          const baseline = await snapshot();
          expect(baseline.sessions.length).toBeGreaterThan(0);
          expect(baseline.sessions.every((session) => session.revoked_at === null)).toBe(true);

          const deleted = await app.inject({
            method: 'DELETE',
            url: `/company/members/${multiMemberId}`,
            headers: ownerHeaders,
          });
          expect(deleted.statusCode).toBe(200);

          // 甲公司上下文立即失败，但乙公司原令牌仍可访问。
          const afterA = await app.inject({
            method: 'GET',
            url: '/company/projects',
            headers: headersFor(fixture.tenantA.tenantId, multiToken),
          });
          expect(afterA.statusCode).toBe(403);
          const afterB = await app.inject({
            method: 'GET',
            url: '/company/projects',
            headers: headersFor(fixture.tenantB.tenantId, multiToken),
          });
          expect(afterB.statusCode).toBe(200);

          const me = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: headersFor(fixture.tenantB.tenantId, multiToken),
          });
          expect(me.statusCode).toBe(200);
          const tenantIds = me.json<{ tenants: { tenantId: string }[] }>().tenants.map(
            (tenant) => tenant.tenantId,
          );
          expect(tenantIds).not.toContain(fixture.tenantA.tenantId);
          expect(tenantIds).toContain(fixture.tenantB.tenantId);

          // 乙公司成员关系、会话与 token_version 均未被这次删除改动。
          const memberB = await appDb.query<{ is_active: boolean }>(
            `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
            [fixture.tenantB.tenantId, fixture.users.multi.id],
          );
          expect(memberB.rows[0]?.is_active).toBe(true);
          expect(await snapshot()).toEqual(baseline);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-95d 删除仅属于本公司的成员：旧令牌立即 401，会话被吊销',
      async () => {
        await withHarness('member_delete_local_only', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const ownerHeaders = headersFor(fixture.tenantA.tenantId, ownerToken);
          const memberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.inspectorStaff.id,
          );
          const memberToken = await loginToken(app, fixture.users.inspectorStaff.phone);
          const memberHeaders = headersFor(fixture.tenantA.tenantId, memberToken);

          const before = await app.inject({
            method: 'GET',
            url: '/company/projects',
            headers: memberHeaders,
          });
          expect(before.statusCode).toBe(200);

          const versionBefore = await appDb.query<{ token_version: number }>(
            `SELECT token_version FROM users WHERE id = $1`,
            [fixture.users.inspectorStaff.id],
          );

          const deleted = await app.inject({
            method: 'DELETE',
            url: `/company/members/${memberId}`,
            headers: ownerHeaders,
          });
          expect(deleted.statusCode).toBe(200);

          const after = await app.inject({
            method: 'GET',
            url: '/company/projects',
            headers: memberHeaders,
          });
          expect(after.statusCode).toBe(401);
          expect(after.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

          const sessions = await appDb.query<{ revoked_at: Date | null }>(
            `SELECT revoked_at FROM auth_sessions WHERE user_id = $1 ORDER BY id`,
            [fixture.users.inspectorStaff.id],
          );
          expect(sessions.rows.length).toBeGreaterThan(0);
          expect(sessions.rows.every((session) => session.revoked_at !== null)).toBe(true);

          const versionAfter = await appDb.query<{ token_version: number }>(
            `SELECT token_version FROM users WHERE id = $1`,
            [fixture.users.inspectorStaff.id],
          );
          expect(versionAfter.rows[0]?.token_version).toBe(
            (versionBefore.rows[0]?.token_version ?? 0) + 1,
          );
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-95d 删除规则：非主管理员可删普通/特殊/只读，不能删管理员与主管理员；主管理员可删管理员',
      async () => {
        await withHarness('member_delete_rules', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const ownerMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.tenantA.ownerUserId,
          );
          const plainMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.plainUser.id,
          );
          const safetyMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.safetySupervisor.id,
          );
          const specialMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.specialUser.id,
          );
          const readonlyMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.readonlyInspector.id,
          );

          for (const memberId of [plainMemberId, safetyMemberId]) {
            const promoted = await app.inject({
              method: 'PATCH',
              url: `/company/members/${memberId}/role`,
              headers,
              payload: { roleCode: 'company_admin' },
            });
            expect(promoted.statusCode).toBe(200);
          }
          const nonOwnerToken = await loginToken(app, fixture.users.plainUser.phone);
          const nonOwnerHeaders = headersFor(fixture.tenantA.tenantId, nonOwnerToken);

          const deleteAdmin = await app.inject({
            method: 'DELETE',
            url: `/company/members/${safetyMemberId}`,
            headers: nonOwnerHeaders,
          });
          expect(deleteAdmin.statusCode).toBe(403);
          expect(deleteAdmin.json<{ code: string; message: string }>()).toMatchObject({
            code: 'FORBIDDEN',
            message: '仅主管理员（首个公司管理员）可删除公司管理员',
          });
          const safetyRow = await appDb.query<{ is_active: boolean }>(
            `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
            [fixture.tenantA.tenantId, safetyMemberId],
          );
          expect(safetyRow.rows[0]?.is_active).toBe(true);

          const deleteOwner = await app.inject({
            method: 'DELETE',
            url: `/company/members/${ownerMemberId}`,
            headers: nonOwnerHeaders,
          });
          expect(deleteOwner.statusCode).toBe(409);
          expect(deleteOwner.json<{ code: string }>().code).toBe('CANNOT_MODIFY_OWNER');

          const deleteSelf = await app.inject({
            method: 'DELETE',
            url: `/company/members/${plainMemberId}`,
            headers: nonOwnerHeaders,
          });
          expect(deleteSelf.statusCode).toBe(409);
          expect(deleteSelf.json<{ code: string }>().code).toBe('CANNOT_MODIFY_SELF');

          const deleteSpecial = await app.inject({
            method: 'DELETE',
            url: `/company/members/${specialMemberId}`,
            headers: nonOwnerHeaders,
          });
          expect(deleteSpecial.statusCode).toBe(200);

          const batch = await app.inject({
            method: 'POST',
            url: '/company/members/batch-delete',
            headers: nonOwnerHeaders,
            payload: { ids: [safetyMemberId, readonlyMemberId] },
          });
          expect(batch.statusCode).toBe(200);
          const batchBody = batch.json<{
            results: { id: string; ok: boolean; code?: string; message?: string }[];
          }>();
          expect(batchBody.results).toEqual([
            { id: safetyMemberId, ok: false, code: 'FORBIDDEN', message: '仅主管理员（首个公司管理员）可删除公司管理员' },
            { id: readonlyMemberId, ok: true },
          ]);

          const ownerDeleteAdmin = await app.inject({
            method: 'DELETE',
            url: `/company/members/${safetyMemberId}`,
            headers,
          });
          expect(ownerDeleteAdmin.statusCode).toBe(200);
          const safetyAfter = await appDb.query<{ is_active: boolean }>(
            `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
            [fixture.tenantA.tenantId, safetyMemberId],
          );
          expect(safetyAfter.rows[0]?.is_active).toBe(false);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-95d 批量删除：逐项独立，成功项不回滚；不存在/他租户/重复项明确失败',
      async () => {
        await withHarness('member_batch_delete', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const ownerMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.tenantA.ownerUserId,
          );
          const specialMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.specialUser.id,
          );
          const otherTenantMemberId = await findMemberId(
            appDb,
            fixture.tenantB.tenantId,
            fixture.users.otherTenantAdmin.id,
          );
          const missingId = '00000000-0000-4000-8000-000000000000';

          const invalid = await app.inject({
            method: 'POST',
            url: '/company/members/batch-delete',
            headers,
            payload: { ids: [] },
          });
          expect(invalid.statusCode).toBe(400);
          const tooMany = await app.inject({
            method: 'POST',
            url: '/company/members/batch-delete',
            headers,
            payload: { ids: Array.from({ length: 51 }, () => missingId) },
          });
          expect(tooMany.statusCode).toBe(400);

          const response = await app.inject({
            method: 'POST',
            url: '/company/members/batch-delete',
            headers,
            payload: { ids: [specialMemberId, ownerMemberId, otherTenantMemberId, missingId] },
          });
          expect(response.statusCode).toBe(200);
          const body = response.json<{
            results: { id: string; ok: boolean; code?: string; message?: string }[];
          }>();
          expect(body.results).toEqual([
            { id: specialMemberId, ok: true },
            { id: ownerMemberId, ok: false, code: 'CANNOT_MODIFY_SELF', message: '不能删除自己' },
            { id: otherTenantMemberId, ok: false, code: 'NOT_FOUND', message: '成员不存在' },
            { id: missingId, ok: false, code: 'NOT_FOUND', message: '成员不存在' },
          ]);

          const specialRow = await appDb.query<{ is_active: boolean }>(
            `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
            [fixture.tenantA.tenantId, specialMemberId],
          );
          expect(specialRow.rows[0]?.is_active).toBe(false);
          const ownerRow = await appDb.query<{ is_active: boolean }>(
            `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
            [fixture.tenantA.tenantId, ownerMemberId],
          );
          expect(ownerRow.rows[0]?.is_active).toBe(true);

          const after = await app.inject({
            method: 'POST',
            url: '/company/members/batch-delete',
            headers,
            payload: { ids: [specialMemberId] },
          });
          expect(after.statusCode).toBe(200);
          expect(after.json<{ results: { id: string; ok: boolean; code?: string }[] }>().results).toEqual([
            { id: specialMemberId, ok: false, code: 'MEMBER_ALREADY_INACTIVE', message: '该成员已停用或已删除' },
          ]);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});
