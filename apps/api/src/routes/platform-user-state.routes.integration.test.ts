/**
 * F-91-4 平台成员启停与软删除（含全会话吊销）集成用例。
 *
 * 覆盖：启用/停用/删除三种真实转换后旧会话全部 401、重新启用不复活旧会话、
 * 重复请求不再次登出、A/B 双归属、最后可用归属停账号、再次启用须显式确认、
 * 原本已全局停用/公司已停用、受保护目标零写入、并发与事务回滚、双向权限。
 *
 * 本机没有测试库时由 `registerDatabaseSuite` 明确跳过，不在用例里写 skip。
 * 平台侧重启、停用、删除都使目标全局登出一次，与 F-95 公司端「删除保留 B 会话」
 * 有意相反；本文件不改 F-95 既有用例，只新增平台侧断言。
 */

import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { createDb, type Db } from '../data/db.ts';
import { addProjectMember } from '../data/project-members.ts';
import { createProject } from '../data/projects.ts';
import {
  addTenantMember,
  findRoleIdByCode,
  provisionTenantOwnerMember,
} from '../data/tenant-members.ts';
import { createTenant } from '../data/tenants.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import { createUser } from '../data/users.ts';
import { createSchema, dropSchema, withSchema } from '../db/test-database.ts';
import {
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
import { TENANT_ID_HEADER } from '../permissions/guard.ts';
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

interface InjectResponse {
  readonly statusCode: number;
  readonly body: string;
  json<T>(): T;
}

interface DetailStateBody {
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
  readonly capabilities: {
    readonly canEdit: boolean;
    readonly canEditGlobalProfile: boolean;
    readonly canToggle: boolean;
    readonly canDelete: boolean;
    readonly canResetPassword: boolean;
  };
  readonly idCardLast6: string | null;
  readonly updatedAt: string;
  readonly companyCount: number;
  readonly accountDisabled: boolean;
}

interface ErrorBody {
  readonly code: string;
  readonly message: string;
}

interface TwoMembershipTarget {
  readonly userId: string;
  readonly phone: string;
  readonly aMemberId: string;
  readonly cMemberId: string;
  readonly aProjectMemberId: string;
  readonly cProjectMemberId: string;
}

interface SingleMembershipTarget {
  readonly userId: string;
  readonly phone: string;
  readonly aMemberId: string;
  readonly aProjectMemberId: string;
}

interface DisabledTenantTarget {
  readonly tenantId: string;
  readonly userId: string;
  readonly phone: string;
  readonly memberId: string;
  readonly aProjectMemberId: string;
}

interface StateFixture {
  readonly deactivateTarget: TwoMembershipTarget;
  readonly deleteTarget: TwoMembershipTarget;
  readonly activateTarget: TwoMembershipTarget;
  readonly concurrentTarget: TwoMembershipTarget;
  readonly singleTarget: SingleMembershipTarget;
  readonly globallyInactive: SingleMembershipTarget;
  readonly disabledTenant: DisabledTenantTarget;
  readonly ownerMemberId: string;
  readonly nonOwnerAdminMemberId: string;
  readonly otherTenantOwnerMemberId: string;
  readonly platformAdminMemberId: string;
  readonly externalMemberId: string;
}

const DETAIL_STATE_KEYS = [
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
  'accountDisabled',
] as const;

const CAPABILITY_KEYS = [
  'canEdit',
  'canEditGlobalProfile',
  'canToggle',
  'canDelete',
  'canResetPassword',
] as const;

function expectNoCredentialFields(value: unknown): void {
  const text = JSON.stringify(value);
  expect(text).not.toMatch(/password_hash|passwordHash|token_version|tokenVersion/iu);
  expect(text).not.toMatch(/must_change_password|mustChangePassword|is_platform_admin|isPlatformAdmin/iu);
}

interface StateSnapshot {
  readonly tokenVersion: number;
  readonly userActive: boolean;
  readonly memberActive: boolean | null;
  readonly activeProjectMembers: number;
  readonly activeSessions: number;
}

async function stateOf(db: Db, userId: string, memberId: string): Promise<StateSnapshot> {
  const user = await db.query<{ is_active: boolean; token_version: number }>(
    'SELECT is_active, token_version FROM users WHERE id = $1',
    [userId],
  );
  const member = await db.query<{ is_active: boolean }>(
    'SELECT is_active FROM tenant_members WHERE id = $1',
    [memberId],
  );
  const projects = await db.query<{ total: number }>(
    'SELECT COUNT(*)::int AS total FROM project_members WHERE tenant_member_id = $1 AND is_active = TRUE',
    [memberId],
  );
  const sessions = await db.query<{ total: number }>(
    'SELECT COUNT(*)::int AS total FROM auth_sessions WHERE user_id = $1 AND revoked_at IS NULL',
    [userId],
  );
  return {
    tokenVersion: user.rows[0]?.token_version ?? -1,
    userActive: user.rows[0]?.is_active ?? false,
    memberActive: member.rows[0]?.is_active ?? null,
    activeProjectMembers: projects.rows[0]?.total ?? 0,
    activeSessions: sessions.rows[0]?.total ?? 0,
  };
}

async function memberIdOf(
  db: Db,
  tenantId: string,
  userId: string,
): Promise<string> {
  const result = await db.query<{ id: string }>(
    'SELECT id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2',
    [tenantId, userId],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) {
    throw new Error('测试种子缺少成员行');
  }
  return id;
}

/** 额外种子：名称一律带「（测试）」标记，手机号用测试专用假号助手。 */
async function seedStateFixture(db: Db, fixture: AccessFixture): Promise<StateFixture> {
  const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
  const userRoleId = await findRoleIdByCode(db, 'company_user');
  const adminRoleId = await findRoleIdByCode(db, 'company_admin');
  const tenantAId = fixture.tenantA.tenantId;
  const tenantCId = fixture.tenantC.tenantId;

  const projectC = await createProject(db, tScope(tenantCId), {
    code: '测试-F91-4-丙项目',
    name: '测试-F91-4-丙公司项目（测试）',
    startDate: '2026-04-01',
  });

  const createTwoMembership = async (displayName: string): Promise<TwoMembershipTarget> => {
    const user = await createUser(db, {
      phone: nextUniqueTestPhone(),
      displayName,
      passwordHash,
    });
    const aMember = await addTenantMember(db, tScope(tenantAId), {
      userId: user.id,
      kind: 'staff',
      roleId: userRoleId,
    });
    const cMember = await addTenantMember(db, tScope(tenantCId), {
      userId: user.id,
      kind: 'staff',
      roleId: userRoleId,
    });
    const aProjectMember = await addProjectMember(
      db,
      pScope(tenantAId, fixture.tenantA.projectAId),
      { tenantMemberId: aMember.id, position: 'inspector' },
    );
    const cProjectMember = await addProjectMember(
      db,
      pScope(tenantCId, projectC.id),
      { tenantMemberId: cMember.id, position: 'inspector' },
    );
    return {
      userId: user.id,
      phone: user.phone,
      aMemberId: aMember.id,
      cMemberId: cMember.id,
      aProjectMemberId: aProjectMember.id,
      cProjectMemberId: cProjectMember.id,
    };
  };

  const createSingleMembership = async (displayName: string): Promise<SingleMembershipTarget> => {
    const user = await createUser(db, {
      phone: nextUniqueTestPhone(),
      displayName,
      passwordHash,
    });
    const aMember = await addTenantMember(db, tScope(tenantAId), {
      userId: user.id,
      kind: 'staff',
      roleId: userRoleId,
    });
    const aProjectMember = await addProjectMember(
      db,
      pScope(tenantAId, fixture.tenantA.projectAId),
      { tenantMemberId: aMember.id, position: 'inspector' },
    );
    return {
      userId: user.id,
      phone: user.phone,
      aMemberId: aMember.id,
      aProjectMemberId: aProjectMember.id,
    };
  };

  const deactivateTarget = await createTwoMembership('测试-F91-4-停用目标（测试）');
  const deleteTarget = await createTwoMembership('测试-F91-4-删除目标（测试）');
  const concurrentTarget = await createTwoMembership('测试-F91-4-并发目标（测试）');
  const activateTarget = await createTwoMembership('测试-F91-4-启用目标（测试）');
  // 启用目标：A 关系与 A 项目岗位此前已停用，启用时不得自动恢复项目岗位。
  await db.query('UPDATE project_members SET is_active = FALSE WHERE id = $1', [
    activateTarget.aProjectMemberId,
  ]);
  await db.query('UPDATE tenant_members SET is_active = FALSE WHERE id = $1', [
    activateTarget.aMemberId,
  ]);

  const singleTarget = await createSingleMembership('测试-F91-4-最后归属（测试）');
  const globallyInactive = await createSingleMembership('测试-F91-4-已全局停用（测试）');
  await db.query('UPDATE users SET is_active = FALSE WHERE id = $1', [globallyInactive.userId]);

  // 公司已停用：成员与项目岗位仍启用，但登录闸门不把它当可用归属。
  const disabledTenant = await createTenant(db, `测试-F91-4-停用公司（测试）-${Date.now()}`);
  const disabledTenantUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-F91-4-停用公司员工（测试）',
    passwordHash,
  });
  const disabledTenantMember = await addTenantMember(db, tScope(disabledTenant.id), {
    userId: disabledTenantUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const disabledTenantProject = await createProject(db, tScope(disabledTenant.id), {
    code: '测试-F91-4-停用公司项目',
    name: '测试-F91-4-停用公司项目（测试）',
    startDate: '2026-05-01',
  });
  const disabledTenantProjectMember = await addProjectMember(
    db,
    pScope(disabledTenant.id, disabledTenantProject.id),
    { tenantMemberId: disabledTenantMember.id, position: 'inspector' },
  );
  await db.query('UPDATE tenants SET is_active = FALSE WHERE id = $1', [disabledTenant.id]);

  // 受保护目标：A 的主管理员、A 的非主管理员公司管理员、另一公司的在职主管理员。
  const ownerMemberId = await memberIdOf(db, tenantAId, fixture.tenantA.ownerUserId);
  const nonOwnerAdmin = await createSingleMembership('测试-F91-4-公司管理员（测试）');
  await db.query('UPDATE tenant_members SET role_id = $2 WHERE id = $1', [
    nonOwnerAdmin.aMemberId,
    adminRoleId,
  ]);
  const ownerTenant = await createTenant(db, `测试-F91-4-主管理员公司（测试）-${Date.now()}`);
  const ownerTenantUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-F91-4-他公司主管理员（测试）',
    passwordHash,
  });
  const ownerTenantMember = await provisionTenantOwnerMember(db, {
    tenantId: ownerTenant.id,
    userId: ownerTenantUser.id,
    adminRoleId,
  });

  // 名册外目标：平台账号兼任员工、外部单位成员。
  const platformAdminMember = await addTenantMember(db, tScope(tenantAId), {
    userId: fixture.users.platformAdmin.id,
    kind: 'staff',
    roleId: userRoleId,
  });

  return {
    deactivateTarget,
    deleteTarget,
    activateTarget,
    concurrentTarget,
    singleTarget,
    globallyInactive,
    disabledTenant: {
      tenantId: disabledTenant.id,
      userId: disabledTenantUser.id,
      phone: disabledTenantUser.phone,
      memberId: disabledTenantMember.id,
      aProjectMemberId: disabledTenantProjectMember.id,
    },
    ownerMemberId,
    nonOwnerAdminMemberId: nonOwnerAdmin.aMemberId,
    otherTenantOwnerMemberId: ownerTenantMember.id,
    platformAdminMemberId: platformAdminMember.id,
    externalMemberId: fixture.users.extOwner.memberId,
  };
}

