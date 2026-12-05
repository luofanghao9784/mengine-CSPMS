/**
 * F-91-2 平台管理员在选定公司创建全新用户（`POST /platform/users`）集成用例。
 *
 * 覆盖：新号成功且恰有一条指定公司成员关系、角色/证件/强制改密、一次性口令只回一次、
 * 用临时口令登录后的三路由放行与越界拦截；启用创建与停用创建（成员和账号同时停用，
 * 账号不能登录、改密或读 `/auth/me`）；
 * 同公司/他公司/停用账号/平台账号占用同号与并发撞号的统一冲突及零副作用；
 * 停用/不存在/非 UUID 公司、创建期间公司停用的拒绝与零写入；
 * 多余字段与 `company_admin` 角色 400；平台管理员正向、其余账号 403、未登录 401。
 *
 * 本机没有测试库时由 `registerDatabaseSuite` 明确跳过，不在用例里写 skip。
 */

import { randomUUID } from 'node:crypto';

import { TENANT_ROLE_DISPLAY_NAMES, redactPhone } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { createTokenService } from '../auth/token.ts';
import { createAuthSession } from '../data/auth-sessions.ts';
import { createDb, type Db } from '../data/db.ts';
import { addTenantMember, findRoleIdByCode } from '../data/tenant-members.ts';
import { createTenant } from '../data/tenants.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { tScope } from '../data/test-scope.ts';
import { createUser } from '../data/users.ts';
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
import { ACCESS_TEST_PASSWORD, loginToken, seedAccessFixture, type AccessFixture } from './access-test-seed.ts';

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
  readonly app: ReturnType<typeof buildApp>['app'];
  readonly appDb: Db;
  readonly fixture: AccessFixture;
  readonly logs: string[];
}

interface CapabilityBody {
  readonly canEdit: boolean;
  readonly canEditGlobalProfile: boolean;
  readonly canToggle: boolean;
  readonly canDelete: boolean;
  readonly canResetPassword: boolean;
}

interface MemberBody {
  readonly memberId: string;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly name: string;
  readonly phoneMasked: string;
  readonly roleCode: string;
  readonly roleName: string;
  readonly isOwner: boolean;
  readonly status: 'active' | 'inactive';
  readonly memberActive: boolean;
  readonly createdAt: string;
  readonly capabilities: CapabilityBody;
  readonly idCardLast6: string | null;
  readonly updatedAt: string;
  readonly companyCount: number;
}

interface CreateBody {
  readonly member?: MemberBody;
  readonly temporaryPassword?: string;
  readonly code?: string;
  readonly message?: string;
}

interface ErrorBody {
  readonly code: string;
  readonly message: string;
}

interface LoginBody {
  token?: string;
  code?: string;
  message?: string;
  mustChangePassword?: boolean;
}

const DETAIL_KEYS = [
  'memberId',
  'tenantId',
  'tenantName',
  'name',
  'phoneMasked',
  'roleCode',
  'roleName',
  'isOwner',
  'status',
  'memberActive',
  'createdAt',
  'capabilities',
  'idCardLast6',
  'updatedAt',
  'companyCount',
] as const;

const CAPABILITY_KEYS = [
  'canEdit',
  'canEditGlobalProfile',
  'canToggle',
  'canDelete',
  'canResetPassword',
] as const;

const ONE_TIME_PASSWORD_PATTERN =
  /^[ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789]{12,}$/u;

const FORCED_PASSWORD_NEW = '测试-新口令-F91-2-仅用例';

/**
 * 目标公司必须显式传入真实种子公司的 ID：这里不再提供占位 UUID 默认值，
 * 避免漏传时把「公司不存在」误当成创建逻辑问题。
 */
function createPayload(
  tenantId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    tenantId,
    phone: nextUniqueTestPhone(),
    name: '测试-F91-2-新用户（测试）',
    roleCode: 'company_user',
    ...overrides,
  };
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

async function platformToken(app: Harness['app'], fixture: AccessFixture): Promise<string> {
  const raw = await login(app, fixture.users.platformAdmin.phone, ACCESS_TEST_PASSWORD);
  if (raw.statusCode !== 200 || raw.body.token === undefined) {
    throw new Error('平台管理员登录失败');
  }
  return raw.body.token;
}

