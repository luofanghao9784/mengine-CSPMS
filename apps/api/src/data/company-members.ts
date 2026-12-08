import {
  TENANT_ROLE_DISPLAY_NAMES,
  type TenantRoleCode,
  redactIdCard,
  redactPhone,
} from '@mengine/shared';

import type { TenantScope } from '../permissions/scope.ts';
import { revokeAllAuthSessionsForUser } from './auth-sessions.ts';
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
         (m.signature_storage_key IS NOT NULL) AS has_signature,
         r.code AS role_code,
         u.display_name, u.phone, u.is_active AS user_is_active,
         u.id_card_last6, u.updated_at AS user_updated_at,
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
  /** F-95e：成员是否有电子签名；只进详情，不进列表。 */
  has_signature: boolean;
  created_at: Date;
  display_name: string;
  phone: string;
  user_is_active: boolean;
  id_card_last6: string | null;
  user_updated_at: Date;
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
  /** 当前调用者能否删除该成员；由路由按与 DELETE 接口相同的规则计算。 */
  readonly canDelete?: boolean;
}

/** 成员详情：在列表字段上补充编辑所需的身份证后 6 位与用户资料更新时间。 */
export interface CompanyMemberDetail extends CompanyMemberSummary {
  /** 有管理权限时为后 6 位明文；仅查看权限时为公共函数脱敏后的值。 */
  readonly idCardLast6: string | null;
  /** 取 `users.updated_at`，供资料编辑做并发校验。 */
  readonly updatedAt: string;
  /** F-95e：是否已有电子签名；不返回存储键或文件内容。 */
  readonly hasSignature: boolean;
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

/** 详情：身份证后 6 位按调用方权限决定明文或公共函数脱敏后的值。 */
function toDetail(
  row: CompanyMemberRow,
  currentUserId: string,
  canManage: boolean,
): CompanyMemberDetail {
  return {
    ...toSummary(row, currentUserId),
    idCardLast6: canManage ? row.id_card_last6 : (redactIdCard(row.id_card_last6) ?? null),
    updatedAt: row.user_updated_at.toISOString(),
    hasSignature: row.has_signature,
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
            display_name, phone, user_is_active, id_card_last6, user_updated_at,
            has_signature, seq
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
            display_name, phone, user_is_active, id_card_last6, user_updated_at,
            has_signature, seq
     FROM ranked
     WHERE id = $2`,
    [scope.tenantId, memberId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toSummary(row, currentUserId);
}

export async function findCompanyMemberProfile(
  db: Db,
  scope: TenantScope,
  memberId: string,
  currentUserId: string,
  canManage: boolean,
): Promise<CompanyMemberDetail | null> {
  const result = await db.query<CompanyMemberRow>(
    `${COMPANY_MEMBER_RANKED}
     SELECT id, user_id, role_code, is_owner, is_active, created_at,
            display_name, phone, user_is_active, id_card_last6, user_updated_at,
            has_signature, seq
     FROM ranked
     WHERE id = $2`,
    [scope.tenantId, memberId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toDetail(row, currentUserId, canManage);
}

export interface UpdateCompanyMemberProfileInput {
  readonly name?: string;
  readonly phone?: string;
  /** `undefined` 表示不改；`null` 表示清空。 */
  readonly idCardLast6?: string | null;
  /** 客户端最后读到的 `users.updated_at`（ISO）；不一致时按并发修改拒绝。 */
  readonly expectedUpdatedAt?: string;
}

interface LockedProfileRow {
  id: string;
  user_id: string;
  phone: string;
  id_card_last6: string | null;
  user_updated_at: Date;
}

/**
 * 资料编辑：只改 `users` 的姓名、手机号、身份证后 6 位，并显式 `SET updated_at = NOW()`。
 * 不改角色、启用状态、密码或 token_version；手机号撞号按新错误码拒绝，不做账号合并。
 */
export async function updateCompanyMemberProfile(
  db: Db,
  scope: TenantScope,
  memberId: string,
  input: UpdateCompanyMemberProfileInput,
  currentUserId: string,
): Promise<CompanyMemberDetail> {
  return db.transaction(async (tx) => {
    const locked = await tx.query<LockedProfileRow>(
      `SELECT m.id, m.user_id, u.phone, u.id_card_last6, u.updated_at AS user_updated_at
       FROM tenant_members m
       INNER JOIN users u ON u.id = m.user_id
       WHERE m.tenant_id = $1 AND m.id = $2 AND m.kind = 'staff' AND m.party_id IS NULL
       FOR UPDATE OF m, u`,
      [scope.tenantId, memberId],
    );
    const current = locked.rows[0];
    if (current === undefined) {
      throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
    }
    if (
      input.expectedUpdatedAt !== undefined &&
      new Date(input.expectedUpdatedAt).getTime() !== current.user_updated_at.getTime()
    ) {
      throw new DataError(DATA_ERROR_CODES.memberUpdateConflict, '成员资料已被修改，请刷新后重试');
    }

    if (input.phone !== undefined && input.phone !== current.phone) {
      // 先查一次给出明确错误；并发写入仍由 users_phone_key 唯一约束兜底。
      const holder = await tx.query<{ id: string }>(
        `SELECT id FROM users WHERE phone = $1 AND id <> $2`,
        [input.phone, current.user_id],
      );
      if (holder.rows[0] !== undefined) {
        throw new DataError(DATA_ERROR_CODES.memberPhoneExists, '手机号已存在');
      }
    }

    const assignments: string[] = [];
    const params: unknown[] = [current.user_id];
    if (input.name !== undefined) {
      params.push(input.name);
      assignments.push(`display_name = $${params.length}`);
    }
    if (input.phone !== undefined) {
      params.push(input.phone);
      assignments.push(`phone = $${params.length}`);
    }
    if (input.idCardLast6 !== undefined) {
      params.push(input.idCardLast6);
      assignments.push(`id_card_last6 = $${params.length}`);
    }
    assignments.push('updated_at = NOW()');

    const updated = await tx.query<{ id: string }>(
      `UPDATE users SET ${assignments.join(', ')} WHERE id = $1 RETURNING id`,
      params,
    );
    if (updated.rowCount !== 1) {
      throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
    }

    const detail = await findCompanyMemberProfile(tx, scope, memberId, currentUserId, true);
    if (detail === null) {
      throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
    }
    return detail;
  });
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

/** 用户是否还有「成员启用且所属公司启用」的可用归属；与登录闸门同口径，停用公司不计入。 */
async function hasActiveTenantMembership(db: Db, userId: string): Promise<boolean> {
  const remaining = await db.query<{ has_active: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM tenant_members tm
       INNER JOIN tenants t ON t.id = tm.tenant_id
       WHERE tm.user_id = $1 AND tm.is_active = TRUE AND t.is_active = TRUE
     ) AS has_active`,
    [userId],
  );
  return remaining.rows[0]?.has_active === true;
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
      if (!(await hasActiveTenantMembership(tx, current.userId))) {
        await bumpTokenVersion(tx, current.userId);
      }
    }
  });
}

