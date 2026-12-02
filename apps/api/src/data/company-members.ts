import { TENANT_ROLE_DISPLAY_NAMES, type TenantRoleCode, redactPhone } from '@mengine/shared';

import type { TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import { findRoleIdByCode, lockTenantMemberForUpdate } from './tenant-members.ts';
import { bumpTokenVersion } from './users.ts';

/**
 * 公司成员列表的展示编号：内部员工按创建顺序生成 `YG` + 4 位序号。
 * 成员表目前没有员工编号列，这里按 `created_at, id` 排序的窗口函数生成展示编号：
 * 编号基于全量内部员工（先编号、后筛选），所以筛选不会改变本次查询内的编号；
 * 成员只停用不物理删除，正常运营下编号保持不变；若回填或删除历史成员，编号可能变化。
 */
const COMPANY_MEMBER_RANKED = `WITH ranked AS (
  SELECT m.id, m.tenant_id, m.user_id, m.kind, m.party_id, m.role_id,
         m.is_owner, m.is_active, m.created_at,
         r.code AS role_code,
         u.display_name, u.phone, u.is_active AS user_is_active,
         ROW_NUMBER() OVER (ORDER BY m.created_at, m.id) AS seq
  FROM tenant_members m
  INNER JOIN users u ON u.id = m.user_id
  LEFT JOIN roles r ON r.id = m.role_id
  WHERE m.tenant_id = $1 AND m.kind = 'staff' AND m.party_id IS NULL
)`;

interface CompanyMemberRow {
  id: string;
  user_id: string;
  role_code: string | null;
  is_owner: boolean;
  is_active: boolean;
  created_at: Date;
  display_name: string;
  phone: string;
  user_is_active: boolean;
  seq: string | number;
}

export interface CompanyMemberSummary {
  readonly id: string;
  readonly employeeCode: string;
  readonly name: string;
  readonly roleCode: string;
  readonly roleName: string;
  readonly phoneMasked: string;
  readonly isOwner: boolean;
  readonly status: 'active' | 'inactive';
  readonly isSelf: boolean;
  readonly createdAt: string;
}

export interface CompanyMemberListQuery {
  readonly name?: string;
  readonly roleCode?: string;
  readonly status?: 'active' | 'inactive';
  readonly page: number;
  readonly pageSize: number;
}

export interface CompanyMemberListResult {
  readonly items: readonly CompanyMemberSummary[];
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

function toSummary(row: CompanyMemberRow, currentUserId: string): CompanyMemberSummary {
  const roleCode = row.role_code ?? '';
  const active = row.is_active && row.user_is_active;
  const sequence = Number(row.seq);
  return {
    id: row.id,
    employeeCode: `YG${String(sequence).padStart(4, '0')}`,
    name: row.display_name,
    roleCode,
    roleName: roleNameOf(row.role_code),
    phoneMasked: redactPhone(row.phone) ?? '',
    isOwner: row.is_owner,
    status: active ? 'active' : 'inactive',
    isSelf: row.user_id === currentUserId,
    createdAt: row.created_at.toISOString(),
  };
}

export async function listCompanyMembers(
  db: Db,
  scope: TenantScope,
  query: CompanyMemberListQuery,
  currentUserId: string,
): Promise<CompanyMemberListResult> {
  const filterSql = `WHERE ($2::text IS NULL OR display_name ILIKE '%' || $2 || '%' ESCAPE '!')
       AND ($3::text IS NULL OR role_code = $3)
       AND (
         $4::text IS NULL
         OR ($4 = 'active' AND is_active AND user_is_active)
         OR ($4 = 'inactive' AND NOT (is_active AND user_is_active))
       )`;
  const params = [
    scope.tenantId,
    query.name !== undefined ? escapeLikePattern(query.name) : null,
    query.roleCode ?? null,
    query.status ?? null,
  ];

  const rows = await db.query<CompanyMemberRow>(
    `${COMPANY_MEMBER_RANKED}
     SELECT id, user_id, role_code, is_owner, is_active, created_at,
            display_name, phone, user_is_active, seq
     FROM ranked
     ${filterSql}
     ORDER BY seq
     LIMIT $5 OFFSET $6`,
    [...params, query.pageSize, (query.page - 1) * query.pageSize],
  );

  const counted = await db.query<{ total: number }>(
    `${COMPANY_MEMBER_RANKED}
     SELECT count(*)::int AS total
     FROM ranked
     ${filterSql}`,
    params,
  );

  return {
    items: rows.rows.map((row) => toSummary(row, currentUserId)),
    total: counted.rows[0]?.total ?? 0,
  };
}

export async function findCompanyMemberDetail(
  db: Db,
  scope: TenantScope,
  memberId: string,
  currentUserId: string,
): Promise<CompanyMemberSummary | null> {
  const result = await db.query<CompanyMemberRow>(
    `${COMPANY_MEMBER_RANKED}
     SELECT id, user_id, role_code, is_owner, is_active, created_at,
            display_name, phone, user_is_active, seq
     FROM ranked
     WHERE id = $2`,
    [scope.tenantId, memberId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toSummary(row, currentUserId);
}

/** 用于「同一电话已是本公司成员」判断；公司内已有任何成员关系（含外部联系人）都不再新增。 */
export async function findCompanyMemberByUser(
  db: Db,
  scope: TenantScope,
  userId: string,
): Promise<{ readonly id: string; readonly isActive: boolean } | null> {
  const result = await db.query<{ id: string; is_active: boolean }>(
    `SELECT id, is_active FROM tenant_members
     WHERE tenant_id = $1 AND user_id = $2`,
    [scope.tenantId, userId],
  );
  const row = result.rows[0];
  return row === undefined ? null : { id: row.id, isActive: row.is_active };
}

/** 修改内部员工角色；只允许 staff 且 party_id 为空的成员，外部联系人返回成员不存在。 */
export async function setCompanyMemberRole(
  db: Db,
  scope: TenantScope,
  memberId: string,
  roleCode: TenantRoleCode,
): Promise<void> {
  const roleId = await findRoleIdByCode(db, roleCode);
  const result = await db.query(
    `UPDATE tenant_members SET role_id = $3
     WHERE tenant_id = $1 AND id = $2 AND kind = 'staff' AND party_id IS NULL
     RETURNING id`,
    [scope.tenantId, memberId, roleId],
  );
  if (result.rowCount !== 1) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
  }
}

/**
 * 停用/启用本公司内部成员，并在同一事务内决定是否吊销用户令牌：
 * 只有该用户在所有公司都不再有「成员启用且所属公司启用」的可用归属时才递增 token_version，
 * 与登录闸门 `isLoginBlockedByDisabledTenants` 同口径；已停用公司的成员行不计入剩余归属。
 * 仅停用本租户关系时，用户访问本租户由 `findActiveTenantMemberForUser` 拒绝（403），
 * 在其他可用公司的令牌保持有效。
 */
export async function setCompanyMemberActive(
  db: Db,
  scope: TenantScope,
  memberId: string,
  isActive: boolean,
): Promise<void> {
  await db.transaction(async (tx) => {
    const current = await lockTenantMemberForUpdate(tx, scope, memberId);
    if (current === null || current.kind !== 'staff' || current.partyId !== null) {
      throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
    }
    if (!isActive && current.isOwner) {
      throw new DataError(DATA_ERROR_CODES.cannotDeactivateOwner, '不能停用主管理员');
    }

    const updated = await tx.query(
      `UPDATE tenant_members SET is_active = $3
       WHERE tenant_id = $1 AND id = $2 AND kind = 'staff' AND party_id IS NULL
       RETURNING id`,
      [scope.tenantId, memberId, isActive],
    );
    if (updated.rowCount !== 1) {
      throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
    }

    if (!isActive) {
      await tx.query(
        `UPDATE project_members SET is_active = FALSE
         WHERE tenant_id = $1 AND tenant_member_id = $2 AND is_active = TRUE`,
        [scope.tenantId, memberId],
      );
      const remaining = await tx.query<{ has_active: boolean }>(
        `SELECT EXISTS (
           SELECT 1
           FROM tenant_members tm
           INNER JOIN tenants t ON t.id = tm.tenant_id
           WHERE tm.user_id = $1 AND tm.is_active = TRUE AND t.is_active = TRUE
         ) AS has_active`,
        [current.userId],
      );
      if (remaining.rows[0]?.has_active !== true) {
        await bumpTokenVersion(tx, current.userId);
      }
    }
  });
}

export interface CompanyMemberPasswordResetTarget {
  readonly memberId: string;
  readonly userId: string;
  readonly roleCode: string | null;
  readonly isOwner: boolean;
  readonly isActive: boolean;
  readonly isPlatformAdmin: boolean;
  /**
   * 保守口径：该用户在「其他公司」是否存在任意成员行。
   * 不论成员行或公司是否停用，只要有跨公司归属就不允许公司管理员重置全局口令。
   */
  readonly hasOtherTenantMembership: boolean;
}

/**
 * 重置密码前的目标成员快照（F-94）。只认本公司内部员工（staff 且未挂参建单位）；
 * 停用成员也允许重置，是否放行由路由按角色规则决定。
 */
export async function findCompanyMemberPasswordResetTarget(
  db: Db,
  scope: TenantScope,
  memberId: string,
): Promise<CompanyMemberPasswordResetTarget | null> {
  const result = await db.query<{
    id: string;
    user_id: string;
    role_code: string | null;
    is_owner: boolean;
    is_active: boolean;
    user_is_active: boolean;
    is_platform_admin: boolean;
    has_other_tenant_membership: boolean;
  }>(
    `SELECT m.id, m.user_id, r.code AS role_code, m.is_owner,
            m.is_active, u.is_active AS user_is_active,
            u.is_platform_admin,
            EXISTS (
              SELECT 1 FROM tenant_members other_m
              WHERE other_m.user_id = m.user_id AND other_m.tenant_id <> $1
            ) AS has_other_tenant_membership
     FROM tenant_members m
     INNER JOIN users u ON u.id = m.user_id
     LEFT JOIN roles r ON r.id = m.role_id
     WHERE m.tenant_id = $1 AND m.id = $2 AND m.kind = 'staff' AND m.party_id IS NULL`,
    [scope.tenantId, memberId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return null;
  }
  return {
    memberId: row.id,
    userId: row.user_id,
    roleCode: row.role_code,
    isOwner: row.is_owner,
    isActive: row.is_active && row.user_is_active,
    isPlatformAdmin: row.is_platform_admin,
    hasOtherTenantMembership: row.has_other_tenant_membership,
  };
}
