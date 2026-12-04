/**
 * F-91-3 平台重置公司管理员密码接口集成用例。
 *
 * 覆盖：单公司管理员、主管理员、跨公司管理员重置成功；旧会话立即 401；
 * 目标首登强制改密及放行路由；跨公司关系与角色不变；审计仅既有 password_reset；
 * 不合格目标统一 409/404 且零写入；复核时失去资格的目标零写入；
 * 双向权限（非平台账号含目标公司主管理员 403、未登录 401、带公司头仍 403）。
 *
 * 本机没有测试库时由 `registerDatabaseSuite` 明确跳过，不在用例里写 skip。
 */

import type { QueryResultRow } from 'pg';
import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { createDb, type Db } from '../data/db.ts';
import { addTenantMember, findRoleIdByCode } from '../data/tenant-members.ts';
import { createTenant } from '../data/tenants.ts';
import { tScope } from '../data/test-scope.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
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
import {
  ACCESS_TEST_PASSWORD,
  type AccessFixture,
  loginToken,
  seedAccessFixture,
} from './access-test-seed.ts';
import { findSensitiveLogLeak } from './platform-user-reset-log-guard.ts';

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
  readonly appDb: Db;
  readonly fixture: AccessFixture;
  readonly logs: string[];
}

interface StaffTarget {
  readonly memberId: string;
  readonly userId: string;
  readonly phone: string;
  readonly displayName: string;
}

interface ResetFixture {
  readonly singleAdmin: StaffTarget;
  readonly crossAdmin: StaffTarget & {
    readonly tenantBMemberId: string;
    readonly tenantBName: string;
  };
  readonly crossAdminPeer: StaffTarget & {
    readonly tenantBMemberId: string;
    readonly tenantBName: string;
  };
  readonly inactiveMemberAdmin: StaffTarget;
  readonly inactiveUserAdmin: StaffTarget;
  readonly inactiveTenantAdmin: StaffTarget;
  readonly raceAdmin: StaffTarget;
  readonly platformAccountMemberId: string;
}

interface ResetTarget {
  readonly label: string;
  readonly memberId: string;
  readonly userId: string;
  readonly phone: string;
  readonly tenantId: string;
  readonly affectsOtherCompanies: boolean;
  readonly otherTenantName?: string;
}

interface ResetBody {
  readonly temporaryPassword: string;
  readonly affectsOtherCompanies: boolean;
}

interface ErrorBody {
  readonly code: string;
  readonly message: string;
}

interface UserFacts {
  readonly password_hash: string;
  readonly token_version: number;
  readonly must_change_password: boolean;
  readonly active_session_count: number;
  readonly auth_event_count: number;
  readonly password_change_failure_count: number;
}

interface MembershipSnapshot {
  readonly tenant_id: string;
  readonly role_code: string | null;
  readonly is_owner: boolean;
  readonly is_active: boolean;
}

