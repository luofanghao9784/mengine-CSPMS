/**
 * F-97-7 / PC-57 ⑪ 登录门闸（真实数据库集成用例）。
 *
 * 外部联系人最后一个可用归属消失后不能重新登录；员工与历史账号既有契约不变。
 * 每条拒绝都走真实 `POST /auth/login`，断言 403、无令牌、`auth_sessions` 不新增、
 * 失败计数既不清除也不增加。本机没有测试库时由 `registerDatabaseSuite` 条件注册。
 */

import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { MIGRATIONS_DIR } from '../db/commands.ts';
import { createSchema, dropSchema, withSchema } from '../db/test-database.ts';
import {
  type DatabaseSuite,
  connectPg,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import { readMigrations } from '../db/migrations.ts';
import { createDb } from '../data/db.ts';
import { revokePartyAccountSessions } from '../data/party-account-sessions.ts';
import {
  activateParty,
  activatePartyContact,
  deactivateParty,
  deactivatePartyContact,
  deletePartyContact,
  type PartyTransitionResult,
} from '../data/party-state.ts';
import { createParty, linkPartyToProject } from '../data/parties.ts';
import { addProjectMember } from '../data/project-members.ts';
import { createProject } from '../data/projects.ts';
import { isLoginBlockedByNoEffectiveAffiliation } from '../data/tenant-access.ts';
import { addTenantMember } from '../data/tenant-members.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import type { PartyType } from '../data/types.ts';
import { createUser } from '../data/users.ts';
import { hashPhoneForRateLimit } from '../session/rate-limit.ts';
import {
  DEFAULT_FILE_BATCH_MAX_BYTES,
  DEFAULT_FILE_MAX_BYTES,
  DEFAULT_FILE_STORAGE_DIR,
  type ApiEnv,
} from '../env.ts';

const TEST_PASSWORD = '测试-口令-仅用例';
const WRONG_PASSWORD = '测试-错误口令';
const AFFILIATION_BLOCKED_MESSAGE = '当前账号暂无可用的参建单位归属，无法登录，请联系管理员';
const NO_WORKSPACE_MESSAGE = '当前账号未关联公司或项目，无法登录，请联系管理员';
const PARTY_ACCOUNTS_MIGRATION = '20261218000000_f97_party_accounts';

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

type TestDb = ReturnType<typeof createDb>;

interface HarnessContext {
  readonly handle: AppHandle;
  readonly db: TestDb;
}

interface TestUser {
  readonly userId: string;
  readonly phone: string;
}

async function withHarness(
  database: DatabaseSuite,
  schemaSuffix: string,
  run: (context: HarnessContext) => Promise<void>,
): Promise<void> {
  const schema = `${database.schema}_${schemaSuffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);

  const db = createDb(url);
  const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
  await handle.app.ready();
  try {
    await run({ handle, db });
  } finally {
    await handle.app.close();
    await handle.database.close();
    await db.close();
    await dropSchema(database.config.migrationUrl, schema);
  }
}

async function createTestUser(db: TestDb, displayName: string): Promise<TestUser> {
  const user = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName,
    passwordHash: await hashPassword(TEST_PASSWORD),
  });
  return { userId: user.id, phone: user.phone };
}

async function roleIdByCode(db: TestDb, code: string): Promise<string> {
  const result = await db.query<{ id: string }>(`SELECT id FROM roles WHERE code = $1`, [code]);
  const roleId = result.rows[0]?.id;
  if (roleId === undefined) {
    throw new Error(`测试准备失败：缺少角色 ${code}`);
  }
  return roleId;
}

async function createTenantRecord(
  db: TestDb,
  name: string,
  isActive = true,
): Promise<string> {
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

async function createPartyRecord(
  db: TestDb,
  tenantId: string,
  type: PartyType,
  name: string,
): Promise<string> {
  const party = await createParty(db, tScope(tenantId), { type, name });
  return party.id;
}

async function addExternalMembership(
  db: TestDb,
  tenantId: string,
  userId: string,
  partyId: string,
): Promise<string> {
  const member = await addTenantMember(db, tScope(tenantId), {
    userId,
    kind: 'external',
    partyId,
  });
  return member.id;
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

function affectedUsers(result: PartyTransitionResult): readonly string[] {
  if (result === 'not-found') {
    throw new Error('测试前提失败：单位不存在或状态不允许');
  }
  return result.affectedUserIds;
}

async function stopUnit(
  db: TestDb,
  tenantId: string,
  partyId: string,
  type: PartyType,
): Promise<void> {
  await db.transaction(async (tx) => {
    const transition = await deactivateParty(tx, tScope(tenantId), partyId, type);
    await revokePartyAccountSessions(tx, affectedUsers(transition));
  });
}

async function enableUnit(
  db: TestDb,
  tenantId: string,
  partyId: string,
  type: PartyType,
): Promise<void> {
  await db.transaction(async (tx) => {
    const transition = await activateParty(tx, tScope(tenantId), partyId, type);
    await revokePartyAccountSessions(tx, affectedUsers(transition));
  });
}

async function stopContact(db: TestDb, tenantId: string, memberId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const transition = await deactivatePartyContact(tx, tScope(tenantId), memberId);
    await revokePartyAccountSessions(tx, affectedUsers(transition));
  });
}

async function removeContact(db: TestDb, tenantId: string, memberId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const transition = await deletePartyContact(tx, tScope(tenantId), memberId);
    await revokePartyAccountSessions(tx, affectedUsers(transition));
  });
}

async function enableContact(db: TestDb, tenantId: string, memberId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const transition = await activatePartyContact(tx, tScope(tenantId), memberId);
    await revokePartyAccountSessions(tx, affectedUsers(transition));
  });
}

async function postLogin(handle: AppHandle, phone: string, password: string) {
  return handle.app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { phone, password },
  });
}

async function expectLoginOk(handle: AppHandle, user: TestUser): Promise<string> {
  const response = await postLogin(handle, user.phone, TEST_PASSWORD);
  expect(response.statusCode).toBe(200);
  const token = response.json<{ token?: string }>().token;
  if (token === undefined) {
    throw new Error('登录成功响应缺少 token');
  }
  expect(token.length).toBeGreaterThan(20);
  return token;
}

interface LoginState {
  readonly sessions: string;
  readonly failCount: number;
}

async function loginState(db: TestDb, userId: string, digest: string): Promise<LoginState> {
  const sessions = await db.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM auth_sessions WHERE user_id = $1`,
    [userId],
  );
  const failures = await db.query<{ fail_count: number }>(
    `SELECT fail_count FROM login_attempts
     WHERE key_type = 'phone' AND key_value = $1`,
    [digest],
  );
  return {
    sessions: sessions.rows[0]?.count ?? '0',
    failCount: failures.rows[0]?.fail_count ?? 0,
  };
}

