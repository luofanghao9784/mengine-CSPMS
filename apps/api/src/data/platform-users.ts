import { TENANT_ROLE_DISPLAY_NAMES, type TenantRoleCode, redactPhone } from '@mengine/shared';

import type { Db } from './db.ts';
import type { PlatformAdminScope } from './platform-scope.ts';
import {
  platformUserCapabilities,
  type PlatformUserCapabilities,
} from './platform-user-policy.ts';

/**
 * F-91-1 平台级「全系统用户管理」只读数据访问。
 *
 * 一行 = 一个公司内部员工成员关系（`tenant_members.id`），不是全局用户。
 * 列表与详情都只读取 `tenant_members` / `users` / `tenants` / `roles`，
 * 不含平台账号（`users.is_platform_admin = FALSE`）与参建单位外部成员，
 * 也不按请求里的租户头缩小或扩大范围。
 */

interface PlatformUserRow {
  member_id: string;
  tenant_id: string;
  tenant_name: string;
  display_name: string;
  phone: string;
  role_code: string | null;
  is_owner: boolean;
  member_is_active: boolean;
  user_is_active: boolean;
  tenant_is_active: boolean;
  created_at: Date;
  admin_in_other_company: boolean;
}

interface PlatformUserDetailRow extends PlatformUserRow {
  id_card_last6: string | null;
  user_updated_at: Date;
  company_count: number | string;
}

/**
 * 其他公司是否已有公司管理员/主管理员成员关系：只作「能否改全局资料」保护判断，
 * 不看其他关系是否启用（历史管理员关系仍视为受保护目标）。
 */
const ADMIN_IN_OTHER_COMPANY_SQL = `EXISTS (
  SELECT 1
  FROM tenant_members om
  LEFT JOIN roles orl ON orl.id = om.role_id
  WHERE om.user_id = u.id
    AND om.id <> m.id
    AND (om.is_owner = TRUE OR orl.code = 'company_admin')
) AS admin_in_other_company`;

const PLATFORM_USER_COLUMNS = `m.id AS member_id, m.tenant_id, t.name AS tenant_name,
       u.display_name, u.phone, r.code AS role_code, m.is_owner,
       m.is_active AS member_is_active, u.is_active AS user_is_active,
       t.is_active AS tenant_is_active, m.created_at,
       ${ADMIN_IN_OTHER_COMPANY_SQL}`;

const PLATFORM_USER_FROM = `FROM tenant_members m
     INNER JOIN users u ON u.id = m.user_id
     INNER JOIN tenants t ON t.id = m.tenant_id
     LEFT JOIN roles r ON r.id = m.role_id
     WHERE m.kind = 'staff' AND m.party_id IS NULL AND u.is_platform_admin = FALSE`;

