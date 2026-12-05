import type { Db } from './db.ts';
import type { PlatformAdminScope } from './platform-scope.ts';
import {
  PLATFORM_USER_EDITABLE_ROLE_CODES,
  platformUserCapabilities,
} from './platform-user-policy.ts';
import {
  PlatformUserStateError,
  applyPlatformUserStateInTransaction,
  type PlatformUserStateErrorCode,
} from './platform-user-state.ts';
import { findRoleIdByCode } from './tenant-members.ts';

/**
 * F-91-5 平台编辑用户资料与本公司角色。
 *
 * 一个编辑弹窗对应一次**原子**保存：姓名、手机号、证件尾号属于全局用户；角色、启用状态
 * 属于选中的公司成员关系。需要启停时在同一事务里调用 F-91-4 的
 * `applyPlatformUserStateInTransaction`；即使公司或账号已停用，也可以停用仍启用的成员关系。
 * 任一项失败整体回滚，零部分写入、不吊销会话、不递增 `token_version`。
 *
 * 资格规则只来自 F-91-1 的 `platformUserCapabilities`，事务内按最新数据重判：
 * 公司管理员/主管理员、平台账号、外部单位成员、非 staff 行一律零写入（403 或 404）。
 * 加锁顺序沿用 #272：先 `users` 行 `FOR UPDATE`，再 `tenant_members` 目标行 `FOR UPDATE`。
 */

export type PlatformEditableRoleCode = (typeof PLATFORM_USER_EDITABLE_ROLE_CODES)[number];

/**
 * 并发校验用的成员关系快照。
 *
 * `active` 表示该行当前是否**整体可用**（成员、所属公司、全局账号均启用），
 * 与 F-91-1 详情里的 `status === 'active'` 同口径；详情里的 `memberActive` 用于表单回填。
 */
export interface PlatformUserEditRowSnapshot {
  readonly roleCode: string;
  readonly active: boolean;
}

export interface PlatformUserEditInput {
  readonly memberId: string;
  /** 资料版本：用户行 `users.updated_at` 的 ISO 字符串。 */
  readonly expectedUpdatedAt: string;
  /** 成员关系快照：当前角色与当前整体可用状态。 */
  readonly rowSnapshot: PlatformUserEditRowSnapshot;
  /** 只有显式传入才改；`undefined` 表示不改。姓名已在路由去首尾空白。 */
  readonly name?: string;
  /** 只有显式传入才改；`undefined` 表示不改。路由已拒绝掩码值与内部空白。 */
  readonly phone?: string;
  /** `undefined` 表示不改，`null` 表示清空，六位数字表示改为该值。 */
  readonly idCardLast6?: string | null;
  /** 只改选中成员关系的角色；`undefined` 表示不改。 */
  readonly roleCode?: PlatformEditableRoleCode;
  /** 成员关系的目标启用状态；`undefined` 表示不改，启用仍须遵守账号确认规则。 */
  readonly active?: boolean;
  /** 多公司用户改全局资料时必须显式为 true。 */
  readonly acknowledgeGlobalEffect: boolean;
}

/** 事务内拒绝原因；只供服务端路由映射，不携带当前值或其他公司信息。 */
export type PlatformUserEditRefusalCode =
  | 'memberNotFound'
  | 'targetForbidden'
  | 'conflict'
  | 'globalEffectRequiresConfirmation'
  | 'phoneExists';

class PlatformUserEditRefusedError extends Error {
  readonly code: PlatformUserEditRefusalCode;

  constructor(code: PlatformUserEditRefusalCode) {
    super(code);
    this.name = 'PlatformUserEditRefusedError';
    this.code = code;
  }
}

export type EditPlatformUserOutcome =
  | { readonly kind: 'updated'; readonly accountDisabled: boolean }
  | { readonly kind: PlatformUserEditRefusalCode }
  | { readonly kind: 'stateRejected'; readonly code: PlatformUserStateErrorCode };

function isUniqueViolationError(error: unknown): error is {
  readonly code: '23505';
  readonly constraint?: unknown;
  readonly message?: unknown;
} {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { readonly code?: unknown }).code === '23505'
  );
}

/** 只按约束名判断手机号全局唯一冲突；不读取 pg DETAIL（可能含电话明文）。 */
function isUsersPhoneUniqueViolation(error: {
  readonly constraint?: unknown;
  readonly message?: unknown;
}): boolean {
  if (error.constraint === 'users_phone_key') {
    return true;
  }
  return typeof error.message === 'string' && error.message.includes('users_phone_key');
}

interface EditTargetRow {
  readonly user_id: string;
  readonly tenant_id: string;
  readonly kind: string;
  readonly party_id: string | null;
  readonly is_owner: boolean;
  readonly member_active: boolean;
  readonly role_code: string | null;
  readonly display_name: string;
  readonly phone: string;
  readonly id_card_last6: string | null;
  readonly user_active: boolean;
  readonly is_platform_admin: boolean;
  readonly tenant_active: boolean;
  readonly user_updated_at: Date;
  readonly admin_in_other_company: boolean;
  readonly has_other_memberships: boolean;
}

