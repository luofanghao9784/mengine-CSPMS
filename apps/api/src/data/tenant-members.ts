import type { TenantScope } from '../permissions/scope.ts';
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

/**
 * 跨租户列出用户的全部成员关系；仅供平台级/本人场景，调用方须自行校验租户范围。
 */
export async function listMembershipsForUser(db: Db, userId: string): Promise<readonly TenantMemberRecord[]> {
  const result = await db.query<MemberRow>(`${MEMBER_SELECT} WHERE m.user_id = $1 ORDER BY m.created_at`, [
    userId,
  ]);
  return result.rows.map(toMemberRecord);
}

/**
 * 跨租户只读判定：该用户是否在任何租户有外部单位成员关系（含已停用）。
 *
 * 身份互斥规则（J-03）：外部单位联系人账号不得反向复用为员工或主管理员。
 * 只返回布尔，不返回租户 ID、单位 ID 或名称，避免把跨租户存在性带进错误响应。
 */
export async function userHasExternalMembership(db: Db, userId: string): Promise<boolean> {
  const result = await db.query<{ has_external: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM tenant_members tm
       WHERE tm.user_id = $1 AND tm.kind = 'external'
     ) AS has_external`,
    [userId],
  );
  return result.rows[0]?.has_external === true;
}

export async function findRoleIdByCode(db: Db, roleCode: string): Promise<string> {
  const result = await db.query<{ id: string }>(`SELECT id FROM roles WHERE code = $1`, [roleCode]);
  const id = result.rows[0]?.id;
  if (id === undefined) {
    throw new Error(`角色 ${roleCode} 不存在`);
  }
  return id;
}

async function findRoleCodeById(db: Db, roleId: string): Promise<string | null> {
  const result = await db.query<{ code: string }>(`SELECT code FROM roles WHERE id = $1`, [roleId]);
  return result.rows[0]?.code ?? null;
}

export interface AddTenantMemberInput {
  readonly userId: string;
  readonly kind: 'staff' | 'external';
  readonly roleId?: string | null;
  readonly isOwner?: boolean;
  readonly partyId?: string | null;
  /** 创建时直接指定启用状态；默认启用。 */
  readonly isActive?: boolean;
}

/** 添加普通成员；不得直接创建 `company_admin`（开租户走 `provisionTenantOwnerMember`）。 */
export async function addTenantMember(
  db: Db,
  scope: TenantScope,
  input: AddTenantMemberInput,
): Promise<TenantMemberRecord> {
  if (input.isOwner === true) {
    throw new DataError(
      DATA_ERROR_CODES.cannotAssignCompanyAdminDirectly,
      '不能直接创建主管理员成员',
    );
  }
  if (input.roleId !== undefined && input.roleId !== null) {
    const code = await findRoleCodeById(db, input.roleId);
    if (code === 'company_admin') {
      throw new DataError(
        DATA_ERROR_CODES.cannotAssignCompanyAdminDirectly,
        '不能直接添加公司管理员，请使用成员角色变更服务',
      );
    }
  }

  const result = await db.query<MemberRow>(
    `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id, is_owner, party_id, is_active)
     VALUES ($1, $2, $3, $4, FALSE, $5, COALESCE($6, TRUE))
     RETURNING id, tenant_id, user_id, kind, role_id, NULL::text AS role_code,
               is_owner, party_id, is_active, created_at, updated_at`,
    [
      scope.tenantId,
      input.userId,
      input.kind,
      input.roleId ?? null,
      input.partyId ?? null,
      input.isActive ?? null,
    ],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('添加成员失败：没有返回行');
  }
  const record = await findTenantMemberById(db, scope, row.id);
  if (record === null) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
  }
  return record;
}

/**
 * 平台开租户命令专用：创建 `company_admin` + `is_owner` 的首个成员。
 * 不经过「主管理员管理公司管理员」规则。
 */
export async function provisionTenantOwnerMember(
  db: Db,
  input: { readonly tenantId: string; readonly userId: string; readonly adminRoleId: string },
): Promise<TenantMemberRecord> {
  const result = await db.query<MemberRow>(
    `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id, is_owner, party_id)
     VALUES ($1, $2, 'staff', $3, TRUE, NULL)
     RETURNING id, tenant_id, user_id, kind, role_id, NULL::text AS role_code,
               is_owner, party_id, is_active, created_at, updated_at`,
    [input.tenantId, input.userId, input.adminRoleId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('添加主管理员失败：没有返回行');
  }
  const enriched = await db.query<MemberRow>(
    `${MEMBER_SELECT} WHERE m.tenant_id = $1 AND m.id = $2`,
    [input.tenantId, row.id],
  );
  const full = enriched.rows[0];
  if (full === undefined) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
  }
  return toMemberRecord(full);
}

export async function setTenantMemberActive(
  db: Db,
  scope: TenantScope,
  memberId: string,
  isActive: boolean,
): Promise<TenantMemberRecord> {
  return db.transaction(async (tx) => {
    if (!isActive) {
      const current = await findTenantMemberById(tx, scope, memberId);
      if (current === null) {
        throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
      }
      if (current.isOwner) {
        throw new DataError(DATA_ERROR_CODES.cannotDeactivateOwner, '不能停用主管理员成员，须先转移所有权');
      }
    }
    const result = await tx.query<{ id: string }>(
      `UPDATE tenant_members SET is_active = $3
       WHERE tenant_id = $1 AND id = $2
       RETURNING id`,
      [scope.tenantId, memberId, isActive],
    );
    if (result.rows[0] === undefined) {
      throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
    }
    if (!isActive) {
      await tx.query(
        `UPDATE project_members SET is_active = FALSE
         WHERE tenant_id = $1 AND tenant_member_id = $2 AND is_active = TRUE`,
        [scope.tenantId, memberId],
      );
    }
    const enriched = await tx.query<MemberRow>(
      `${MEMBER_SELECT} WHERE m.tenant_id = $1 AND m.id = $2`,
      [scope.tenantId, memberId],
    );
    const full = enriched.rows[0];
    if (full === undefined) {
      throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
    }
    return toMemberRecord(full);
  });
}

export async function findTenantMemberById(
  db: Db,
  scope: TenantScope,
  memberId: string,
): Promise<TenantMemberRecord | null> {
  const result = await db.query<MemberRow>(
    `${MEMBER_SELECT} WHERE m.tenant_id = $1 AND m.id = $2`,
    [scope.tenantId, memberId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toMemberRecord(row);
}

/** 事务内锁定成员行。不属于本租户时返回 null（不泄露跨租户存在性）。 */
export async function lockTenantMemberForUpdate(
  db: Db,
  scope: TenantScope,
  memberId: string,
): Promise<TenantMemberRecord | null> {
  const result = await db.query<MemberRow>(
    `${MEMBER_SELECT} WHERE m.tenant_id = $1 AND m.id = $2 FOR UPDATE OF m`,
    [scope.tenantId, memberId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toMemberRecord(row);
}
export interface ActiveStaffMemberOption {
  readonly id: string;
  readonly displayName: string;
}

/** 公司项目「负责人」下拉候选：本公司在职内部员工。 */
export async function listActiveStaffMemberOptions(
  db: Db,
  scope: TenantScope,
): Promise<readonly ActiveStaffMemberOption[]> {
  const result = await db.query<{ id: string; display_name: string }>(
    `SELECT tm.id, u.display_name
     FROM tenant_members tm
     INNER JOIN users u ON u.id = tm.user_id
     WHERE tm.tenant_id = $1
       AND tm.kind = 'staff'
       AND tm.is_active = TRUE
       AND u.is_active = TRUE
     ORDER BY u.display_name, tm.id`,
    [scope.tenantId],
  );
  return result.rows.map((row) => ({ id: row.id, displayName: row.display_name }));
}
