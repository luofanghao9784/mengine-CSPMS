/**
 * F-91-1 平台级「全系统用户管理」只读接口集成用例。
 *
 * 覆盖：跨公司成员关系成行、同名异人、同人两公司、停用成员/用户/公司、
 * 公司管理员与主管理员行、姓名 `%`/`_` 字面匹配、total 与筛选同范围、
 * 翻页不重不漏、平台账号与外部成员排除、字段白名单、双向权限与统一 404。
 *
 * 本机没有测试库时由 `registerDatabaseSuite` 明确跳过，不在用例里写 skip。
 */

import { redactPhone } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { createDb, type Db } from '../data/db.ts';
import { addTenantMember, findRoleIdByCode } from '../data/tenant-members.ts';
import { createTenant } from '../data/tenants.ts';
import { tScope } from '../data/test-scope.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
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

interface ItemBody {
  readonly memberId: string;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly name: string;
  readonly phoneMasked: string;
  readonly roleCode: string;
  readonly roleName: string;
  readonly isOwner: boolean;
  readonly status: 'active' | 'inactive';
  readonly createdAt: string;
  readonly capabilities: {
    readonly canEdit: boolean;
    readonly canEditGlobalProfile: boolean;
    readonly canToggle: boolean;
    readonly canDelete: boolean;
    readonly canResetPassword: boolean;
  };
}

interface DetailBody extends ItemBody {
  readonly memberActive: boolean;
  readonly idCardLast6: string | null;
  readonly updatedAt: string;
  readonly companyCount: number;
}

