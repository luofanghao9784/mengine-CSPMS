import type { TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { resetPartyAccountPassword, type ResetPartyAccountPasswordInput } from './party-accounts.ts';
import { lockActiveTargetTenantScope } from './platform-party-account-writes.ts';
import type { PlatformAdminScope } from './platform-scope.ts';
import type { PartyType } from './types.ts';

/** 项目关联单独变更时也锁单位，与并发编辑及软删串行。 */
export async function lockPartyForEdit(
  tx: Db,
  scope: TenantScope,
  partyId: string,
  type: PartyType,
): Promise<boolean> {
  const result = await tx.query<{ id: string }>(
    `SELECT id FROM parties
     WHERE tenant_id = $1 AND id = $2 AND type = $3 AND deleted_at IS NULL
     FOR UPDATE`,
    [scope.tenantId, partyId, type],
  );
  return result.rows.length === 1;
}

export async function resetPlatformPartyContactPassword(
  db: Db,
  scope: PlatformAdminScope,
  tenantId: string,
  input: Omit<ResetPartyAccountPasswordInput, 'actorUserId'>,
) {
  return db.transaction(async (tx) => {
    const tenantScope = await lockActiveTargetTenantScope(tx, scope, tenantId);
    if (tenantScope === null) {
      return { kind: 'tenantNotFound' } as const;
    }

    // 凭据服务的事务回调加入当前事务，目标公司锁保持到口令、会话和审计一起提交。
    const result = await resetPartyAccountPassword(
      { ...tx, transaction: async (run) => run(tx) },
      tenantScope,
      { ...input, actorUserId: scope.userId },
    );
    return result === null
      ? { kind: 'not-found' } as const
      : { kind: 'reset', temporaryPassword: result.temporaryPassword } as const;
  });
}
