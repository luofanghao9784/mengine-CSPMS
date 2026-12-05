/**
 * F-91-5 平台编辑用户资料与本公司角色（`PATCH /platform/users/:memberId`）集成用例。
 *
 * 覆盖：只改姓名不触碰口令/状态/会话、不改手机号不提交掩码、掩码 400、
 * 证件尾号「不改/清空」与同尾号两人可保存、撞号与创建同一对外错误且无副作用、
 * 公司 A 角色变化不改公司 B、多公司全局资料确认规则、管理员不能借普通行被改资料、
 * 旧资料/旧角色/旧状态 409、组合提交真实状态变化只吊销一次、
 * 公司停用时仍可停用成员关系、已停用关系可只改资料、任一项失败整体回滚、双向权限。
 *
 * 本机没有测试库时由 `registerDatabaseSuite` 明确跳过，不在用例里写 skip。
 * 假数据姓名一律带「（测试）」标记，手机号用 `nextUniqueTestPhone()`。
 */

import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { createDb, type Db } from '../data/db.ts';
import {
  addTenantMember,
  findRoleIdByCode,
} from '../data/tenant-members.ts';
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
import { TENANT_ID_HEADER } from '../permissions/guard.ts';
import {
  ACCESS_TEST_PASSWORD,
  loginToken,
  seedAccessFixture,
  type AccessFixture,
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

interface DetailBody {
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

interface MembershipTarget {
  readonly userId: string;
  readonly phone: string;
  readonly memberId: string;
}

interface MultiMembershipTarget {
  readonly userId: string;
  readonly phone: string;
  readonly aMemberId: string;
  readonly cMemberId: string;
}

interface EditFixture {
  readonly twoCompany: MultiMembershipTarget;
  readonly single: MembershipTarget;
  readonly inactiveMember: MembershipTarget;
  readonly globallyDisabledInactive: MembershipTarget;
  readonly adminElsewhere: MultiMembershipTarget;
  readonly idCardTwinA: MembershipTarget;
  readonly idCardTwinB: MembershipTarget;
  readonly disabledPhoneOwner: { readonly userId: string; readonly phone: string };
  readonly ownerMemberId: string;
  readonly nonOwnerAdminMemberId: string;
  readonly platformAdminMemberId: string;
  readonly externalMemberId: string;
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
  expect(text).not.toMatch(
    /must_change_password|mustChangePassword|is_platform_admin|isPlatformAdmin/iu,
  );
}

interface UserState {
  readonly passwordHash: string;
  readonly displayName: string;
  readonly phone: string;
  readonly idCardLast6: string | null;
  readonly userActive: boolean;
  readonly tokenVersion: number;
  readonly memberActive: boolean;
  readonly roleCode: string | null;
  readonly updatedAt: Date;
  readonly activeSessions: number;
}

async function userStateOf(db: Db, userId: string, memberId: string): Promise<UserState> {
  const user = await db.query<{
    password_hash: string;
    display_name: string;
    phone: string;
    id_card_last6: string | null;
    is_active: boolean;
    token_version: number;
    updated_at: Date;
  }>(
    `SELECT password_hash, display_name, phone, id_card_last6, is_active, token_version, updated_at
     FROM users WHERE id = $1`,
    [userId],
  );
  const member = await db.query<{ is_active: boolean; role_code: string | null }>(
    `SELECT m.is_active, r.code AS role_code
     FROM tenant_members m
     LEFT JOIN roles r ON r.id = m.role_id
     WHERE m.id = $1`,
    [memberId],
  );
  const sessions = await db.query<{ total: number }>(
    'SELECT COUNT(*)::int AS total FROM auth_sessions WHERE user_id = $1 AND revoked_at IS NULL',
    [userId],
  );
  const row = user.rows[0];
  const memberRow = member.rows[0];
  if (row === undefined || memberRow === undefined) {
    throw new Error('测试种子缺少用户或成员行');
  }
  return {
    passwordHash: row.password_hash,
    displayName: row.display_name,
    phone: row.phone,
    idCardLast6: row.id_card_last6,
    userActive: row.is_active,
    tokenVersion: row.token_version,
    memberActive: memberRow.is_active,
    roleCode: memberRow.role_code,
    updatedAt: row.updated_at,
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

async function roleCodeOf(db: Db, memberId: string): Promise<string | null> {
  const result = await db.query<{ role_code: string | null }>(
    `SELECT r.code AS role_code
     FROM tenant_members m
     LEFT JOIN roles r ON r.id = m.role_id
     WHERE m.id = $1`,
    [memberId],
  );
  return result.rows[0]?.role_code ?? null;
}

/** 额外种子：姓名带「（测试）」标记，手机号用测试专用假号助手。 */
async function seedEditFixture(db: Db, fixture: AccessFixture): Promise<EditFixture> {
  const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
  const userRoleId = await findRoleIdByCode(db, 'company_user');
  const adminRoleId = await findRoleIdByCode(db, 'company_admin');
  const aTenantId = fixture.tenantA.tenantId;
  const cTenantId = fixture.tenantC.tenantId;

  const createSingle = async (displayName: string): Promise<MembershipTarget> => {
    const user = await createUser(db, {
      phone: nextUniqueTestPhone(),
      displayName,
      passwordHash,
    });
    const member = await addTenantMember(db, tScope(aTenantId), {
      userId: user.id,
      kind: 'staff',
      roleId: userRoleId,
    });
    return { userId: user.id, phone: user.phone, memberId: member.id };
  };

  const twoCompanyUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-F91-5-双公司（测试）',
    passwordHash,
  });
  const twoCompanyA = await addTenantMember(db, tScope(aTenantId), {
    userId: twoCompanyUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const twoCompanyC = await addTenantMember(db, tScope(cTenantId), {
    userId: twoCompanyUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });

  const single = await createSingle('测试-F91-5-单公司（测试）');

  const inactiveMember = await createSingle('测试-F91-5-停用关系（测试）');
  await db.query('UPDATE tenant_members SET is_active = FALSE WHERE id = $1', [
    inactiveMember.memberId,
  ]);

  const globallyDisabledInactive = await createSingle('测试-F91-5-全局停用（测试）');
  await db.query('UPDATE tenant_members SET is_active = FALSE WHERE id = $1', [
    globallyDisabledInactive.memberId,
  ]);
  await db.query('UPDATE users SET is_active = FALSE WHERE id = $1', [
    globallyDisabledInactive.userId,
  ]);

  // 他公司管理员：A 普通行 + C 公司管理员行，A 行不能借改全局资料。
  const adminElsewhereUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-F91-5-他公司管理员（测试）',
    passwordHash,
  });
  const adminElsewhereA = await addTenantMember(db, tScope(aTenantId), {
    userId: adminElsewhereUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const adminElsewhereC = await addTenantMember(db, tScope(cTenantId), {
    userId: adminElsewhereUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  // addTenantMember 禁止直接写 company_admin，按既有测试做法改成角色变更后再落库。
  await db.query('UPDATE tenant_members SET role_id = $2 WHERE id = $1', [
    adminElsewhereC.id,
    adminRoleId,
  ]);

  const idCardTwinA = await createSingle('测试-F91-5-同尾号甲（测试）');
  const idCardTwinB = await createSingle('测试-F91-5-同尾号乙（测试）');
  await db.query('UPDATE users SET id_card_last6 = $2 WHERE id = $1', [
    idCardTwinA.userId,
    '123456',
  ]);
  await db.query('UPDATE users SET id_card_last6 = $2 WHERE id = $1', [
    idCardTwinB.userId,
    '123456',
  ]);

  // 已停用账号占用的号码：撞号也不能被当成可复用。
  const disabledPhoneUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-F91-5-停用账号（测试）',
    passwordHash,
  });
  await db.query('UPDATE users SET is_active = FALSE WHERE id = $1', [disabledPhoneUser.id]);

  // 受保护目标：A 的非主管理员公司管理员；平台账号兼员工；外部单位成员。
  const nonOwnerAdmin = await createSingle('测试-F91-5-公司管理员（测试）');
  await db.query('UPDATE tenant_members SET role_id = $2 WHERE id = $1', [
    nonOwnerAdmin.memberId,
    adminRoleId,
  ]);
  const platformAdminMember = await addTenantMember(db, tScope(aTenantId), {
    userId: fixture.users.platformAdmin.id,
    kind: 'staff',
    roleId: userRoleId,
  });

  return {
    twoCompany: {
      userId: twoCompanyUser.id,
      phone: twoCompanyUser.phone,
      aMemberId: twoCompanyA.id,
      cMemberId: twoCompanyC.id,
    },
    single,
    inactiveMember,
    globallyDisabledInactive,
    adminElsewhere: {
      userId: adminElsewhereUser.id,
      phone: adminElsewhereUser.phone,
      aMemberId: adminElsewhereA.id,
      cMemberId: adminElsewhereC.id,
    },
    idCardTwinA,
    idCardTwinB,
    disabledPhoneOwner: { userId: disabledPhoneUser.id, phone: disabledPhoneUser.phone },
    ownerMemberId: await memberIdOf(db, aTenantId, fixture.tenantA.ownerUserId),
    nonOwnerAdminMemberId: nonOwnerAdmin.memberId,
    platformAdminMemberId: platformAdminMember.id,
    externalMemberId: fixture.users.extOwner.memberId,
  };
}

describe('F-91-5 平台编辑用户资料与本公司角色', () => {
  registerDatabaseSuite('平台编辑用户', (database: DatabaseSuite) => {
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

    async function me(h: Harness, token: string): Promise<InjectResponse> {
      return h.app.inject({
        method: 'GET',
        url: '/auth/me',
        headers: authHeaders(token),
      });
    }

    async function detailOf(
      h: Harness,
      token: string,
      memberId: string,
    ): Promise<DetailBody> {
      const response = await h.app.inject({
        method: 'GET',
        url: `/platform/users/${memberId}`,
        headers: authHeaders(token),
      });
      expect(response.statusCode).toBe(200);
      return response.json<DetailBody>();
    }

    async function patch(
      h: Harness,
      token: string,
      memberId: string,
      payload: Record<string, unknown>,
    ): Promise<InjectResponse> {
      return h.app.inject({
        method: 'PATCH',
        url: `/platform/users/${memberId}`,
        headers: authHeaders(token),
        payload,
      });
    }

    async function postState(
      h: Harness,
      token: string,
      memberId: string,
      action: 'activate' | 'deactivate',
    ): Promise<InjectResponse> {
      return h.app.inject({
        method: 'POST',
        url: `/platform/users/${memberId}/${action}`,
        headers: authHeaders(token),
      });
    }

    function editBody(
      detail: DetailBody,
      overrides: Record<string, unknown> = {},
    ): Record<string, unknown> {
      return {
        updatedAt: detail.updatedAt,
        rowSnapshot: {
          roleCode: detail.roleCode,
          active: detail.status === 'active',
        },
        ...overrides,
      };
    }

    it(
      '只改姓名：不触碰口令/状态/会话；手机号缺省；尾号不改/清空可区分；同尾号两人可保存',
      async () => {
        await withHarness('edit_name_only', async (h) => {
          const extra = await seedEditFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const target = extra.single;

          // 先登录目标：改姓名不能让既有会话失效，也不能动凭据与状态。
          const targetSession = await loginToken(h.app, target.phone);
          const before = await userStateOf(h.appDb, target.userId, target.memberId);
          expect(before.activeSessions).toBe(1);
          const detailBefore = await detailOf(h, token, target.memberId);

          const renamed = await patch(h, token, target.memberId, editBody(detailBefore, {
            name: '测试-F91-5-改名后（测试）',
          }));
          expect(renamed.statusCode).toBe(200);
          const renamedBody = renamed.json<DetailBody>();
          expect(Object.keys(renamedBody).sort()).toStrictEqual([...DETAIL_KEYS].sort());
          expect(Object.keys(renamedBody.capabilities).sort()).toStrictEqual(
            [...CAPABILITY_KEYS].sort(),
          );
          expect(renamedBody.name).toBe('测试-F91-5-改名后（测试）');
          expect(renamedBody.roleCode).toBe('company_user');
          expect(renamedBody.status).toBe('active');
          expect(renamedBody.memberActive).toBe(true);
          expect(renamedBody.accountDisabled).toBe(false);
          // 未提交手机号：详情仍只有脱敏值，响应不带明文手机号。
          expect(renamedBody.phoneMasked).toBe(detailBefore.phoneMasked);
          expect(renamedBody.phoneMasked).not.toBe(target.phone);
          expect(renamedBody.updatedAt).not.toBe(detailBefore.updatedAt);
          expectNoCredentialFields(renamedBody);

          const after = await userStateOf(h.appDb, target.userId, target.memberId);
          expect(after.displayName).toBe('测试-F91-5-改名后（测试）');
          expect(after.passwordHash).toBe(before.passwordHash);
          expect(after.userActive).toBe(true);
          expect(after.memberActive).toBe(true);
          expect(after.phone).toBe(before.phone);
          expect(after.tokenVersion).toBe(before.tokenVersion);
          expect(after.activeSessions).toBe(1);
          expect((await me(h, targetSession)).statusCode).toBe(200);

          // 证件尾号：先改为六位，再省略提交保持「不改」，最后 null 清空。
          const setCard = await patch(h, token, target.memberId, editBody(renamedBody, {
            idCardLast6: '654321',
          }));
          expect(setCard.statusCode).toBe(200);
          expect(setCard.json<DetailBody>().idCardLast6).toBe('654321');

          const keepCard = await patch(h, token, target.memberId, editBody(
            setCard.json<DetailBody>(),
            { name: '测试-F91-5-尾号不改（测试）' },
          ));
          expect(keepCard.statusCode).toBe(200);
          expect(keepCard.json<DetailBody>().idCardLast6).toBe('654321');

          const clearCard = await patch(h, token, target.memberId, editBody(
            keepCard.json<DetailBody>(),
            { idCardLast6: null },
          ));
          expect(clearCard.statusCode).toBe(200);
          expect(clearCard.json<DetailBody>().idCardLast6).toBeNull();
          expect(
            (await userStateOf(h.appDb, target.userId, target.memberId)).idCardLast6,
          ).toBeNull();

          // 同尾号两人可保存：证件尾号不做全局唯一。
          const twinADetail = await detailOf(h, token, extra.idCardTwinA.memberId);
          const twinBDetail = await detailOf(h, token, extra.idCardTwinB.memberId);
          const twinA = await patch(h, token, extra.idCardTwinA.memberId, editBody(twinADetail, {
            idCardLast6: '112233',
            acknowledgeGlobalEffect: true,
          }));
          expect(twinA.statusCode).toBe(200);
          const twinB = await patch(h, token, extra.idCardTwinB.memberId, editBody(twinBDetail, {
            idCardLast6: '112233',
            acknowledgeGlobalEffect: true,
          }));
          expect(twinB.statusCode).toBe(200);
          expect(twinA.json<DetailBody>().idCardLast6).toBe('112233');
          expect(twinB.json<DetailBody>().idCardLast6).toBe('112233');
          expectNoCredentialFields(twinA.json<DetailBody>());

          // 日志不得出现口令、摘要字段名或用完整目标手机号。
          const logs = h.logs.join('').replaceAll('"authFailureCode":"TOKEN_VERSION_MISMATCH"', '');
          expect(logs).not.toContain(ACCESS_TEST_PASSWORD);
          expect(logs).not.toContain(target.phone);
          expect(findSensitiveLogLeak(logs), '日志不得含凭据字段名或口令摘要').toBeNull();
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '请求体严格校验：掩码手机号/口令/所属公司/平台标记/owner 400；缺版本或快照 400；非 UUID 400',
      async () => {
        await withHarness('edit_validation', async (h) => {
          const extra = await seedEditFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const target = extra.single;
          const detail = await detailOf(h, token, target.memberId);
          const before = await userStateOf(h.appDb, target.userId, target.memberId);

          const phone = nextUniqueTestPhone();
          const masked = `${phone.slice(0, 3)}****${phone.slice(-4)}`;
          const invalidBodies: Record<string, Record<string, unknown>> = {
            掩码手机号: editBody(detail, { phone: masked }),
            口令字段: editBody(detail, { password: '测试-不该接收的口令' }),
            临时口令: editBody(detail, { temporaryPassword: '测试-不该接收的口令' }),
            所属公司: editBody(detail, {
              tenantId: h.fixture.tenantC.tenantId,
            }),
            平台标记: editBody(detail, { isPlatformAdmin: true }),
            owner: editBody(detail, { isOwner: true }),
            管理员角色: editBody(detail, { roleCode: 'company_admin' }),
            空白姓名: editBody(detail, { name: '   ' }),
            无任何可编辑字段: editBody(detail, { acknowledgeGlobalEffect: true }),
          };
          for (const [label, body] of Object.entries(invalidBodies)) {
            const response = await patch(h, token, target.memberId, body);
            expect(response.statusCode, label).toBe(400);
            expect(response.json<ErrorBody>().code, label).toBe('INVALID_REQUEST');
          }
          // 与创建一致的空姓名文案（PC-48 B4）。
          const blankName = await patch(h, token, target.memberId, editBody(detail, { name: ' ' }));
          expect(blankName.statusCode).toBe(400);
          expect(blankName.json<ErrorBody>().message).toBe('用户添加失败,真实姓名未输入！');

          const noUpdatedAt = editBody(detail);
          delete noUpdatedAt.updatedAt;
          expect((await patch(h, token, target.memberId, noUpdatedAt)).statusCode).toBe(400);

          const noSnapshot = editBody(detail);
          delete noSnapshot.rowSnapshot;
          expect((await patch(h, token, target.memberId, noSnapshot)).statusCode).toBe(400);

          expect(
            (await patch(
              h,
              token,
              target.memberId,
              editBody(detail, { rowSnapshot: { roleCode: 'company_user' } }),
            )).statusCode,
          ).toBe(400);

          const notUuid = await patch(h, token, 'not-a-uuid', editBody(detail, {
            name: '测试-F91-5-非法ID（测试）',
          }));
          expect(notUuid.statusCode).toBe(400);
          expect(notUuid.json<ErrorBody>().code).toBe('INVALID_REQUEST');

          expect(await userStateOf(h.appDb, target.userId, target.memberId)).toStrictEqual(before);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '撞号：平台账号/他公司账号/停用账号同号与创建同一对外错误；无副作用；换新号成功',
      async () => {
        await withHarness('edit_phone_conflict', async (h) => {
          const extra = await seedEditFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const target = extra.single;
          const targetSession = await loginToken(h.app, target.phone);
          const before = await userStateOf(h.appDb, target.userId, target.memberId);
          const detail = await detailOf(h, token, target.memberId);

          const occupiedPhones = [
            { label: '平台账号', phone: h.fixture.users.platformAdmin.phone },
            { label: '他公司账号', phone: h.fixture.users.otherTenantAdmin.phone },
            { label: '停用账号', phone: extra.disabledPhoneOwner.phone },
          ];

          for (const occupied of occupiedPhones) {
            const response = await patch(h, token, target.memberId, editBody(detail, {
              name: '测试-F91-5-撞号改名（测试）',
              phone: occupied.phone,
            }));
            expect(response.statusCode, occupied.label).toBe(409);
            expect(response.json<ErrorBody>().code, occupied.label).toBe('MEMBER_PHONE_EXISTS');
            expect(response.json<ErrorBody>().message, occupied.label).toBe('手机号已存在');
            // 不泄露占用方姓名、公司或 ID。
            const text = response.body;
            expect(text, occupied.label).not.toContain(h.fixture.tenantA.tenantName);
            expect(text, occupied.label).not.toContain(h.fixture.users.platformAdmin.phone);
            expect(await userStateOf(h.appDb, target.userId, target.memberId)).toStrictEqual(before);
          }

          expect((await me(h, targetSession)).statusCode).toBe(200);
          expect(before.displayName).toBe('测试-F91-5-单公司（测试）');

          // 换一个未被占用的假号码成功，说明同一接口正常可写。
          const freshPhone = nextUniqueTestPhone();
          const changed = await patch(h, token, target.memberId, editBody(detail, {
            phone: freshPhone,
          }));
          expect(changed.statusCode).toBe(200);
          const changedBody = changed.json<DetailBody>();
          expect(changedBody.phoneMasked).not.toBe(detail.phoneMasked);
          expect(changedBody.phoneMasked).not.toBe(freshPhone);
          const after = await userStateOf(h.appDb, target.userId, target.memberId);
          expect(after.phone).toBe(freshPhone);
          expect(after.tokenVersion).toBe(before.tokenVersion);
          expect((await me(h, targetSession)).statusCode).toBe(200);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '多公司：A 角色变化不改 B；全局资料无确认 409 零写入，带确认成功；角色/状态不需要确认',
      async () => {
        await withHarness('edit_multi_company', async (h) => {
          const extra = await seedEditFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const target = extra.twoCompany;
          const targetSession = await loginToken(h.app, target.phone);
          const before = await userStateOf(h.appDb, target.userId, target.aMemberId);

          const aDetail = await detailOf(h, token, target.aMemberId);
          expect(aDetail.companyCount).toBe(2);
          const roleChanged = await patch(h, token, target.aMemberId, editBody(aDetail, {
            roleCode: 'company_readonly',
          }));
          expect(roleChanged.statusCode).toBe(200);
          expect(roleChanged.json<DetailBody>().roleCode).toBe('company_readonly');
          expect(await roleCodeOf(h.appDb, target.aMemberId)).toBe('company_readonly');
          expect(await roleCodeOf(h.appDb, target.cMemberId)).toBe('company_user');
          // 只改角色不触碰会话。
          const afterRole = await userStateOf(h.appDb, target.userId, target.aMemberId);
          expect(afterRole.tokenVersion).toBe(before.tokenVersion);
          expect(afterRole.activeSessions).toBe(1);
          expect((await me(h, targetSession)).statusCode).toBe(200);

          const afterRoleDetail = roleChanged.json<DetailBody>();
          const withoutAck = await patch(h, token, target.aMemberId, editBody(afterRoleDetail, {
            name: '测试-F91-5-多公司改名（测试）',
          }));
          expect(withoutAck.statusCode).toBe(409);
          expect(withoutAck.json<ErrorBody>().code).toBe('MEMBER_UPDATE_CONFLICT');
          expect(withoutAck.json<ErrorBody>().message).toBe(
            '该用户属于多个公司，修改全局资料需确认后重试',
          );
          const stillOriginal = await userStateOf(h.appDb, target.userId, target.aMemberId);
          expect(stillOriginal.displayName).toBe('测试-F91-5-双公司（测试）');
          expect((await me(h, targetSession)).statusCode).toBe(200);

          const withAck = await patch(h, token, target.aMemberId, editBody(afterRoleDetail, {
            name: '测试-F91-5-多公司改名（测试）',
            acknowledgeGlobalEffect: true,
          }));
          expect(withAck.statusCode).toBe(200);
          expect(withAck.json<DetailBody>().name).toBe('测试-F91-5-多公司改名（测试）');
          const globalAfter = await userStateOf(h.appDb, target.userId, target.aMemberId);
          expect(globalAfter.displayName).toBe('测试-F91-5-多公司改名（测试）');
          expect(globalAfter.tokenVersion).toBe(before.tokenVersion);
          expect((await me(h, targetSession)).statusCode).toBe(200);

          // 另一公司详情也看到全局资料变化，但角色仍是原来的 company_user。
          const cDetail = await detailOf(h, token, target.cMemberId);
          expect(cDetail.name).toBe('测试-F91-5-多公司改名（测试）');
          expect(cDetail.roleCode).toBe('company_user');

          // 只改状态（停用 A 关系）不需要全局资料确认。
          const deactivateWithoutAck = await patch(h, token, target.aMemberId, editBody(
            withAck.json<DetailBody>(),
            { active: false },
          ));
          expect(deactivateWithoutAck.statusCode).toBe(200);
          expect(deactivateWithoutAck.json<DetailBody>().status).toBe('inactive');
          expect(await roleCodeOf(h.appDb, target.cMemberId)).toBe('company_user');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '他公司管理员：普通行不能借改手机号/姓名，403 零写入；只改本公司角色仍允许',
      async () => {
        await withHarness('edit_admin_elsewhere', async (h) => {
          const extra = await seedEditFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const target = extra.adminElsewhere;
          const targetSession = await loginToken(h.app, target.phone);
          const before = await userStateOf(h.appDb, target.userId, target.aMemberId);
          const detail = await detailOf(h, token, target.aMemberId);
          // 普通行能力位：可编辑、不可改全局资料。
          expect(detail.capabilities.canEdit).toBe(true);
          expect(detail.capabilities.canEditGlobalProfile).toBe(false);

          for (const body of [
            editBody(detail, { phone: nextUniqueTestPhone() }),
            editBody(detail, { name: '测试-F91-5-越权改名（测试）' }),
            editBody(detail, { idCardLast6: '999999' }),
          ]) {
            const denied = await patch(h, token, target.aMemberId, body);
            expect(denied.statusCode).toBe(403);
            expect(denied.json<ErrorBody>().code).toBe('FORBIDDEN');
            expect(denied.json<ErrorBody>().message).toBe('无权操作');
          }
          expect(await userStateOf(h.appDb, target.userId, target.aMemberId)).toStrictEqual(before);
          expect((await me(h, targetSession)).statusCode).toBe(200);
          expect(await roleCodeOf(h.appDb, target.cMemberId)).toBe('company_admin');

          // 只改 A 的角色不触碰全局资料，也不改 C 的管理员角色。
          const roleChanged = await patch(h, token, target.aMemberId, editBody(detail, {
            roleCode: 'company_readonly',
          }));
          expect(roleChanged.statusCode).toBe(200);
          expect(await roleCodeOf(h.appDb, target.aMemberId)).toBe('company_readonly');
          expect(await roleCodeOf(h.appDb, target.cMemberId)).toBe('company_admin');
          expect(
            (await userStateOf(h.appDb, target.userId, target.aMemberId)).displayName,
          ).toBe(before.displayName);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '受保护与名册外目标：管理员行 403、平台账号/外部/不存在 404，全部零写入',
      async () => {
        await withHarness('edit_roster_targets', async (h) => {
          const extra = await seedEditFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const detail = await detailOf(h, token, extra.single.memberId);

          const adminStates = [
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
          ];
          const before = new Map<string, UserState>();
          for (const admin of adminStates) {
            before.set(admin.memberId, await userStateOf(h.appDb, admin.userId, admin.memberId));
            const response = await patch(h, token, admin.memberId, editBody(detail, {
              name: '测试-F91-5-管理员改名（测试）',
            }));
            expect(response.statusCode, admin.label).toBe(403);
            expect(response.json<ErrorBody>().message, admin.label).toBe('无权操作');
          }
          for (const admin of adminStates) {
            expect(
              await userStateOf(h.appDb, admin.userId, admin.memberId),
              admin.label,
            ).toStrictEqual(before.get(admin.memberId));
          }

          const outsiders = [
            { memberId: extra.platformAdminMemberId, label: '平台账号兼员工' },
            { memberId: extra.externalMemberId, label: '外部单位成员' },
            { memberId: '00000000-0000-4000-8000-000000000000', label: '不存在' },
          ];
          const platformStateBefore = await userStateOf(
            h.appDb,
            h.fixture.users.platformAdmin.id,
            extra.platformAdminMemberId,
          );
          const externalStateBefore = await userStateOf(
            h.appDb,
            h.fixture.users.extOwner.id,
            extra.externalMemberId,
          );
          for (const outsider of outsiders) {
            const response = await patch(h, token, outsider.memberId, editBody(detail, {
              name: '测试-F91-5-名册外（测试）',
            }));
            expect(response.statusCode, outsider.label).toBe(404);
            expect(response.json<ErrorBody>().code, outsider.label).toBe('NOT_FOUND');
            expect(response.json<ErrorBody>().message, outsider.label).toBe('成员不存在');
          }
          expect(
            await userStateOf(
              h.appDb,
              h.fixture.users.platformAdmin.id,
              extra.platformAdminMemberId,
            ),
          ).toStrictEqual(platformStateBefore);
          expect(
            await userStateOf(h.appDb, h.fixture.users.extOwner.id, extra.externalMemberId),
          ).toStrictEqual(externalStateBefore);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '并发校验：旧资料版本/旧角色/旧状态一律 409「请刷新」且不覆盖新值',
      async () => {
        await withHarness('edit_conflicts', async (h) => {
          const extra = await seedEditFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const target = extra.single;
          const initialDetail = await detailOf(h, token, target.memberId);

          const first = await patch(h, token, target.memberId, editBody(initialDetail, {
            name: '测试-F91-5-第一次改名（测试）',
          }));
          expect(first.statusCode).toBe(200);
          const firstBody = first.json<DetailBody>();

          // 旧资料版本：拿第一次之前的 updatedAt 再提交。
          const staleVersion = await patch(h, token, target.memberId, editBody(initialDetail, {
            name: '测试-F91-5-旧版本覆盖（测试）',
          }));
          expect(staleVersion.statusCode).toBe(409);
          expect(staleVersion.json<ErrorBody>().code).toBe('MEMBER_UPDATE_CONFLICT');
          expect(staleVersion.json<ErrorBody>().message).toBe('请刷新');
          expect(
            (await userStateOf(h.appDb, target.userId, target.memberId)).displayName,
          ).toBe('测试-F91-5-第一次改名（测试）');

          // 旧角色：先改角色（不推进用户资料版本），再用旧角色快照提交。
          const roleDetail = await detailOf(h, token, target.memberId);
          expect(roleDetail.roleCode).toBe('company_user');
          const roleEdit = await patch(h, token, target.memberId, editBody(roleDetail, {
            roleCode: 'company_readonly',
          }));
          expect(roleEdit.statusCode).toBe(200);
          const staleRole = await patch(h, token, target.memberId, editBody(roleDetail, {
            name: '测试-F91-5-旧角色覆盖（测试）',
          }));
          expect(staleRole.statusCode).toBe(409);
          expect(staleRole.json<ErrorBody>().message).toBe('请刷新');
          expect(await roleCodeOf(h.appDb, target.memberId)).toBe('company_readonly');
          expect(
            (await userStateOf(h.appDb, target.userId, target.memberId)).displayName,
          ).toBe(firstBody.name);

          // 旧状态：用 #272 停用后，旧快照里的 active=true 立即过期。
          const statusDetail = await detailOf(h, token, target.memberId);
          expect(statusDetail.status).toBe('active');
          const deactivated = await postState(h, token, target.memberId, 'deactivate');
          expect(deactivated.statusCode).toBe(200);
          const staleStatus = await patch(h, token, target.memberId, editBody(statusDetail, {
            name: '测试-F91-5-旧状态覆盖（测试）',
          }));
          expect(staleStatus.statusCode).toBe(409);
          expect(staleStatus.json<ErrorBody>().message).toBe('请刷新');
          expect(
            (await userStateOf(h.appDb, target.userId, target.memberId)).displayName,
          ).toBe(firstBody.name);

          // 409 不泄露当前版本值。
          const text = staleVersion.body;
          expect(text).not.toContain(roleDetail.updatedAt);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '组合提交：改名+改角色+改状态成功且只在状态真实变化时吊销一次；active 不变不吊销',
      async () => {
        await withHarness('edit_combined', async (h) => {
          const extra = await seedEditFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);

          const target = extra.single;
          const sessionA = await loginToken(h.app, target.phone);
          const sessionB = await loginToken(h.app, target.phone);
          expect((await me(h, sessionA)).statusCode).toBe(200);
          const before = await userStateOf(h.appDb, target.userId, target.memberId);
          expect(before.activeSessions).toBe(2);
          const detail = await detailOf(h, token, target.memberId);

          const combined = await patch(h, token, target.memberId, editBody(detail, {
            name: '测试-F91-5-组合改名（测试）',
            roleCode: 'company_special',
            active: false,
          }));
          expect(combined.statusCode).toBe(200);
          const combinedBody = combined.json<DetailBody>();
          expect(combinedBody.name).toBe('测试-F91-5-组合改名（测试）');
          expect(combinedBody.roleCode).toBe('company_special');
          expect(combinedBody.status).toBe('inactive');
          expect(combinedBody.accountDisabled).toBe(true);
          expectNoCredentialFields(combinedBody);

          const after = await userStateOf(h.appDb, target.userId, target.memberId);
          expect(after.displayName).toBe('测试-F91-5-组合改名（测试）');
          expect(after.roleCode).toBe('company_special');
          expect(after.memberActive).toBe(false);
          expect(after.userActive).toBe(false);
          expect(after.activeSessions).toBe(0);
          // 真实状态变化只吊销一次、只递增一次版本。
          expect(after.tokenVersion).toBe(before.tokenVersion + 1);
          expect((await me(h, sessionA)).statusCode).toBe(401);
          expect((await me(h, sessionB)).statusCode).toBe(401);

          // active 与当前相同：不调用启停、不吊销、不递增版本。
          const untouched = extra.idCardTwinA;
          const untouchedSession = await loginToken(h.app, untouched.phone);
          const untouchedBefore = await userStateOf(h.appDb, untouched.userId, untouched.memberId);
          const untouchedDetail = await detailOf(h, token, untouched.memberId);
          const sameActive = await patch(h, token, untouched.memberId, editBody(untouchedDetail, {
            name: '测试-F91-5-状态不变（测试）',
            active: true,
          }));
          expect(sameActive.statusCode).toBe(200);
          expect(sameActive.json<DetailBody>().status).toBe('active');
          const untouchedAfter = await userStateOf(h.appDb, untouched.userId, untouched.memberId);
          expect(untouchedAfter.displayName).toBe('测试-F91-5-状态不变（测试）');
          expect(untouchedAfter.tokenVersion).toBe(untouchedBefore.tokenVersion);
          expect(untouchedAfter.activeSessions).toBe(1);
          expect((await me(h, untouchedSession)).statusCode).toBe(200);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '公司停用时改名并停用成员关系，公司恢复后关系仍停用',
      async () => {
        await withHarness('edit_disabled_tenant', async (h) => {
          const { twoCompany: target } = await seedEditFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const tenantId = h.fixture.tenantA.tenantId;
          const name = '（测试）F91-5-公司停用时改名';

          // 只停用公司 A；公司 C 的可用归属让全局账号保持启用。
          await h.appDb.query('UPDATE tenants SET is_active = FALSE WHERE id = $1', [tenantId]);
          const before = await detailOf(h, token, target.aMemberId);
          expect(before.status).toBe('inactive');
          expect(before.memberActive).toBe(true);

          const response = await patch(h, token, target.aMemberId, editBody(before, {
            name,
            active: false,
            acknowledgeGlobalEffect: true,
          }));
          expect(response.statusCode).toBe(200);
          const saved = response.json<DetailBody>();
          expect(saved.name).toBe(name);
          expect(saved.memberActive).toBe(false);
          expect(saved.accountDisabled).toBe(false);

          const after = await userStateOf(h.appDb, target.userId, target.aMemberId);
          expect(after.displayName).toBe(name);
          expect(after.memberActive).toBe(false);

          await h.appDb.query('UPDATE tenants SET is_active = TRUE WHERE id = $1', [tenantId]);
          const restored = await detailOf(h, token, target.aMemberId);
          expect(restored.memberActive).toBe(false);
          expect(restored.status).toBe('inactive');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '成员关系已停用时改名成功，重复提交 active:false 不触发停用',
      async () => {
        await withHarness('edit_inactive_member', async (h) => {
          const { inactiveMember: target } = await seedEditFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const name = '（测试）F91-5-已停用关系改名';
          const before = await userStateOf(h.appDb, target.userId, target.memberId);
          expect(before.memberActive).toBe(false);
          expect(before.userActive).toBe(true);
          const detail = await detailOf(h, token, target.memberId);

          const response = await patch(h, token, target.memberId, editBody(detail, {
            name,
            active: false,
          }));
          expect(response.statusCode).toBe(200);
          const saved = response.json<DetailBody>();
          expect(saved.name).toBe(name);
          expect(saved.memberActive).toBe(false);
          expect(saved.status).toBe('inactive');

          const after = await userStateOf(h.appDb, target.userId, target.memberId);
          expect(after.displayName).toBe(name);
          expect(after.memberActive).toBe(false);
          expect(after.userActive).toBe(true);
          expect(after.tokenVersion).toBe(before.tokenVersion);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '中途失败整体回滚：撞号、启停被拒、吊销失败都不留半状态且不吊销既有会话',
      async () => {
        await withHarness('edit_rollback', async (h) => {
          const extra = await seedEditFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);

          // ① 撞号发生在改名/改角色/改状态组合提交里：全部不生效。
          const collisionTarget = extra.twoCompany;
          const collisionSession = await loginToken(h.app, collisionTarget.phone);
          const collisionBefore = await userStateOf(
            h.appDb,
            collisionTarget.userId,
            collisionTarget.aMemberId,
          );
          const collisionDetail = await detailOf(h, token, collisionTarget.aMemberId);
          const collision = await patch(h, token, collisionTarget.aMemberId, editBody(
            collisionDetail,
            {
              name: '测试-F91-5-撞号组合（测试）',
              roleCode: 'company_readonly',
              active: false,
              phone: h.fixture.users.platformAdmin.phone,
              acknowledgeGlobalEffect: true,
            },
          ));
          expect(collision.statusCode).toBe(409);
          expect(collision.json<ErrorBody>().code).toBe('MEMBER_PHONE_EXISTS');
          expect(
            await userStateOf(h.appDb, collisionTarget.userId, collisionTarget.aMemberId),
          ).toStrictEqual(collisionBefore);
          expect(await roleCodeOf(h.appDb, collisionTarget.cMemberId)).toBe('company_user');
          expect((await me(h, collisionSession)).statusCode).toBe(200);

          // ② 启停被拒：账号被全局停用且成员关系停用，请求启用需确认；编辑接口无确认位，409 回滚。
          const rejectedTarget = extra.globallyDisabledInactive;
          const rejectedBefore = await userStateOf(
            h.appDb,
            rejectedTarget.userId,
            rejectedTarget.memberId,
          );
          const rejectedDetail = await detailOf(h, token, rejectedTarget.memberId);
          expect(rejectedDetail.status).toBe('inactive');
          const rejected = await patch(h, token, rejectedTarget.memberId, editBody(
            rejectedDetail,
            {
              name: '测试-F91-5-启停被拒（测试）',
              roleCode: 'company_special',
              active: true,
            },
          ));
          expect(rejected.statusCode).toBe(409);
          expect(rejected.json<ErrorBody>().code).toBe('ACCOUNT_DISABLED');
          expect(
            await userStateOf(h.appDb, rejectedTarget.userId, rejectedTarget.memberId),
          ).toStrictEqual(rejectedBefore);

          // ③ 状态写入后的吊销失败：资料、角色、成员状态、账号、版本、会话全部回滚。
          const rollbackTarget = extra.inactiveMember;
          // 先启用成员关系（账号仍启用），构造一次真实状态转换；启停本身会吊销旧会话，
          // 因此会话必须在启用之后再登录。
          const enabled = await postState(h, token, rollbackTarget.memberId, 'activate');
          expect(enabled.statusCode).toBe(200);
          const rollbackSession = await loginToken(h.app, rollbackTarget.phone);
          const rollbackDetail = await detailOf(h, token, rollbackTarget.memberId);
          expect(rollbackDetail.status).toBe('active');
          const rollbackBefore = await userStateOf(
            h.appDb,
            rollbackTarget.userId,
            rollbackTarget.memberId,
          );
          expect(rollbackBefore.activeSessions).toBe(1);

          await h.appDb.query(`
            CREATE FUNCTION test_f91_5_fail_revoke() RETURNS trigger AS $$
            BEGIN
              IF NEW.user_id = '${rollbackTarget.userId}'::uuid THEN
                RAISE EXCEPTION '测试-F91-5-强制吊销失败';
              END IF;
              RETURN NEW;
            END;
            $$ LANGUAGE plpgsql
          `);
          await h.appDb.query(`
            CREATE TRIGGER test_f91_5_fail_revoke
            BEFORE UPDATE ON auth_sessions
            FOR EACH ROW EXECUTE FUNCTION test_f91_5_fail_revoke()
          `);

          const failed = await patch(h, token, rollbackTarget.memberId, editBody(
            rollbackDetail,
            {
              name: '测试-F91-5-吊销失败（测试）',
              roleCode: 'company_readonly',
              active: false,
            },
          ));
          expect(failed.statusCode).toBe(500);
          expect(failed.json<ErrorBody>().code).toBe('INTERNAL_ERROR');
          expect(
            await userStateOf(h.appDb, rollbackTarget.userId, rollbackTarget.memberId),
          ).toStrictEqual(rollbackBefore);
          expect((await me(h, rollbackSession)).statusCode).toBe(200);

          await h.appDb.query('DROP TRIGGER test_f91_5_fail_revoke ON auth_sessions');
          await h.appDb.query('DROP FUNCTION test_f91_5_fail_revoke()');

          const retried = await patch(h, token, rollbackTarget.memberId, editBody(
            rollbackDetail,
            {
              name: '测试-F91-5-吊销失败（测试）',
              roleCode: 'company_readonly',
              active: false,
            },
          ));
          expect(retried.statusCode).toBe(200);
          expect((await me(h, rollbackSession)).statusCode).toBe(401);
          const retriedAfter = await userStateOf(
            h.appDb,
            rollbackTarget.userId,
            rollbackTarget.memberId,
          );
          expect(retriedAfter.displayName).toBe('测试-F91-5-吊销失败（测试）');
          expect(retriedAfter.roleCode).toBe('company_readonly');
          expect(retriedAfter.memberActive).toBe(false);
          expect(retriedAfter.tokenVersion).toBe(rollbackBefore.tokenVersion + 1);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '双向权限：未登录 401；公司管理员/特殊/普通/只读/外部带公司头仍 403；被拒方零写入',
      async () => {
        await withHarness('edit_auth', async (h) => {
          const extra = await seedEditFixture(h.appDb, h.fixture);
          const target = extra.single;
          const targetSession = await loginToken(h.app, target.phone);
          const before = await userStateOf(h.appDb, target.userId, target.memberId);
          const detail = await detailOf(
            h,
            await loginToken(h.app, h.fixture.users.platformAdmin.phone),
            target.memberId,
          );

          const anonymous = await h.app.inject({
            method: 'PATCH',
            url: `/platform/users/${target.memberId}`,
            payload: editBody(detail, { name: '测试-F91-5-匿名改名（测试）' }),
          });
          expect(anonymous.statusCode).toBe(401);

          const deniedPhones = {
            companyAdmin: h.fixture.tenantA.ownerPhone,
            specialUser: h.fixture.users.specialUser.phone,
            plainUser: h.fixture.users.plainUser.phone,
            readonlyInspector: h.fixture.users.readonlyInspector.phone,
            externalContractor: h.fixture.users.extContractor.phone,
          } as const;
          for (const [label, phone] of Object.entries(deniedPhones)) {
            const deniedToken = await loginToken(h.app, phone);
            const denied = await h.app.inject({
              method: 'PATCH',
              url: `/platform/users/${target.memberId}`,
              headers: authHeaders(deniedToken, h.fixture.tenantA.tenantId),
              payload: editBody(detail, {
                name: '测试-F91-5-越权改名（测试）',
                acknowledgeGlobalEffect: true,
              }),
            });
            expect(denied.statusCode, label).toBe(403);
            expect(denied.json<ErrorBody>().code, label).toBe('FORBIDDEN');
          }

          expect(await userStateOf(h.appDb, target.userId, target.memberId)).toStrictEqual(before);
          expect((await me(h, targetSession)).statusCode).toBe(200);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});