async function editInTransaction(
  tx: Db,
  scope: PlatformAdminScope,
  input: PlatformUserEditInput,
): Promise<EditPlatformUserOutcome> {
  // 只取 user_id，不加锁；随后按固定顺序先锁用户行，再锁目标成员行。
  const owner = await tx.query<{ user_id: string }>(
    'SELECT user_id FROM tenant_members WHERE id = $1',
    [input.memberId],
  );
  const ownerRow = owner.rows[0];
  if (ownerRow === undefined) {
    throw new PlatformUserEditRefusedError('memberNotFound');
  }

  const lockedUser = await tx.query<{ id: string }>(
    'SELECT id FROM users WHERE id = $1 FOR UPDATE',
    [ownerRow.user_id],
  );
  if (lockedUser.rows[0] === undefined) {
    throw new PlatformUserEditRefusedError('memberNotFound');
  }

  const target = await tx.query<EditTargetRow>(
    `SELECT m.user_id, m.tenant_id, m.kind, m.party_id, m.is_owner,
            m.is_active AS member_active, r.code AS role_code,
            u.display_name, u.phone, u.id_card_last6, u.is_active AS user_active,
            u.is_platform_admin, u.updated_at AS user_updated_at,
            t.is_active AS tenant_active,
            EXISTS (
              SELECT 1
              FROM tenant_members om
              LEFT JOIN roles orl ON orl.id = om.role_id
              WHERE om.user_id = m.user_id
                AND om.id <> m.id
                AND (om.is_owner = TRUE OR orl.code = 'company_admin')
            ) AS admin_in_other_company,
            EXISTS (
              SELECT 1
              FROM tenant_members om
              WHERE om.user_id = m.user_id
                AND om.id <> m.id
            ) AS has_other_memberships
     FROM tenant_members m
     INNER JOIN users u ON u.id = m.user_id
     INNER JOIN tenants t ON t.id = m.tenant_id
     LEFT JOIN roles r ON r.id = m.role_id
     WHERE m.id = $1
     FOR UPDATE OF m`,
    [input.memberId],
  );
  const row = target.rows[0];
  if (row === undefined) {
    throw new PlatformUserEditRefusedError('memberNotFound');
  }

  const inRoster = row.kind === 'staff' && row.party_id === null && !row.is_platform_admin;
  if (!inRoster) {
    throw new PlatformUserEditRefusedError('memberNotFound');
  }

  // 资格规则唯一来源：F-91-1 能力位。受保护目标（管理员/主管理员）零写入。
  const capabilities = platformUserCapabilities({
    roleCode: row.role_code,
    isOwner: row.is_owner,
    memberActive: row.member_active,
    userActive: row.user_active,
    tenantActive: row.tenant_active,
    adminInOtherCompany: row.admin_in_other_company,
  });
  if (!capabilities.canEdit) {
    throw new PlatformUserEditRefusedError('targetForbidden');
  }

  const currentActive = row.member_active && row.user_active && row.tenant_active;
  if (
    platformUserEditHasConflict({
      expectedUpdatedAt: input.expectedUpdatedAt,
      rowSnapshot: input.rowSnapshot,
      current: {
        updatedAt: row.user_updated_at,
        roleCode: row.role_code,
        active: currentActive,
      },
    })
  ) {
    throw new PlatformUserEditRefusedError('conflict');
  }

  // 只把「值真的变了」的全局资料字段计入改动；提交相同值不是改动。
  const nameChanged = input.name !== undefined && input.name !== row.display_name;
  const phoneChanged = input.phone !== undefined && input.phone !== row.phone;
  const idCardChanged =
    input.idCardLast6 !== undefined && input.idCardLast6 !== row.id_card_last6;
  const profileChanged = nameChanged || phoneChanged || idCardChanged;

  if (profileChanged && !capabilities.canEditGlobalProfile) {
    // 该用户在其他公司是公司管理员/主管理员：普通行也不能借改资料接管。
    throw new PlatformUserEditRefusedError('targetForbidden');
  }
  if (
    platformUserEditNeedsGlobalConfirmation({
      profileChanged,
      hasOtherMemberships: row.has_other_memberships,
      acknowledged: input.acknowledgeGlobalEffect,
    })
  ) {
    throw new PlatformUserEditRefusedError('globalEffectRequiresConfirmation');
  }

  if (phoneChanged) {
    // 先查一次给出明确结果；并发写入仍由 users_phone_key 唯一约束兜底。
    const holder = await tx.query<{ id: string }>(
      'SELECT id FROM users WHERE phone = $1 AND id <> $2',
      [input.phone, row.user_id],
    );
    if (holder.rows[0] !== undefined) {
      throw new PlatformUserEditRefusedError('phoneExists');
    }
  }

  if (profileChanged) {
    const assignments: string[] = [];
    const params: unknown[] = [row.user_id];
    if (nameChanged) {
      params.push(input.name);
      assignments.push(`display_name = $${params.length}`);
    }
    if (phoneChanged) {
      params.push(input.phone);
      assignments.push(`phone = $${params.length}`);
    }
    if (idCardChanged) {
      params.push(input.idCardLast6);
      assignments.push(`id_card_last6 = $${params.length}`);
    }
    // 只有真的写全局资料时才推进资料版本，供下一次并发校验使用。
    assignments.push('updated_at = NOW()');

    const updated = await tx.query<{ id: string }>(
      `UPDATE users SET ${assignments.join(', ')} WHERE id = $1 RETURNING id`,
      params,
    );
    if (updated.rows[0] === undefined) {
      throw new PlatformUserEditRefusedError('memberNotFound');
    }
  }

  const roleChanged = input.roleCode !== undefined && input.roleCode !== row.role_code;
  if (roleChanged && input.roleCode !== undefined) {
    const roleId = await findRoleIdByCode(tx, input.roleCode);
    const updatedRole = await tx.query<{ id: string }>(
      `UPDATE tenant_members SET role_id = $3
       WHERE tenant_id = $1 AND id = $2 AND kind = 'staff' AND party_id IS NULL
       RETURNING id`,
      [row.tenant_id, input.memberId, roleId],
    );
    if (updatedRole.rows[0] === undefined) {
      throw new PlatformUserEditRefusedError('memberNotFound');
    }
  }

  // 启用沿用整体状态判断，账号全局停用时仍需确认；停用只看锁内的成员关系状态。
  const shouldActivate = input.active === true && !currentActive;
  const shouldDeactivate = input.active === false && row.member_active;
  if (shouldActivate || shouldDeactivate) {
    await applyPlatformUserStateInTransaction(tx, scope, input.memberId, {
      action: shouldActivate ? 'activate' : 'deactivate',
      confirmEnableAccount: false,
    });
  }

  const account = await tx.query<{ is_active: boolean }>(
    'SELECT is_active FROM users WHERE id = $1',
    [row.user_id],
  );
  return { kind: 'updated', accountDisabled: account.rows[0]?.is_active !== true };
}

