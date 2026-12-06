import type { PasswordHashPolicy } from '../auth/password.ts';
import { hashPassword } from '../auth/password.ts';
import { revokePartyAccountSessions } from './party-account-sessions.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import type { UserRecord } from './types.ts';
import { createUser, generateOneTimePassword, resetUserPassword } from './users.ts';

/**
 * F-97-9 联系人账号凭据服务。
 *
 * 联系电话即登录号：开户只新建用户，不认领任何既有 `users` 行；联系电话被占用
 * （员工、平台、其他单位、停用、已软删）一律映射为 `MEMBER_PHONE_EXISTS`，不带
 * 占用者信息。一次性口令只用 `generateOneTimePassword` + 现有哈希策略生成，
 * 仅在开户/重置成功的当次响应展示，库、日志、审计与列表均不保存或返回明文。
 */

/** 只按约束名判断手机号全局唯一冲突；不读取 pg DETAIL（可能含电话明文）。 */
export function isUsersPhoneUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const candidate = error as { readonly code?: unknown; readonly constraint?: unknown; readonly message?: unknown };
  if (candidate.code !== '23505') {
    return false;
  }
  if (candidate.constraint === 'users_phone_key') {
    return true;
  }
  // pg 驱动在少数代理/包装层可能不暴露 constraint，退回只匹配约束名，不读业务值。
  return typeof candidate.message === 'string' && candidate.message.includes('users_phone_key');
}

function phoneExistsError(): DataError {
  return new DataError(DATA_ERROR_CODES.memberPhoneExists, '联系电话已存在');
}

export interface CreatePartyContactCredentialInput {
  readonly phone: string;
  readonly displayName: string;
  readonly passwordPolicy: PasswordHashPolicy;
}

/**
 * 在调用方事务内新建联系人用户：一次性口令 + 现有哈希策略 + 首次登录强制改密。
 * 并发撞号由 `users.phone` 唯一约束兜底，映射为同一 409，交由调用方整体回滚。
 */
export async function createPartyContactCredential(
  db: Db,
  input: CreatePartyContactCredentialInput,
): Promise<{ readonly user: UserRecord; readonly temporaryPassword: string }> {
  const temporaryPassword = generateOneTimePassword();
  const passwordHash = await hashPassword(temporaryPassword, input.passwordPolicy);
  try {
    const user = await createUser(db, {
      phone: input.phone,
      displayName: input.displayName,
      passwordHash,
      mustChangePassword: true,
    });
    return { user, temporaryPassword };
  } catch (error) {
    if (isUsersPhoneUniqueViolation(error)) {
      throw phoneExistsError();
    }
    throw error;
  }
}

/** 修改全局登录手机号；撞号映射为「联系电话已存在」，不泄露占用者。 */
export async function updatePartyContactPhone(
  db: Db,
  userId: string,
  phone: string,
): Promise<void> {
  try {
    await db.query(`UPDATE users SET phone = $2 WHERE id = $1`, [userId, phone]);
  } catch (error) {
    if (isUsersPhoneUniqueViolation(error)) {
      throw phoneExistsError();
    }
    throw error;
  }
}

/**
 * 全局吊销该联系人账号的服务端会话并递增 `token_version`（同一事务）。
 * 复用 F-97-7 的会话辅助，不另写会话算法。
 */
export async function revokePartyContactCredential(db: Db, userId: string): Promise<void> {
  await revokePartyAccountSessions(db, [userId]);
}

export interface ResetPartyContactCredentialInput {
  readonly targetUserId: string;
  readonly actorUserId: string;
  readonly passwordPolicy: PasswordHashPolicy;
  readonly ipAddress: string | null;
  /** 与重置写入同一事务的资格复核；抛错即零写入。 */
  readonly beforeReset: (tx: Db) => Promise<void>;
}

/**
 * 重置联系人登录口令：复用 `resetUserPassword(beforeReset)`，资格复核与写入同一事务，
 * 失败不写口令、不吊销会话、不写审计。审计只记事件与操作者（`auth_events`），
 * 不含口令、口令摘要或手机号。
 */
export async function resetPartyContactCredential(
  db: Db,
  input: ResetPartyContactCredentialInput,
): Promise<{ readonly temporaryPassword: string }> {
  return resetUserPassword(db, {
    targetUserId: input.targetUserId,
    actorUserId: input.actorUserId,
    passwordPolicy: input.passwordPolicy,
    ipAddress: input.ipAddress,
    beforeReset: input.beforeReset,
  });
}