/**
 * PC-3 登录门闸：非平台管理员无任何公司/项目成员记录时拒绝登录。
 */

import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  DATABASE_INTEGRATION_TIMEOUT_MS,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import { createDb } from '../data/db.ts';
import { createParty } from '../data/parties.ts';
import { createProject } from '../data/projects.ts';
import { tScope } from '../data/test-scope.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { provisionTenantOwnerMember } from '../data/tenant-members.ts';
import { createUser, deactivateUser } from '../data/users.ts';
import {
  DEFAULT_FILE_BATCH_MAX_BYTES,
  DEFAULT_FILE_MAX_BYTES,
  DEFAULT_FILE_STORAGE_DIR,
  type ApiEnv,
} from '../env.ts';
import { hashPhoneForRateLimit } from '../session/rate-limit.ts';

const TEST_PASSWORD = '测试-口令-仅用例';
const NO_WORKSPACE_MESSAGE = '当前账号未关联公司或项目，无法登录，请联系管理员';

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

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  return url;
}

function stripRequestId(body: Record<string, unknown>): Record<string, unknown> {
  const { requestId: _ignored, ...rest } = body;
  return rest;
}

type TestDb = ReturnType<typeof createDb>;

async function createTestUser(
  db: TestDb,
  phone: string,
  displayName: string,
): Promise<string> {
  const user = await createUser(db, {
    phone,
    displayName,
    passwordHash: await hashPassword(TEST_PASSWORD),
  });
  return user.id;
}

async function roleIdByCode(db: TestDb, code: string): Promise<string> {
  const result = await db.query<{ id: string }>(`SELECT id FROM roles WHERE code = $1`, [code]);
  const roleId = result.rows[0]?.id;
  if (roleId === undefined) {
    throw new Error(`测试准备失败：缺少角色 ${code}`);
  }
  return roleId;
}