interface ListBody {
  readonly items: readonly ItemBody[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

interface ErrorBody {
  readonly code: string;
  readonly message: string;
}

const LIST_ITEM_KEYS = [
  'memberId',
  'tenantId',
  'tenantName',
  'name',
  'phoneMasked',
  'roleCode',
  'roleName',
  'isOwner',
  'status',
  'createdAt',
  'capabilities',
] as const;

const CAPABILITY_KEYS = [
  'canEdit',
  'canEditGlobalProfile',
  'canToggle',
  'canDelete',
  'canResetPassword',
] as const;

const DETAIL_KEYS = [
  ...LIST_ITEM_KEYS,
  'memberActive',
  'idCardLast6',
  'updatedAt',
  'companyCount',
] as const;

interface ExtraFixture {
  readonly sameName: {
    readonly firstMemberId: string;
    readonly secondMemberId: string;
    readonly firstPhone: string;
    readonly secondPhone: string;
  };
  readonly literalPercent: { readonly memberId: string; readonly name: string };
  readonly literalUnderscore: { readonly memberId: string; readonly name: string };
  readonly inactiveMember: { readonly memberId: string };
  readonly inactiveUser: { readonly memberId: string };
  readonly inactiveTenant: { readonly memberId: string };
  readonly nonOwnerAdmin: { readonly memberId: string };
  readonly adminElsewhere: {
    readonly tenantAMemberId: string;
    readonly tenantBMemberId: string;
  };
  readonly platformAdminMemberId: string;
  readonly ownerMemberId: string;
  readonly multiTenantAMemberId: string;
}

/** 额外种子：只用于 F-91-1 用例，名称一律带「测试」标记。 */
async function seedExtraFixture(db: Db, fixture: AccessFixture): Promise<ExtraFixture> {
  const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
  const userRoleId = await findRoleIdByCode(db, 'company_user');
  const adminRoleId = await findRoleIdByCode(db, 'company_admin');
  const tenantAId = fixture.tenantA.tenantId;

  const createStaff = async (
    displayName: string,
    tenantId: string,
    roleId: string,
    options: { readonly phone?: string; readonly isActive?: boolean } = {},
  ) => {
    const user = await createUser(db, {
      phone: options.phone ?? nextUniqueTestPhone(),
      displayName,
      passwordHash,
    });
    const member = await addTenantMember(db, tScope(tenantId), {
      userId: user.id,
      kind: 'staff',
      roleId,
      isActive: options.isActive,
    });
    return { user, member };
  };

  // 同名异人：两个不同用户、同一公司、同一个姓名。
  const sameNameText = '测试-F91-1-同名（测试）';
  const sameFirst = await createStaff(sameNameText, tenantAId, userRoleId);
  const sameSecond = await createStaff(sameNameText, tenantAId, userRoleId);

  const percent = await createStaff('测试-F91-1-百分号%（测试）', tenantAId, userRoleId);
  const underscore = await createStaff('测试-F91-1-下划线_（测试）', tenantAId, userRoleId);

  const inactiveMember = await createStaff(
    '测试-F91-1-停用成员（测试）',
    tenantAId,
    userRoleId,
    { isActive: false },
  );
  const inactiveUser = await createStaff('测试-F91-1-停用用户（测试）', tenantAId, userRoleId);
  await db.query(`UPDATE users SET is_active = FALSE WHERE id = $1`, [inactiveUser.user.id]);

  const disabledTenant = await createTenant(db, `测试-F91-1-停用公司（测试）-${Date.now()}`);
  await db.query(`UPDATE tenants SET is_active = FALSE WHERE id = $1`, [disabledTenant.id]);
  const inactiveTenant = await createStaff(
    '测试-F91-1-停用公司员工（测试）',
    disabledTenant.id,
    userRoleId,
  );

  // 非主管理员的公司管理员行：先按普通角色入册，再改为 company_admin（触发器只要求角色 scope=tenant）。
  const nonOwnerAdmin = await createStaff('测试-F91-1-公司管理员（测试）', tenantAId, userRoleId);
  await db.query(`UPDATE tenant_members SET role_id = $2 WHERE id = $1`, [
    nonOwnerAdmin.member.id,
    adminRoleId,
  ]);

  // 同一用户：在甲是普通员工，在乙是公司管理员（非主管理员）→ 甲行不能改全局资料。
  const crossAdminUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-F91-1-跨公司管理员（测试）',
    passwordHash,
  });
  const adminElsewhereA = await addTenantMember(db, tScope(tenantAId), {
    userId: crossAdminUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  const adminElsewhereB = await addTenantMember(db, tScope(fixture.tenantB.tenantId), {
    userId: crossAdminUser.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  await db.query(`UPDATE tenant_members SET role_id = $2 WHERE id = $1`, [
    adminElsewhereB.id,
    adminRoleId,
  ]);

  // 平台账号兼任员工：该行必须从列表和详情中排除。
  const platformMember = await addTenantMember(db, tScope(tenantAId), {
    userId: fixture.users.platformAdmin.id,
    kind: 'staff',
    roleId: userRoleId,
  });

  // 证件尾号与资料版本用于详情断言；主管理员行仍应可读。
  await db.query(`UPDATE users SET id_card_last6 = '654321' WHERE id = $1`, [
    fixture.tenantA.ownerUserId,
  ]);
  const ownerMember = await db.query<{ id: string }>(
    `SELECT id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
    [tenantAId, fixture.tenantA.ownerUserId],
  );
  const multiMember = await db.query<{ id: string }>(
    `SELECT id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
    [tenantAId, fixture.users.multi.id],
  );
  const ownerMemberId = ownerMember.rows[0]?.id;
  const multiTenantAMemberId = multiMember.rows[0]?.id;
  if (ownerMemberId === undefined || multiTenantAMemberId === undefined) {
    throw new Error('测试种子缺少成员行');
  }

  return {
    sameName: {
      firstMemberId: sameFirst.member.id,
      secondMemberId: sameSecond.member.id,
      firstPhone: sameFirst.user.phone,
      secondPhone: sameSecond.user.phone,
    },
    literalPercent: { memberId: percent.member.id, name: percent.user.displayName },
    literalUnderscore: { memberId: underscore.member.id, name: underscore.user.displayName },
    inactiveMember: { memberId: inactiveMember.member.id },
    inactiveUser: { memberId: inactiveUser.member.id },
    inactiveTenant: { memberId: inactiveTenant.member.id },
    nonOwnerAdmin: { memberId: nonOwnerAdmin.member.id },
    adminElsewhere: {
      tenantAMemberId: adminElsewhereA.id,
      tenantBMemberId: adminElsewhereB.id,
    },
    platformAdminMemberId: platformMember.id,
    ownerMemberId,
    multiTenantAMemberId,
  };
}

/** 列表/详情不允许出现的凭据字段名（键与序列化文本都检查）。 */
function expectNoCredentialFields(value: unknown): void {
  const text = JSON.stringify(value);
  expect(text).not.toMatch(/password_hash|passwordHash|token_version|tokenVersion/iu);
  expect(text).not.toMatch(/must_change_password|mustChangePassword|is_platform_admin|isPlatformAdmin/iu);
  // 内部三列原文不得出现在响应里；详情只用只读 `memberActive` 表达关系状态。
  expect(text).not.toMatch(/member_is_active|user_is_active|tenant_is_active/iu);
}

function expectItemKeys(item: ItemBody): void {
  expect(Object.keys(item).sort()).toStrictEqual([...LIST_ITEM_KEYS].sort());
  expect(Object.keys(item.capabilities).sort()).toStrictEqual([...CAPABILITY_KEYS].sort());
  // 列表不暴露关系状态：`memberActive` 只加在详情与回写。
  expect(item).not.toHaveProperty('memberActive');
}

describe('F-91-1 平台用户名册与详情（只读）', () => {
  registerDatabaseSuite('平台用户名册与详情', (database: DatabaseSuite) => {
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

    async function listPage(
      h: Harness,
      token: string,
      query: { readonly tenantId?: string; readonly name?: string; readonly page?: number; readonly pageSize?: number } = {},
    ) {
      const params = new URLSearchParams();
      if (query.tenantId) params.set('tenantId', query.tenantId);
      if (query.name !== undefined) params.set('name', query.name);
      if (query.page !== undefined) params.set('page', String(query.page));
      if (query.pageSize !== undefined) params.set('pageSize', String(query.pageSize));
      const suffix = params.size === 0 ? '' : `?${params.toString()}`;
      return h.app.inject({
        method: 'GET',
        url: `/platform/users${suffix}`,
        headers: { authorization: `Bearer ${token}` },
      });
    }

    async function getDetail(h: Harness, token: string, memberId: string) {
      return h.app.inject({
        method: 'GET',
        url: `/platform/users/${memberId}`,
        headers: { authorization: `Bearer ${token}` },
      });
    }

    async function allMemberIds(h: Harness, token: string, pageSize: number) {
      const ids: string[] = [];
      let page = 1;
      let total = -1;
      for (;;) {
        const response = await listPage(h, token, { page, pageSize });
        expect(response.statusCode, `第 ${page} 页`).toBe(200);
        const body = response.json<ListBody>();
        if (total === -1) {
          total = body.total;
        } else {
          expect(body.total, `第 ${page} 页 total 一致`).toBe(total);
        }
        expect(body.page, `第 ${page} 页 page`).toBe(page);
        expect(body.pageSize).toBe(pageSize);
        ids.push(...body.items.map((item) => item.memberId));
        if (ids.length >= total) break;
        if (body.items.length === 0) {
          throw new Error('分页提前返回空页');
        }
        page += 1;
        if (page > 100) throw new Error('分页循环超过 100 页');
      }
      return { ids, total };
    }

    it(
      '列表范围与排序：同名异人、同人两公司、停用状态、%/_ 字面、total 同范围、翻页不重不漏',
      async () => {
        await withHarness('platform_users_list', async (h) => {
          const extra = await seedExtraFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);

          const all = await allMemberIds(h, token, 3);
          const expected = await h.appDb.query<{ id: string }>(
            `SELECT m.id
             FROM tenant_members m
             INNER JOIN users u ON u.id = m.user_id
             WHERE m.kind = 'staff' AND m.party_id IS NULL AND u.is_platform_admin = FALSE`,
          );
          const expectedIds = expected.rows.map((row) => row.id).sort();
          expect(all.total).toBe(expectedIds.length);
          expect(all.ids.length).toBe(all.total);
          expect(new Set(all.ids).size).toBe(all.total);
          expect([...all.ids].sort()).toStrictEqual(expectedIds);

          const byName = await listPage(h, token, { name: '测试-F91-1-同名（测试）', pageSize: 100 });
          expect(byName.statusCode).toBe(200);
          const sameBody = byName.json<ListBody>();
          expect(sameBody.total).toBe(2);
          expect(sameBody.items).toHaveLength(2);
          expect(sameBody.items.map((item) => item.name)).toStrictEqual([
            '测试-F91-1-同名（测试）',
            '测试-F91-1-同名（测试）',
          ]);
          expect(new Set(sameBody.items.map((item) => item.memberId))).toStrictEqual(
            new Set([extra.sameName.firstMemberId, extra.sameName.secondMemberId]),
          );
          expect(sameBody.items.map((item) => item.phoneMasked).sort()).toStrictEqual(
            [
              redactPhone(extra.sameName.firstPhone),
              redactPhone(extra.sameName.secondPhone),
            ].sort(),
          );

          const multi = await listPage(h, token, { name: '测试-多公司（演示）', pageSize: 100 });
          const multiBody = multi.json<ListBody>();
          expect(multiBody.total).toBe(2);
          expect(multiBody.items).toHaveLength(2);
          expect(new Set(multiBody.items.map((item) => item.tenantId))).toStrictEqual(
            new Set([h.fixture.tenantA.tenantId, h.fixture.tenantC.tenantId]),
          );

          const scoped = await listPage(h, token, {
            name: '测试-多公司（演示）', tenantId: h.fixture.tenantA.tenantId, pageSize: 1,
          });
          expect(scoped.statusCode).toBe(200);
          expect(scoped.json<ListBody>()).toMatchObject({
            total: 1, items: [{ tenantId: h.fixture.tenantA.tenantId, name: '测试-多公司（演示）' }],
          });

          for (const literal of [extra.literalPercent, extra.literalUnderscore]) {
            const response = await listPage(h, token, { name: literal.name, pageSize: 100 });
            const body = response.json<ListBody>();
            expect(response.statusCode).toBe(200);
            expect(body.total, literal.name).toBe(1);
            expect(body.items[0]?.memberId, literal.name).toBe(literal.memberId);
          }

          // 通配符不得扩大结果集：只按字面匹配到含 % / _ 的那一条。
          const percentWildcard = await listPage(h, token, { name: '%', pageSize: 100 });
          expect(percentWildcard.json<ListBody>().total).toBe(1);
          const underscoreWildcard = await listPage(h, token, { name: '_', pageSize: 100 });
          expect(underscoreWildcard.json<ListBody>().total).toBe(1);

          // 名称筛选的 total 与数据库同 WHERE 计数一致（不是先分页再数）。
          const filteredSql = await h.appDb.query<{ total: number }>(
            `SELECT COUNT(*)::int AS total
             FROM tenant_members m
             INNER JOIN users u ON u.id = m.user_id
             WHERE m.kind = 'staff' AND m.party_id IS NULL
               AND u.is_platform_admin = FALSE
               AND u.display_name ILIKE '%' || $1 || '%' ESCAPE '!'`,
            ['测试-F91-1-同名（测试）'],
          );
          expect(sameBody.total).toBe(filteredSql.rows[0]?.total);

          // 平台账号兼任员工与外部单位成员都不成行。
          const platformName = h.fixture.users.platformAdmin.phone;
          const platformRows = await h.appDb.query<{ total: number }>(
            `SELECT COUNT(*)::int AS total
             FROM tenant_members m
             INNER JOIN users u ON u.id = m.user_id
             WHERE u.phone = $1 AND m.kind = 'staff'`,
            [platformName],
          );
          expect(platformRows.rows[0]?.total).toBe(1);
          const platformByName = await listPage(h, token, { name: '测试-平台管理员（演示）', pageSize: 100 });
          expect(platformByName.json<ListBody>().total).toBe(0);
          const externalRows = await listPage(h, token, { name: '测试-建设单位外部（演示）', pageSize: 100 });
          expect(externalRows.json<ListBody>().total).toBe(0);

          // 停用成员/用户/公司均成行，用状态表达而不隐藏。
          for (const memberId of [
            extra.inactiveMember.memberId,
            extra.inactiveUser.memberId,
            extra.inactiveTenant.memberId,
          ]) {
            const detail = await getDetail(h, token, memberId);
            expect(detail.statusCode).toBe(200);
            expect(detail.json<DetailBody>().status, memberId).toBe('inactive');
          }
        });
      },
    );

    it(
      '详情字段白名单与能力位：管理员行只可重置、普通行按状态与跨公司管理员保护',
      async () => {
        await withHarness('platform_users_detail', async (h) => {
          const extra = await seedExtraFixture(h.appDb, h.fixture);
          const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);

          const list = await listPage(h, token, { pageSize: 100 });
          expect(list.statusCode).toBe(200);
          const listBody = list.json<ListBody>();
          for (const item of listBody.items) {
            expectItemKeys(item);
          }
          expectNoCredentialFields(listBody);
          expect(JSON.stringify(listBody)).not.toContain(h.fixture.users.plainUser.phone);

          const logsText = h.logs.join('');
          expect(logsText).not.toContain(ACCESS_TEST_PASSWORD);
          expect(logsText).not.toMatch(/password_hash|token_version|must_change_password/iu);
          expect(logsText).not.toContain(h.fixture.users.plainUser.phone);

          const ownerDetail = await getDetail(h, token, extra.ownerMemberId);
          expect(ownerDetail.statusCode).toBe(200);
          const owner = ownerDetail.json<DetailBody>();
          expect(Object.keys(owner).sort()).toStrictEqual([...DETAIL_KEYS].sort());
          expect(owner.roleCode).toBe('company_admin');
          expect(owner.roleName).toBe('公司管理员');
          expect(owner.isOwner).toBe(true);
          expect(owner.status).toBe('active');
          expect(owner.memberActive).toBe(true);
          expect(owner.idCardLast6).toBe('654321');
          expect(owner.capabilities).toStrictEqual({
            canEdit: false,
            canEditGlobalProfile: false,
            canToggle: false,
            canDelete: false,
            canResetPassword: true,
          });
          expectNoCredentialFields(owner);

          const ownerRow = await h.appDb.query<{ updated_at: Date }>(
            `SELECT updated_at FROM users WHERE id = $1`,
            [h.fixture.tenantA.ownerUserId],
          );
          expect(new Date(owner.updatedAt).getTime()).toBe(ownerRow.rows[0]?.updated_at.getTime());

          const multiDetail = await getDetail(h, token, extra.multiTenantAMemberId);
          expect(multiDetail.statusCode).toBe(200);
          const multi = multiDetail.json<DetailBody>();
          expect(multi.companyCount).toBe(2);
          expect(multi.capabilities).toStrictEqual({
            canEdit: true,
            canEditGlobalProfile: true,
            canToggle: true,
            canDelete: true,
            canResetPassword: false,
          });
          expect(multi.phoneMasked).toBe(redactPhone(h.fixture.users.multi.phone));

          const nonOwnerAdmin = (await getDetail(h, token, extra.nonOwnerAdmin.memberId)).json<DetailBody>();
          expect(nonOwnerAdmin.isOwner).toBe(false);
          expect(nonOwnerAdmin.capabilities.canResetPassword).toBe(true);
          expect(nonOwnerAdmin.capabilities.canEdit).toBe(false);
          expect(nonOwnerAdmin.capabilities.canToggle).toBe(false);
          expect(nonOwnerAdmin.capabilities.canDelete).toBe(false);

          const inactiveMember = (await getDetail(h, token, extra.inactiveMember.memberId)).json<DetailBody>();
          expect(inactiveMember.status).toBe('inactive');
          // BE-3：关系已停用，只读 memberActive 为 false；合成 status 不受影响。
          expect(inactiveMember.memberActive).toBe(false);
          expect(inactiveMember.capabilities.canEdit).toBe(true);
          expect(inactiveMember.capabilities.canToggle).toBe(true);
          expect(inactiveMember.capabilities.canDelete).toBe(false);

          const inactiveTenant = (await getDetail(h, token, extra.inactiveTenant.memberId)).json<DetailBody>();
          // BE-2：公司停用但成员关系仍启用：合成 status 为 inactive，关系仍为 active。
          expect(inactiveTenant.status).toBe('inactive');
          expect(inactiveTenant.memberActive).toBe(true);
          expect(inactiveTenant.capabilities.canEdit).toBe(true);

          const crossA = (await getDetail(h, token, extra.adminElsewhere.tenantAMemberId)).json<DetailBody>();
          expect(crossA.capabilities.canEdit).toBe(true);
          expect(crossA.capabilities.canEditGlobalProfile).toBe(false);
          const crossB = (await getDetail(h, token, extra.adminElsewhere.tenantBMemberId)).json<DetailBody>();
          expect(crossB.capabilities.canResetPassword).toBe(true);
          expect(crossB.capabilities.canEdit).toBe(false);

          // 统一 404：不存在、外部单位、平台账号兼员工，均同一错误体。
          const cases = [
            '00000000-0000-4000-8000-000000000000',
            h.fixture.users.extOwner.memberId,
            extra.platformAdminMemberId,
          ];
          const notFounds = await Promise.all(cases.map((id) => getDetail(h, token, id)));
          for (const [index, response] of notFounds.entries()) {
            expect(response.statusCode, cases[index]).toBe(404);
            const body = response.json<ErrorBody>();
            expect(body.code, cases[index]).toBe('NOT_FOUND');
            expect(body.message, cases[index]).toBe('成员不存在');
          }

          // 非 UUID → 400；列表参数越界或姓名超长 → 400。
          expect((await getDetail(h, token, 'not-a-uuid')).statusCode).toBe(400);
          expect((await listPage(h, token, { page: 0 })).statusCode).toBe(400);
          expect((await listPage(h, token, { pageSize: 101 })).statusCode).toBe(400);
          expect((await listPage(h, token, { name: 'a'.repeat(51) })).statusCode).toBe(400);
        });
      },
    );

    it(
      '双向权限：平台管理员可读；公司管理员/特殊/普通/只读/外部 403；未登录 401；带公司头仍 403',
      async () => {
        await withHarness('platform_users_auth', async (h) => {
          const ownerRow = await h.appDb.query<{ id: string }>(
            `SELECT id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
            [h.fixture.tenantA.tenantId, h.fixture.tenantA.ownerUserId],
          );
          const ownerMemberId = ownerRow.rows[0]?.id;
          if (ownerMemberId === undefined) {
            throw new Error('测试种子缺少主管理员成员行');
          }

          const anonymousList = await h.app.inject({ method: 'GET', url: '/platform/users' });
          expect(anonymousList.statusCode).toBe(401);
          const anonymousDetail = await h.app.inject({
            method: 'GET',
            url: `/platform/users/${ownerMemberId}`,
          });
          expect(anonymousDetail.statusCode).toBe(401);

          const platformMembership = await h.appDb.query<{ total: number }>(
            `SELECT COUNT(*)::int AS total FROM tenant_members WHERE user_id = $1`,
            [h.fixture.users.platformAdmin.id],
          );
          expect(platformMembership.rows[0]?.total).toBe(0);

          const platformToken = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
          const allowedList = await listPage(h, platformToken, { pageSize: 100 });
          expect(allowedList.statusCode).toBe(200);
          const allowedDetail = await getDetail(h, platformToken, ownerMemberId);
          expect(allowedDetail.statusCode).toBe(200);

          const memberCountBefore = await h.appDb.query<{ members: number; staff: number }>(
            `SELECT
               COUNT(*)::int AS members,
               COUNT(*) FILTER (
                 WHERE m.kind = 'staff' AND m.party_id IS NULL AND u.is_platform_admin = FALSE
               )::int AS staff
             FROM tenant_members m
             INNER JOIN users u ON u.id = m.user_id`,
          );

          const deniedPhones = {
            companyAdmin: h.fixture.tenantA.ownerPhone,
            specialUser: h.fixture.users.specialUser.phone,
            plainUser: h.fixture.users.plainUser.phone,
            readonlyInspector: h.fixture.users.readonlyInspector.phone,
            externalContractor: h.fixture.users.extContractor.phone,
            otherTenantAdmin: h.fixture.users.otherTenantAdmin.phone,
          } as const;
          const tenantHeaders = { 'x-tenant-id': h.fixture.tenantA.tenantId };

          for (const [label, phone] of Object.entries(deniedPhones)) {
            const token = await loginToken(h.app, phone);
            const deniedList = await h.app.inject({
              method: 'GET',
              url: '/platform/users',
              headers: { authorization: `Bearer ${token}`, ...tenantHeaders },
            });
            expect(deniedList.statusCode, label).toBe(403);
            expect(deniedList.json<ErrorBody>().code, label).toBe('FORBIDDEN');

            const deniedDetail = await h.app.inject({
              method: 'GET',
              url: `/platform/users/${ownerMemberId}`,
              headers: { authorization: `Bearer ${token}`, ...tenantHeaders },
            });
            expect(deniedDetail.statusCode, label).toBe(403);
            expect(deniedDetail.json<ErrorBody>().code, label).toBe('FORBIDDEN');
          }

          // 被拒方零写入：只读接口没有写入口，这里复核拒绝前后成员行数与可见范围一致。
          const memberCountAfter = await h.appDb.query<{ members: number; staff: number }>(
            `SELECT
               COUNT(*)::int AS members,
               COUNT(*) FILTER (
                 WHERE m.kind = 'staff' AND m.party_id IS NULL AND u.is_platform_admin = FALSE
               )::int AS staff
             FROM tenant_members m
             INNER JOIN users u ON u.id = m.user_id`,
          );
          expect(memberCountAfter.rows[0]).toStrictEqual(memberCountBefore.rows[0]);
        });
      },
    );
  });
});