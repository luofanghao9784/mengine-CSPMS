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
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

const MEMBER_SELECT = `SELECT m.id, m.tenant_id, m.user_id, m.kind, m.role_id,
                              r.code AS role_code, m.is_owner, m.party_id,
                              m.is_active, m.created_at, m.updated_at
                       FROM tenant_members m
                       LEFT JOIN roles r ON r.id = m.role_id`;

const MEMBER_WITH_TENANT_NAME_SELECT = `SELECT m.id, m.tenant_id, m.user_id, m.kind, m.role_id,
                                               r.code AS role_code, m.is_owner, m.party_id,
                                               m.is_active, m.created_at, m.updated_at,
                                               t.name AS tenant_name
                                        FROM tenant_members m
                                        LEFT JOIN roles r ON r.id = m.role_id
                                        INNER JOIN tenants t ON t.id = m.tenant_id`;

declare const activeMembershipBrand: unique symbol;

/** 仅可由 `listActiveTenantMembershipsForUser` 构造；业务层不得手拼。 */
export type ActiveTenantMembership = TenantMemberWithName & {
  readonly [activeMembershipBrand]: true;
};

export interface TenantMemberWithName extends TenantMemberRecord {
  readonly tenantName: string;
}

function toMemberRecord(row: MemberRow): TenantMemberRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    userId: row.user_id,
    kind: row.kind,
    roleId: row.role_id,
    roleCode: row.role_code,
    isOwner: row.is_owner,
    partyId: row.party_id,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function markActiveMembership(row: TenantMemberWithName): ActiveTenantMembership {
  return row as ActiveTenantMembership;
}

/** 用户在某租户下的活跃成员行；用户或成员停用则返回 null。 */
export async function findActiveTenantMemberForUser(
  db: Db,
  userId: string,
  tenantId: string,
): Promise<TenantMemberRecord | null> {
  const result = await db.query<MemberRow>(
    `${MEMBER_SELECT}
     INNER JOIN users u ON u.id = m.user_id
     WHERE m.user_id = $1 AND m.tenant_id = $2
       AND m.is_active = TRUE AND u.is_active = TRUE`,
    [userId, tenantId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toMemberRecord(row);
}

/** 列出用户的全部活跃公司成员关系（含租户名），按租户名排序。 */
export async function listActiveTenantMembershipsForUser(
  db: Db,
  userId: string,
): Promise<readonly ActiveTenantMembership[]> {
  const result = await db.query<MemberRow & { tenant_name: string }>(
    `${MEMBER_WITH_TENANT_NAME_SELECT}
     INNER JOIN users u ON u.id = m.user_id
     WHERE m.user_id = $1 AND m.is_active = TRUE AND u.is_active = TRUE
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