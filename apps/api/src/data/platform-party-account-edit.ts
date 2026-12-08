import type { Db } from './db.ts';
import { resetPartyAccountPassword, type ResetPartyAccountPasswordInput } from './party-accounts.ts';
import { lockActiveTargetTenantScope } from './platform-party-account-writes.ts';
import type { PlatformAdminScope } from './platform-scope.ts';

export { lockPartyForEdit } from './parties.ts';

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
