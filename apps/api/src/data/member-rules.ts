import type { TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import {
  findRoleIdByCode,
  lockTenantMemberForUpdate,
} from './tenant-members.ts';
import type { CompanyAdminTarget, MemberRuleActor, TenantMemberRecord } from './types.ts';

export interface ReuseExistingUserInput {
  /** 同号用户是否已存在。 */
  readonly userExists: boolean;
  /** 该用户是否在任何租户有 `kind='external'` 的成员关系（含已停用）。 */
  readonly hasExternalMembership: boolean;
  /** 该用户是否已是目标公司的成员（任意 kind）。 */
  readonly alreadyCompanyMember: boolean;
}

export type ReuseExistingUserDecision =
  | { readonly kind: 'create_new' }
  | { readonly kind: 'reuse' }
  | { readonly kind: 'reject_external_membership' }
  | { readonly kind: 'reject_already_company_member' };

/**
 * 纯规则：公司成员创建遇到同号用户时，能否复用该用户加入员工名册。
 *
 * J-03 身份互斥优先于普通复用：只要该用户有任何外部单位归属（含已停用），
 * 就按「手机号已存在」拒绝，不区分本公司/他公司；普通员工跨公司加入保持原行为。
 */
export function decideReuseExistingUser(input: ReuseExistingUserInput): ReuseExistingUserDecision {
  if (!input.userExists) {
    return { kind: 'create_new' };
  }
  if (input.hasExternalMembership) {
    return { kind: 'reject_external_membership' };
  }
  if (input.alreadyCompanyMember) {
    return { kind: 'reject_already_company_member' };
  }
  return { kind: 'reuse' };
}

/**
 * 只有本租户 `is_owner = true` 的成员能创建、修改、删除 `company_admin`。
 * 调用方在目标角色为 `company_admin` 时调用。
 */
export function assertCanManageCompanyAdmin(actor: MemberRuleActor, target: CompanyAdminTarget): void {
  if (actor.tenantId !== target.tenantId) {
    throw new DataError(DATA_ERROR_CODES.wrongTenant, '不能管理其他租户的公司管理员');
  }
  if (!actor.isOwner) {
    throw new DataError(DATA_ERROR_CODES.notOwner, '只有主管理员能管理公司管理员');
  }
}

function assertMemberActive(member: TenantMemberRecord, what: string): void {
  if (!member.isActive) {
    throw new DataError(DATA_ERROR_CODES.memberInactive, `${what}成员已停用`);
  }
}

/**
 * 主管理员把普通员工晋升为 `company_admin`。
 */
export async function promoteMemberToCompanyAdmin(
  db: Db,
  scope: TenantScope,
  actorMemberId: string,
  targetMemberId: string,
): Promise<TenantMemberRecord> {
  return db.transaction(async (tx) => {
    const actor = await lockTenantMemberForUpdate(tx, scope, actorMemberId);
    const target = await lockTenantMemberForUpdate(tx, scope, targetMemberId);
    if (actor === null || target === null) {
      throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
    }
    assertMemberActive(actor, '操作者');
    assertMemberActive(target, '目标');
    assertCanManageCompanyAdmin(
      { tenantId: actor.tenantId, isOwner: actor.isOwner },
      { tenantId: scope.tenantId, roleCode: 'company_admin' },
    );
    if (target.kind !== 'staff') {
      throw new DataError(DATA_ERROR_CODES.transferInvalidTarget, '只能晋升员工成员');
    }

    const adminRoleId = await findRoleIdByCode(tx, 'company_admin');
    const updated = await tx.query<{ id: string }>(
      `UPDATE tenant_members SET role_id = $1
       WHERE tenant_id = $2 AND id = $3 AND kind = 'staff'
       RETURNING id`,
      [adminRoleId, scope.tenantId, targetMemberId],
    );
    if (updated.rows[0] === undefined) {
      throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
    }
    const row = await lockTenantMemberForUpdate(tx, scope, targetMemberId);
    if (row === null) {
      throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
    }
    return row;
  });
}

/**
 * 在一个事务里转移主管理员：先撤销旧主、再授予新主，保证任意时刻恰好一个。
 */
export async function transferOwnership(
  db: Db,
  scope: TenantScope,
  fromMemberId: string,
  toMemberId: string,
): Promise<void> {
  await db.transaction((tx) => transferOwnershipInTransaction(tx, scope, fromMemberId, toMemberId));
}

export async function transferOwnershipInTransaction(
  tx: Db,
  scope: TenantScope,
  fromMemberId: string,
  toMemberId: string,
): Promise<void> {
  if (fromMemberId === toMemberId) {
    throw new DataError(DATA_ERROR_CODES.transferInvalidTarget, '请选择其他公司管理员');
  }
  const from = await lockTenantMemberForUpdate(tx, scope, fromMemberId);
  const to = await lockTenantMemberForUpdate(tx, scope, toMemberId);
  if (from === null || to === null) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
  }
  assertMemberActive(from, '出让方');
  assertMemberActive(to, '受让方');
  if (!from.isOwner) {
    throw new DataError(DATA_ERROR_CODES.notOwner, '出让方不是主管理员');
  }
  if (to.kind !== 'staff' || to.roleCode !== 'company_admin') {
    throw new DataError(DATA_ERROR_CODES.transferInvalidTarget, '受让方必须是公司管理员员工');
  }
  const clear = await tx.query<{ id: string }>(
    `UPDATE tenant_members SET is_owner = FALSE
     WHERE id = $1 AND tenant_id = $2 AND is_owner = TRUE
     RETURNING id`,
    [fromMemberId, scope.tenantId],
  );
  if (clear.rows[0] === undefined) {
    throw new DataError(DATA_ERROR_CODES.notOwner, '出让方不是主管理员');
  }
  const grant = await tx.query<{ id: string }>(
    `UPDATE tenant_members SET is_owner = TRUE
     WHERE id = $1 AND tenant_id = $2 AND kind = 'staff' AND is_active = TRUE
     RETURNING id`,
    [toMemberId, scope.tenantId],
  );
  if (grant.rows[0] === undefined) {
    throw new Error('授予主管理员失败');
  }
}