export interface PlatformUserEditCurrentState {
  /** 用户行 `users.updated_at`。 */
  readonly updatedAt: Date;
  /** 成员关系当前角色；无角色时传 `null`。 */
  readonly roleCode: string | null;
  /** 该行当前是否整体可用（成员、公司、账号均启用）。 */
  readonly active: boolean;
}

export interface PlatformUserEditConflictInput {
  readonly expectedUpdatedAt: string;
  readonly rowSnapshot: PlatformUserEditRowSnapshot;
  readonly current: PlatformUserEditCurrentState;
}

/**
 * 纯判定：资料版本或成员关系快照与当前值不一致即为旧弹窗。
 *
 * 时间按毫秒比较（`toISOString()` 只有毫秒精度，数据库列是微秒），与公司端
 * `updateCompanyMemberProfile` 的 `expectedUpdatedAt` 口径一致。不返回当前值。
 */
export function platformUserEditHasConflict(input: PlatformUserEditConflictInput): boolean {
  if (new Date(input.expectedUpdatedAt).getTime() !== input.current.updatedAt.getTime()) {
    return true;
  }
  if (input.rowSnapshot.roleCode !== (input.current.roleCode ?? '')) {
    return true;
  }
  return input.rowSnapshot.active !== input.current.active;
}

export interface PlatformUserEditGlobalEffectInput {
  /** 本次是否真的改动了姓名/手机号/证件尾号（提交相同值不算改动）。 */
  readonly profileChanged: boolean;
  /** 除本行外该用户是否还有任意其他成员关系（含停用、外部）。 */
  readonly hasOtherMemberships: boolean;
  readonly acknowledged: boolean;
}

/** 纯判定：多公司用户改全局资料而未显式确认，必须拒绝且零写入。 */
export function platformUserEditNeedsGlobalConfirmation(
  input: PlatformUserEditGlobalEffectInput,
): boolean {
  return input.profileChanged && input.hasOtherMemberships && !input.acknowledged;
}

/**
 * 平台管理员原子编辑一个名册内成员行。
 *
 * 预查（不存在/平台账号/外部/非 staff）与角色、资料、启停写入在同一事务里；
 * 手机号撞号统一映射为与 F-91-2 创建相同的 `phoneExists`，其他唯一约束照常抛出。
 */
export async function editPlatformUser(
  db: Db,
  scope: PlatformAdminScope,
  input: PlatformUserEditInput,
): Promise<EditPlatformUserOutcome> {
  // 平台写动作跨越所有公司；范围参数只声明调用来源，只能由路由复核平台标记后构造。
  void scope;
  try {
    return await db.transaction((tx) => editInTransaction(tx, scope, input));
  } catch (error) {
    if (isUniqueViolationError(error) && isUsersPhoneUniqueViolation(error)) {
      return { kind: 'phoneExists' };
    }
    if (error instanceof PlatformUserEditRefusedError) {
      return { kind: error.code };
    }
    if (error instanceof PlatformUserStateError) {
      return { kind: 'stateRejected', code: error.code };
    }
    throw error;
  }
}
