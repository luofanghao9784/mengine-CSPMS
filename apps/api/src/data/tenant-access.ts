import type { Db } from './db.ts';
import type { TenantMemberRecord } from './types.ts';

interface MemberRow {
  id: string;
  tenant_id: string;
  user_id: string;
  kind: 'staff' | 'external';
  role_id: string | null;
  role_code: string | null;
  is_owner: boolean;
  party_id: string | null;
  party_access: number | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

const MEMBER_SELECT = `SELECT m.id, m.tenant_id, m.user_id, m.kind, m.role_id,
                              r.code AS role_code, m.is_owner, m.party_id, m.party_access,
                              m.is_active, m.created_at, m.updated_at
                       FROM tenant_members m
                       LEFT JOIN roles r ON r.id = m.role_id`;

const MEMBER_WITH_TENANT_NAME_SELECT = `SELECT m.id, m.tenant_id, m.user_id, m.kind, m.role_id,
                                               r.code AS role_code, m.is_owner, m.party_id,
                                               m.party_access, m.is_active, m.created_at,
                                               m.updated_at, t.name AS tenant_name
                                        FROM tenant_members m
                                        LEFT JOIN roles r ON r.id = m.role_id
                                        INNER JOIN tenants t ON t.id = m.tenant_id`;

/**
 * F-97-4：外部成员有效归属的共享 SQL 片段（`m`=tenant_members，`pt`=parties）。
 * 员工行不受 `deleted_at` 与单位状态影响；外部成员须单位启用且未软删。
 */
export const EFFECTIVE_MEMBER_PARTY_JOIN = `LEFT JOIN parties pt ON pt.tenant_id = m.tenant_id AND pt.id = m.party_id`;
export const EFFECTIVE_MEMBER_PARTY_PREDICATE = `m.is_active = TRUE AND u.is_active = TRUE
  AND (m.kind <> 'external' OR m.deleted_at IS NULL)
  AND (m.kind <> 'external' OR (pt.id IS NOT NULL AND pt.is_active = TRUE AND pt.deleted_at IS NULL))`;

declare const activeMembershipBrand: unique symbol;

/** 仅可由 `listActiveTenantMembershipsForUser` 构造；业务层不得手拼。 */
export type ActiveTenantMembership = TenantMemberWithName & {
  readonly [activeMembershipBrand]: true;
};

/** F-97-4：带外部访问位的成员记录。 */
export interface TenantMemberWithPartyAccess extends TenantMemberRecord {
  readonly partyAccess: number | null;
}

export interface TenantMemberWithName extends TenantMemberWithPartyAccess {
  readonly tenantName: string;
}

function toMemberRecord(row: MemberRow): TenantMemberWithPartyAccess {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    userId: row.user_id,
    kind: row.kind,
    roleId: row.role_id,
    roleCode: row.role_code,
    isOwner: row.is_owner,
    partyId: row.party_id,
    partyAccess: row.party_access,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function markActiveMembership(row: TenantMemberWithName): ActiveTenantMembership {
  return row as ActiveTenantMembership;
}

/** 用户在某租户下的活跃成员行；用户、成员或所属公司停用则返回 null。 */
export async function findActiveTenantMemberForUser(
  db: Db,
  userId: string,
  tenantId: string,
): Promise<TenantMemberWithPartyAccess | null> {
  const result = await db.query<MemberRow>(
    `${MEMBER_SELECT}
     INNER JOIN users u ON u.id = m.user_id
     INNER JOIN tenants t ON t.id = m.tenant_id AND t.is_active = TRUE
     ${EFFECTIVE_MEMBER_PARTY_JOIN}
     WHERE m.user_id = $1 AND m.tenant_id = $2
       AND m.is_active = TRUE AND u.is_active = TRUE
       AND ${EFFECTIVE_MEMBER_PARTY_PREDICATE}`,
    [userId, tenantId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toMemberRecord(row);
}

/** 列出用户的全部活跃公司成员关系（含租户名），按租户名排序；停用公司不计入。 */
export async function listActiveTenantMembershipsForUser(
  db: Db,
  userId: string,
): Promise<readonly ActiveTenantMembership[]> {
  const result = await db.query<MemberRow & { tenant_name: string }>(
    `${MEMBER_WITH_TENANT_NAME_SELECT}
     INNER JOIN users u ON u.id = m.user_id
     ${EFFECTIVE_MEMBER_PARTY_JOIN}
     WHERE m.user_id = $1 AND m.is_active = TRUE AND u.is_active = TRUE
       AND t.is_active = TRUE
       AND ${EFFECTIVE_MEMBER_PARTY_PREDICATE}
     ORDER BY t.name, m.created_at`,
    [userId],
  );
  return result.rows.map((row) =>
    markActiveMembership({
      ...toMemberRecord(row),
      tenantName: row.tenant_name,
    }),
  );
}

/**
 * 登录门闸：用户没有可用公司归属时拒绝登录。
 *
 * 可用归属 = 成员启用且所属公司启用（与租户权限查询同口径）。
 * 拒绝条件：非平台管理员、有成员记录、没有可用归属，且至少有一条成员记录属于已停用公司。
 * 这样只停用成员、公司仍启用的账号保持原登录行为；无任何成员记录的历史/测试账号也不受影响。
 */
export async function isLoginBlockedByDisabledTenants(db: Db, userId: string): Promise<boolean> {
  const result = await db.query<{
    is_platform_admin: boolean;
    has_any_membership: boolean;
    has_usable_membership: boolean;
    has_disabled_tenant_membership: boolean;
  }>(
    `SELECT u.is_platform_admin,
            EXISTS (SELECT 1 FROM tenant_members tm WHERE tm.user_id = u.id) AS has_any_membership,
            EXISTS (
              SELECT 1 FROM tenant_members tm
              INNER JOIN tenants t ON t.id = tm.tenant_id
              WHERE tm.user_id = u.id AND tm.is_active = TRUE AND t.is_active = TRUE
            ) AS has_usable_membership,
            EXISTS (
              SELECT 1 FROM tenant_members tm
              INNER JOIN tenants t ON t.id = tm.tenant_id
              WHERE tm.user_id = u.id AND t.is_active = FALSE
            ) AS has_disabled_tenant_membership
     FROM users u
     WHERE u.id = $1`,
    [userId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return false;
  }
  return (
    !row.is_platform_admin &&
    row.has_any_membership &&
    !row.has_usable_membership &&
    row.has_disabled_tenant_membership
  );
}

/**
 * 登录门闸：非平台管理员既无任何公司成员记录、也无任何项目成员记录时拒绝登录。
 *
 * 成员记录包含已停用行（与 F-88「只停用成员的账号保持原登录行为」同口径），
 * 因此只有从未被任何公司或项目关联过的账号会被拦截。
 */
export async function isLoginBlockedByNoWorkspace(db: Db, userId: string): Promise<boolean> {
  const result = await db.query<{
    is_platform_admin: boolean;
    has_tenant_membership: boolean;
    has_project_membership: boolean;
  }>(
    `SELECT u.is_platform_admin,
            EXISTS (SELECT 1 FROM tenant_members tm WHERE tm.user_id = u.id) AS has_tenant_membership,
            EXISTS (
              SELECT 1 FROM project_members pm
              INNER JOIN tenant_members tm
                ON tm.id = pm.tenant_member_id AND tm.tenant_id = pm.tenant_id
              WHERE tm.user_id = u.id
            ) AS has_project_membership
     FROM users u
     WHERE u.id = $1`,
    [userId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return false;
  }
  return !row.is_platform_admin && !row.has_tenant_membership && !row.has_project_membership;
}
