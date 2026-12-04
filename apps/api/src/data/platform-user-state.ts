import type { Db } from './db.ts';
import { revokeAllAuthSessionsForUser } from './auth-sessions.ts';
import type { PlatformAdminScope } from './platform-scope.ts';
import {
  platformUserCapabilities,
  type PlatformUserTargetSnapshot,
} from './platform-user-policy.ts';
import { bumpTokenVersion } from './users.ts';

/**
 * F-91-4 平台成员启停与软删除的数据规则。
 *
 * 一行 = 一个公司内部员工成员关系。停用/删除某公司关系只停该成员与该成员在本公司的
 * 项目成员关系；启用只恢复本成员关系，不恢复旧项目岗位、不启用公司、不解封其他归属。
 * 资格规则复用 F-91-1 的 `platformUserCapabilities`，写入事务内重读最新状态复核。
 *
 * 与 F-95 公司端「仍有其他可用公司时保留会话」有意相反：平台侧任一真实状态转换都
 * 在同一事务内 `bumpTokenVersion` + 吊销该用户全部服务端会话（只一次）。
 */

/** 纯判定结果：通过时说明要改哪些状态位；拒绝时给出稳定的业务原因。 */
export type PlatformUserStateErrorCode =
  | 'memberNotFound'
  | 'targetForbidden'
  | 'memberInactive'
  | 'memberActive'
  | 'accountActivationRequiresConfirmation';

export class PlatformUserStateError extends Error {
  readonly code: PlatformUserStateErrorCode;

  constructor(code: PlatformUserStateErrorCode, message: string) {
    super(message);
    this.name = 'PlatformUserStateError';
    this.code = code;
  }
}

export type PlatformMemberStateAction = 'activate' | 'deactivate' | 'delete';

/** 资格判定所需快照：F-91-1 的行快照 + 该行是否属于平台名册范围。 */
export interface PlatformMemberStateSnapshot extends PlatformUserTargetSnapshot {
  readonly inRoster: boolean;
}

export interface PlatformMemberStateInput {
  readonly action: PlatformMemberStateAction;
  readonly target: PlatformMemberStateSnapshot;
  /** 仅启用动作使用；账号被全局停用时须显式为 true。 */
  readonly confirmEnableAccount: boolean;
}

export type PlatformMemberStateDecision =
  | {
      readonly kind: 'allow';
      readonly action: 'activate';
      /** 本成员关系是否要由停用改为启用。 */
      readonly changeMember: boolean;
      /** 全局账号是否要由停用改为启用。 */
      readonly changeUser: boolean;
    }
  | {
      readonly kind: 'allow';
      readonly action: 'deactivate';
    }
  | {
      readonly kind: 'reject';
      readonly code: PlatformUserStateErrorCode;
    };

function reject(code: PlatformUserStateErrorCode): PlatformMemberStateDecision {
  return { kind: 'reject', code };
}

/**
 * 「是否还有其他可用归属」：只有成员关系启用且所属公司启用才算可用。
 * 与登录闸门 `isLoginBlockedByDisabledTenants` / `hasActiveTenantMembership` 同口径，
 * 停用公司的成员行不计入剩余归属。
 */
export interface UsableMembershipRow {
  readonly memberActive: boolean;
  readonly tenantActive: boolean;
}

export function hasUsableMembership(rows: readonly UsableMembershipRow[]): boolean {
  return rows.some((row) => row.memberActive && row.tenantActive);
}

/**
 * 判断一次启停/删除是否构成真实状态转换，能被允许时返回要写入的状态位。
 *
 * 顺序：先排除不在名册范围（不存在/平台账号/外部/非 staff），再按 F-91-1 能力位排
 * 除受保护目标（公司管理员/主管理员等 → 403），最后判断目标当前状态是否允许本次动作。
 * 没有状态位变化（重复停用/删除、成员与账号都已启用）一律拒绝，调用方不吊销会话。
 */
