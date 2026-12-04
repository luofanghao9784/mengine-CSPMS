/**
 * F-91-6 平台批量删除选中成员集成用例。
 *
 * 覆盖：混合批（成功/受保护/不存在/平台账号/外部/已停用/重复）顺序与逐项结果、
 * 成功项保留且全会话吊销、失败项零写入；多公司同一用户两行各 +1；重复请求
 * 不再登出；非平台账号整批 403/401 且零写入；空批/超限/非法输入写入前 400；
 * 恰好 50 个；未知异常整批 500；日志与响应不泄露敏感信息；静态路由不与
 * 单条删除/停用路由冲突。
 *
 * 本机没有测试库时由 `registerDatabaseSuite` 明确跳过，不在用例里写 skip。
 */

import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { createDb, type Db } from '../data/db.ts';
import { addProjectMember } from '../data/project-members.ts';
import { createProject } from '../data/projects.ts';
import { addTenantMember, findRoleIdByCode } from '../data/tenant-members.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { pScope, tScope } from '../data/test-scope.ts';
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
import { TENANT_ID_HEADER } from '../permissions/guard.ts';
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

const MISSING_MEMBER_ID = '00000000-0000-4000-8000-000000000000';

interface Harness {
  readonly app: AppHandle['app'];
  readonly appDb: Db;
  readonly fixture: AccessFixture;
  readonly logs: string[];
}

interface InjectResponse {
  readonly statusCode: number;
  readonly body: string;
  json<T>(): T;
}

interface ErrorBody {
  readonly code: string;
  readonly message: string;
}

interface StaffTarget {
  readonly userId: string;
  readonly phone: string;
  readonly memberId: string;
  readonly projectMemberId: string;
}

interface MultiMembershipTarget {
  readonly userId: string;
  readonly phone: string;
  readonly aMemberId: string;
  readonly cMemberId: string;
  readonly aProjectMemberId: string;
  readonly cProjectMemberId: string;
}

interface BatchFixture {
  readonly successTarget: StaffTarget;
  readonly inactiveTarget: StaffTarget;
  readonly routeDeactivateTarget: StaffTarget;
  readonly multiTarget: MultiMembershipTarget;
  readonly nonOwnerAdmin: StaffTarget;
  readonly ownerMemberId: string;
  readonly platformAdminMemberId: string;
  readonly externalMemberId: string;
}

interface StateSnapshot {
  readonly tokenVersion: number;
  readonly userActive: boolean;
  readonly memberActive: boolean | null;
  readonly activeProjectMembers: number;
  readonly activeSessions: number;
}

interface BatchResultItem {
  readonly memberId: string;
  readonly ok: boolean;
  readonly code?: string;
  readonly message?: string;
}

interface BatchBody {
  readonly results: readonly BatchResultItem[];
}

function authHeaders(token: string, tenantId?: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    ...(tenantId === undefined ? {} : { [TENANT_ID_HEADER]: tenantId }),
  };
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