interface LoginBody {
  token?: string;
  mustChangePassword?: boolean;
  code?: string;
  message?: string;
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

async function readUserFacts(db: Db, userId: string): Promise<UserFacts> {
  const result = await db.query<UserFacts>(
    `SELECT u.password_hash, u.token_version, u.must_change_password,
            (SELECT COUNT(*)::int FROM auth_sessions s
             WHERE s.user_id = u.id AND s.revoked_at IS NULL) AS active_session_count,
            (SELECT COUNT(*)::int FROM auth_events e
             WHERE e.target_user_id = u.id) AS auth_event_count,
            (SELECT COUNT(*)::int FROM login_attempts l
             WHERE l.key_type = 'password_change_user'
               AND l.key_value = u.id::text) AS password_change_failure_count
     FROM users u
     WHERE u.id = $1`,
    [userId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('测试用户不存在');
  }
  return row;
}

async function listMemberships(db: Db, userId: string): Promise<readonly MembershipSnapshot[]> {
  const result = await db.query<MembershipSnapshot>(
    `SELECT m.tenant_id, r.code AS role_code, m.is_owner, m.is_active
     FROM tenant_members m
     LEFT JOIN roles r ON r.id = m.role_id
     WHERE m.user_id = $1
     ORDER BY m.tenant_id`,
    [userId],
  );
  return result.rows;
}

async function countResetEvents(db: Db, userId: string): Promise<number> {
  const result = await db.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total
     FROM auth_events
     WHERE target_user_id = $1 AND event_type = 'password_reset'`,
    [userId],
  );
  return result.rows[0]?.total ?? 0;
}

async function readEventTypes(db: Db, userId: string): Promise<readonly string[]> {
  const result = await db.query<{ event_type: string }>(
    `SELECT event_type FROM auth_events WHERE target_user_id = $1 ORDER BY event_type`,
    [userId],
  );
  return result.rows.map((row) => row.event_type);
}

async function loginWithPassword(
  app: Harness['app'],
  phone: string,
  password: string,
) {
  return app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { phone, password },
  });
}

async function postReset(
  h: Harness,
  token: string,
  memberId: string,
  tenantId?: string,
) {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (tenantId !== undefined) {
    headers['x-tenant-id'] = tenantId;
  }
  return h.app.inject({
    method: 'POST',
    url: `/platform/users/${memberId}/reset-password`,
    headers,
  });
}

/** 额外种子：只用于 F-91-3 用例，名称一律带「测试」标记。 */
async function seedResetFixture(db: Db, fixture: AccessFixture): Promise<ResetFixture> {
  const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
  const adminRoleId = await findRoleIdByCode(db, 'company_admin');
  const userRoleId = await findRoleIdByCode(db, 'company_user');
  const tenantAId = fixture.tenantA.tenantId;

  const createStaff = async (
    displayName: string,
    tenantId: string,
    roleId: string,
    options: { readonly isActive?: boolean } = {},
  ): Promise<StaffTarget> => {
    const user = await createUser(db, {
      phone: nextUniqueTestPhone(),
      displayName,
      passwordHash,
    });
    const member = await addTenantMember(db, tScope(tenantId), {
      userId: user.id,
      kind: 'staff',
      roleId,
      ...(options.isActive === undefined ? {} : { isActive: options.isActive }),
    });
    return {
      memberId: member.id,
      userId: user.id,
      phone: user.phone,
      displayName: user.displayName,
    };
  };

  const makeAdmin = async (target: StaffTarget): Promise<void> => {
    await db.query(`UPDATE tenant_members SET role_id = $2 WHERE id = $1`, [
      target.memberId,
      adminRoleId,
    ]);
  };

  // 单公司、非主管理员的公司管理员。
  const singleAdmin = await createStaff('测试-F91-3-单公司管理员（测试）', tenantAId, userRoleId);
  await makeAdmin(singleAdmin);

  // 跨公司管理员：甲为公司管理员（本次重置行），乙仍是普通员工。
  const crossUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-F91-3-跨公司管理员（测试）',
    passwordHash,
  });
  const crossA = await addTenantMember(db, tScope(tenantAId), {
    userId: crossUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const tenantBName = `测试-F91-3-跨公司乙（测试）-${Date.now()}`;
  const tenantB = await createTenant(db, tenantBName);
  const crossB = await addTenantMember(db, tScope(tenantB.id), {
    userId: crossUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  await db.query(`UPDATE tenant_members SET role_id = $2 WHERE id = $1`, [
    crossA.id,
    adminRoleId,
  ]);
  const crossAdmin = {
    memberId: crossA.id,
    userId: crossUser.id,
    phone: crossUser.phone,
    displayName: crossUser.displayName,
    tenantBMemberId: crossB.id,
    tenantBName,
  };

  // 另一种跨公司管理员：甲为公司管理员，乙也是公司管理员（非主管理员），
  // 重置甲行后乙行角色与启停必须原样保留。
  const crossPeerUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-F91-3-跨公司双管理员（测试）',
    passwordHash,
  });
  const crossPeerA = await addTenantMember(db, tScope(tenantAId), {
    userId: crossPeerUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const crossPeerB = await addTenantMember(db, tScope(tenantB.id), {
    userId: crossPeerUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  await db.query(`UPDATE tenant_members SET role_id = $2 WHERE id = $1`, [
    crossPeerA.id,
    adminRoleId,
  ]);
  await db.query(`UPDATE tenant_members SET role_id = $2 WHERE id = $1`, [
    crossPeerB.id,
    adminRoleId,
  ]);
  const crossAdminPeer = {
    memberId: crossPeerA.id,
    userId: crossPeerUser.id,
    phone: crossPeerUser.phone,
    displayName: crossPeerUser.displayName,
    tenantBMemberId: crossPeerB.id,
    tenantBName,
  };

  // 已停用成员的管理员行：成员停用，但角色仍是公司管理员。
  const inactiveMemberAdmin = await createStaff(
    '测试-F91-3-停用成员管理员（测试）',
    tenantAId,
    userRoleId,
    { isActive: false },
  );
  await makeAdmin(inactiveMemberAdmin);

  // 已停用用户的管理员行。
  const inactiveUserAdmin = await createStaff(
    '测试-F91-3-停用用户管理员（测试）',
    tenantAId,
    userRoleId,
  );
  await makeAdmin(inactiveUserAdmin);
  await db.query(`UPDATE users SET is_active = FALSE WHERE id = $1`, [inactiveUserAdmin.userId]);

  // 已停用公司的管理员行。
  const disabledTenant = await createTenant(db, `测试-F91-3-停用公司（测试）-${Date.now()}`);
  await db.query(`UPDATE tenants SET is_active = FALSE WHERE id = $1`, [disabledTenant.id]);
  const inactiveTenantAdmin = await createStaff(
    '测试-F91-3-停用公司管理员（测试）',
    disabledTenant.id,
    userRoleId,
  );
  await makeAdmin(inactiveTenantAdmin);

  // 复核竞态用：初态完全合格，测试在名册预查之后通过另一个连接把成员停用。
  const raceAdmin = await createStaff('测试-F91-3-复核失去资格（测试）', tenantAId, userRoleId);
  await makeAdmin(raceAdmin);

  // 平台账号兼任员工：该行不得进入 F-91-1 名册，因此统一 404。
  const platformMember = await addTenantMember(db, tScope(tenantAId), {
    userId: fixture.users.platformAdmin.id,
    kind: 'staff',
    roleId: userRoleId,
  });

  return {
    singleAdmin,
    crossAdmin,
    crossAdminPeer,
    inactiveMemberAdmin,
    inactiveUserAdmin,
    inactiveTenantAdmin,
    raceAdmin,
    platformAccountMemberId: platformMember.id,
  };
}

/** 名册预查 SQL 的识别：只在该查询返回后、事务开始前把目标成员停用。 */
function isRosterPrecheckSql(sql: string): boolean {
  return (
    sql.includes('SELECT m.user_id') &&
    sql.includes('FROM tenant_members m') &&
    sql.includes("m.kind = 'staff'")
  );
}

interface PrecheckRaceState {
  memberId: string | null;
  armed: boolean;
  deactivated: boolean;
}

/** 包一层 Db：名册预查结果返回后，用同一连接池把目标成员停用，模拟复核前失去资格。 */
function createPrecheckRaceDb(raw: Db, state: PrecheckRaceState): Db {
  return {
    query: async <Row extends QueryResultRow = QueryResultRow>(
      sql: string,
      params?: readonly unknown[],
    ) => {
      const result = await raw.query<Row>(sql, params);
      if (state.armed && state.memberId !== null && isRosterPrecheckSql(sql)) {
        state.armed = false;
        await raw.query(`UPDATE tenant_members SET is_active = FALSE WHERE id = $1`, [
          state.memberId,
        ]);
        state.deactivated = true;
      }
      return result;
    },
    transaction: (fn) => raw.transaction(fn),
    close: () => raw.close(),
  };
}

describe('F-91-3 平台重置公司管理员密码', () => {
  registerDatabaseSuite('平台重置公司管理员密码', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(
      tag: string,
      run: (harness: Harness) => Promise<void>,
      options: { readonly wrapDb?: (db: Db) => Db } = {},
    ): Promise<void> {
      const schema = `${config.schema}_${tag}`;
      const url = withSchema(config.migrationUrl, schema);
      await createSchema(config.migrationUrl, schema);
      expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
      const rawDb = createDb(url);
      const appDb = options.wrapDb === undefined ? rawDb : options.wrapDb(rawDb);
      const logs: string[] = [];
      const handle = buildApp({
        env: BASE_ENV,
        db: appDb,
        sink: {
          write: (chunk) => {
            logs.push(chunk);
          },
        },
      });
      await handle.app.ready();
      try {
        const fixture = await seedAccessFixture(rawDb);
        await run({ app: handle.app, appDb: rawDb, fixture, logs });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await rawDb.close();
        await dropSchema(config.migrationUrl, schema);
      }
    }

    async function expectSuccessfulReset(
      h: Harness,
      platformToken: string,
      platformAdminId: string,
      target: ResetTarget,
      secrets: string[],
    ): Promise<void> {
      const oldToken = await loginToken(h.app, target.phone);
      const oldMe = await h.app.inject({
        method: 'GET',
        url: '/auth/me',
        headers: { authorization: `Bearer ${oldToken}` },
      });
      expect(oldMe.statusCode, `${target.label} 重置前旧会话可用`).toBe(200);

      const beforeFacts = await readUserFacts(h.appDb, target.userId);
      const beforeMemberships = await listMemberships(h.appDb, target.userId);
      const beforeResetEvents = await countResetEvents(h.appDb, target.userId);

      // 带有效公司头也应正常：平台范围不由租户头构造。
      const reset = await postReset(h, platformToken, target.memberId, target.tenantId);
      expect(reset.statusCode, target.label).toBe(200);
      expect(reset.headers['cache-control'], target.label).toBe('no-store');
      const body = reset.json<ResetBody>();
      expect(Object.keys(body).sort(), target.label).toStrictEqual([
        'affectsOtherCompanies',
        'temporaryPassword',
      ]);
      expect(body.affectsOtherCompanies, target.label).toBe(target.affectsOtherCompanies);
      expect(body.temporaryPassword, target.label).toHaveLength(20);
      expect(body.temporaryPassword, target.label).toMatch(/^[A-Za-z2-9]+$/u);
      secrets.push(body.temporaryPassword);

      const resetText = JSON.stringify(body);
      expect(resetText).not.toMatch(
        /password_hash|passwordHash|token_version|tokenVersion|must_change_password|mustChangePassword/iu,
      );
      if (target.otherTenantName !== undefined) {
        expect(resetText, target.label).not.toContain(target.otherTenantName);
      }

      // 写入同一事务：摘要改变、版本 +1、强制改密、可吊销会话全部吊销、审计恰好 +1。
      const afterFacts = await readUserFacts(h.appDb, target.userId);
      expect(afterFacts.password_hash, target.label).not.toBe(beforeFacts.password_hash);
      expect(afterFacts.token_version, target.label).toBe(beforeFacts.token_version + 1);
      expect(afterFacts.must_change_password, target.label).toBe(true);
      expect(afterFacts.active_session_count, target.label).toBe(0);
      expect(afterFacts.auth_event_count, target.label).toBe(beforeFacts.auth_event_count + 1);
      expect(
        afterFacts.password_change_failure_count,
        `${target.label} 改密失败计数清零`,
      ).toBe(0);
      expect(await countResetEvents(h.appDb, target.userId), target.label).toBe(
        beforeResetEvents + 1,
      );
      expect(await readEventTypes(h.appDb, target.userId), target.label).toStrictEqual([
        'password_reset',
      ]);

      const audit = await h.appDb.query<{
        event_type: string;
        actor_user_id: string | null;
        target_user_id: string;
        ip_address: string | null;
      }>(
        `SELECT event_type, actor_user_id, target_user_id, ip_address
         FROM auth_events
         WHERE target_user_id = $1 AND event_type = 'password_reset'
         ORDER BY created_at`,
        [target.userId],
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0]?.actor_user_id, target.label).toBe(platformAdminId);
      expect(audit.rows[0]?.target_user_id, target.label).toBe(target.userId);
      expect(audit.rows[0]?.ip_address, target.label).toBeTruthy();
      expect(JSON.stringify(audit.rows), target.label).not.toContain(body.temporaryPassword);

      // 旧会话立即 401；旧密码不能再登录。
      const oldMeAfter = await h.app.inject({
        method: 'GET',
        url: '/auth/me',
        headers: { authorization: `Bearer ${oldToken}` },
      });
      expect(oldMeAfter.statusCode, `${target.label} 旧会话立即 401`).toBe(401);
      const oldPasswordLogin = await loginWithPassword(h.app, target.phone, ACCESS_TEST_PASSWORD);
      expect(oldPasswordLogin.statusCode, target.label).toBe(401);

      // 临时口令首登：只放行 me/改密/登出，其余 403 PASSWORD_CHANGE_REQUIRED。
      const tempLogin = await loginWithPassword(h.app, target.phone, body.temporaryPassword);
      expect(tempLogin.statusCode, target.label).toBe(200);
      const tempBody = tempLogin.json<LoginBody>();
      expect(tempBody.mustChangePassword, target.label).toBe(true);
      if (tempBody.token === undefined) {
        throw new Error(`${target.label} 临时口令登录缺少 token`);
      }
      const tempMe = await h.app.inject({
        method: 'GET',
        url: '/auth/me',
        headers: { authorization: `Bearer ${tempBody.token}` },
      });
      expect(tempMe.statusCode).toBe(200);
      expect(tempMe.json<{ user: { mustChangePassword: boolean } }>().user.mustChangePassword).toBe(
        true,
      );
      const blocked = await h.app.inject({
        method: 'GET',
        url: '/company/members',
        headers: headersFor(target.tenantId, tempBody.token),
      });
      expect(blocked.statusCode, target.label).toBe(403);
      expect(blocked.json<ErrorBody>().code, target.label).toBe('PASSWORD_CHANGE_REQUIRED');
      const logout = await h.app.inject({
        method: 'POST',
        url: '/auth/logout',
        headers: { authorization: `Bearer ${tempBody.token}` },
      });
      expect(logout.statusCode, `${target.label} 登出放行`).toBe(204);

      // 再登一次临时口令完成改密；改密后恢复原有权限。
      const tempLoginAgain = await loginWithPassword(h.app, target.phone, body.temporaryPassword);
      expect(tempLoginAgain.statusCode).toBe(200);
      const againBody = tempLoginAgain.json<LoginBody>();
      expect(againBody.mustChangePassword).toBe(true);
      if (againBody.token === undefined) {
        throw new Error(`${target.label} 临时口令二次登录缺少 token`);
      }
      const newPassword = `测试-F91-3-新口令-${target.label}`;
      secrets.push(newPassword);
      const changed = await h.app.inject({
        method: 'POST',
        url: '/auth/change_password',
        headers: { authorization: `Bearer ${againBody.token}` },
        payload: {
          oldPassword: body.temporaryPassword,
          newPassword,
          confirmPassword: newPassword,
        },
      });
      expect(changed.statusCode, target.label).toBe(200);
      const changedBody = changed.json<LoginBody>();
      expect(changedBody.mustChangePassword).toBe(false);
      if (changedBody.token === undefined) {
        throw new Error(`${target.label} 改密响应缺少 token`);
      }
      expect(JSON.stringify(changedBody)).not.toContain(body.temporaryPassword);
      expect(JSON.stringify(changedBody)).not.toContain(newPassword);

      const oldTempMe = await h.app.inject({
        method: 'GET',
        url: '/auth/me',
        headers: { authorization: `Bearer ${againBody.token}` },
      });
      expect(oldTempMe.statusCode, target.label).toBe(401);
      const newMe = await h.app.inject({
        method: 'GET',
        url: '/auth/me',
        headers: { authorization: `Bearer ${changedBody.token}` },
      });
      expect(newMe.statusCode).toBe(200);
      expect(newMe.json<{ user: { mustChangePassword: boolean } }>().user.mustChangePassword).toBe(
        false,
      );
      const resumed = await h.app.inject({
        method: 'GET',
        url: '/company/members',
        headers: headersFor(target.tenantId, changedBody.token),
      });
      expect(resumed.statusCode, `${target.label} 改密后恢复`).toBe(200);
      const relogin = await loginWithPassword(h.app, target.phone, newPassword);
      expect(relogin.statusCode).toBe(200);
      expect(relogin.json<LoginBody>().mustChangePassword).toBe(false);

      // 其他公司的成员关系、角色与启停状态原样不变。
      expect(await listMemberships(h.appDb, target.userId), target.label).toStrictEqual(
        beforeMemberships,
      );
      expect(await readEventTypes(h.appDb, target.userId), target.label).toStrictEqual([
        'password_change',
        'password_reset',
      ]);
      expect(await countResetEvents(h.appDb, target.userId), target.label).toBe(
        beforeResetEvents + 1,
      );

      const auditAfter = await h.appDb.query(
        `SELECT event_type, actor_user_id, target_user_id, ip_address
         FROM auth_events WHERE target_user_id = $1 ORDER BY event_type`,
        [target.userId],
      );
      expect(JSON.stringify(auditAfter.rows), target.label).not.toContain(body.temporaryPassword);
      expect(JSON.stringify(auditAfter.rows), target.label).not.toContain(newPassword);
    }

    it(
      '成功：单公司管理员、主管理员、跨公司管理员均可重置；旧会话 401、首登强制改密、跨公司关系不变',
      async () => {
        await withHarness('reset_success', async (h) => {
          const extra = await seedResetFixture(h.appDb, h.fixture);
          const platformToken = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const platformAdminId = h.fixture.users.platformAdmin.id;
          const secrets: string[] = [];

          const ownerMemberId = await findMemberId(
            h.appDb,
            h.fixture.tenantA.tenantId,
            h.fixture.tenantA.ownerUserId,
          );
          const targets: readonly ResetTarget[] = [
            {
              label: '单公司管理员',
              memberId: extra.singleAdmin.memberId,
              userId: extra.singleAdmin.userId,
              phone: extra.singleAdmin.phone,
              tenantId: h.fixture.tenantA.tenantId,
              affectsOtherCompanies: false,
            },
            {
              label: '主管理员',
              memberId: ownerMemberId,
              userId: h.fixture.tenantA.ownerUserId,
              phone: h.fixture.tenantA.ownerPhone,
              tenantId: h.fixture.tenantA.tenantId,
              affectsOtherCompanies: false,
            },
            {
              label: '跨公司管理员',
              memberId: extra.crossAdmin.memberId,
              userId: extra.crossAdmin.userId,
              phone: extra.crossAdmin.phone,
              tenantId: h.fixture.tenantA.tenantId,
              affectsOtherCompanies: true,
              otherTenantName: extra.crossAdmin.tenantBName,
            },
            {
              label: '跨公司管理员（他公司管理员）',
              memberId: extra.crossAdminPeer.memberId,
              userId: extra.crossAdminPeer.userId,
              phone: extra.crossAdminPeer.phone,
              tenantId: h.fixture.tenantA.tenantId,
              affectsOtherCompanies: true,
              otherTenantName: extra.crossAdminPeer.tenantBName,
            },
          ];

          for (const target of targets) {
            await expectSuccessfulReset(h, platformToken, platformAdminId, target, secrets);
          }

          // 跨公司管理员只改全局凭据：另一公司的成员行与角色原样保留。
          const crossOtherRows: readonly {
            readonly label: string;
            readonly memberId: string;
            readonly expectedRole: string;
          }[] = [
            {
              label: '他公司员工',
              memberId: extra.crossAdmin.tenantBMemberId,
              expectedRole: 'company_user',
            },
            {
              label: '他公司管理员',
              memberId: extra.crossAdminPeer.tenantBMemberId,
              expectedRole: 'company_admin',
            },
          ];
          for (const row of crossOtherRows) {
            const other = await h.appDb.query<{
              role_code: string | null;
              is_owner: boolean;
              is_active: boolean;
            }>(
              `SELECT r.code AS role_code, m.is_owner, m.is_active
               FROM tenant_members m
               LEFT JOIN roles r ON r.id = m.role_id
               WHERE m.id = $1`,
              [row.memberId],
            );
            expect(other.rows[0]?.role_code, row.label).toBe(row.expectedRole);
            expect(other.rows[0]?.is_owner, row.label).toBe(false);
            expect(other.rows[0]?.is_active, row.label).toBe(true);
          }

          const logsText = h.logs.join('');
          for (const secret of secrets) {
            expect(logsText, '日志不得含临时口令或新口令').not.toContain(secret);
          }
          // 只看敏感字段名作为键/赋值左值或摘要形态；`TOKEN_VERSION_MISMATCH`
          // 是既有认证失败日志码，不能被不区分大小写的子串匹配误判为泄露。
          expect(findSensitiveLogLeak(logsText), '日志不得含凭据字段名或口令摘要').toBeNull();
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '不合格目标：普通员工/停用成员/停用用户/停用公司 409 统一文案；平台账号/外部/不存在/自己 404；均零写入',
      async () => {
        await withHarness('reset_refused', async (h) => {
          const extra = await seedResetFixture(h.appDb, h.fixture);
          const platformToken = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const plainMemberId = await findMemberId(
            h.appDb,
            h.fixture.tenantA.tenantId,
            h.fixture.users.plainUser.id,
          );

          const refused409: readonly { label: string; target: StaffTarget }[] = [
            {
              label: '普通员工',
              target: {
                memberId: plainMemberId,
                userId: h.fixture.users.plainUser.id,
                phone: h.fixture.users.plainUser.phone,
                displayName: '测试-普通专监（演示）',
              },
            },
            { label: '停用成员', target: extra.inactiveMemberAdmin },
            { label: '停用用户', target: extra.inactiveUserAdmin },
            { label: '停用公司', target: extra.inactiveTenantAdmin },
          ];

          for (const { label, target } of refused409) {
            const beforeFacts = await readUserFacts(h.appDb, target.userId);
            const beforeMemberships = await listMemberships(h.appDb, target.userId);
            const response = await postReset(h, platformToken, target.memberId, h.fixture.tenantA.tenantId);
            expect(response.statusCode, label).toBe(409);
            const body = response.json<ErrorBody>();
            expect(body.code, label).toBe('ACCOUNT_DISABLED');
            expect(body.message, label).toBe('该账号当前不能重置密码');
            expect(JSON.stringify(body), label).not.toContain('temporaryPassword');
            expect(await readUserFacts(h.appDb, target.userId), `${label} 零写入`).toStrictEqual(
              beforeFacts,
            );
            expect(await listMemberships(h.appDb, target.userId), label).toStrictEqual(
              beforeMemberships,
            );
          }

          const notFoundTargets: readonly { label: string; memberId: string; userId: string }[] = [
            {
              label: '平台账号',
              memberId: extra.platformAccountMemberId,
              userId: h.fixture.users.platformAdmin.id,
            },
            {
              label: '平台管理员自己',
              memberId: extra.platformAccountMemberId,
              userId: h.fixture.users.platformAdmin.id,
            },
            {
              label: '外部单位成员',
              memberId: h.fixture.users.extOwner.memberId,
              userId: h.fixture.users.extOwner.id,
            },
          ];
          for (const item of notFoundTargets) {
            const beforeFacts = await readUserFacts(h.appDb, item.userId);
            const beforeMemberships = await listMemberships(h.appDb, item.userId);
            const response = await postReset(
              h,
              platformToken,
              item.memberId,
              h.fixture.tenantA.tenantId,
            );
            expect(response.statusCode, item.label).toBe(404);
            const body = response.json<ErrorBody>();
            expect(body.code, item.label).toBe('NOT_FOUND');
            expect(body.message, item.label).toBe('成员不存在');
            expect(await readUserFacts(h.appDb, item.userId), `${item.label} 零写入`).toStrictEqual(
              beforeFacts,
            );
            expect(await listMemberships(h.appDb, item.userId), item.label).toStrictEqual(
              beforeMemberships,
            );
          }

          const eventsBefore = await h.appDb.query<{ total: number }>(
            `SELECT COUNT(*)::int AS total FROM auth_events`,
          );
          const missing = await postReset(
            h,
            platformToken,
            '00000000-0000-4000-8000-000000000000',
          );
          expect(missing.statusCode).toBe(404);
          expect(missing.json<ErrorBody>().message).toBe('成员不存在');
          const eventsAfter = await h.appDb.query<{ total: number }>(
            `SELECT COUNT(*)::int AS total FROM auth_events`,
          );
          expect(eventsAfter.rows[0]?.total).toBe(eventsBefore.rows[0]?.total);

          const invalid = await postReset(h, platformToken, 'not-a-uuid');
          expect(invalid.statusCode).toBe(400);
          expect(invalid.json<ErrorBody>().code).toBe('INVALID_REQUEST');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '复核时已失去资格：名册预查通过后成员被停用 → 同一事务重读拒绝 409，零写入',
      async () => {
        const race: PrecheckRaceState = { memberId: null, armed: true, deactivated: false };
        await withHarness(
          'reset_recheck',
          async (h) => {
            const extra = await seedResetFixture(h.appDb, h.fixture);
            race.memberId = extra.raceAdmin.memberId;
            const platformToken = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
            const beforeFacts = await readUserFacts(h.appDb, extra.raceAdmin.userId);

            const response = await postReset(
              h,
              platformToken,
              extra.raceAdmin.memberId,
              h.fixture.tenantA.tenantId,
            );
            expect(race.armed, '名册预查后必须触发竞态动作').toBe(false);
            expect(race.deactivated, '目标成员必须已在复核前停用').toBe(true);
            expect(response.statusCode).toBe(409);
            expect(response.json<ErrorBody>().message).toBe('该账号当前不能重置密码');
            expect(await readUserFacts(h.appDb, extra.raceAdmin.userId)).toStrictEqual(beforeFacts);
            // 竞态动作本身只停用成员行，未触碰用户凭据与会话。
            const member = await h.appDb.query<{ is_active: boolean }>(
              `SELECT is_active FROM tenant_members WHERE id = $1`,
              [extra.raceAdmin.memberId],
            );
            expect(member.rows[0]?.is_active).toBe(false);
          },
          { wrapDb: (raw) => createPrecheckRaceDb(raw, race) },
        );
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '双向权限：平台管理员可用；公司管理员（含目标公司主管理员）/特殊/普通/只读/外部/他公司 403；未登录 401；带公司头仍 403；被拒方零写入',
      async () => {
        await withHarness('reset_permissions', async (h) => {
          const extra = await seedResetFixture(h.appDb, h.fixture);
          const target = extra.singleAdmin;
          const beforeFacts = await readUserFacts(h.appDb, target.userId);
          const beforeMemberships = await listMemberships(h.appDb, target.userId);
          const tenantHeaders = { 'x-tenant-id': h.fixture.tenantA.tenantId };

          const anonymous = await h.app.inject({
            method: 'POST',
            url: `/platform/users/${target.memberId}/reset-password`,
            headers: tenantHeaders,
          });
          expect(anonymous.statusCode).toBe(401);

          const deniedPhones = {
            companyAdmin: h.fixture.tenantA.ownerPhone,
            specialUser: h.fixture.users.specialUser.phone,
            plainUser: h.fixture.users.plainUser.phone,
            readonlyInspector: h.fixture.users.readonlyInspector.phone,
            externalContractor: h.fixture.users.extContractor.phone,
            otherTenantAdmin: h.fixture.users.otherTenantAdmin.phone,
          } as const;

          for (const [label, phone] of Object.entries(deniedPhones)) {
            const token = await loginToken(h.app, phone);
            const response = await h.app.inject({
              method: 'POST',
              url: `/platform/users/${target.memberId}/reset-password`,
              headers: headersFor(h.fixture.tenantA.tenantId, token),
            });
            expect(response.statusCode, label).toBe(403);
            expect(response.json<ErrorBody>().code, label).toBe('FORBIDDEN');
            expect(JSON.stringify(response.json()), label).not.toContain('temporaryPassword');
          }

          // 被拒方零写入：目标摘要、版本、强制改密、会话、审计与成员关系均不变。
          expect(await readUserFacts(h.appDb, target.userId), '被拒后目标零写入').toStrictEqual(
            beforeFacts,
          );
          expect(await listMemberships(h.appDb, target.userId)).toStrictEqual(beforeMemberships);

          const platformToken = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const allowed = await h.app.inject({
            method: 'POST',
            url: `/platform/users/${target.memberId}/reset-password`,
            headers: headersFor(h.fixture.tenantA.tenantId, platformToken),
          });
          expect(allowed.statusCode).toBe(200);
          expect(allowed.json<ResetBody>().affectsOtherCompanies).toBe(false);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});