export function decidePlatformMemberState(
  input: PlatformMemberStateInput,
): PlatformMemberStateDecision {
  const { action, target, confirmEnableAccount } = input;
  if (!target.inRoster) {
    return reject('memberNotFound');
  }

  const capabilities = platformUserCapabilities(target);
  if (!capabilities.canToggle) {
    return reject('targetForbidden');
  }

  if (action === 'activate') {
    if (target.memberActive && target.userActive) {
      return reject('memberActive');
    }
    if (!target.userActive && !confirmEnableAccount) {
      return reject('accountActivationRequiresConfirmation');
    }
    return {
      kind: 'allow',
      action: 'activate',
      changeMember: !target.memberActive,
      changeUser: !target.userActive,
    };
  }

  if (action === 'delete') {
    // 删除 = 停用该关系；F-91-1 的 canDelete 只在成员关系仍启用时为 true。
    if (!capabilities.canDelete) {
      return reject('memberInactive');
    }
    return { kind: 'allow', action: 'deactivate' };
  }

  if (!target.memberActive) {
    return reject('memberInactive');
  }
  return { kind: 'allow', action: 'deactivate' };
}

export interface PlatformUserStateResult {
  /** 写入完成后该用户账号是否仍被全局停用。 */
  readonly accountDisabled: boolean;
}

interface PlatformStateTargetRow {
  readonly member_id: string;
  readonly user_id: string;
  readonly tenant_id: string;
  readonly kind: string;
  readonly party_id: string | null;
  readonly is_owner: boolean;
  readonly member_active: boolean;
  readonly user_active: boolean;
  readonly is_platform_admin: boolean;
  readonly tenant_active: boolean;
  readonly role_code: string | null;
  readonly admin_in_other_company: boolean;
}

export interface PlatformUserStateMutationInput {
  readonly action: PlatformMemberStateAction;
  readonly confirmEnableAccount: boolean;
}

function errorFor(code: PlatformUserStateErrorCode): PlatformUserStateError {
  switch (code) {
    case 'memberNotFound':
      return new PlatformUserStateError(code, '成员不存在');
    case 'targetForbidden':
      return new PlatformUserStateError(code, '无权操作');
    case 'memberInactive':
      return new PlatformUserStateError(code, '该成员已停用或已删除');
    case 'memberActive':
      return new PlatformUserStateError(code, '该成员已启用');
    case 'accountActivationRequiresConfirmation':
      return new PlatformUserStateError(code, '账号已被全局停用，确需启用请确认后重试');
  }
}

/**
 * 固定加锁顺序：先锁用户行，再锁目标成员行，之后才读其他成员关系与公司状态。
 * 同一用户的并发启停因此在用户行上串行，不会各自按旧的剩余归属做判断。
 *
 * F-91-5 编辑接口需要在**自己的编辑事务**里复用同一套启停写入（`Db.transaction` 不支持
 * 嵌套），因此把事务回调体抽成本函数；下面的三个既有导出入口只负责开启事务，行为、
 * SQL、加锁顺序、错误码与既有测试都不变。
 */