/**
 * 先制造一次口令失败，再提交正确口令触发门闸：
 * 断言 403、无 token、会话行数不变、失败计数既不清除也不增加。
 */
async function expectLoginRejected(
  handle: AppHandle,
  db: TestDb,
  user: TestUser,
  expectedMessage?: string,
): Promise<void> {
  const digest = hashPhoneForRateLimit(user.phone);
  const wrong = await postLogin(handle, user.phone, WRONG_PASSWORD);
  expect(wrong.statusCode).toBe(401);

  const before = await loginState(db, user.userId, digest);
  expect(before.failCount).toBeGreaterThanOrEqual(1);

  const blocked = await postLogin(handle, user.phone, TEST_PASSWORD);
  expect(blocked.statusCode).toBe(403);
  const body = blocked.json<{ code?: string; message?: string; token?: string }>();
  expect(body).not.toHaveProperty('token');
  expect(body.code).toBe('NO_WORKSPACE');
  expect(body.message).not.toContain(user.phone);
  if (expectedMessage !== undefined) {
    expect(body.message).toBe(expectedMessage);
  }

  expect(await loginState(db, user.userId, digest)).toEqual(before);
}

async function expectMe(
  handle: AppHandle,
  token: string,
): Promise<{ tenants: Array<{ tenantId: string }>; projects: Array<{ projectId: string }> }> {
  const me = await handle.app.inject({
    method: 'GET',
    url: '/auth/me',
    headers: { authorization: `Bearer ${token}` },
  });
  expect(me.statusCode).toBe(200);
  return me.json();
}