async function memberIdOf(db: Db, tenantId: string, userId: string): Promise<string> {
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

/** 额外种子：姓名/公司名一律带「（测试）」标记，手机号用测试专用假号助手。 */
async function seedBatchFixture(db: Db, fixture: AccessFixture): Promise<BatchFixture> {
  const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
  const userRoleId = await findRoleIdByCode(db, 'company_user');
  const adminRoleId = await findRoleIdByCode(db, 'company_admin');
  const tenantAId = fixture.tenantA.tenantId;
  const tenantCId = fixture.tenantC.tenantId;

  const projectC = await createProject(db, tScope(tenantCId), {
    code: '测试-F91-6-丙项目',
    name: '（测试）F91-6-丙项目',
    startDate: '2026-06-01',
  });

  const createStaff = async (displayName: string): Promise<StaffTarget> => {
    const user = await createUser(db, {
      phone: nextUniqueTestPhone(),
      displayName,
      passwordHash,
    });
    const member = await addTenantMember(db, tScope(tenantAId), {
      userId: user.id,
      kind: 'staff',
      roleId: userRoleId,
    });
    const projectMember = await addProjectMember(
      db,
      pScope(tenantAId, fixture.tenantA.projectAId),
      { tenantMemberId: member.id, position: 'inspector' },
    );
    return {
      userId: user.id,
      phone: user.phone,
      memberId: member.id,
      projectMemberId: projectMember.id,
    };
  };

  const successTarget = await createStaff('（测试）F91-6-删除成功');
  const inactiveTarget = await createStaff('（测试）F91-6-已停用');
  // 已停用成员行：项目岗位仍启用，用于证明失败项零写入（不连带停项目岗位）。
  await db.query('UPDATE tenant_members SET is_active = FALSE WHERE id = $1', [
    inactiveTarget.memberId,
  ]);
  const routeDeactivateTarget = await createStaff('（测试）F91-6-单条停用');

  const nonOwnerAdmin = await createStaff('（测试）F91-6-公司管理员');
  await db.query('UPDATE tenant_members SET role_id = $2 WHERE id = $1', [
    nonOwnerAdmin.memberId,
    adminRoleId,
  ]);

  const multiUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '（测试）F91-6-双公司',
    passwordHash,
  });
  const aMember = await addTenantMember(db, tScope(tenantAId), {
    userId: multiUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const cMember = await addTenantMember(db, tScope(tenantCId), {
    userId: multiUser.id,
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

  const platformAdminMember = await addTenantMember(db, tScope(tenantAId), {
    userId: fixture.users.platformAdmin.id,
    kind: 'staff',
    roleId: userRoleId,
  });

  return {
    successTarget,
    inactiveTarget,
    routeDeactivateTarget,
    multiTarget: {
      userId: multiUser.id,
      phone: multiUser.phone,
      aMemberId: aMember.id,
      cMemberId: cMember.id,
      aProjectMemberId: aProjectMember.id,
      cProjectMemberId: cProjectMember.id,
    },
    nonOwnerAdmin,
    ownerMemberId: await memberIdOf(db, tenantAId, fixture.tenantA.ownerUserId),
    platformAdminMemberId: platformAdminMember.id,
    externalMemberId: fixture.users.extOwner.memberId,
  };
}

describe('F-91-6 平台批量删除选中成员', () => {
  registerDatabaseSuite('平台批量删除选中成员', (database: DatabaseSuite) => {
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

    async function postBatch(
      h: Harness,
      token: string,
      memberIds: readonly unknown[],
      extra: { readonly tenantId?: string; readonly extraFields?: Record<string, unknown> } = {},
    ): Promise<InjectResponse> {
      return h.app.inject({
        method: 'POST',
        url: '/platform/users/batch-delete',
        headers: authHeaders(token, extra.tenantId),
        payload: {
          memberIds,
          ...(extra.extraFields === undefined ? {} : extra.extraFields),
        },
      });
    }

    it(
      '混合批：顺序一致、成功项保留、受保护/名册外/已停用/重复各自安全失败且零写入',
      async () => {
        await withHarness('batch_mixed', async (h) => {
          const extra = await seedBatchFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const operatorStateBefore = await stateOf(
            h.appDb,
            h.fixture.users.platformAdmin.id,
            extra.platformAdminMemberId,
          );
          expect(operatorStateBefore.activeSessions).toBe(1);

          const successSessionA = await loginToken(h.app, extra.successTarget.phone);
          const successSessionB = await loginToken(h.app, extra.successTarget.phone);
          expect((await me(h, successSessionA)).statusCode).toBe(200);
          expect((await me(h, successSessionB)).statusCode).toBe(200);

          const plainMemberId = await memberIdOf(
            h.appDb,
            h.fixture.tenantA.tenantId,
            h.fixture.users.plainUser.id,
          );
          const bystanderToken = await loginToken(h.app, h.fixture.users.plainUser.phone);
          const bystanderBefore = await stateOf(
            h.appDb,
            h.fixture.users.plainUser.id,
            plainMemberId,
          );
          expect(bystanderBefore.activeSessions).toBe(1);

          const successBefore = await stateOf(
            h.appDb,
            extra.successTarget.userId,
            extra.successTarget.memberId,
          );
          expect(successBefore.activeSessions).toBe(2);
          expect(successBefore.activeProjectMembers).toBe(1);

          const failureStates = {
            protectedAdmin: {
              label: '公司管理员',
              userId: extra.nonOwnerAdmin.userId,
              memberId: extra.nonOwnerAdmin.memberId,
            },
            platformAccount: {
              label: '平台账号兼员工',
              userId: h.fixture.users.platformAdmin.id,
              memberId: extra.platformAdminMemberId,
            },
            external: {
              label: '外部单位成员',
              userId: h.fixture.users.extOwner.id,
              memberId: extra.externalMemberId,
            },
            inactive: {
              label: '已停用行',
              userId: extra.inactiveTarget.userId,
              memberId: extra.inactiveTarget.memberId,
            },
          } as const;
          const failureBefore = new Map<string, StateSnapshot>();
          for (const item of Object.values(failureStates)) {
            failureBefore.set(item.memberId, await stateOf(h.appDb, item.userId, item.memberId));
          }

          const successId = extra.successTarget.memberId;
          const memberIds = [
            successId,
            extra.nonOwnerAdmin.memberId,
            MISSING_MEMBER_ID,
            extra.platformAdminMemberId,
            extra.externalMemberId,
            extra.inactiveTarget.memberId,
            successId,
            successId.toUpperCase(),
          ];

          const response = await postBatch(h, token, memberIds);
          expect(response.statusCode).toBe(200);
          const body = response.json<BatchBody>();
          expect(Object.keys(body)).toStrictEqual(['results']);
          expect(body.results).toStrictEqual([
            { memberId: successId, ok: true },
            {
              memberId: extra.nonOwnerAdmin.memberId,
              ok: false,
              code: 'FORBIDDEN',
              message: '无权操作',
            },
            { memberId: MISSING_MEMBER_ID, ok: false, code: 'NOT_FOUND', message: '成员不存在' },
            {
              memberId: extra.platformAdminMemberId,
              ok: false,
              code: 'NOT_FOUND',
              message: '成员不存在',
            },
            {
              memberId: extra.externalMemberId,
              ok: false,
              code: 'NOT_FOUND',
              message: '成员不存在',
            },
            {
              memberId: extra.inactiveTarget.memberId,
              ok: false,
              code: 'MEMBER_ALREADY_INACTIVE',
              message: '该成员已停用或已删除',
            },
            {
              memberId: successId,
              ok: false,
              code: 'INVALID_REQUEST',
              message: '重复的成员，已忽略',
            },
            {
              memberId: successId.toUpperCase(),
              ok: false,
              code: 'INVALID_REQUEST',
              message: '重复的成员，已忽略',
            },
          ]);
          expect(body.results).toHaveLength(memberIds.length);
          expect(body.results.map((item) => item.memberId)).toStrictEqual(memberIds);

          // 成功项：成员与项目岗位停用、会话全吊销、版本 +1。
          const successAfter = await stateOf(
            h.appDb,
            extra.successTarget.userId,
            extra.successTarget.memberId,
          );
          expect(successAfter.memberActive).toBe(false);
          expect(successAfter.userActive).toBe(false);
          expect(successAfter.activeProjectMembers).toBe(0);
          expect(successAfter.activeSessions).toBe(0);
          expect(successAfter.tokenVersion).toBe(successBefore.tokenVersion + 1);
          expect((await me(h, successSessionA)).statusCode).toBe(401);
          expect((await me(h, successSessionB)).statusCode).toBe(401);

          // 失败项零写入（含 token_version、会话数、成员/项目成员状态）。
          for (const item of Object.values(failureStates)) {
            expect(await stateOf(h.appDb, item.userId, item.memberId), item.label).toStrictEqual(
              failureBefore.get(item.memberId),
            );
          }
          expect(
            await stateOf(h.appDb, h.fixture.users.plainUser.id, plainMemberId),
            '旁路用户不受影响',
          ).toStrictEqual(bystanderBefore);
          expect((await me(h, bystanderToken)).statusCode).toBe(200);
          expect((await me(h, token)).statusCode).toBe(200);
          expect(
            await stateOf(h.appDb, h.fixture.users.platformAdmin.id, extra.platformAdminMemberId),
            '操作者平台管理员状态不变',
          ).toStrictEqual(operatorStateBefore);

          // 响应与日志不泄露手机号明文、口令、摘要或凭据字段名。
          const responseText = JSON.stringify(body);
          const logsText = h.logs.join('');
          for (const phone of [
            extra.successTarget.phone,
            extra.inactiveTarget.phone,
            extra.nonOwnerAdmin.phone,
            extra.multiTarget.phone,
            h.fixture.users.plainUser.phone,
            h.fixture.users.platformAdmin.phone,
            h.fixture.users.extOwner.phone,
          ]) {
            expect(responseText, '响应不得含手机号明文').not.toContain(phone);
            expect(logsText, '日志不得含手机号明文').not.toContain(phone);
          }
          expect(responseText).not.toContain(ACCESS_TEST_PASSWORD);
          expect(logsText).not.toContain(ACCESS_TEST_PASSWORD);
          // 只按敏感键名/口令摘要形态判定；吊销后的 TOKEN_VERSION_MISMATCH 诊断码不是泄露。
          expect(findSensitiveLogLeak(responseText), '响应不得含凭据字段名或口令摘要').toBeNull();
          expect(findSensitiveLogLeak(logsText), '日志不得含凭据字段名或口令摘要').toBeNull();
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '多公司同一用户两行同批删除：各自 +1、项目岗位停用、会话全部 401',
      async () => {
        await withHarness('batch_multi_company', async (h) => {
          const extra = await seedBatchFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const target = extra.multiTarget;

          const plainMemberId = await memberIdOf(
            h.appDb,
            h.fixture.tenantA.tenantId,
            h.fixture.users.plainUser.id,
          );
          const bystanderToken = await loginToken(h.app, h.fixture.users.plainUser.phone);
          const bystanderBefore = await stateOf(
            h.appDb,
            h.fixture.users.plainUser.id,
            plainMemberId,
          );

          const sessionA = await loginToken(h.app, target.phone);
          const sessionB = await loginToken(h.app, target.phone);
          expect((await me(h, sessionA)).statusCode).toBe(200);
          expect((await me(h, sessionB)).statusCode).toBe(200);
          const before = await stateOf(h.appDb, target.userId, target.aMemberId);
          expect(before.activeSessions).toBe(2);

          const response = await postBatch(h, token, [target.aMemberId, target.cMemberId]);
          expect(response.statusCode).toBe(200);
          expect(response.json<BatchBody>().results).toStrictEqual([
            { memberId: target.aMemberId, ok: true },
            { memberId: target.cMemberId, ok: true },
          ]);

          const aState = await stateOf(h.appDb, target.userId, target.aMemberId);
          const cState = await stateOf(h.appDb, target.userId, target.cMemberId);
          for (const [label, state] of [
            ['甲', aState],
            ['丙', cState],
          ] as const) {
            expect(state.memberActive, label).toBe(false);
            expect(state.activeProjectMembers, label).toBe(0);
            expect(state.activeSessions, label).toBe(0);
          }
          // 两次真实转换各 +1，不合并。
          expect(aState.tokenVersion).toBe(before.tokenVersion + 2);
          expect(cState.tokenVersion).toBe(before.tokenVersion + 2);
          expect((await me(h, sessionA)).statusCode).toBe(401);
          expect((await me(h, sessionB)).statusCode).toBe(401);

          expect(
            await stateOf(h.appDb, h.fixture.users.plainUser.id, plainMemberId),
          ).toStrictEqual(bystanderBefore);
          expect((await me(h, bystanderToken)).statusCode).toBe(200);
          expect((await me(h, token)).statusCode).toBe(200);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '重复请求：再次提交已成功项全部 MEMBER_ALREADY_INACTIVE，不再登出',
      async () => {
        await withHarness('batch_repeat', async (h) => {
          const extra = await seedBatchFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const target = extra.multiTarget;

          const first = await postBatch(h, token, [target.aMemberId]);
          expect(first.statusCode).toBe(200);
          expect(first.json<BatchBody>().results).toStrictEqual([
            { memberId: target.aMemberId, ok: true },
          ]);
          const afterFirst = await stateOf(h.appDb, target.userId, target.aMemberId);
          expect(afterFirst.memberActive).toBe(false);
          expect(afterFirst.activeSessions).toBe(0);
          expect(afterFirst.userActive).toBe(true);

          // 另一公司关系仍可用：新登录会话成功，作为「不再登出」的见证。
          const freshSession = await loginToken(h.app, target.phone);
          expect((await me(h, freshSession)).statusCode).toBe(200);
          const beforeRepeat = await stateOf(h.appDb, target.userId, target.aMemberId);
          expect(beforeRepeat.activeSessions).toBe(1);

          const second = await postBatch(h, token, [target.aMemberId]);
          expect(second.statusCode).toBe(200);
          expect(second.json<BatchBody>().results).toStrictEqual([
            {
              memberId: target.aMemberId,
              ok: false,
              code: 'MEMBER_ALREADY_INACTIVE',
              message: '该成员已停用或已删除',
            },
          ]);
          expect(await stateOf(h.appDb, target.userId, target.aMemberId)).toStrictEqual(
            beforeRepeat,
          );
          expect((await me(h, freshSession)).statusCode).toBe(200);
          expect((await me(h, token)).statusCode).toBe(200);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '双向权限：非平台账号（含主管理员/公司管理员/特殊/普通/只读/外部）整批 403、未登录 401，均无 results 且零写入',
      async () => {
        await withHarness('batch_permissions', async (h) => {
          const extra = await seedBatchFixture(h.appDb, h.fixture);
          const target = extra.successTarget;
          const before = await stateOf(h.appDb, target.userId, target.memberId);

          const anonymous = await h.app.inject({
            method: 'POST',
            url: '/platform/users/batch-delete',
            headers: { [TENANT_ID_HEADER]: h.fixture.tenantA.tenantId },
            payload: { memberIds: [target.memberId] },
          });
          expect(anonymous.statusCode).toBe(401);
          expect(JSON.stringify(anonymous.json())).not.toContain('results');

          const deniedPhones = {
            tenantOwner: h.fixture.tenantA.ownerPhone,
            companyAdmin: extra.nonOwnerAdmin.phone,
            specialUser: h.fixture.users.specialUser.phone,
            plainUser: h.fixture.users.plainUser.phone,
            readonlyInspector: h.fixture.users.readonlyInspector.phone,
            externalContractor: h.fixture.users.extContractor.phone,
            otherTenantAdmin: h.fixture.users.otherTenantAdmin.phone,
          } as const;

          for (const [label, phone] of Object.entries(deniedPhones)) {
            const deniedToken = await loginToken(h.app, phone);
            for (const tenantId of [undefined, h.fixture.tenantA.tenantId]) {
              const denied = await h.app.inject({
                method: 'POST',
                url: '/platform/users/batch-delete',
                headers: authHeaders(deniedToken, tenantId),
                payload: { memberIds: [target.memberId] },
              });
              const where = `${label}/${tenantId === undefined ? '无公司头' : '带公司头'}`;
              expect(denied.statusCode, where).toBe(403);
              expect(denied.json<ErrorBody>().code, where).toBe('FORBIDDEN');
              expect(JSON.stringify(denied.json()), where).not.toContain('results');
            }
          }

          expect(await stateOf(h.appDb, target.userId, target.memberId), '被拒方零写入').toStrictEqual(
            before,
          );
          const member = await h.appDb.query<{ is_active: boolean }>(
            'SELECT is_active FROM tenant_members WHERE id = $1',
            [target.memberId],
          );
          expect(member.rows[0]?.is_active).toBe(true);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '写入前校验：空批/超限/非 UUID/缺字段/多余字段/非数组 400，库内零写入',
      async () => {
        await withHarness('batch_validation', async (h) => {
          const extra = await seedBatchFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const target = extra.successTarget;
          const before = await stateOf(h.appDb, target.userId, target.memberId);

          const fiftyOtherIds = Array.from({ length: 50 }, () => randomUUID());
          const invalidBodies: readonly { readonly label: string; readonly memberIds: readonly unknown[] }[] = [
            { label: '空批', memberIds: [] },
            // 本应成功的有效行混在 51 个里：超限必须在写入前拒绝它。
            { label: '51 个', memberIds: [target.memberId, ...fiftyOtherIds] },
            { label: '非 UUID', memberIds: [target.memberId, 'not-a-uuid'] },
            { label: '非数组', memberIds: target.memberId as unknown as readonly unknown[] },
          ];

          for (const item of invalidBodies) {
            const response = await postBatch(h, token, item.memberIds);
            expect(response.statusCode, item.label).toBe(400);
            expect(response.json<ErrorBody>().code, item.label).toBe('INVALID_REQUEST');
            expect(JSON.stringify(response.json()), item.label).not.toContain('results');
          }

          const missingField = await h.app.inject({
            method: 'POST',
            url: '/platform/users/batch-delete',
            headers: authHeaders(token),
            payload: {},
          });
          expect(missingField.statusCode).toBe(400);
          expect(missingField.json<ErrorBody>().code).toBe('INVALID_REQUEST');

          const extraField = await postBatch(h, token, [target.memberId], {
            extraFields: { confirmEnableAccount: true },
          });
          expect(extraField.statusCode).toBe(400);
          expect(extraField.json<ErrorBody>().code).toBe('INVALID_REQUEST');

          expect(await stateOf(h.appDb, target.userId, target.memberId), '校验失败零写入').toStrictEqual(
            before,
          );
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '恰好 50 个：1 个真实成员 + 49 个不存在 UUID → 200 且结果 50 条',
      async () => {
        await withHarness('batch_limit', async (h) => {
          const extra = await seedBatchFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const target = extra.successTarget;
          const memberIds = [target.memberId, ...Array.from({ length: 49 }, () => randomUUID())];

          const response = await postBatch(h, token, memberIds);
          expect(response.statusCode).toBe(200);
          const body = response.json<BatchBody>();
          expect(body.results).toHaveLength(50);
          expect(body.results.map((item) => item.memberId)).toStrictEqual(memberIds);
          expect(body.results[0]).toStrictEqual({ memberId: target.memberId, ok: true });
          for (const item of body.results.slice(1)) {
            expect(item).toStrictEqual({
              memberId: item.memberId,
              ok: false,
              code: 'NOT_FOUND',
              message: '成员不存在',
            });
          }
          const after = await stateOf(h.appDb, target.userId, target.memberId);
          expect(after.memberActive).toBe(false);
          expect(after.activeProjectMembers).toBe(0);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '未知异常不声称整批成功：后续写入抛非业务异常 → 500，前序项按真实库内状态保留',
      async () => {
        await withHarness('batch_internal_error', async (h) => {
          const extra = await seedBatchFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const first = extra.successTarget;
          const second = extra.routeDeactivateTarget;

          const firstSession = await loginToken(h.app, first.phone);
          const secondSession = await loginToken(h.app, second.phone);
          const firstBefore = await stateOf(h.appDb, first.userId, first.memberId);
          const secondBefore = await stateOf(h.appDb, second.userId, second.memberId);
          expect(secondBefore.activeSessions).toBe(1);

          // 让第二项的「吊销会话」在状态写入之后抛非业务异常；该项整体回滚。
          await h.appDb.query(`
            CREATE FUNCTION test_f91_6_fail_revoke() RETURNS trigger AS $$
            BEGIN
              IF NEW.user_id = '${second.userId}'::uuid THEN
                RAISE EXCEPTION '测试-F91-6-强制吊销失败';
              END IF;
              RETURN NEW;
            END;
            $$ LANGUAGE plpgsql
          `);
          await h.appDb.query(`
            CREATE TRIGGER test_f91_6_fail_revoke
            BEFORE UPDATE ON auth_sessions
            FOR EACH ROW EXECUTE FUNCTION test_f91_6_fail_revoke()
          `);

          const response = await postBatch(h, token, [first.memberId, second.memberId]);
          expect(response.statusCode).toBe(500);
          expect(response.statusCode).not.toBe(200);
          expect(response.json<ErrorBody>().code).toBe('INTERNAL_ERROR');
          expect(JSON.stringify(response.json())).not.toContain('results');

          // 前序项已提交：按真实库内状态断言；后续项零写入。
          const firstAfter = await stateOf(h.appDb, first.userId, first.memberId);
          expect(firstAfter.memberActive).toBe(false);
          expect(firstAfter.activeProjectMembers).toBe(0);
          expect(firstAfter.activeSessions).toBe(0);
          expect(firstAfter.tokenVersion).toBe(firstBefore.tokenVersion + 1);
          expect((await me(h, firstSession)).statusCode).toBe(401);

          expect(await stateOf(h.appDb, second.userId, second.memberId)).toStrictEqual(secondBefore);
          expect((await me(h, secondSession)).statusCode).toBe(200);

          await h.appDb.query('DROP TRIGGER test_f91_6_fail_revoke ON auth_sessions');
          await h.appDb.query('DROP FUNCTION test_f91_6_fail_revoke()');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '路由不冲突：batch-delete 命中本路由，单条 DELETE 与 deactivate 仍可用',
      async () => {
        await withHarness('batch_route_conflict', async (h) => {
          const extra = await seedBatchFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);

          // 若被当成 memberId，POST /platform/users/:memberId 不存在（404），不会 200。
          const batched = await postBatch(h, token, [extra.multiTarget.aMemberId]);
          expect(batched.statusCode).toBe(200);
          expect(batched.json<BatchBody>().results).toStrictEqual([
            { memberId: extra.multiTarget.aMemberId, ok: true },
          ]);

          const deleted = await h.app.inject({
            method: 'DELETE',
            url: `/platform/users/${extra.successTarget.memberId}`,
            headers: authHeaders(token),
          });
          expect(deleted.statusCode).toBe(204);
          const successState = await stateOf(
            h.appDb,
            extra.successTarget.userId,
            extra.successTarget.memberId,
          );
          expect(successState.memberActive).toBe(false);

          const deactivated = await h.app.inject({
            method: 'POST',
            url: `/platform/users/${extra.routeDeactivateTarget.memberId}/deactivate`,
            headers: authHeaders(token),
          });
          expect(deactivated.statusCode).toBe(200);
          const deactivateState = await stateOf(
            h.appDb,
            extra.routeDeactivateTarget.userId,
            extra.routeDeactivateTarget.memberId,
          );
          expect(deactivateState.memberActive).toBe(false);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});