async function createUserRequest(
  h: Harness,
  token: string | null,
  payload: Record<string, unknown>,
  tenantId?: string,
) {
  const headers: Record<string, string> = {};
  if (token !== null) {
    headers.authorization = `Bearer ${token}`;
  }
  if (tenantId !== undefined) {
    headers['x-tenant-id'] = tenantId;
  }
  return h.app.inject({
    method: 'POST',
    url: '/platform/users',
    ...(Object.keys(headers).length === 0 ? {} : { headers }),
    payload,
  });
}

async function countRows(h: Harness): Promise<{ users: number; members: number; authEvents: number }> {
  const result = await h.appDb.query<{ users: number; members: number; auth_events: number }>(
    `SELECT (SELECT COUNT(*)::int FROM users) AS users,
            (SELECT COUNT(*)::int FROM tenant_members) AS members,
            (SELECT COUNT(*)::int FROM auth_events) AS auth_events`,
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('计数查询没有返回行');
  }
  return { users: row.users, members: row.members, authEvents: row.auth_events };
}

async function userByPhone(
  h: Harness,
  phone: string,
): Promise<{
  id: string;
  display_name: string;
  is_active: boolean;
  is_platform_admin: boolean;
  token_version: number;
  must_change_password: boolean;
  id_card_last6: string | null;
} | null> {
  const result = await h.appDb.query<{
    id: string;
    display_name: string;
    is_active: boolean;
    is_platform_admin: boolean;
    token_version: number;
    must_change_password: boolean;
    id_card_last6: string | null;
  }>(
    `SELECT id, display_name, is_active, is_platform_admin,
            token_version, must_change_password, id_card_last6
     FROM users WHERE phone = $1`,
    [phone],
  );
  return result.rows[0] ?? null;
}

async function membershipsForUser(
  h: Harness,
  userId: string,
): Promise<
  readonly {
    id: string;
    tenant_id: string;
    kind: string;
    role_code: string | null;
    is_owner: boolean;
    party_id: string | null;
    is_active: boolean;
  }[]
> {
  const result = await h.appDb.query<{
    id: string;
    tenant_id: string;
    kind: string;
    role_code: string | null;
    is_owner: boolean;
    party_id: string | null;
    is_active: boolean;
  }>(
    `SELECT m.id, m.tenant_id, m.kind, r.code AS role_code, m.is_owner,
            m.party_id, m.is_active
     FROM tenant_members m
     LEFT JOIN roles r ON r.id = m.role_id
     WHERE m.user_id = $1
     ORDER BY m.id`,
    [userId],
  );
  return result.rows;
}

function expectMemberKeys(member: MemberBody): void {
  expect(Object.keys(member).sort()).toStrictEqual([...DETAIL_KEYS].sort());
  expect(Object.keys(member.capabilities).sort()).toStrictEqual([...CAPABILITY_KEYS].sort());
}

function expectNoCredentialFields(value: unknown): void {
  const text = JSON.stringify(value);
  expect(text).not.toMatch(/password_hash|passwordHash|token_version|tokenVersion/iu);
  expect(text).not.toMatch(/temporaryPassword/iu);
  expect(text).not.toMatch(/is_platform_admin|isPlatformAdmin/iu);
  expect(text).not.toMatch(/\$argon2/iu);
}