/**
 * 删除公司成员（F-95d）：软删除 `tenant_members` 关系，并级联处理项目归属与登录边界。
 *
 * 同一事务内：
 * 1. 锁定并复核目标仍是本公司内部员工、处于启用状态、且不是主管理员；
 * 2. 停用成员关系；
 * 3. 停用其在本公司的全部项目成员关系（项目人数只统计启用成员，不会留下悬挂引用）；
 * 4. 与停用路径同口径决定登录边界：如果该用户在**其他启用公司仍有启用成员关系**，
 *    只停用本公司关系，不吊销会话、不递增 `token_version`；其其他公司登录保持有效，
 *    本公司上下文由 `findActiveTenantMemberForUser` 拒绝（403）。
 *    仅当该用户已无任何可用归属时，才先递增 `token_version`，再吊销全部服务端会话，
 *    旧令牌立即 401。
 *
 * 会话表没有租户列，无法只吊销某一个公司的会话；因此不把「全局登出」当作满足本租户边界，
 * 而是沿用停用路径的「剩余可用归属」判断，避免误伤其他公司的有效登录。
 */
export async function deleteCompanyMember(
  db: Db,
  scope: TenantScope,
  memberId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const current = await lockTenantMemberForUpdate(tx, scope, memberId);
    if (current === null || current.kind !== 'staff' || current.partyId !== null) {
      throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
    }
    if (current.isOwner) {
      throw new DataError(DATA_ERROR_CODES.cannotDeactivateOwner, '不能删除主管理员');
    }
    if (!current.isActive) {
      throw new DataError(DATA_ERROR_CODES.memberInactive, '该成员已停用或已删除');
    }

    const updated = await tx.query<{ id: string }>(
      `UPDATE tenant_members SET is_active = FALSE
       WHERE tenant_id = $1 AND id = $2 AND kind = 'staff' AND party_id IS NULL AND is_active = TRUE
       RETURNING id`,
      [scope.tenantId, memberId],
    );
    if (updated.rows[0] === undefined) {
      throw new DataError(DATA_ERROR_CODES.memberInactive, '该成员已停用或已删除');
    }

    await tx.query(
      `UPDATE project_members SET is_active = FALSE
       WHERE tenant_id = $1 AND tenant_member_id = $2 AND is_active = TRUE`,
      [scope.tenantId, memberId],
    );

    if (!(await hasActiveTenantMembership(tx, current.userId))) {
      await bumpTokenVersion(tx, current.userId);
      await revokeAllAuthSessionsForUser(tx, current.userId);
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