async function createTenant(db: TestDb, name: string, isActive = true): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO tenants (name, is_active) VALUES ($1, $2) RETURNING id`,
    [name, isActive],
  );
  const tenantId = result.rows[0]?.id;
  if (tenantId === undefined) {
    throw new Error('测试准备失败：公司未创建');
  }
  return tenantId;
}

async function addStaffMembership(
  db: TestDb,
  input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly roleCode: string;
    readonly isActive?: boolean;
  },
): Promise<string> {
  const roleId = await roleIdByCode(db, input.roleCode);
  const result = await db.query<{ id: string }>(
    `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id, is_active)
     VALUES ($1, $2, 'staff', $3, $4) RETURNING id`,
    [input.tenantId, input.userId, roleId, input.isActive ?? true],
  );
  const memberId = result.rows[0]?.id;
  if (memberId === undefined) {
    throw new Error('测试准备失败：公司成员未创建');
  }
  return memberId;
}

async function addExternalMembership(
  db: TestDb,
  input: { readonly tenantId: string; readonly userId: string },
): Promise<void> {
  const party = await createParty(db, tScope(input.tenantId), {
    type: 'owner',
    name: '测试-外部单位（演示）',
  });
  await db.query(
    `INSERT INTO tenant_members (tenant_id, user_id, kind, party_id)
     VALUES ($1, $2, 'external', $3)`,
    [input.tenantId, input.userId, party.id],
  );
}

async function addProjectMembership(
  db: TestDb,
  input: { readonly tenantId: string; readonly tenantMemberId: string },
): Promise<void> {
  const project = await createProject(db, tScope(input.tenantId), {
    code: '测试-PC3-项目',
    name: '测试-PC3-项目（演示）',
    startDate: '2026-01-01',
  });
  const roleId = await roleIdByCode(db, 'inspector');
  await db.query(
    `INSERT INTO project_members (tenant_id, project_id, tenant_member_id, position, role_id)
     VALUES ($1, $2, $3, 'inspector', $4)`,
    [input.tenantId, project.id, input.tenantMemberId, roleId],
  );
}

interface HarnessContext {
  readonly app: ReturnType<typeof buildApp>['app'];
  readonly db: TestDb;
  readonly phone: string;
}

async function withDatabaseHarness(
  database: DatabaseSuite,
  schemaSuffix: string,
  setup: (db: TestDb, phone: string) => Promise<void>,
  run: (ctx: HarnessContext) => Promise<void>,
): Promise<void> {
  const { config } = database;
  const schema = `${config.schema}_${schemaSuffix}`;
  const url = await migrateFreshSchema(config.migrationUrl, schema);
  const db = createDb(url);
  const phone = `1000000${Math.floor(10000 + Math.random() * 89999)}`;
  const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
  await handle.app.ready();
  try {
    await setup(db, phone);
    await run({ app: handle.app, db, phone });
  } finally {
    await handle.app.close();
    await handle.database.close();
    await db.close();
    await dropSchema(config.migrationUrl, schema);
  }
}

describe('PC-3 登录无工作区门闸', () => {
  registerDatabaseSuite('登录无工作区', (database: DatabaseSuite) => {
    const withHarness = (
      schemaSuffix: string,
      setup: (db: TestDb, phone: string) => Promise<void>,
      run: (ctx: HarnessContext) => Promise<void>,
    ): Promise<void> => withDatabaseHarness(database, schemaSuffix, setup, run);

    it(
      '无任何公司/项目成员记录：正确口令 403 NO_WORKSPACE，无令牌、无会话行，失败计数不清不增',
      async () => {
        await withHarness(
          'no_workspace',
          async (db, phone) => {
            await createTestUser(db, phone, '测试-无任何关系（演示）');
          },
          async ({ app, db, phone }) => {
            const wrongPassword = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone, password: '测试-错误口令' },
            });
            expect(wrongPassword.statusCode).toBe(401);
            expect(wrongPassword.json<{ code: string }>().code).toBe('INVALID_CREDENTIALS');

            const digest = hashPhoneForRateLimit(phone);
            const attemptsBefore = await db.query<{ fail_count: number }>(
              `SELECT fail_count FROM login_attempts
               WHERE key_type = 'phone' AND key_value = $1`,
              [digest],
            );
            expect(attemptsBefore.rows[0]?.fail_count).toBe(1);

            const blocked = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone, password: TEST_PASSWORD },
            });
            expect(blocked.statusCode).toBe(403);
            const body = blocked.json<{ code: string; message: string }>();
            expect(body.code).toBe('NO_WORKSPACE');
            expect(body.message).toBe(NO_WORKSPACE_MESSAGE);
            expect(body).not.toHaveProperty('token');

            const sessions = await db.query<{ count: string }>(
              `SELECT count(*)::text AS count
               FROM auth_sessions s
               INNER JOIN users u ON u.id = s.user_id
               WHERE u.phone = $1`,
              [phone],
            );
            expect(sessions.rows[0]?.count).toBe('0');

            const attemptsAfter = await db.query<{ fail_count: number }>(
              `SELECT fail_count FROM login_attempts
               WHERE key_type = 'phone' AND key_value = $1`,
              [digest],
            );
            expect(attemptsAfter.rows[0]?.fail_count).toBe(1);
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '无关系账号错口令仍 401 通用文案；未知账号响应体相同，不暴露是否未关联',
      async () => {
        await withHarness(
          'wrong_password',
          async (db, phone) => {
            await createTestUser(db, phone, '测试-无关系错口令（演示）');
          },
          async ({ app, phone }) => {
            const wrongPassword = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone, password: '测试-错误口令' },
            });
            const unknownUser = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone: '10000009997', password: '测试-错误口令' },
            });
            expect(wrongPassword.statusCode).toBe(401);
            expect(unknownUser.statusCode).toBe(401);
            expect(wrongPassword.json<{ code: string }>().code).toBe('INVALID_CREDENTIALS');
            expect(unknownUser.json<{ code: string }>().code).toBe('INVALID_CREDENTIALS');
            expect(wrongPassword.json<{ message: string }>().message).toBe(
              '未能获取您的权限信息，请确认用户名或密码是否正确',
            );
            expect(wrongPassword.json<{ message: string }>().message).not.toContain('未关联');
            expect(stripRequestId(wrongPassword.json())).toEqual(stripRequestId(unknownUser.json()));
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '平台管理员无任何成员记录仍可登录，落点 /platform/home/users',
      async () => {
        let userId = '';
        await withHarness(
          'platform_admin',
          async (db, phone) => {
            userId = await createTestUser(db, phone, '测试-平台管理员（演示）');
            await db.query(`UPDATE users SET is_platform_admin = TRUE WHERE id = $1`, [userId]);
          },
          async ({ app, db, phone }) => {
            const login = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone, password: TEST_PASSWORD },
            });
            expect(login.statusCode).toBe(200);
            const token = login.json<{ token: string }>().token;
            expect(token.length).toBeGreaterThan(20);

            const memberships = await db.query<{ count: string }>(
              `SELECT count(*)::text AS count FROM tenant_members WHERE user_id = $1`,
              [userId],
            );
            expect(memberships.rows[0]?.count).toBe('0');

            const me = await app.inject({
              method: 'GET',
              url: '/auth/me',
              headers: { authorization: `Bearer ${token}` },
            });
            expect(me.statusCode).toBe(200);
            expect(me.json<{ landing: { path: string } }>().landing.path).toBe(
              '/platform/home/users',
            );
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '有已停用公司成员记录且公司仍启用：登录行为不变，不被新门闸拦截',
      async () => {
        await withHarness(
          'inactive_member',
          async (db, phone) => {
            const userId = await createTestUser(db, phone, '测试-已停用成员（演示）');
            const tenantId = await createTenant(db, '测试-PC3-启用公司（演示）');
            await addStaffMembership(db, {
              tenantId,
              userId,
              roleCode: 'company_user',
              isActive: false,
            });
          },
          async ({ app, phone }) => {
            const login = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone, password: TEST_PASSWORD },
            });
            expect(login.statusCode).toBe(200);
            expect(login.json<{ token: string }>().token.length).toBeGreaterThan(20);
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '公司成员行启用且有项目成员行：可登录，不被新门闸拦截',
      async () => {
        await withHarness(
          'project_member_only',
          async (db, phone) => {
            const userId = await createTestUser(db, phone, '测试-有项目成员行（演示）');
            const tenantId = await createTenant(db, '测试-PC3-项目公司（演示）');
            const memberId = await addStaffMembership(db, {
              tenantId,
              userId,
              roleCode: 'company_user',
            });
            // 库结构上 project_members.tenant_member_id 外键指向 tenant_members，且
            // validate_project_member 触发器禁止给已停用公司成员挂项目行，所以
            // 「仅有项目成员、无公司成员」的账号无法构造；本用例只验证有项目成员行
            // 的启用账号不被新门闸拦截，门闸里的 project_members 条件是对异常数据的防御。
            await addProjectMembership(db, { tenantId, tenantMemberId: memberId });
          },
          async ({ app, phone }) => {
            const login = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone, password: TEST_PASSWORD },
            });
            expect(login.statusCode).toBe(200);
            expect(login.json<{ token: string }>().token.length).toBeGreaterThan(20);
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '账号停用先于新门闸：无成员记录的停用账号仍返回 ACCOUNT_DISABLED',
      async () => {
        let userId = '';
        await withHarness(
          'disabled_account_order',
          async (db, phone) => {
            userId = await createTestUser(db, phone, '测试-停用无关系（演示）');
            await deactivateUser(db, userId);
          },
          async ({ app, phone }) => {
            const login = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone, password: TEST_PASSWORD },
            });
            expect(login.statusCode).toBe(403);
            expect(login.json<{ code: string }>().code).toBe('ACCOUNT_DISABLED');
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '公司停用门闸先于新门闸：只有停用公司成员记录时仍返回 TENANT_DISABLED',
      async () => {
        await withHarness(
          'disabled_tenant_order',
          async (db, phone) => {
            const userId = await createTestUser(db, phone, '测试-停用公司成员（演示）');
            const tenantId = await createTenant(db, '测试-PC3-停用公司（演示）', false);
            await addStaffMembership(db, { tenantId, userId, roleCode: 'company_user' });
          },
          async ({ app, phone }) => {
            const login = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone, password: TEST_PASSWORD },
            });
            expect(login.statusCode).toBe(403);
            expect(login.json<{ code: string }>().code).toBe('TENANT_DISABLED');
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '双向权限：各角色有成员关系可登录；无关系账号被拦',
      async () => {
        await withHarness(
          'role_matrix',
          async () => {},
          async ({ app, db }) => {
            const tenantId = await createTenant(db, '测试-PC3-角色矩阵公司（演示）');
            const roleCases: ReadonlyArray<{ readonly roleCode: string; readonly name: string }> = [
              { roleCode: 'company_admin', name: '测试-主管理员（演示）' },
              { roleCode: 'company_user', name: '测试-普通用户（演示）' },
              { roleCode: 'company_readonly', name: '测试-只读用户（演示）' },
              { roleCode: 'company_special', name: '测试-特殊用户（演示）' },
            ];

            for (const roleCase of roleCases) {
              const phone = nextUniqueTestPhone();
              const userId = await createTestUser(db, phone, roleCase.name);
              await addStaffMembership(db, { tenantId, userId, roleCode: roleCase.roleCode });
              const login = await app.inject({
                method: 'POST',
                url: '/auth/login',
                payload: { phone, password: TEST_PASSWORD },
              });
              expect(login.statusCode).toBe(200);
              expect(login.json<{ token: string }>().token.length).toBeGreaterThan(20);
            }

            const adminRoleId = await roleIdByCode(db, 'company_admin');
            for (const name of ['测试-主管理员（演示）', '测试-他公司管理员（演示）']) {
              const ownerTenantId = await createTenant(db, `${name}-公司（演示）`);
              const ownerPhone = nextUniqueTestPhone();
              const ownerUserId = await createTestUser(db, ownerPhone, name);
              await provisionTenantOwnerMember(db, {
                tenantId: ownerTenantId,
                userId: ownerUserId,
                adminRoleId,
              });
              const ownerLogin = await app.inject({
                method: 'POST',
                url: '/auth/login',
                payload: { phone: ownerPhone, password: TEST_PASSWORD },
              });
              expect(ownerLogin.statusCode).toBe(200);
              expect(ownerLogin.json<{ token: string }>().token.length).toBeGreaterThan(20);
            }

            const externalPhone = nextUniqueTestPhone();
            const externalUserId = await createTestUser(db, externalPhone, '测试-外部单位账号（演示）');
            await addExternalMembership(db, { tenantId, userId: externalUserId });
            const externalLogin = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone: externalPhone, password: TEST_PASSWORD },
            });
            expect(externalLogin.statusCode).toBe(200);

            const noRelationPhone = nextUniqueTestPhone();
            await createTestUser(db, noRelationPhone, '测试-无关系账号（演示）');
            const blocked = await app.inject({
              method: 'POST',
              url: '/auth/login',
              payload: { phone: noRelationPhone, password: TEST_PASSWORD },
            });
            expect(blocked.statusCode).toBe(403);
            expect(blocked.json<{ code: string }>().code).toBe('NO_WORKSPACE');
            expect(blocked.json<{ message: string }>().message).toBe(NO_WORKSPACE_MESSAGE);
          },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});