describe('F-91-2 平台在选定公司创建全新用户', () => {
  registerDatabaseSuite('平台在选定公司创建全新用户', (database: DatabaseSuite) => {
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
        await run({ app: handle.app, appDb: db, fixture, logs });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    }

    it(
      '新号成功：恰一条指定公司关系、角色/证件正确、口令一次性、首登强制改密',
      async () => {
        await withHarness('platform_user_create_ok', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const phone = nextUniqueTestPhone();
          const attemptName = '测试-F91-2-新用户（测试）';
          const before = await countRows(h);

          const response = await createUserRequest(
            h,
            token,
            createPayload(h.fixture.tenantA.tenantId, { phone, name: attemptName }),
          );
          expect(response.statusCode).toBe(201);
          const body = response.json<CreateBody>();
          expect(body.temporaryPassword).toBeDefined();
          expect(body.temporaryPassword).toMatch(ONE_TIME_PASSWORD_PATTERN);
          expect(body.temporaryPassword!.length).toBeGreaterThanOrEqual(12);
          if (body.member === undefined) {
            throw new Error('创建响应缺少 member');
          }
          expectMemberKeys(body.member);
          expect(body.member.tenantId).toBe(h.fixture.tenantA.tenantId);
          expect(body.member.tenantName).toBe(h.fixture.tenantA.tenantName);
          expect(body.member.name).toBe(attemptName);
          expect(body.member.phoneMasked).toBe(redactPhone(phone));
          expect(body.member.roleCode).toBe('company_user');
          expect(body.member.roleName).toBe(TENANT_ROLE_DISPLAY_NAMES.company_user);
          expect(body.member.isOwner).toBe(false);
          expect(body.member.status).toBe('active');
          expect(body.member.memberActive).toBe(true);
          expect(body.member.idCardLast6).toBeNull();
          expect(body.member.companyCount).toBe(1);

          const created = await userByPhone(h, phone);
          expect(created).not.toBeNull();
          expect(created!.display_name).toBe(attemptName);
          expect(created!.must_change_password).toBe(true);
          expect(created!.is_active).toBe(true);
          expect(created!.is_platform_admin).toBe(false);
          expect(created!.id_card_last6).toBeNull();

          const memberships = await membershipsForUser(h, created!.id);
          expect(memberships).toHaveLength(1);
          expect(memberships[0]).toMatchObject({
            tenant_id: h.fixture.tenantA.tenantId,
            kind: 'staff',
            role_code: 'company_user',
            is_owner: false,
            party_id: null,
            is_active: true,
          });

          const after = await countRows(h);
          expect(after.users).toBe(before.users + 1);
          expect(after.members).toBe(before.members + 1);
          expect(after.authEvents).toBe(before.authEvents);

          const detail = await h.app.inject({
            method: 'GET',
            url: `/platform/users/${body.member.memberId}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(detail.statusCode).toBe(200);
          const detailBody = detail.json<MemberBody>();
          expectMemberKeys(detailBody);
          expect(detailBody.memberId).toBe(body.member.memberId);
          expectNoCredentialFields(detailBody);
          expect(JSON.stringify(detailBody)).not.toContain(phone);
          expect(JSON.stringify(detailBody)).not.toContain(body.temporaryPassword!);

          const logsText = h.logs.join('');
          expect(logsText).not.toContain(phone);
          expect(logsText).not.toContain(body.temporaryPassword!);
          expect(logsText).not.toMatch(/password_hash|must_change_password/iu);
          expect(logsText).not.toMatch(/\$argon2/iu);
          const listAfterCreate = await h.app.inject({
            method: 'GET',
            url: '/platform/users?pageSize=100',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(listAfterCreate.statusCode).toBe(200);
          expect(JSON.stringify(listAfterCreate.json())).not.toContain(body.temporaryPassword!);
          const audit = await h.appDb.query<{ total: number }>(
            `SELECT COUNT(*)::int AS total FROM auth_events WHERE target_user_id = $1`,
            [created!.id],
          );
          expect(audit.rows[0]?.total).toBe(0);

          const signedIn = await login(h.app, phone, body.temporaryPassword!);
          expect(signedIn.statusCode).toBe(200);
          expect(signedIn.body.mustChangePassword).toBe(true);
          expect(signedIn.body.token).toBeDefined();
          const tempToken = signedIn.body.token!;

          const me = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${tempToken}` },
          });
          expect(me.statusCode).toBe(200);

          const logout = await h.app.inject({
            method: 'POST',
            url: '/auth/logout',
            headers: { authorization: `Bearer ${tempToken}` },
          });
          expect(logout.statusCode).toBe(204);
          const meAfterLogout = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${tempToken}` },
          });
          expect(meAfterLogout.statusCode).toBe(401);

          const signedInAgain = await login(h.app, phone, body.temporaryPassword!);
          expect(signedInAgain.statusCode).toBe(200);
          expect(signedInAgain.body.mustChangePassword).toBe(true);
          const changeToken = signedInAgain.body.token!;

          const blockedBeforeChange = await h.app.inject({
            method: 'GET',
            url: '/company/overview',
            headers: {
              authorization: `Bearer ${changeToken}`,
              'x-tenant-id': h.fixture.tenantA.tenantId,
            },
          });
          expect(blockedBeforeChange.statusCode).toBe(403);
          expect(blockedBeforeChange.json<ErrorBody>().code).toBe('PASSWORD_CHANGE_REQUIRED');

          const changed = await h.app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: { authorization: `Bearer ${changeToken}` },
            payload: {
              oldPassword: body.temporaryPassword!,
              newPassword: FORCED_PASSWORD_NEW,
              confirmPassword: FORCED_PASSWORD_NEW,
            },
          });
          expect(changed.statusCode).toBe(200);
          const changedBody = changed.json<{ token?: string; mustChangePassword?: boolean }>();
          expect(changedBody.mustChangePassword).toBe(false);
          expect(changedBody.token).toBeDefined();

          const allowedAfterChange = await h.app.inject({
            method: 'GET',
            url: '/company/overview',
            headers: {
              authorization: `Bearer ${changedBody.token!}`,
              'x-tenant-id': h.fixture.tenantA.tenantId,
            },
          });
          expect(allowedAfterChange.statusCode).toBe(200);

          const changeEvents = await h.appDb.query<{
            event_type: string;
            actor_user_id: string | null;
            target_user_id: string;
          }>(
            `SELECT event_type, actor_user_id, target_user_id
             FROM auth_events WHERE target_user_id = $1`,
            [created!.id],
          );
          expect(changeEvents.rows).toHaveLength(1);
          expect(changeEvents.rows[0]).toMatchObject({
            event_type: 'password_change',
            actor_user_id: created!.id,
            target_user_id: created!.id,
          });
          expect(JSON.stringify(changeEvents.rows)).not.toContain(body.temporaryPassword!);

          const reloginOldPassword = await login(h.app, phone, body.temporaryPassword!);
          expect(reloginOldPassword.statusCode).toBe(401);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '选停用创建：成员与账号同时停用、一次性口令仍返回；账号不能登录、改密或读 /auth/me',
      async () => {
        await withHarness('platform_user_create_inactive', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const phone = nextUniqueTestPhone();
          const name = '测试-F91-2-停用成员（测试）';

          const response = await createUserRequest(
            h,
            token,
            createPayload(h.fixture.tenantA.tenantId, {
              phone,
              name,
              roleCode: 'company_special',
              active: false,
              idCardLast6: '654321',
            }),
          );
          expect(response.statusCode).toBe(201);
          const body = response.json<CreateBody>();
          expect(body.member?.status).toBe('inactive');
          expect(body.member?.memberActive).toBe(false);
          expect(body.member?.roleCode).toBe('company_special');
          expect(body.member?.roleName).toBe(TENANT_ROLE_DISPLAY_NAMES.company_special);
          expect(body.member?.idCardLast6).toBe('654321');
          expect(body.temporaryPassword).toMatch(ONE_TIME_PASSWORD_PATTERN);

          const created = await userByPhone(h, phone);
          expect(created).not.toBeNull();
          expect(created!.is_active).toBe(false);
          expect(created!.must_change_password).toBe(true);
          expect(created!.id_card_last6).toBe('654321');
          expect(created!.is_platform_admin).toBe(false);
          const memberships = await membershipsForUser(h, created!.id);
          expect(memberships).toHaveLength(1);
          expect(memberships[0]).toMatchObject({
            tenant_id: h.fixture.tenantA.tenantId,
            role_code: 'company_special',
            is_owner: false,
            is_active: false,
          });

          // 账号已停用：登录被现网 ACCOUNT_DISABLED 闸门拒绝，不签发令牌、不落服务端会话。
          const signedIn = await login(h.app, phone, body.temporaryPassword!);
          expect(signedIn.statusCode).toBe(403);
          expect(signedIn.body.code).toBe('ACCOUNT_DISABLED');
          expect(signedIn.body.message).toBe('账号已停用，请联系公司管理员');
          expect(signedIn.body.token).toBeUndefined();
          expect(signedIn.body.mustChangePassword).toBeUndefined();
          const sessions = await h.appDb.query<{ total: number }>(
            `SELECT COUNT(*)::int AS total FROM auth_sessions WHERE user_id = $1`,
            [created!.id],
          );
          expect(sessions.rows[0]?.total).toBe(0);

          // 没有会话时，需要认证的路径直接拒绝。
          const noTokenMe = await h.app.inject({ method: 'GET', url: '/auth/me' });
          expect(noTokenMe.statusCode).toBe(401);
          expect(noTokenMe.json<ErrorBody>().code).toBe('UNAUTHENTICATED');

          const noTokenChange = await h.app.inject({
            method: 'POST',
            url: '/auth/change_password',
            payload: {
              oldPassword: body.temporaryPassword!,
              newPassword: FORCED_PASSWORD_NEW,
              confirmPassword: FORCED_PASSWORD_NEW,
            },
          });
          expect(noTokenChange.statusCode).toBe(401);
          expect(noTokenChange.json<ErrorBody>().code).toBe('UNAUTHENTICATED');

          // 即便为同一停用账号构造服务端会话与合法令牌，鉴权闸门仍按 users.is_active 拒绝，
          // /auth/me 与改密都返回 401「未认证」；不先让登录成功。
          const sessionId = randomUUID();
          await createAuthSession(h.appDb, {
            id: sessionId,
            userId: created!.id,
            expiresAt: new Date(Date.now() + BASE_ENV.TOKEN_TTL_SECONDS * 1000),
          });
          const tokenService = createTokenService({
            secret: BASE_ENV.TOKEN_SECRET,
            ttlSeconds: BASE_ENV.TOKEN_TTL_SECONDS,
          });
          const forged = await tokenService.sign(created!.id, {
            tokenVersion: created!.token_version,
            sessionId,
          });

          const meWithSession = await h.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${forged.token}` },
          });
          expect(meWithSession.statusCode).toBe(401);
          expect(meWithSession.json<ErrorBody>().code).toBe('UNAUTHENTICATED');

          const changeWithSession = await h.app.inject({
            method: 'POST',
            url: '/auth/change_password',
            headers: { authorization: `Bearer ${forged.token}` },
            payload: {
              oldPassword: body.temporaryPassword!,
              newPassword: FORCED_PASSWORD_NEW,
              confirmPassword: FORCED_PASSWORD_NEW,
            },
          });
          expect(changeWithSession.statusCode).toBe(401);
          expect(changeWithSession.json<ErrorBody>().code).toBe('UNAUTHENTICATED');

          const changeEvents = await h.appDb.query<{ total: number }>(
            `SELECT COUNT(*)::int AS total FROM auth_events
             WHERE target_user_id = $1 AND event_type = 'password_change'`,
            [created!.id],
          );
          expect(changeEvents.rows[0]?.total).toBe(0);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '手机号占用：同公司/他公司/停用账号/平台账号与并发撞号同一冲突、无附带写入',
      async () => {
        await withHarness('platform_user_create_phone_conflict', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
          const disabledPhone = nextUniqueTestPhone();
          const disabledUser = await createUser(h.appDb, {
            phone: disabledPhone,
            displayName: '测试-F91-2-已停用账号（测试）',
            passwordHash,
          });
          await h.appDb.query(`UPDATE users SET is_active = FALSE WHERE id = $1`, [disabledUser.id]);

          const before = await countRows(h);
          const cases = [
            {
              label: '同公司',
              phone: h.fixture.users.plainUser.phone,
              forbiddenText: ['测试-普通专监（演示）', h.fixture.tenantA.tenantName],
            },
            {
              label: '他公司',
              phone: h.fixture.users.otherTenantAdmin.phone,
              forbiddenText: ['测试-他租户管理（演示）', h.fixture.tenantB.tenantId],
            },
            {
              label: '已停用账号',
              phone: disabledPhone,
              forbiddenText: ['测试-F91-2-已停用账号（测试）', disabledUser.id],
            },
            {
              label: '平台账号',
              phone: h.fixture.users.platformAdmin.phone,
              forbiddenText: ['测试-平台管理员（演示）', h.fixture.users.platformAdmin.id],
            },
          ] as const;

          const responses: { statusCode: number; body: ErrorBody }[] = [];
          for (const item of cases) {
            const attemptName = `测试-F91-2-撞号-${item.label}（测试）`;
            const response = await createUserRequest(
              h,
              token,
              createPayload(h.fixture.tenantA.tenantId, {
                phone: item.phone,
                name: attemptName,
              }),
            );
            expect(response.statusCode, item.label).toBe(409);
            const body = response.json<ErrorBody>();
            expect(body.code, item.label).toBe('MEMBER_PHONE_EXISTS');
            expect(body.message, item.label).toBe('手机号已存在');
            const text = JSON.stringify(body);
            expect(text, item.label).not.toContain(item.phone);
            for (const forbidden of item.forbiddenText) {
              expect(text, item.label).not.toContain(forbidden);
            }
            responses.push({ statusCode: response.statusCode, body });
          }

          // 公司入口「撞号追加关系」的行为不属于平台新建：同公司占用也不新增第二条关系。
          const sameCompanyUser = await userByPhone(h, h.fixture.users.plainUser.phone);
          const sameCompanyMemberships = await membershipsForUser(h, sameCompanyUser!.id);
          expect(sameCompanyMemberships).toHaveLength(1);
          expect(sameCompanyMemberships[0]?.tenant_id).toBe(h.fixture.tenantA.tenantId);

          const concurrentPhone = h.fixture.users.plainUser.phone;
          const concurrent = await Promise.all([
            createUserRequest(
              h,
              token,
              createPayload(h.fixture.tenantA.tenantId, {
                phone: concurrentPhone,
                name: '测试-F91-2-并发撞号甲（测试）',
              }),
            ),
            createUserRequest(
              h,
              token,
              createPayload(h.fixture.tenantA.tenantId, {
                phone: concurrentPhone,
                name: '测试-F91-2-并发撞号乙（测试）',
              }),
            ),
          ]);
          const concurrentBodies = concurrent.map((response) => {
            expect(response.statusCode).toBe(409);
            const body = response.json<ErrorBody>();
            expect(body.code).toBe('MEMBER_PHONE_EXISTS');
            expect(body.message).toBe('手机号已存在');
            return body;
          });
          expect(concurrentBodies[0]?.code).toBe(concurrentBodies[1]?.code);
          expect(concurrentBodies[0]?.message).toBe(concurrentBodies[1]?.message);

          const allCodes = new Set([...responses.map((item) => item.body.code), ...concurrentBodies.map((item) => item.code)]);
          const allMessages = new Set([
            ...responses.map((item) => item.body.message),
            ...concurrentBodies.map((item) => item.message),
          ]);
          expect([...allCodes]).toStrictEqual(['MEMBER_PHONE_EXISTS']);
          expect([...allMessages]).toStrictEqual(['手机号已存在']);

          const after = await countRows(h);
          expect(after).toStrictEqual(before);
          const leakedNames = await h.appDb.query<{ total: number }>(
            `SELECT COUNT(*)::int AS total FROM users WHERE display_name LIKE '测试-F91-2-撞号%' OR display_name LIKE '测试-F91-2-并发撞号%'`,
          );
          expect(leakedNames.rows[0]?.total).toBe(0);

          // 真正并发抢同一个新号码：唯一约束只允许一个成功，另一个同一冲突响应；
          // 失败方零附带写入，最终只有一条用户和一条指定公司关系。
          const freshPhone = nextUniqueTestPhone();
          const freshNames = ['测试-F91-2-并发新号甲（测试）', '测试-F91-2-并发新号乙（测试）'] as const;
          const fresh = await Promise.all(
            freshNames.map((name) =>
              createUserRequest(
                h,
                token,
                createPayload(h.fixture.tenantA.tenantId, {
                  phone: freshPhone,
                  name,
                }),
              ),
            ),
          );
          expect(fresh.map((response) => response.statusCode).sort()).toStrictEqual([201, 409]);
          const freshConflict = fresh.find((response) => response.statusCode === 409);
          const freshCreated = fresh.find((response) => response.statusCode === 201);
          expect(freshConflict?.json<ErrorBody>().code).toBe('MEMBER_PHONE_EXISTS');
          expect(freshConflict?.json<ErrorBody>().message).toBe('手机号已存在');
          expect(freshCreated?.json<CreateBody>().temporaryPassword).toMatch(ONE_TIME_PASSWORD_PATTERN);

          const freshUser = await userByPhone(h, freshPhone);
          expect(freshUser).not.toBeNull();
          expect(freshNames).toContain(freshUser!.display_name);
          const freshMemberships = await membershipsForUser(h, freshUser!.id);
          expect(freshMemberships).toHaveLength(1);
          expect(freshMemberships[0]?.tenant_id).toBe(h.fixture.tenantA.tenantId);
          const finalCounts = await countRows(h);
          expect(finalCounts.users).toBe(before.users + 1);
          expect(finalCounts.members).toBe(before.members + 1);
          expect(finalCounts.authEvents).toBe(before.authEvents);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '公司不可用：停用 409、不存在 404、非 UUID 400，均为安全文案且零写入；创建中停用拒绝',
      async () => {
        await withHarness('platform_user_create_tenant_guard', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const inactiveTenant = await createTenant(h.appDb, `测试-F91-2-停用公司（测试）-${Date.now()}`);
          await h.appDb.query(`UPDATE tenants SET is_active = FALSE WHERE id = $1`, [inactiveTenant.id]);
          const missingTenantId = '00000000-0000-4000-8000-000000000099';
          const before = await countRows(h);

          const inactivePhone = nextUniqueTestPhone();
          const inactive = await createUserRequest(
            h,
            token,
            createPayload(inactiveTenant.id, {
              phone: inactivePhone,
              name: '测试-F91-2-停用公司用户（测试）',
            }),
          );
          expect(inactive.statusCode).toBe(409);
          const inactiveBody = inactive.json<ErrorBody>();
          expect(inactiveBody.code).toBe('TENANT_DISABLED');
          expect(inactiveBody.message).toBe('公司不存在或已停用');
          expect(JSON.stringify(inactiveBody)).not.toContain(inactiveTenant.id);
          expect(JSON.stringify(inactiveBody)).not.toContain(inactiveTenant.name);

          const missingPhone = nextUniqueTestPhone();
          const missing = await createUserRequest(
            h,
            token,
            createPayload(missingTenantId, {
              phone: missingPhone,
              name: '测试-F91-2-不存在公司用户（测试）',
            }),
          );
          expect(missing.statusCode).toBe(404);
          const missingBody = missing.json<ErrorBody>();
          expect(missingBody.code).toBe('TENANT_NOT_FOUND');
          expect(missingBody.message).toBe(inactiveBody.message);
          expect(JSON.stringify(missingBody)).not.toContain(missingTenantId);

          const badPhone = nextUniqueTestPhone();
          const nonUuid = await createUserRequest(
            h,
            token,
            createPayload('not-a-uuid', {
              phone: badPhone,
              name: '测试-F91-2-非UUID公司用户（测试）',
            }),
          );
          expect(nonUuid.statusCode).toBe(400);
          expect(nonUuid.json<ErrorBody>().code).toBe('INVALID_REQUEST');

          for (const phone of [inactivePhone, missingPhone, badPhone]) {
            expect(await userByPhone(h, phone), phone).toBeNull();
          }
          expect(await countRows(h)).toStrictEqual(before);

          // 与创建交错：先持有公司行的未提交停用事务，再发起创建；无论谁先拿到锁，
          // 创建最终都看到停用并拒绝，不留下没有成员关系的孤立用户。
          const concurrentTenant = await createTenant(
            h.appDb,
            `测试-F91-2-交错停用公司（测试）-${Date.now()}`,
          );
          let releaseDisable!: () => void;
          const disableGate = new Promise<void>((resolve) => {
            releaseDisable = resolve;
          });
          let markUpdated!: () => void;
          const updateDone = new Promise<void>((resolve) => {
            markUpdated = resolve;
          });
          const disabling = h.appDb.transaction(async (tx) => {
            await tx.query(`UPDATE tenants SET is_active = FALSE WHERE id = $1`, [concurrentTenant.id]);
            markUpdated();
            await disableGate;
          });
          await updateDone;
          const interleavedPhone = nextUniqueTestPhone();
          const creating = createUserRequest(
            h,
            token,
            createPayload(concurrentTenant.id, {
              phone: interleavedPhone,
              name: '测试-F91-2-交错创建用户（测试）',
            }),
          );
          releaseDisable();
          await disabling;
          const interleaved = await creating;
          expect(interleaved.statusCode).toBe(409);
          expect(interleaved.json<ErrorBody>().code).toBe('TENANT_DISABLED');
          expect(await userByPhone(h, interleavedPhone)).toBeNull();
          expect(await countRows(h)).toStrictEqual(before);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '请求体校验：多余字段/管理员角色/缺姓名/手机号内部空白/非法证件尾号 400 且零写入',
      async () => {
        await withHarness('platform_user_create_validation', async (h) => {
          const token = await platformToken(h.app, h.fixture);
          const phone = nextUniqueTestPhone();
          const before = await countRows(h);

          const invalidCases: { label: string; payload: Record<string, unknown> }[] = [
            {
              label: '平台标记',
              payload: createPayload(h.fixture.tenantA.tenantId, {
                phone,
                isPlatformAdmin: true,
              }),
            },
            {
              label: 'owner',
              payload: createPayload(h.fixture.tenantA.tenantId, { phone, isOwner: true }),
            },
            {
              label: '口令',
              payload: createPayload(h.fixture.tenantA.tenantId, {
                phone,
                password: '测试-不该接收的口令',
              }),
            },
            {
              label: 'company_admin 角色',
              payload: createPayload(h.fixture.tenantA.tenantId, {
                phone,
                roleCode: 'company_admin',
              }),
            },
            {
              label: '证件尾号不足',
              payload: createPayload(h.fixture.tenantA.tenantId, {
                phone,
                idCardLast6: '12345',
              }),
            },
            {
              label: '手机号内部空格',
              payload: createPayload(h.fixture.tenantA.tenantId, {
                phone: `${phone.slice(0, 4)} ${phone.slice(4)}`,
              }),
            },
          ];

          for (const item of invalidCases) {
            const response = await createUserRequest(h, token, item.payload);
            expect(response.statusCode, item.label).toBe(400);
            expect(response.json<ErrorBody>().code, item.label).toBe('INVALID_REQUEST');
          }

          for (const name of [undefined, '', '   ']) {
            const body = createPayload(h.fixture.tenantA.tenantId, { phone });
            if (name === undefined) {
              delete body.name;
            } else {
              body.name = name;
            }
            const response = await createUserRequest(h, token, body);
            expect(response.statusCode, String(name)).toBe(400);
            const errorBody = response.json<ErrorBody>();
            expect(errorBody.code, String(name)).toBe('INVALID_REQUEST');
            expect(errorBody.message, String(name)).toBe('用户添加失败,真实姓名未输入！');
          }

          expect(await userByPhone(h, phone)).toBeNull();
          expect(await countRows(h)).toStrictEqual(before);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '双向权限：平台管理员可写；公司管理员/特殊/普通/只读/外部/未登录拒绝且零写入',
      async () => {
        await withHarness('platform_user_create_auth', async (h) => {
          const phone = nextUniqueTestPhone();

          // 补一个「非主管理员的公司管理员」：F-91-1 已证明这类行是管理员但不是 owner。
          const adminRoleId = await findRoleIdByCode(h.appDb, 'company_admin');
          const memberRoleId = await findRoleIdByCode(h.appDb, 'company_user');
          const nonOwnerAdmin = await createUser(h.appDb, {
            phone: nextUniqueTestPhone(),
            displayName: '测试-F91-2-公司管理员（测试）',
            passwordHash: await hashPassword(ACCESS_TEST_PASSWORD),
          });
          const nonOwnerMember = await addTenantMember(h.appDb, tScope(h.fixture.tenantA.tenantId), {
            userId: nonOwnerAdmin.id,
            kind: 'staff',
            roleId: memberRoleId,
          });
          await h.appDb.query(`UPDATE tenant_members SET role_id = $2 WHERE id = $1`, [
            nonOwnerMember.id,
            adminRoleId,
          ]);
          const beforeDenied = await countRows(h);

          const anonymous = await createUserRequest(
            h,
            null,
            createPayload(h.fixture.tenantA.tenantId, { phone }),
          );
          expect(anonymous.statusCode).toBe(401);

          const deniedPhones = {
            companyAdmin: h.fixture.tenantA.ownerPhone,
            nonOwnerCompanyAdmin: nonOwnerAdmin.phone,
            specialUser: h.fixture.users.specialUser.phone,
            plainUser: h.fixture.users.plainUser.phone,
            readonlyInspector: h.fixture.users.readonlyInspector.phone,
            externalContractor: h.fixture.users.extContractor.phone,
            otherTenantAdmin: h.fixture.users.otherTenantAdmin.phone,
          } as const;

          for (const [label, deniedPhone] of Object.entries(deniedPhones)) {
            const deniedToken = await loginToken(h.app, deniedPhone);
            const denied = await createUserRequest(
              h,
              deniedToken,
              createPayload(h.fixture.tenantA.tenantId, { phone }),
              h.fixture.tenantA.tenantId,
            );
            expect(denied.statusCode, label).toBe(403);
            expect(denied.json<ErrorBody>().code, label).toBe('FORBIDDEN');
          }

          expect(await userByPhone(h, phone)).toBeNull();
          expect(await countRows(h)).toStrictEqual(beforeDenied);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});