describe('F-91-4 平台成员启停与软删除', () => {
  registerDatabaseSuite('平台成员启停与软删除', (database: DatabaseSuite) => {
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

    function authHeaders(token: string, tenantId?: string): Record<string, string> {
      return {
        authorization: `Bearer ${token}`,
        ...(tenantId === undefined ? {} : { [TENANT_ID_HEADER]: tenantId }),
      };
    }

    async function me(
      h: Harness,
      token: string,
      tenantId?: string,
    ): Promise<InjectResponse> {
      return h.app.inject({
        method: 'GET',
        url: '/auth/me',
        headers: authHeaders(token, tenantId),
      });
    }

    /**
     * 「进入某公司工作区」的探活必须用真实公司接口：仓库没有注册 `GET /projects`，
     * 未挂载路径会被 Fastify 直接返回 404，不能据此判断成员关系是否可用。
     * 真实接口是 `GET /company/projects`（scope: tenant），守卫对无可用归属返回 403。
     */
    async function projectsOf(
      h: Harness,
      token: string,
      tenantId: string,
    ): Promise<InjectResponse> {
      return h.app.inject({
        method: 'GET',
        url: '/company/projects',
        headers: authHeaders(token, tenantId),
      });
    }

    async function postAction(
      h: Harness,
      token: string,
      memberId: string,
      action: 'activate' | 'deactivate',
      payload?: Record<string, unknown>,
    ): Promise<InjectResponse> {
      return h.app.inject({
        method: 'POST',
        url: `/platform/users/${memberId}/${action}`,
        headers: authHeaders(token),
        ...(payload === undefined ? {} : { payload }),
      });
    }

    async function deleteMember(
      h: Harness,
      token: string,
      memberId: string,
    ): Promise<InjectResponse> {
      return h.app.inject({
        method: 'DELETE',
        url: `/platform/users/${memberId}`,
        headers: authHeaders(token),
      });
    }

    async function login(h: Harness, phone: string): Promise<InjectResponse> {
      return h.app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { phone, password: ACCESS_TEST_PASSWORD },
      });
    }

    it(
      '停用/删除/启用三种真实转换：全部设备会话 401、重新启用不复活、重复请求不再登出',
      async () => {
        await withHarness('state_transitions', async (h) => {
          const extra = await seedStateFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);

          const plainMemberId = await memberIdOf(
            h.appDb,
            h.fixture.tenantA.tenantId,
            h.fixture.users.plainUser.id,
          );
          // 旁路用户的「不变」快照必须取在其登录之后：登录本身会新增一个会话，
          // 取在登录之前会把「0 → 1」误判成被停用操作波及。
          const bystanderToken = await loginToken(h.app, h.fixture.users.plainUser.phone);
          const plainBefore = await stateOf(
            h.appDb,
            h.fixture.users.plainUser.id,
            plainMemberId,
          );
          expect(plainBefore.activeSessions).toBe(1);

          // 启停前：已启用成员再启用 → 409「该成员已启用」，零写入、不吊销。
          const deactivateBefore = await stateOf(
            h.appDb,
            extra.deactivateTarget.userId,
            extra.deactivateTarget.aMemberId,
          );
          const alreadyActive = await postAction(
            h,
            token,
            extra.deactivateTarget.aMemberId,
            'activate',
          );
          expect(alreadyActive.statusCode).toBe(409);
          expect(alreadyActive.json<ErrorBody>().code).toBe('MEMBER_ALREADY_EXISTS');
          expect(alreadyActive.json<ErrorBody>().message).toBe('该成员已启用');
          expect(
            await stateOf(h.appDb, extra.deactivateTarget.userId, extra.deactivateTarget.aMemberId),
          ).toStrictEqual(deactivateBefore);

          // 请求体严格校验：未知字段、错误类型 400，空体接受。
          const extraField = await postAction(h, token, extra.deactivateTarget.aMemberId, 'activate', {
            confirmEnableAccount: true,
            memberId: extra.deactivateTarget.aMemberId,
          });
          expect(extraField.statusCode).toBe(400);
          expect(extraField.json<ErrorBody>().code).toBe('INVALID_REQUEST');
          const wrongType = await postAction(h, token, extra.deactivateTarget.aMemberId, 'activate', {
            confirmEnableAccount: 'yes',
          });
          expect(wrongType.statusCode).toBe(400);

          // ── 停用：A + 丙双归属 ───────────────────────────────────────────
          const restoreSessionA = await loginToken(h.app, extra.deactivateTarget.phone);
          const restoreSessionB = await loginToken(h.app, extra.deactivateTarget.phone);
          expect((await me(h, restoreSessionA)).statusCode).toBe(200);
          expect((await me(h, restoreSessionB)).statusCode).toBe(200);

          const deactivated = await postAction(
            h,
            token,
            extra.deactivateTarget.aMemberId,
            'deactivate',
          );
          expect(deactivated.statusCode).toBe(200);
          const deactivatedBody = deactivated.json<DetailStateBody>();
          expect(Object.keys(deactivatedBody).sort()).toStrictEqual([...DETAIL_STATE_KEYS].sort());
          expect(Object.keys(deactivatedBody.capabilities).sort()).toStrictEqual(
            [...CAPABILITY_KEYS].sort(),
          );
          expect(deactivatedBody.memberId).toBe(extra.deactivateTarget.aMemberId);
          expect(deactivatedBody.tenantId).toBe(h.fixture.tenantA.tenantId);
          expect(deactivatedBody.status).toBe('inactive');
          expect(deactivatedBody.memberActive).toBe(false);
          expect(deactivatedBody.accountDisabled).toBe(false);
          expectNoCredentialFields(deactivatedBody);

          expect((await me(h, restoreSessionA)).statusCode).toBe(401);
          expect((await me(h, restoreSessionB)).statusCode).toBe(401);
          expect((await me(h, bystanderToken)).statusCode).toBe(200);
          expect((await me(h, token)).statusCode).toBe(200);

          const afterDeactivate = await stateOf(
            h.appDb,
            extra.deactivateTarget.userId,
            extra.deactivateTarget.aMemberId,
          );
          expect(afterDeactivate.memberActive).toBe(false);
          expect(afterDeactivate.userActive).toBe(true);
          expect(afterDeactivate.activeProjectMembers).toBe(0);
          expect(afterDeactivate.activeSessions).toBe(0);
          expect(afterDeactivate.tokenVersion).toBe(deactivateBefore.tokenVersion + 1);

          // 停 A 留 B：B 的成员关系与项目关系不变，其他用户不变。
          const cMember = await h.appDb.query<{ is_active: boolean }>(
            'SELECT is_active FROM tenant_members WHERE id = $1',
            [extra.deactivateTarget.cMemberId],
          );
          const cProject = await h.appDb.query<{ is_active: boolean }>(
            'SELECT is_active FROM project_members WHERE id = $1',
            [extra.deactivateTarget.cProjectMemberId],
          );
          expect(cMember.rows[0]?.is_active).toBe(true);
          expect(cProject.rows[0]?.is_active).toBe(true);
          expect(
            await stateOf(h.appDb, h.fixture.users.plainUser.id, plainMemberId),
          ).toStrictEqual(plainBefore);

          // 重复停用：409，不第二次递增版本、不再次吊销。
          const duplicateDeactivate = await postAction(
            h,
            token,
            extra.deactivateTarget.aMemberId,
            'deactivate',
          );
          expect(duplicateDeactivate.statusCode).toBe(409);
          expect(duplicateDeactivate.json<ErrorBody>().code).toBe('MEMBER_ALREADY_INACTIVE');
          expect(duplicateDeactivate.json<ErrorBody>().message).toBe('该成员已停用或已删除');
          expect(
            await stateOf(h.appDb, extra.deactivateTarget.userId, extra.deactivateTarget.aMemberId),
          ).toStrictEqual(afterDeactivate);

          // 有可用 B：重新登录可进 B，选 A 工作区 403；重复停用不登出新会话。
          const reLogin = await login(h, extra.deactivateTarget.phone);
          expect(reLogin.statusCode).toBe(200);
          const reLoginToken = reLogin.json<{ token: string }>().token;
          const meAfterReLogin = await me(h, reLoginToken);
          expect(meAfterReLogin.statusCode).toBe(200);
          const meBody = meAfterReLogin.json<{
            tenants: { tenantId: string }[];
          }>();
          expect(meBody.tenants.map((tenant) => tenant.tenantId)).toStrictEqual([
            h.fixture.tenantC.tenantId,
          ]);
          expect((await projectsOf(h, reLoginToken, h.fixture.tenantC.tenantId)).statusCode).toBe(200);
          expect((await projectsOf(h, reLoginToken, h.fixture.tenantA.tenantId)).statusCode).toBe(403);

          const duplicateWithLiveSession = await postAction(
            h,
            token,
            extra.deactivateTarget.aMemberId,
            'deactivate',
          );
          expect(duplicateWithLiveSession.statusCode).toBe(409);
          expect((await me(h, reLoginToken)).statusCode).toBe(200);
          const afterDuplicate = await stateOf(
            h.appDb,
            extra.deactivateTarget.userId,
            extra.deactivateTarget.aMemberId,
          );
          expect(afterDuplicate.tokenVersion).toBe(afterDeactivate.tokenVersion);
          expect(afterDuplicate.activeSessions).toBe(1);

          // 重新启用：只恢复关系，不恢复旧项目岗位；旧会话不复活。
          const reactivated = await postAction(
            h,
            token,
            extra.deactivateTarget.aMemberId,
            'activate',
          );
          expect(reactivated.statusCode).toBe(200);
          const reactivatedBody = reactivated.json<DetailStateBody>();
          expect(reactivatedBody.status).toBe('active');
          expect(reactivatedBody.accountDisabled).toBe(false);
          const afterReactivate = await stateOf(
            h.appDb,
            extra.deactivateTarget.userId,
            extra.deactivateTarget.aMemberId,
          );
          expect(afterReactivate.memberActive).toBe(true);
          expect(afterReactivate.activeProjectMembers).toBe(0);
          expect(afterReactivate.tokenVersion).toBe(afterDuplicate.tokenVersion + 1);
          expect((await me(h, restoreSessionA)).statusCode).toBe(401);
          expect((await me(h, restoreSessionB)).statusCode).toBe(401);
          expect((await me(h, reLoginToken)).statusCode).toBe(401);

          // ── 删除：软删除关系，旧会话全部 401 ────────────────────────────
          const deleteSessionA = await loginToken(h.app, extra.deleteTarget.phone);
          const deleteSessionB = await loginToken(h.app, extra.deleteTarget.phone);
          const beforeDelete = await stateOf(
            h.appDb,
            extra.deleteTarget.userId,
            extra.deleteTarget.aMemberId,
          );
          const deleted = await deleteMember(h, token, extra.deleteTarget.aMemberId);
          expect(deleted.statusCode).toBe(204);
          expect(deleted.body).toBe('');
          expect((await me(h, deleteSessionA)).statusCode).toBe(401);
          expect((await me(h, deleteSessionB)).statusCode).toBe(401);

          const afterDelete = await stateOf(
            h.appDb,
            extra.deleteTarget.userId,
            extra.deleteTarget.aMemberId,
          );
          expect(afterDelete.memberActive).toBe(false);
          expect(afterDelete.userActive).toBe(true);
          expect(afterDelete.activeProjectMembers).toBe(0);
          expect(afterDelete.activeSessions).toBe(0);
          expect(afterDelete.tokenVersion).toBe(beforeDelete.tokenVersion + 1);

          // 不物理删行，号码继续被占用。
          const deletedRow = await h.appDb.query<{ id: string; is_active: boolean }>(
            'SELECT id, is_active FROM tenant_members WHERE id = $1',
            [extra.deleteTarget.aMemberId],
          );
          expect(deletedRow.rows).toHaveLength(1);
          expect(deletedRow.rows[0]?.is_active).toBe(false);

          const duplicateDelete = await deleteMember(h, token, extra.deleteTarget.aMemberId);
          expect(duplicateDelete.statusCode).toBe(409);
          expect(duplicateDelete.json<ErrorBody>().code).toBe('MEMBER_ALREADY_INACTIVE');
          expect(
            await stateOf(h.appDb, extra.deleteTarget.userId, extra.deleteTarget.aMemberId),
          ).toStrictEqual(afterDelete);

          const deleteReLogin = await login(h, extra.deleteTarget.phone);
          expect(deleteReLogin.statusCode).toBe(200);
          const deleteSessionC = deleteReLogin.json<{ token: string }>().token;
          expect((await deleteMember(h, token, extra.deleteTarget.aMemberId)).statusCode).toBe(409);
          expect((await me(h, deleteSessionC)).statusCode).toBe(200);

          const deleteReactivated = await postAction(
            h,
            token,
            extra.deleteTarget.aMemberId,
            'activate',
          );
          expect(deleteReactivated.statusCode).toBe(200);
          expect((await me(h, deleteSessionA)).statusCode).toBe(401);
          expect((await me(h, deleteSessionB)).statusCode).toBe(401);
          expect((await me(h, deleteSessionC)).statusCode).toBe(401);
          expect(
            (await stateOf(h.appDb, extra.deleteTarget.userId, extra.deleteTarget.aMemberId))
              .activeProjectMembers,
          ).toBe(0);

          // ── 启用：恢复停用的关联关系，旧会话仍 401 ──────────────────────
          const activateSessionA = await loginToken(h.app, extra.activateTarget.phone);
          const activateSessionB = await loginToken(h.app, extra.activateTarget.phone);
          const beforeActivate = await stateOf(
            h.appDb,
            extra.activateTarget.userId,
            extra.activateTarget.aMemberId,
          );
          expect(beforeActivate.memberActive).toBe(false);
          const activated = await postAction(
            h,
            token,
            extra.activateTarget.aMemberId,
            'activate',
            {},
          );
          expect(activated.statusCode).toBe(200);
          const activatedBody = activated.json<DetailStateBody>();
          expect(activatedBody.status).toBe('active');
          expect(activatedBody.accountDisabled).toBe(false);
          expect(Object.keys(activatedBody).sort()).toStrictEqual([...DETAIL_STATE_KEYS].sort());
          const afterActivate = await stateOf(
            h.appDb,
            extra.activateTarget.userId,
            extra.activateTarget.aMemberId,
          );
          expect(afterActivate.memberActive).toBe(true);
          expect(afterActivate.activeProjectMembers).toBe(0);
          expect(afterActivate.tokenVersion).toBe(beforeActivate.tokenVersion + 1);
          expect((await me(h, activateSessionA)).statusCode).toBe(401);
          expect((await me(h, activateSessionB)).statusCode).toBe(401);

          // 日志不出现口令、摘要、版本或目标明文手机号。
          const logs = h.logs.join('');
          expect(logs).not.toContain(ACCESS_TEST_PASSWORD);
          // 吊销旧会话后 401 日志会带产品定义的诊断码 authFailureCode=TOKEN_VERSION_MISMATCH
          // （见 session/authenticate.ts：只写失败原因，不含令牌或版本值），它不是泄漏
          // token_version 列名；先剔除这个固定诊断码，其余任何命中仍判失败。
          const withoutAuthFailureCode = logs.replaceAll(
            '"authFailureCode":"TOKEN_VERSION_MISMATCH"',
            '',
          );
          expect(withoutAuthFailureCode).not.toMatch(
            /password_hash|token_version|must_change_password/iu,
          );
          for (const target of [
            extra.deactivateTarget,
            extra.deleteTarget,
            extra.activateTarget,
          ]) {
            expect(logs).not.toContain(target.phone);
          }
        });
      },
    );

    it(
      '最后可用归属：停用同事务停账号，再启用须显式确认且不恢复旧项目岗位',
      async () => {
        await withHarness('state_last_membership', async (h) => {
          const extra = await seedStateFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const target = extra.singleTarget;
          const otherMemberId = await memberIdOf(
            h.appDb,
            h.fixture.tenantA.tenantId,
            h.fixture.users.plainUser.id,
          );
          const otherBefore = await stateOf(h.appDb, h.fixture.users.plainUser.id, otherMemberId);

          const sessionA = await loginToken(h.app, target.phone);
          const sessionB = await loginToken(h.app, target.phone);
          expect((await me(h, sessionA)).statusCode).toBe(200);
          expect((await me(h, sessionB)).statusCode).toBe(200);
          const beforeDeactivate = await stateOf(h.appDb, target.userId, target.aMemberId);

          const deactivated = await postAction(h, token, target.aMemberId, 'deactivate');
          expect(deactivated.statusCode).toBe(200);
          const body = deactivated.json<DetailStateBody>();
          expect(body.status).toBe('inactive');
          expect(body.accountDisabled).toBe(true);

          const afterDeactivate = await stateOf(h.appDb, target.userId, target.aMemberId);
          expect(afterDeactivate.userActive).toBe(false);
          expect(afterDeactivate.memberActive).toBe(false);
          expect(afterDeactivate.activeProjectMembers).toBe(0);
          expect(afterDeactivate.activeSessions).toBe(0);
          expect(afterDeactivate.tokenVersion).toBe(beforeDeactivate.tokenVersion + 1);
          expect((await me(h, sessionA)).statusCode).toBe(401);
          expect((await me(h, sessionB)).statusCode).toBe(401);

          const blockedLogin = await login(h, target.phone);
          expect(blockedLogin.statusCode).toBe(403);
          expect(blockedLogin.json<ErrorBody>().code).toBe('ACCOUNT_DISABLED');

          expect(
            await stateOf(h.appDb, h.fixture.users.plainUser.id, otherMemberId),
          ).toStrictEqual(otherBefore);

          // 不带确认：409，账号与成员状态都保持不动，不递增版本。
          const needsConfirm = await postAction(h, token, target.aMemberId, 'activate');
          expect(needsConfirm.statusCode).toBe(409);
          expect(needsConfirm.json<ErrorBody>().code).toBe('ACCOUNT_DISABLED');
          expect(needsConfirm.json<ErrorBody>().message).toBe(
            '账号已被全局停用，确需启用请确认后重试',
          );
          expect(await stateOf(h.appDb, target.userId, target.aMemberId)).toStrictEqual(
            afterDeactivate,
          );

          // 显式确认：同事务启用账号；旧会话仍 401，项目岗位不复活。
          const confirmed = await postAction(h, token, target.aMemberId, 'activate', {
            confirmEnableAccount: true,
          });
          expect(confirmed.statusCode).toBe(200);
          const confirmedBody = confirmed.json<DetailStateBody>();
          expect(confirmedBody.status).toBe('active');
          expect(confirmedBody.accountDisabled).toBe(false);

          const afterActivate = await stateOf(h.appDb, target.userId, target.aMemberId);
          expect(afterActivate.memberActive).toBe(true);
          expect(afterActivate.userActive).toBe(true);
          expect(afterActivate.activeProjectMembers).toBe(0);
          expect(afterActivate.tokenVersion).toBe(afterDeactivate.tokenVersion + 1);
          expect((await me(h, sessionA)).statusCode).toBe(401);
          expect((await me(h, sessionB)).statusCode).toBe(401);

          const reLogin = await login(h, target.phone);
          expect(reLogin.statusCode).toBe(200);
          expect((await me(h, reLogin.json<{ token: string }>().token)).statusCode).toBe(200);
        });
      },
    );

    it(
      '受保护目标与名册外目标零写入：管理员/主管理员 403，平台账号/外部/不存在 404，非法 ID 400',
      async () => {
        await withHarness('state_protected_targets', async (h) => {
          const extra = await seedStateFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);

          const protectedTargets = [
            {
              userId: h.fixture.tenantA.ownerUserId,
              memberId: extra.ownerMemberId,
              label: '主管理员',
            },
            {
              userId: await h.appDb
                .query<{ user_id: string }>('SELECT user_id FROM tenant_members WHERE id = $1', [
                  extra.nonOwnerAdminMemberId,
                ])
                .then((result) => result.rows[0]?.user_id ?? ''),
              memberId: extra.nonOwnerAdminMemberId,
              label: '公司管理员',
            },
            {
              userId: await h.appDb
                .query<{ user_id: string }>('SELECT user_id FROM tenant_members WHERE id = $1', [
                  extra.otherTenantOwnerMemberId,
                ])
                .then((result) => result.rows[0]?.user_id ?? ''),
              memberId: extra.otherTenantOwnerMemberId,
              label: '他公司主管理员',
            },
          ];

          const before = new Map<string, StateSnapshot>();
          for (const target of protectedTargets) {
            before.set(target.memberId, await stateOf(h.appDb, target.userId, target.memberId));
          }

          for (const target of protectedTargets) {
            for (const action of ['activate', 'deactivate'] as const) {
              const response = await postAction(h, token, target.memberId, action);
              expect(response.statusCode, `${target.label}/${action}`).toBe(403);
              expect(response.json<ErrorBody>().code, `${target.label}/${action}`).toBe('FORBIDDEN');
              expect(response.json<ErrorBody>().message, `${target.label}/${action}`).toBe(
                '无权操作',
              );
            }
            const deleted = await deleteMember(h, token, target.memberId);
            expect(deleted.statusCode, target.label).toBe(403);
            expect(deleted.json<ErrorBody>().message, target.label).toBe('无权操作');
          }
          for (const target of protectedTargets) {
            expect(
              await stateOf(h.appDb, target.userId, target.memberId),
              target.label,
            ).toStrictEqual(before.get(target.memberId));
          }

          const rosterOutsiders = [
            { memberId: extra.platformAdminMemberId, label: '平台账号兼员工' },
            { memberId: extra.externalMemberId, label: '外部单位成员' },
            { memberId: '00000000-0000-4000-8000-000000000000', label: '不存在' },
          ];
          const outsiderStates = [
            {
              userId: h.fixture.users.platformAdmin.id,
              memberId: extra.platformAdminMemberId,
              label: '平台账号兼员工',
            },
            {
              userId: h.fixture.users.extOwner.id,
              memberId: extra.externalMemberId,
              label: '外部单位成员',
            },
          ];
          const outsiderBefore = new Map<string, StateSnapshot>();
          for (const outsider of outsiderStates) {
            outsiderBefore.set(
              outsider.memberId,
              await stateOf(h.appDb, outsider.userId, outsider.memberId),
            );
          }
          for (const outsider of rosterOutsiders) {
            for (const action of ['activate', 'deactivate'] as const) {
              const response = await postAction(h, token, outsider.memberId, action);
              expect(response.statusCode, `${outsider.label}/${action}`).toBe(404);
              expect(response.json<ErrorBody>().code, `${outsider.label}/${action}`).toBe(
                'NOT_FOUND',
              );
              expect(response.json<ErrorBody>().message, `${outsider.label}/${action}`).toBe(
                '成员不存在',
              );
            }
            const deleted = await deleteMember(h, token, outsider.memberId);
            expect(deleted.statusCode, outsider.label).toBe(404);
            expect(deleted.json<ErrorBody>().message, outsider.label).toBe('成员不存在');
          }

          for (const outsider of outsiderStates) {
            expect(
              await stateOf(h.appDb, outsider.userId, outsider.memberId),
              outsider.label,
            ).toStrictEqual(outsiderBefore.get(outsider.memberId));
          }

          for (const action of ['activate', 'deactivate'] as const) {
            const invalid = await postAction(h, token, 'not-a-uuid', action);
            expect(invalid.statusCode, action).toBe(400);
            expect(invalid.json<ErrorBody>().code, action).toBe('INVALID_REQUEST');
          }
          expect((await deleteMember(h, token, 'not-a-uuid')).statusCode).toBe(400);
        });
      },
    );

    it(
      '原本已全局停用、公司已停用：约定结果，启用不启用公司、不平白解封',
      async () => {
        await withHarness('state_edge_states', async (h) => {
          const extra = await seedStateFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);

          // 原本已全局停用（成员关系仍启用）：带确认才恢复账号。
          const globalTarget = extra.globallyInactive;
          const globalBefore = await stateOf(h.appDb, globalTarget.userId, globalTarget.aMemberId);
          expect(globalBefore.userActive).toBe(false);
          expect(globalBefore.memberActive).toBe(true);

          const withoutConfirm = await postAction(h, token, globalTarget.aMemberId, 'activate');
          expect(withoutConfirm.statusCode).toBe(409);
          expect(withoutConfirm.json<ErrorBody>().code).toBe('ACCOUNT_DISABLED');
          expect(await stateOf(h.appDb, globalTarget.userId, globalTarget.aMemberId)).toStrictEqual(
            globalBefore,
          );

          const withConfirm = await postAction(h, token, globalTarget.aMemberId, 'activate', {
            confirmEnableAccount: true,
          });
          expect(withConfirm.statusCode).toBe(200);
          const withConfirmBody = withConfirm.json<DetailStateBody>();
          expect(withConfirmBody.accountDisabled).toBe(false);
          const globalAfter = await stateOf(h.appDb, globalTarget.userId, globalTarget.aMemberId);
          expect(globalAfter.userActive).toBe(true);
          expect(globalAfter.memberActive).toBe(true);
          expect(globalAfter.tokenVersion).toBe(globalBefore.tokenVersion + 1);
          expect((await login(h, globalTarget.phone)).statusCode).toBe(200);

          // 公司已停用：停用关系成功，但不会启用公司；再启用须确认，登录仍被公司停用挡住。
          const disabled = extra.disabledTenant;
          const disabledDeactivated = await postAction(h, token, disabled.memberId, 'deactivate');
          expect(disabledDeactivated.statusCode).toBe(200);
          const disabledBody = disabledDeactivated.json<DetailStateBody>();
          expect(disabledBody.status).toBe('inactive');
          expect(disabledBody.accountDisabled).toBe(true);
          const disabledAfter = await stateOf(h.appDb, disabled.userId, disabled.memberId);
          expect(disabledAfter.memberActive).toBe(false);
          expect(disabledAfter.userActive).toBe(false);
          expect(disabledAfter.activeProjectMembers).toBe(0);
          expect((await login(h, disabled.phone)).statusCode).toBe(403);

          const disabledTenantRow = await h.appDb.query<{ is_active: boolean }>(
            'SELECT is_active FROM tenants WHERE id = $1',
            [disabled.tenantId],
          );
          expect(disabledTenantRow.rows[0]?.is_active).toBe(false);

          const disabledNeedsConfirm = await postAction(h, token, disabled.memberId, 'activate');
          expect(disabledNeedsConfirm.statusCode).toBe(409);
          expect(disabledNeedsConfirm.json<ErrorBody>().code).toBe('ACCOUNT_DISABLED');

          const disabledConfirmed = await postAction(h, token, disabled.memberId, 'activate', {
            confirmEnableAccount: true,
          });
          expect(disabledConfirmed.statusCode).toBe(200);
          const disabledConfirmedBody = disabledConfirmed.json<DetailStateBody>();
          expect(disabledConfirmedBody.status).toBe('inactive');
          expect(disabledConfirmedBody.accountDisabled).toBe(false);
          const disabledFinal = await stateOf(h.appDb, disabled.userId, disabled.memberId);
          expect(disabledFinal.memberActive).toBe(true);
          expect(disabledFinal.userActive).toBe(true);
          expect(disabledFinal.activeProjectMembers).toBe(0);
          const tenantAfter = await h.appDb.query<{ is_active: boolean }>(
            'SELECT is_active FROM tenants WHERE id = $1',
            [disabled.tenantId],
          );
          expect(tenantAfter.rows[0]?.is_active).toBe(false);
          const disabledLogin = await login(h, disabled.phone);
          expect(disabledLogin.statusCode).toBe(403);
          expect(disabledLogin.json<ErrorBody>().code).toBe('TENANT_DISABLED');
        });
      },
    );

    it(
      '并发：同一用户两条关系同时停用，最终状态一致、无半状态、版本递增合理',
      async () => {
        await withHarness('state_concurrency', async (h) => {
          const extra = await seedStateFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const target = extra.concurrentTarget;

          const session = await loginToken(h.app, target.phone);
          expect((await me(h, session)).statusCode).toBe(200);
          const before = await stateOf(h.appDb, target.userId, target.aMemberId);
          expect(before.userActive).toBe(true);
          expect(before.activeSessions).toBe(1);

          const [first, second] = await Promise.all([
            postAction(h, token, target.aMemberId, 'deactivate'),
            postAction(h, token, target.cMemberId, 'deactivate'),
          ]);
          expect(first.statusCode).toBe(200);
          expect(second.statusCode).toBe(200);
          const firstAccountDisabled = first.json<DetailStateBody>().accountDisabled;
          const secondAccountDisabled = second.json<DetailStateBody>().accountDisabled;
          // 串行化后只有停掉最后一条可用归属的那次会停用账号。
          expect([firstAccountDisabled, secondAccountDisabled].filter(Boolean)).toHaveLength(1);

          const aState = await stateOf(h.appDb, target.userId, target.aMemberId);
          const cState = await stateOf(h.appDb, target.userId, target.cMemberId);
          expect(aState.memberActive).toBe(false);
          expect(cState.memberActive).toBe(false);
          expect(aState.activeProjectMembers).toBe(0);
          expect(cState.activeProjectMembers).toBe(0);
          expect(aState.userActive).toBe(false);
          expect(aState.activeSessions).toBe(0);
          // 两次真实转换各递增一次，不重复递增。
          expect(aState.tokenVersion).toBe(before.tokenVersion + 2);
          expect((await me(h, session)).statusCode).toBe(401);
        });
      },
    );

    it(
      '吊销失败整体回滚：成员、项目关系、账号、版本与会话零部分写入',
      async () => {
        await withHarness('state_rollback', async (h) => {
          const extra = await seedStateFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const target = extra.deactivateTarget;

          const session = await loginToken(h.app, target.phone);
          const before = await stateOf(h.appDb, target.userId, target.aMemberId);
          expect(before.memberActive).toBe(true);
          expect(before.activeProjectMembers).toBe(1);
          expect(before.activeSessions).toBe(1);

          // 让「吊销会话」这一步在状态写入之后抛错；整体必须回滚到调用前。
          await h.appDb.query(`
            CREATE FUNCTION test_f91_4_fail_revoke() RETURNS trigger AS $$
            BEGIN
              IF NEW.user_id = '${target.userId}'::uuid THEN
                RAISE EXCEPTION '测试-F91-4-强制吊销失败';
              END IF;
              RETURN NEW;
            END;
            $$ LANGUAGE plpgsql
          `);
          await h.appDb.query(`
            CREATE TRIGGER test_f91_4_fail_revoke
            BEFORE UPDATE ON auth_sessions
            FOR EACH ROW EXECUTE FUNCTION test_f91_4_fail_revoke()
          `);

          const failed = await postAction(h, token, target.aMemberId, 'deactivate');
          expect(failed.statusCode).toBe(500);
          expect(failed.json<ErrorBody>().code).toBe('INTERNAL_ERROR');

          expect(await stateOf(h.appDb, target.userId, target.aMemberId)).toStrictEqual(before);
          const sessionRow = await h.appDb.query<{ revoked_at: Date | null }>(
            'SELECT revoked_at FROM auth_sessions WHERE user_id = $1',
            [target.userId],
          );
          expect(sessionRow.rows).toHaveLength(1);
          expect(sessionRow.rows[0]?.revoked_at).toBeNull();
          expect((await me(h, session)).statusCode).toBe(200);

          await h.appDb.query('DROP TRIGGER test_f91_4_fail_revoke ON auth_sessions');
          await h.appDb.query('DROP FUNCTION test_f91_4_fail_revoke()');

          const retried = await postAction(h, token, target.aMemberId, 'deactivate');
          expect(retried.statusCode).toBe(200);
          expect((await me(h, session)).statusCode).toBe(401);
        });
      },
    );

    it(
      '双向权限：非平台账号 403、未登录 401、带公司头仍 403，被拒方零写入',
      async () => {
        await withHarness('state_auth', async (h) => {
          const extra = await seedStateFixture(h.appDb, h.fixture);
          const target = extra.deactivateTarget;
          const before = await stateOf(h.appDb, target.userId, target.aMemberId);

          const anonymousDeactivate = await h.app.inject({
            method: 'POST',
            url: `/platform/users/${target.aMemberId}/deactivate`,
          });
          expect(anonymousDeactivate.statusCode).toBe(401);
          const anonymousActivate = await h.app.inject({
            method: 'POST',
            url: `/platform/users/${target.aMemberId}/activate`,
            payload: { confirmEnableAccount: true },
          });
          expect(anonymousActivate.statusCode).toBe(401);
          const anonymousDelete = await h.app.inject({
            method: 'DELETE',
            url: `/platform/users/${target.aMemberId}`,
          });
          expect(anonymousDelete.statusCode).toBe(401);

          const deniedPhones = {
            companyAdmin: h.fixture.tenantA.ownerPhone,
            specialUser: h.fixture.users.specialUser.phone,
            plainUser: h.fixture.users.plainUser.phone,
            readonlyInspector: h.fixture.users.readonlyInspector.phone,
            externalContractor: h.fixture.users.extContractor.phone,
          } as const;
          for (const [label, phone] of Object.entries(deniedPhones)) {
            const deniedToken = await loginToken(h.app, phone);
            for (const action of ['activate', 'deactivate'] as const) {
              const denied = await h.app.inject({
                method: 'POST',
                url: `/platform/users/${target.aMemberId}/${action}`,
                headers: authHeaders(deniedToken, h.fixture.tenantA.tenantId),
                ...(action === 'activate' ? { payload: { confirmEnableAccount: true } } : {}),
              });
              expect(denied.statusCode, `${label}/${action}`).toBe(403);
              expect(denied.json<ErrorBody>().code, `${label}/${action}`).toBe('FORBIDDEN');
            }
            const deniedDelete = await h.app.inject({
              method: 'DELETE',
              url: `/platform/users/${target.aMemberId}`,
              headers: authHeaders(deniedToken, h.fixture.tenantA.tenantId),
            });
            expect(deniedDelete.statusCode, label).toBe(403);
            expect(deniedDelete.json<ErrorBody>().code, label).toBe('FORBIDDEN');
          }

          expect(await stateOf(h.appDb, target.userId, target.aMemberId)).toStrictEqual(before);
          const memberRow = await h.appDb.query<{ is_active: boolean }>(
            'SELECT is_active FROM tenant_members WHERE id = $1',
            [target.aMemberId],
          );
          expect(memberRow.rows[0]?.is_active).toBe(true);
        });
      },
    );
  });
});