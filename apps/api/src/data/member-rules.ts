import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import { findTenantMemberById } from './tenant-members.ts';
import type { CompanyAdminTarget, MemberRuleActor } from './types.ts';

/**
 * 只有本租户 `is_owner = true` 的成员能创建、修改、删除 `company_admin`。
 * 非主管理员（含公司管理员、普通用户、他租户主管理员）一律拒绝。
 */
export function assertCanManageCompanyAdmin(actor: MemberRuleActor, target: CompanyAdminTarget): void {
  if (actor.tenantId !== target.tenantId) {
    throw new DataError(DATA_ERROR_CODES.wrongTenant, '不能管理其他租户的公司管理员');
  }
  if (target.roleCode !== 'company_admin') {
    throw new DataError(DATA_ERROR_CODES.cannotManageCompanyAdmin, '本规则仅适用于 company_admin 成员');
  }
  if (!actor.isOwner) {
    throw new DataError(DATA_ERROR_CODES.notOwner, '只有主管理员能管理公司管理员');
  }
}

/**
 * 在一个事务里转移主管理员：先撤销旧主、再授予新主，保证任意时刻恰好一个。
 * 新主须为本租户 `staff` 且角色为 `company_admin`。
 */
export async function transferOwnership(
  db: Db,
  tenantId: string,
  fromMemberId: string,
  toMemberId: string,
): Promise<void> {
  const from = await findTenantMemberById(db, fromMemberId);
  const to = await findTenantMemberById(db, toMemberId);
  if (from === null || to === null) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
  }
  if (from.tenantId !== tenantId || to.tenantId !== tenantId) {
    throw new DataError(DATA_ERROR_CODES.wrongTenant, '成员不属于指定租户');
  }
  if (!from.isOwner) {
    throw new DataError(DATA_ERROR_CODES.notOwner, '出让方不是主管理员');
  }
  if (to.kind !== 'staff' || to.roleCode !== 'company_admin') {
    throw new DataError(DATA_ERROR_CODES.transferInvalidTarget, '受让方必须是公司管理员员工');
  }

  await db.transaction(async (tx) => {
    const clear = await tx.query<{ id: string }>(
      `UPDATE tenant_members SET is_owner = FALSE
       WHERE id = $1 AND tenant_id = $2 AND is_owner = TRUE
       RETURNING id`,
      [fromMemberId, tenantId],
    );
    if (clear.rows[0] === undefined) {
      throw new DataError(DATA_ERROR_CODES.notOwner, '出让方不是主管理员');
    }
    const grant = await tx.query<{ id: string }>(
      `UPDATE tenant_members SET is_owner = TRUE
       WHERE id = $1 AND tenant_id = $2 AND kind = 'staff'
       RETURNING id`,
      [toMemberId, tenantId],
    );
    if (grant.rows[0] === undefined) {
      throw new Error('授予主管理员失败');
    }
  });
}