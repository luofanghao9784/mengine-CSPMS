import { revokeAllAuthSessionsForUser } from './auth-sessions.ts';
import type { Db } from './db.ts';
import { bumpTokenVersion } from './users.ts';

/**
 * F-97-7 参建单位账号会话吊销辅助。
 *
 * 只复用底层原语：`bumpTokenVersion` + `revokeAllAuthSessionsForUser`。
 * 不调用 `deactivateUser`，也不调用 F-95 / F-91 的员工状态服务，避免把一次参建单位
 * 状态变化扩大成全局停用账号，或误伤同一用户在其他公司的有效归属。
 */

/**
 * 受影响用户 ID 先去重，再按固定字符串升序排序。
 *
 * 排序不是为了输出好看，而是给多个事务一个稳定的吊销顺序；同一操作里一个用户即使有
 * 多条被影响的关系也只保留一次，避免同一用户被吊销、递增多次。
 */
export function normalizeAffectedUserIds(userIds: readonly string[]): readonly string[] {
  return [...new Set(userIds)].sort();
}

/**
 * 在调用方已开启的事务内，按用户 ID 升序处理。统一锁序为先锁用户行递增一次
 * `token_version`，再锁会话行吊销一次全部服务端会话。任一步抛错由调用方事务整体回滚。
 *
 * 调用方须只在「真实状态转换」时传入用户 ID：重复停用/删除或已是目标状态的操作应返回
 * 空列表，不能进到这里。
 */
export async function revokePartyAccountSessions(
  db: Db,
  userIds: readonly string[],
): Promise<void> {
  for (const userId of normalizeAffectedUserIds(userIds)) {
    await bumpTokenVersion(db, userId);
    await revokeAllAuthSessionsForUser(db, userId);
  }
}