describe('需要真实数据库：F-97-7 外部联系人登录门闸', () => {
  registerDatabaseSuite('外部联系人登录门闸', (database: DatabaseSuite) => {
    it('停用单位后，唯一归属的外部联系人不能重新登录', async () => {
      await withHarness(database, 'affiliation_party_disabled', async ({ handle, db }) => {
        const tenantId = await createTenantRecord(db, '测试-停单位公司（测试）');
        const partyId = await createPartyRecord(db, tenantId, 'contractor', '测试-停用单位（测试）');
        const user = await createTestUser(db, '测试-停用单位联系人（测试）');
        await addExternalMembership(db, tenantId, user.userId, partyId);

        // 先证明归属有效时能登录，再停单位，避免把“账号本来就不能登录”误判为门闸生效。
        await expectLoginOk(handle, user);
        await stopUnit(db, tenantId, partyId, 'contractor');

        const member = await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
          [tenantId, user.userId],
        );
        expect(member.rows[0]?.is_active).toBe(false);

        await expectLoginRejected(handle, db, user, AFFILIATION_BLOCKED_MESSAGE);
      });
    });

    it('单位软删（历史遗留的启用联系人）后，外部联系人不能重新登录', async () => {
      await withHarness(database, 'affiliation_party_deleted', async ({ handle, db }) => {
        const tenantId = await createTenantRecord(db, '测试-软删单位公司（测试）');
        const partyId = await createPartyRecord(db, tenantId, 'contractor', '测试-软删单位（测试）');
        const user = await createTestUser(db, '测试-软删单位联系人（测试）');
        await addExternalMembership(db, tenantId, user.userId, partyId);

        // 历史遗留状态：正常服务会先停用联系人，这里直接写单位软删（停用+deleted_at），
        // 联系人保持启用，验证有效归属判定确实排除了已软删单位。
        await db.query(
          `UPDATE parties SET is_active = FALSE, deleted_at = NOW() WHERE id = $1`,
          [partyId],
        );

        await expectLoginRejected(handle, db, user, AFFILIATION_BLOCKED_MESSAGE);
      });
    });

    it('停用单个联系人后本人不能登录，同单位另一位启用联系人仍可登录', async () => {
      await withHarness(database, 'affiliation_contact_disabled', async ({ handle, db }) => {
        const tenantId = await createTenantRecord(db, '测试-停联系人公司（测试）');
        const partyId = await createPartyRecord(db, tenantId, 'owner', '测试-停联系人单位（测试）');
        const stoppedUser = await createTestUser(db, '测试-被停联系人（测试）');
        const activeUser = await createTestUser(db, '测试-同单位联系人（测试）');
        const stoppedMemberId = await addExternalMembership(db, tenantId, stoppedUser.userId, partyId);
        await addExternalMembership(db, tenantId, activeUser.userId, partyId);

        await stopContact(db, tenantId, stoppedMemberId);

        const stopped = await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
          [tenantId, stoppedMemberId],
        );
        expect(stopped.rows[0]?.is_active).toBe(false);

        await expectLoginRejected(handle, db, stoppedUser, AFFILIATION_BLOCKED_MESSAGE);

        const activeToken = await expectLoginOk(handle, activeUser);
        const me = await expectMe(handle, activeToken);
        expect(me.tenants.map((tenant) => tenant.tenantId)).toEqual([tenantId]);
      });
    });

    it('软删单个联系人后本人不能登录，同单位另一位启用联系人仍可登录', async () => {
      await withHarness(database, 'affiliation_contact_deleted', async ({ handle, db }) => {
        const tenantId = await createTenantRecord(db, '测试-删联系人公司（测试）');
        const partyId = await createPartyRecord(db, tenantId, 'contractor', '测试-删联系人单位（测试）');
        const deletedUser = await createTestUser(db, '测试-被删联系人（测试）');
        const activeUser = await createTestUser(db, '测试-同单位启用联系人（测试）');
        const deletedMemberId = await addExternalMembership(
          db,
          tenantId,
          deletedUser.userId,
          partyId,
        );
        await addExternalMembership(db, tenantId, activeUser.userId, partyId);

        await removeContact(db, tenantId, deletedMemberId);

        const deleted = await db.query<{ is_active: boolean; deleted_at: Date | null }>(
          `SELECT is_active, deleted_at FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
          [tenantId, deletedMemberId],
        );
        expect(deleted.rows[0]?.is_active).toBe(false);
        expect(deleted.rows[0]?.deleted_at).not.toBeNull();

        await expectLoginRejected(handle, db, deletedUser, AFFILIATION_BLOCKED_MESSAGE);

        const activeToken = await expectLoginOk(handle, activeUser);
        const me = await expectMe(handle, activeToken);
        expect(me.tenants.map((tenant) => tenant.tenantId)).toEqual([tenantId]);
      });
    });

    it('多归属：停一处后仍可登录，/auth/me 只落到仍有效归属，不进被停关系', async () => {
      await withHarness(database, 'affiliation_multi', async ({ handle, db }) => {
        const tenantAId = await createTenantRecord(db, '测试-多归属甲（测试）');
        const tenantBId = await createTenantRecord(db, '测试-多归属乙（测试）');
        const partyAId = await createPartyRecord(db, tenantAId, 'owner', '测试-多归属甲单位（测试）');
        const partyBId = await createPartyRecord(db, tenantBId, 'owner', '测试-多归属乙单位（测试）');
        const user = await createTestUser(db, '测试-多归属外部用户（测试）');
        const memberAId = await addExternalMembership(db, tenantAId, user.userId, partyAId);
        await addExternalMembership(db, tenantBId, user.userId, partyBId);

        const projectA = await createProject(db, tScope(tenantAId), {
          code: '测试-多归属项目甲',
          name: '测试-多归属项目甲（测试）',
          startDate: '2026-01-01',
        });
        // project_members.project_party_fkey 要求外部成员的单位先与本项目关联。
        await linkPartyToProject(db, pScope(tenantAId, projectA.id), partyAId);
        await addProjectMember(db, pScope(tenantAId, projectA.id), {
          tenantMemberId: memberAId,
          position: 'external',
        });

        await expectLoginOk(handle, user);
        await stopUnit(db, tenantAId, partyAId, 'owner');

        const token = await expectLoginOk(handle, user);
        const me = await expectMe(handle, token);
        expect(me.tenants.map((tenant) => tenant.tenantId)).toEqual([tenantBId]);
        expect(me.projects.map((project) => project.projectId)).not.toContain(projectA.id);

        const stoppedProject = await handle.app.inject({
          method: 'GET',
          url: `/projects/${projectA.id}/access`,
          headers: { authorization: `Bearer ${token}` },
        });
        expect([403, 404]).toContain(stoppedProject.statusCode);
      });
    });

    it('单位启用但未分配任何项目的外部联系人仍可登录（空态）', async () => {
      await withHarness(database, 'affiliation_empty_state', async ({ handle, db }) => {
        const tenantId = await createTenantRecord(db, '测试-空态公司（测试）');
        const partyId = await createPartyRecord(db, tenantId, 'owner', '测试-空态单位（测试）');
        const user = await createTestUser(db, '测试-空态外部联系人（测试）');
        await addExternalMembership(db, tenantId, user.userId, partyId);

        const token = await expectLoginOk(handle, user);
        const me = await expectMe(handle, token);
        expect(me.tenants.map((tenant) => tenant.tenantId)).toEqual([tenantId]);
        expect(me.projects).toEqual([]);
      });
    });

    it('员工账号与历史账号登录契约不变（含只停用成员、公司仍启用）', async () => {
      await withHarness(database, 'affiliation_staff_contract', async ({ handle, db }) => {
        const tenantId = await createTenantRecord(db, '测试-员工公司（测试）');

        const activeStaff = await createTestUser(db, '测试-启用员工（测试）');
        await addStaffMembership(db, {
          tenantId,
          userId: activeStaff.userId,
          roleCode: 'company_user',
        });
        const activeToken = await expectLoginOk(handle, activeStaff);
        const activeMe = await expectMe(handle, activeToken);
        expect(activeMe.tenants.map((tenant) => tenant.tenantId)).toEqual([tenantId]);

        // F-88：只停用成员、公司仍启用的员工账号保持原登录行为。
        const inactiveStaff = await createTestUser(db, '测试-停用员工（测试）');
        await addStaffMembership(db, {
          tenantId,
          userId: inactiveStaff.userId,
          roleCode: 'company_user',
          isActive: false,
        });
        await expectLoginOk(handle, inactiveStaff);

        // 账号既有员工成员行（不论启停）就沿用员工契约；外部归属即使全部失效也不被本门闸拦。
        const mixedUser = await createTestUser(db, '测试-员工兼外部（测试）');
        await addStaffMembership(db, {
          tenantId,
          userId: mixedUser.userId,
          roleCode: 'company_user',
          isActive: false,
        });
        const externalTenantId = await createTenantRecord(db, '测试-员工兼外部公司（测试）');
        const externalPartyId = await createPartyRecord(
          db,
          externalTenantId,
          'contractor',
          '测试-员工兼外部单位（测试）',
        );
        await addExternalMembership(db, externalTenantId, mixedUser.userId, externalPartyId);
        await stopUnit(db, externalTenantId, externalPartyId, 'contractor');
        await expectLoginOk(handle, mixedUser);

        // 无任何成员记录的 PC-3 历史账号仍由原门闸拦截，文案与错误码不变。
        const noWorkspaceUser = await createTestUser(db, '测试-无关系历史账号（测试）');
        await expectLoginRejected(handle, db, noWorkspaceUser, NO_WORKSPACE_MESSAGE);
      });
    });

    it('重新启用单位（联系人仍停用）仍不能登录，启用联系人后可登录', async () => {
      await withHarness(database, 'affiliation_reenable', async ({ handle, db }) => {
        const tenantId = await createTenantRecord(db, '测试-重启单位公司（测试）');
        const partyId = await createPartyRecord(db, tenantId, 'contractor', '测试-重启单位（测试）');
        const user = await createTestUser(db, '测试-重启单位联系人（测试）');
        const memberId = await addExternalMembership(db, tenantId, user.userId, partyId);

        await stopUnit(db, tenantId, partyId, 'contractor');
        await enableUnit(db, tenantId, partyId, 'contractor');

        // 启用单位只恢复单位本身，联系人与项目岗位不自动恢复。
        const stillInactive = await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
          [tenantId, memberId],
        );
        expect(stillInactive.rows[0]?.is_active).toBe(false);

        await expectLoginRejected(handle, db, user, AFFILIATION_BLOCKED_MESSAGE);

        await enableContact(db, tenantId, memberId);
        const token = await expectLoginOk(handle, user);
        const me = await expectMe(handle, token);
        expect(me.tenants.map((tenant) => tenant.tenantId)).toEqual([tenantId]);
      });
    });

    it('迁移前旧结构（无 deleted_at 列）门闸不抛错，仍按单位启停与成员状态判定', async () => {
      const schema = `${database.schema}_affiliation_old_schema`;
      await createSchema(database.config.migrationUrl, schema);
      const url = withSchema(database.config.migrationUrl, schema);
      const client = await connectPg(url);
      let db: TestDb | null = null;
      try {
        // 只重放 F-97-1 之前的迁移，模拟旧结构与发布升级窗口。
        const migrations = await readMigrations(MIGRATIONS_DIR);
        for (const migration of migrations) {
          if (migration.name >= PARTY_ACCOUNTS_MIGRATION) {
            continue;
          }
          await client.query(migration.sql);
        }

        const passwordHash = await hashPassword(TEST_PASSWORD);
        const tenant = await client.query<{ id: string }>(
          `INSERT INTO tenants (name) VALUES ($1) RETURNING id`,
          ['测试-旧结构公司（测试）'],
        );
        const tenantId = tenant.rows[0]?.id;
        if (tenantId === undefined) {
          throw new Error('测试准备失败：旧结构公司未创建');
        }
        const user = await client.query<{ id: string }>(
          `INSERT INTO users (phone, display_name, password_hash)
           VALUES ($1, $2, $3) RETURNING id`,
          [nextUniqueTestPhone(), '测试-旧结构外部联系人（测试）', passwordHash],
        );
        const userId = user.rows[0]?.id;
        if (userId === undefined) {
          throw new Error('测试准备失败：旧结构用户未创建');
        }
        const party = await client.query<{ id: string }>(
          `INSERT INTO parties (tenant_id, type, name)
           VALUES ($1, 'contractor', $2) RETURNING id`,
          [tenantId, '测试-旧结构单位（测试）'],
        );
        const partyId = party.rows[0]?.id;
        if (partyId === undefined) {
          throw new Error('测试准备失败：旧结构单位未创建');
        }
        await client.query(
          `INSERT INTO tenant_members (tenant_id, user_id, kind, party_id)
           VALUES ($1, $2, 'external', $3)`,
          [tenantId, userId, partyId],
        );

        db = createDb(url);
        // 旧结构没有软删列：视为没有软删，启用单位 + 启用成员仍是有归属。
        expect(await isLoginBlockedByNoEffectiveAffiliation(db, userId)).toBe(false);

        await db.query(`UPDATE parties SET is_active = FALSE WHERE id = $1`, [partyId]);
        // 停用单位后没有可用归属，同一缓存下的判定也必须能拦住。
        expect(await isLoginBlockedByNoEffectiveAffiliation(db, userId)).toBe(true);
      } finally {
        if (db !== null) {
          await db.close();
        }
        await client.end();
        await dropSchema(database.config.migrationUrl, schema);
      }
    });
  });
});