export async function applyPlatformUserStateInTransaction(
  tx: Db,
  scope: PlatformAdminScope,
  memberId: string,
  input: PlatformUserStateMutationInput,
): Promise<PlatformUserStateResult> {
  // 平台范围覆盖全部公司；范围参数只声明调用来源，不参与目标筛选。
  void scope;

  // 只取 user_id，不加锁；随后按固定顺序先锁用户行。
  const owner = await tx.query<{ user_id: string }>(
    'SELECT user_id FROM tenant_members WHERE id = $1',
    [memberId],
  );
  const ownerRow = owner.rows[0];
  if (ownerRow === undefined) {
    throw errorFor('memberNotFound');
  }

  const lockedUser = await tx.query<{ id: string }>(
    'SELECT id FROM users WHERE id = $1 FOR UPDATE',
    [ownerRow.user_id],
  );
  if (lockedUser.rows[0] === undefined) {
    throw errorFor('memberNotFound');
  }

  // 锁成员行并重读最新状态（角色、成员/用户/公司启用、其他公司管理员关系）。
  const target = await tx.query<PlatformStateTargetRow>(
    `SELECT m.id AS member_id, m.user_id, m.tenant_id, m.kind, m.party_id, m.is_owner,
            m.is_active AS member_active, u.is_active AS user_active, u.is_platform_admin,
            t.is_active AS tenant_active, r.code AS role_code,
            EXISTS (
              SELECT 1
              FROM tenant_members om
              LEFT JOIN roles orl ON orl.id = om.role_id
              WHERE om.user_id = m.user_id
                AND om.id <> m.id
                AND (om.is_owner = TRUE OR orl.code = 'company_admin')
            ) AS admin_in_other_company
     FROM tenant_members m
     INNER JOIN users u ON u.id = m.user_id
     INNER JOIN tenants t ON t.id = m.tenant_id
     LEFT JOIN roles r ON r.id = m.role_id
     WHERE m.id = $1
     FOR UPDATE OF m`,
    [memberId],
  );
  const row = target.rows[0];
  if (row === undefined) {
    throw errorFor('memberNotFound');
  }

  const decision = decidePlatformMemberState({
    action: input.action,
    target: {
      inRoster:
        row.kind === 'staff' && row.party_id === null && !row.is_platform_admin,
      roleCode: row.role_code,
      isOwner: row.is_owner,
      memberActive: row.member_active,
      userActive: row.user_active,
      tenantActive: row.tenant_active,
      adminInOtherCompany: row.admin_in_other_company,
    },
    confirmEnableAccount: input.confirmEnableAccount,
  });
  if (decision.kind === 'reject') {
    throw errorFor(decision.code);
  }

  if (decision.action === 'deactivate') {
    const updated = await tx.query<{ id: string }>(
      `UPDATE tenant_members SET is_active = FALSE
       WHERE tenant_id = $1 AND id = $2 AND is_active = TRUE
       RETURNING id`,
      [row.tenant_id, memberId],
    );
    if (updated.rows[0] === undefined) {
      throw errorFor('memberInactive');
    }
    await tx.query(
      `UPDATE project_members SET is_active = FALSE
       WHERE tenant_id = $1 AND tenant_member_id = $2 AND is_active = TRUE`,
      [row.tenant_id, memberId],
    );

    const remaining = await tx.query<{
      member_active: boolean;
      tenant_active: boolean;
    }>(
      `SELECT tm.is_active AS member_active, t.is_active AS tenant_active
       FROM tenant_members tm
       INNER JOIN tenants t ON t.id = tm.tenant_id
       WHERE tm.user_id = $1`,
      [row.user_id],
    );
    if (
      !hasUsableMembership(
        remaining.rows.map((item) => ({
          memberActive: item.member_active,
          tenantActive: item.tenant_active,
        })),
      )
    ) {
      await tx.query('UPDATE users SET is_active = FALSE WHERE id = $1', [row.user_id]);
    }
  } else {
    if (decision.changeMember) {
      await tx.query(
        `UPDATE tenant_members SET is_active = TRUE
         WHERE tenant_id = $1 AND id = $2`,
        [row.tenant_id, memberId],
      );
    }
    if (decision.changeUser) {
      await tx.query('UPDATE users SET is_active = TRUE WHERE id = $1', [row.user_id]);
    }
  }

  // 真实状态转换才走到这里：同一事务内只递增一次版本并吊销全部会话。
  await bumpTokenVersion(tx, row.user_id);
  await revokeAllAuthSessionsForUser(tx, row.user_id);

  const account = await tx.query<{ is_active: boolean }>(
    'SELECT is_active FROM users WHERE id = $1',
    [row.user_id],
  );
  return { accountDisabled: account.rows[0]?.is_active !== true };
}

async function mutatePlatformUserState(
  db: Db,
  scope: PlatformAdminScope,
  memberId: string,
  input: PlatformUserStateMutationInput,
): Promise<PlatformUserStateResult> {
  return db.transaction((tx) =>
    applyPlatformUserStateInTransaction(tx, scope, memberId, input),
  );
}

/** 启用本成员关系；账号被全局停用时必须显式确认后才一并启用。 */
export async function activatePlatformUserMember(
  db: Db,
  scope: PlatformAdminScope,
  memberId: string,
  options: { readonly confirmEnableAccount: boolean },
): Promise<PlatformUserStateResult> {
  return mutatePlatformUserState(db, scope, memberId, {
    action: 'activate',
    confirmEnableAccount: options.confirmEnableAccount,
  });
}

/** 停用本成员关系；若因此没有任何其他可用归属，同事务停用全局账号。 */
export async function deactivatePlatformUserMember(
  db: Db,
  scope: PlatformAdminScope,
  memberId: string,
): Promise<PlatformUserStateResult> {
  return mutatePlatformUserState(db, scope, memberId, {
    action: 'deactivate',
    confirmEnableAccount: false,
  });
}

/**
 * 删除 = 软删除本成员关系（不物理删行、号码继续被占用），数据效果与停用相同。
 * 重复删除由判定返回「已停用或已删除」，不做第二次吊销。
 */
export async function deletePlatformUserMember(
  db: Db,
  scope: PlatformAdminScope,
  memberId: string,
): Promise<PlatformUserStateResult> {
  return mutatePlatformUserState(db, scope, memberId, {
    action: 'delete',
    confirmEnableAccount: false,
  });
}