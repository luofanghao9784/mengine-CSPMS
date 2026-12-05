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

interface MemberSoftDeleteSupport {
  readonly partiesDeletedAt: boolean;
  readonly tenantMembersDeletedAt: boolean;
}

/**
 * F-97-7 升级窗口兼容：`20261218000000_f97_party_accounts` 之前
 * `parties.deleted_at` / `tenant_members.deleted_at` 尚不存在，登录门闸不能因此抛错。
 * 探测一次当前 schema 的列是否存在，同一连接池的结构在进程生命周期内不变，按 Db 缓存。
 */
const memberSoftDeleteColumnCache = new WeakMap<Db, Promise<MemberSoftDeleteSupport>>();

function memberSoftDeleteSupport(db: Db): Promise<MemberSoftDeleteSupport> {
  const cached = memberSoftDeleteColumnCache.get(db);
  if (cached !== undefined) {
    return cached;
  }
  const probe = db
    .query<{ parties_deleted_at: boolean; tenant_members_deleted_at: boolean }>(
      `SELECT
         EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = ANY (current_schemas(false))
             AND table_name = 'parties' AND column_name = 'deleted_at'
         ) AS parties_deleted_at,
         EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = ANY (current_schemas(false))
             AND table_name = 'tenant_members' AND column_name = 'deleted_at'
         ) AS tenant_members_deleted_at`,
    )
    .then((result) => ({
      partiesDeletedAt: result.rows[0]?.parties_deleted_at === true,
      tenantMembersDeletedAt: result.rows[0]?.tenant_members_deleted_at === true,
    }));
  memberSoftDeleteColumnCache.set(db, probe);
  return probe;
}

/**
 * 与 `EFFECTIVE_MEMBER_PARTY_PREDICATE` 同口径；仅当旧 schema 缺列时按「没有软删」
 * 拼不含对应 `deleted_at` 列的 SQL，避免在迁移前结构上引用不存在的列。
 */
function effectiveMemberPartyPredicate(support: MemberSoftDeleteSupport): string {
  if (support.partiesDeletedAt && support.tenantMembersDeletedAt) {
    return EFFECTIVE_MEMBER_PARTY_PREDICATE;
  }
  const memberDeletedClause = support.tenantMembersDeletedAt
    ? `AND (m.kind <> 'external' OR m.deleted_at IS NULL)`
    : '';
  const partyDeletedClause = support.partiesDeletedAt ? 'AND pt.deleted_at IS NULL' : '';
  return `m.is_active = TRUE AND u.is_active = TRUE
    ${memberDeletedClause}
    AND (m.kind <> 'external' OR (pt.id IS NOT NULL AND pt.is_active = TRUE ${partyDeletedClause}))`;
}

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

/**
 * 登录门闸（F-97-7 / PC-57 ⑪）：外部联系人最后一个可用归属消失后，拒绝重新登录。
 *
 * 判定对象：非平台管理员，且至少有一条 `kind='external'` 成员行。
 * 可用归属与 F-97-4 有效条件同口径：成员启用且未软删、单位启用且未软删、用户启用、
 * 所属公司启用；只要有任意一条有效成员行就放行（外部账号此时只会是外部行）。
 *
 * 账号只要存在一条员工成员行（不论启停），就沿用 F-88 既有员工登录契约，本门闸不拦；
 * 完全没有外部成员行的历史/测试账号也不受影响。
 */
export async function isLoginBlockedByNoEffectiveAffiliation(
  db: Db,
  userId: string,
): Promise<boolean> {
  const support = await memberSoftDeleteSupport(db);
  const predicate = effectiveMemberPartyPredicate(support);
  const result = await db.query<{
    is_platform_admin: boolean;
    has_external_membership: boolean;
    has_staff_membership: boolean;
    has_effective_membership: boolean;
  }>(
    `SELECT au.is_platform_admin,
            EXISTS (
              SELECT 1 FROM tenant_members tm
              WHERE tm.user_id = au.id AND tm.kind = 'external'
            ) AS has_external_membership,
            EXISTS (
              SELECT 1 FROM tenant_members tm
              WHERE tm.user_id = au.id AND tm.kind = 'staff'
            ) AS has_staff_membership,
            EXISTS (
              SELECT 1 FROM tenant_members m
              INNER JOIN users u ON u.id = m.user_id
              INNER JOIN tenants t ON t.id = m.tenant_id AND t.is_active = TRUE
              ${EFFECTIVE_MEMBER_PARTY_JOIN}
              WHERE m.user_id = au.id AND ${predicate}
            ) AS has_effective_membership
     FROM users au
     WHERE au.id = $1`,
    [userId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return false;
  }
  return (
    !row.is_platform_admin &&
    row.has_external_membership &&
    !row.has_staff_membership &&
    !row.has_effective_membership
  );
}