export interface PlatformUserListQuery {
  readonly tenantId?: string;
  readonly name?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface PlatformUserSummary {
  readonly memberId: string;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly name: string;
  /** 公共脱敏函数生成，不返回手机号明文。 */
  readonly phoneMasked: string;
  readonly roleCode: string;
  readonly roleName: string;
  readonly isOwner: boolean;
  /** 成员、用户、公司三者任一停用即 `inactive`。 */
  readonly status: 'active' | 'inactive';
  /** 成员加入该公司的时间。 */
  readonly createdAt: string;
  readonly capabilities: PlatformUserCapabilities;
}

/** 详情：在列表字段上补充证件尾号、用户资料版本与公司关系数。 */
export interface PlatformUserDetail extends PlatformUserSummary {
  /**
   * 本公司成员关系是否启用（`tenant_members.is_active`），只读。
   * 与合成 `status` 不同：公司停用但关系仍启用时为 `true`，供前端区分「关系停用」
   * 与「公司/账号停用」；不参与权限与整体可用判断。
   */
  readonly memberActive: boolean;
  /** 平台管理员可看明文后 6 位。 */
  readonly idCardLast6: string | null;
  /** `users.updated_at` ISO，供后续资料编辑做并发校验。 */
  readonly updatedAt: string;
  /** 该用户的 `tenant_members` 行数，仅数字，不返回其他公司名称。 */
  readonly companyCount: number;
}

export interface PlatformUserListResult {
  readonly items: readonly PlatformUserSummary[];
  readonly total: number;
}

function roleNameOf(roleCode: string | null): string {
  if (roleCode === null) {
    return '';
  }
  if (roleCode in TENANT_ROLE_DISPLAY_NAMES) {
    return TENANT_ROLE_DISPLAY_NAMES[roleCode as TenantRoleCode];
  }
  return roleCode;
}

/** 姓名筛选按字面匹配 `%`、`_`，避免用户输入的通配符扩大结果集。 */
function escapeLikePattern(value: string): string {
  return value.replace(/[!%_]/gu, (char) => `!${char}`);
}

/** 空姓名与不传姓名同义：不缩小结果集。 */
function nameFilterOf(name: string | undefined): string | null {
  if (name === undefined) {
    return null;
  }
  const trimmed = name.trim();
  return trimmed.length === 0 ? null : escapeLikePattern(trimmed);
}

function toSummary(row: PlatformUserRow): PlatformUserSummary {
  const roleCode = row.role_code ?? '';
  return {
    memberId: row.member_id,
    tenantId: row.tenant_id,
    tenantName: row.tenant_name,
    name: row.display_name,
    phoneMasked: redactPhone(row.phone) ?? '',
    roleCode,
    roleName: roleNameOf(row.role_code),
    isOwner: row.is_owner,
    status:
      row.member_is_active && row.user_is_active && row.tenant_is_active
        ? 'active'
        : 'inactive',
    createdAt: row.created_at.toISOString(),
    capabilities: platformUserCapabilities({
      roleCode: row.role_code,
      isOwner: row.is_owner,
      memberActive: row.member_is_active,
      userActive: row.user_is_active,
      tenantActive: row.tenant_is_active,
      adminInOtherCompany: row.admin_in_other_company,
    }),
  };
}

function toDetail(row: PlatformUserDetailRow): PlatformUserDetail {
  return {
    ...toSummary(row),
    memberActive: row.member_is_active,
    idCardLast6: row.id_card_last6,
    updatedAt: row.user_updated_at.toISOString(),
    companyCount: Number(row.company_count),
  };
}

/**
 * 跨公司只读列表：平台管理员身份已在路由复核，范围参数只声明调用来源。
 * 总数与列表使用同一 WHERE（含姓名筛选），排序按成员创建时间倒序、id 兜底保证稳定。
 */
export async function listPlatformUsers(
  db: Db,
  scope: PlatformAdminScope,
  query: PlatformUserListQuery,
): Promise<PlatformUserListResult> {
  // 平台只读列表跨全部公司；范围参数只声明调用来源，不能从请求侧构造。
  void scope;
  const name = nameFilterOf(query.name);
  const filterSql = `AND ($1::text IS NULL OR u.display_name ILIKE '%' || $1 || '%' ESCAPE '!')
    AND ($2::uuid IS NULL OR m.tenant_id = $2)`;

  const rows = await db.query<PlatformUserRow>(
    `SELECT ${PLATFORM_USER_COLUMNS}
     ${PLATFORM_USER_FROM}
     ${filterSql}
     ORDER BY m.created_at DESC, m.id
     LIMIT $3 OFFSET $4`,
    [name, query.tenantId ?? null, query.pageSize, (query.page - 1) * query.pageSize],
  );

  const counted = await db.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total
     ${PLATFORM_USER_FROM}
     ${filterSql}`,
    [name, query.tenantId ?? null],
  );

  return {
    items: rows.rows.map(toSummary),
    total: counted.rows[0]?.total ?? 0,
  };
}

/**
 * 详情：不存在的 memberId、平台账号的成员行、外部单位成员、非 staff 行
 * 一律返回 `null`，由路由统一 404，不泄露他公司资料或存在性。
 */
export async function findPlatformUserDetail(
  db: Db,
  scope: PlatformAdminScope,
  memberId: string,
): Promise<PlatformUserDetail | null> {
  // 平台只读详情跨全部公司；范围参数只声明调用来源，不能从请求侧构造。
  void scope;
  const result = await db.query<PlatformUserDetailRow>(
    `SELECT ${PLATFORM_USER_COLUMNS},
            u.id_card_last6, u.updated_at AS user_updated_at,
            (SELECT COUNT(*)::int FROM tenant_members cm WHERE cm.user_id = u.id) AS company_count
     ${PLATFORM_USER_FROM}
     AND m.id = $1`,
    [memberId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toDetail(row);
}