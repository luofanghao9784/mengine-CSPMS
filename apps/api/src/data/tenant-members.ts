import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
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

export async function listMembershipsForUser(db: Db, userId: string): Promise<readonly TenantMemberRecord[]> {
  const result = await db.query<MemberRow>(`${MEMBER_SELECT} WHERE m.user_id = $1 ORDER BY m.created_at`, [
    userId,
  ]);
  return result.rows.map(toMemberRecord);
}

export interface AddTenantMemberInput {
  readonly tenantId: string;
  readonly userId: string;
  readonly kind: 'staff' | 'external';
  readonly roleId?: string | null;
  readonly isOwner?: boolean;
  readonly partyId?: string | null;
}

export async function addTenantMember(db: Db, input: AddTenantMemberInput): Promise<TenantMemberRecord> {
  const result = await db.query<MemberRow>(
    `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id, is_owner, party_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, tenant_id, user_id, kind, role_id, NULL::text AS role_code,
               is_owner, party_id, is_active, created_at, updated_at`,
    [
      input.tenantId,
      input.userId,
      input.kind,
      input.roleId ?? null,
      input.isOwner ?? false,
      input.partyId ?? null,
    ],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('添加成员失败：没有返回行');
  }
  const enriched = await db.query<MemberRow>(`${MEMBER_SELECT} WHERE m.id = $1`, [row.id]);
  const full = enriched.rows[0];
  if (full === undefined) {
    throw new Error('添加成员失败：无法读取成员');
  }
  return toMemberRecord(full);
}

export async function setTenantMemberActive(
  db: Db,
  memberId: string,
  isActive: boolean,
): Promise<TenantMemberRecord> {
  const result = await db.query<{ id: string }>(
    `UPDATE tenant_members SET is_active = $2 WHERE id = $1 RETURNING id`,
    [memberId, isActive],
  );
  if (result.rows[0] === undefined) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
  }
  const enriched = await db.query<MemberRow>(`${MEMBER_SELECT} WHERE m.id = $1`, [memberId]);
  const full = enriched.rows[0];
  if (full === undefined) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
  }
  return toMemberRecord(full);
}

export async function findTenantMemberById(db: Db, memberId: string): Promise<TenantMemberRecord | null> {
  const result = await db.query<MemberRow>(`${MEMBER_SELECT} WHERE m.id = $1`, [memberId]);
  const row = result.rows[0];
  return row === undefined ? null : toMemberRecord(row);
}

export async function findRoleIdByCode(db: Db, roleCode: string): Promise<string> {
  const result = await db.query<{ id: string }>(`SELECT id FROM roles WHERE code = $1`, [roleCode]);
  const id = result.rows[0]?.id;
  if (id === undefined) {
    throw new Error(`角色 ${roleCode} 不存在`);
  }
  return id;
}
