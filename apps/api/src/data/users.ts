import { randomInt } from 'node:crypto';

import type { PasswordHashPolicy } from '../auth/password.ts';
import { hashPassword } from '../auth/password.ts';
import { revokeAllAuthSessionsForUser } from './auth-sessions.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import type { UserCredential, UserRecord } from './types.ts';

interface UserRowPublic {
  id: string;
  phone: string;
  display_name: string;
  is_active: boolean;
  is_platform_admin: boolean;
  token_version: number;
  id_card_last6: string | null;
  must_change_password: boolean;
  created_at: Date;
  updated_at: Date;
}

const USER_PUBLIC_COLUMNS = `id, phone, display_name, is_active, is_platform_admin,
            token_version, id_card_last6, must_change_password, created_at, updated_at`;

function toUserRecord(row: UserRowPublic): UserRecord {
  return {
    id: row.id,
    phone: row.phone,
    displayName: row.display_name,
    isActive: row.is_active,
    isPlatformAdmin: row.is_platform_admin,
    tokenVersion: row.token_version,
    idCardLast6: row.id_card_last6,
    mustChangePassword: row.must_change_password,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function findUserByPhone(db: Db, phone: string): Promise<UserRecord | null> {
  const result = await db.query<UserRowPublic>(
    `SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE phone = $1`,
    [phone],
  );
  const row = result.rows[0];
  return row === undefined ? null : toUserRecord(row);
}

export async function findUserById(db: Db, userId: string): Promise<UserRecord | null> {
  const result = await db.query<UserRowPublic>(
    `SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE id = $1`,
    [userId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toUserRecord(row);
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

/**
 * 仅用于登录口令校验；返回含 `password_hash` 的凭据行。
 * 调用方不得在响应体里回传哈希。
 */
export async function findCredentialByPhone(db: Db, phone: string): Promise<UserCredential | null> {
  const result = await db.query<{
    id: string;
    phone: string;
    password_hash: string;
    is_active: boolean;
    token_version: number;
  }>(
    `SELECT id, phone, password_hash, is_active, token_version FROM users WHERE phone = $1`,
    [phone],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return null;
  }
  return {
    id: row.id,
    phone: row.phone,
    passwordHash: row.password_hash,
    isActive: row.is_active,
    tokenVersion: row.token_version,
  };
}

export interface CreateUserInput {
  readonly idCardLast6?: string | null;
  readonly phone: string;
  readonly displayName: string;
  /** 必须是已哈希的口令，明文不得传入本层。 */
  readonly passwordHash: string;
  /** F-94：初始口令由系统生成时为 true，首次登录后必须改密。 */
  readonly mustChangePassword?: boolean;
}

export async function createUser(db: Db, input: CreateUserInput): Promise<UserRecord> {
  const result = await db.query<UserRowPublic>(
    `INSERT INTO users (phone, display_name, password_hash, must_change_password, id_card_last6)
     VALUES ($1, $2, $3, COALESCE($4, FALSE), $5)
     RETURNING ${USER_PUBLIC_COLUMNS}`,
    [input.phone, input.displayName, input.passwordHash, input.mustChangePassword ?? false, input.idCardLast6 ?? null],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('创建用户失败：没有返回行');
  }
  return toUserRecord(row);
}

export async function setUserActive(db: Db, userId: string, isActive: boolean): Promise<UserRecord> {
  const result = await db.query<UserRowPublic>(
    `UPDATE users
     SET is_active = $2,
         token_version = token_version + CASE WHEN $2 = TRUE THEN 1 ELSE 0 END
     WHERE id = $1
     RETURNING ${USER_PUBLIC_COLUMNS}`,
    [userId, isActive],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new DataError(DATA_ERROR_CODES.userNotFound, '用户不存在');
  }
  return toUserRecord(row);
}

export async function findCredentialById(
  db: Db,
  userId: string,
): Promise<(UserCredential & { readonly displayName: string }) | null> {
  const result = await db.query<{
    id: string;
    phone: string;
    password_hash: string;
    is_active: boolean;
    token_version: number;
    display_name: string;
  }>(
    `SELECT id, phone, password_hash, is_active, token_version, display_name FROM users WHERE id = $1`,
    [userId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return null;
  }
  return {
    id: row.id,
    phone: row.phone,
    passwordHash: row.password_hash,
    isActive: row.is_active,
    tokenVersion: row.token_version,
    displayName: row.display_name,
  };
}

/** 登录成功后按当前口径重算哈希；不递增 token_version。仅在哈希仍匹配旧值时更新。 */
export async function updatePasswordHash(
  db: Db,
  userId: string,
  expectedHash: string,
  passwordHash: string,
): Promise<boolean> {
  const result = await db.query(
    `UPDATE users SET password_hash = $3 WHERE id = $1 AND password_hash = $2`,
    [userId, expectedHash, passwordHash],
  );
  return result.rowCount === 1;
}

/**
 * 改密：更新哈希、递增 token_version（使旧令牌立即失效），并清除强制改密标志。
 */
export interface ChangeUserPasswordInput {
  readonly userId: string;
  readonly expectedTokenVersion: number;
  readonly expectedPasswordHash: string;
  readonly passwordHash: string;
}

/** 条件改密：版本与旧哈希均匹配才更新；0 行表示并发冲突或用户已变。 */
export async function changeUserPassword(
  db: Db,
  input: ChangeUserPasswordInput,
): Promise<UserRecord | null> {
  const result = await db.query<UserRowPublic>(
    `UPDATE users
     SET password_hash = $4, token_version = token_version + 1, must_change_password = FALSE
     WHERE id = $1 AND token_version = $2 AND password_hash = $3
     RETURNING ${USER_PUBLIC_COLUMNS}`,
    [input.userId, input.expectedTokenVersion, input.expectedPasswordHash, input.passwordHash],
  );
  const row = result.rows[0];
  return row === undefined ? null : toUserRecord(row);
}

export async function bumpTokenVersion(db: Db, userId: string): Promise<UserRecord> {
  const result = await db.query<UserRowPublic>(
    `UPDATE users SET token_version = token_version + 1 WHERE id = $1
     RETURNING ${USER_PUBLIC_COLUMNS}`,
    [userId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new DataError(DATA_ERROR_CODES.userNotFound, '用户不存在');
  }
  return toUserRecord(row);
}

/**
 * 在一个事务里停用用户、其全部成员关系，并递增 token_version。
 * 检查与写入在同一事务内，并对相关行加锁。
 */
export async function deactivateUser(db: Db, userId: string): Promise<UserRecord> {
  return db.transaction(async (tx) => {
    const owners = await tx.query<{ id: string }>(
      `SELECT id FROM tenant_members
       WHERE user_id = $1 AND is_owner = TRUE AND is_active = TRUE
       FOR UPDATE`,
      [userId],
    );
    if (owners.rows.length > 0) {
      throw new DataError(DATA_ERROR_CODES.cannotDeactivateOwner, '主管理员须先转移所有权后才能停用');
    }

    const userResult = await tx.query<UserRowPublic>(
      `SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    const existing = userResult.rows[0];
    if (existing === undefined) {
      throw new DataError(DATA_ERROR_CODES.userNotFound, '用户不存在');
    }

    const memberRows = await tx.query<{ tenant_id: string; id: string }>(
      `SELECT tenant_id, id FROM tenant_members WHERE user_id = $1 AND is_active = TRUE FOR UPDATE`,
      [userId],
    );
    await tx.query('UPDATE tenant_members SET is_active = FALSE WHERE user_id = $1', [userId]);
    for (const row of memberRows.rows) {
      await tx.query(
        `UPDATE project_members SET is_active = FALSE
         WHERE tenant_id = $1 AND tenant_member_id = $2 AND is_active = TRUE`,
        [row.tenant_id, row.id],
      );
    }
    const updated = await tx.query<UserRowPublic>(
      `UPDATE users SET is_active = FALSE, token_version = token_version + 1 WHERE id = $1
       RETURNING ${USER_PUBLIC_COLUMNS}`,
      [userId],
    );
    const row = updated.rows[0];
    if (row === undefined) {
      throw new DataError(DATA_ERROR_CODES.userNotFound, '用户不存在');
    }
    return toUserRecord(row);
  });
}

/** 一次性临时口令字符集：去掉容易混淆的 0/O、1/I/l，便于管理员口述或手抄。 */
const ONE_TIME_PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

/** 系统生成的一次性初始/临时口令，默认 20 位；F-94 要求不少于 12 位。 */
export function generateOneTimePassword(length: number = 20): string {
  if (!Number.isInteger(length) || length < 12) {
    throw new Error('一次性口令长度不得少于 12 位');
  }
  let out = '';
  for (let index = 0; index < length; index += 1) {
    out += ONE_TIME_PASSWORD_ALPHABET[randomInt(ONE_TIME_PASSWORD_ALPHABET.length)]!;
  }
  return out;
}

/** 认证审计事件类型；只记事件元数据，绝不记口令或摘要。 */
export type AuthEventType = 'password_change' | 'password_reset' | 'password_reset_cli';

export interface AuthEventInput {
  readonly eventType: AuthEventType;
  /** 操作者；命令行应急重置没有登录用户时为 null。 */
  readonly actorUserId: string | null;
  readonly targetUserId: string;
  /** 来源 IP；命令行重置没有来源 IP 时为 null。 */
  readonly ipAddress: string | null;
}

/**
 * 写入认证审计（F-94）。调用方须与业务写入放在同一事务里，
 * 参数里没有、也不允许有口令或口令摘要。
 */
export async function recordAuthEvent(db: Db, input: AuthEventInput): Promise<void> {
  await db.query(
    `INSERT INTO auth_events (event_type, actor_user_id, target_user_id, ip_address)
     VALUES ($1, $2, $3, $4)`,
    [input.eventType, input.actorUserId, input.targetUserId, input.ipAddress],
  );
}

export interface ResetUserPasswordInput {
  readonly targetUserId: string;
  /** 管理员重置时是操作者；命令行应急重置传 null。 */
  readonly actorUserId: string | null;
  readonly passwordPolicy: PasswordHashPolicy;
  readonly ipAddress: string | null;
  /** 默认 `password_reset`（管理员重置）；命令行显式传 `password_reset_cli`。 */
  readonly eventType?: 'password_reset' | 'password_reset_cli';
  /**
   * F-91-3：调用方在同一事务内复核目标资格（可选）。
   *
   * 在 `UPDATE users` 之前、与重置写入同一个事务里执行；回调抛错会让整个事务回滚，
   * 不写口令、不吊销会话、不写审计。不传时本入口的行为与原实现完全一致。
   */
  readonly beforeReset?: (tx: Db) => Promise<void>;
}

/**
 * 重置密码的公共入口（F-94；F-91 复用，不要另写一套）。
 *
 * 同一事务内：生成 ≥12 位一次性临时口令并写入新哈希、置 `must_change_password`、
 * 递增 `token_version` 吊销全部旧令牌、吊销服务端会话、清掉改密失败计数、写审计。
 * 明文口令只作为返回值交给调用方展示一次，不写库、不写日志、不进审计。
 */
export async function resetUserPassword(
  db: Db,
  input: ResetUserPasswordInput,
): Promise<{ readonly temporaryPassword: string }> {
  const temporaryPassword = generateOneTimePassword();
  const passwordHash = await hashPassword(temporaryPassword, input.passwordPolicy);

  await db.transaction(async (tx) => {
    // 调用方的目标资格复核与重置写入必须同一事务：复核失败则本次重置零写入。
    if (input.beforeReset !== undefined) {
      await input.beforeReset(tx);
    }

    const updated = await tx.query<{ id: string }>(
      `UPDATE users
       SET password_hash = $2, must_change_password = TRUE, token_version = token_version + 1
       WHERE id = $1
       RETURNING id`,
      [input.targetUserId, passwordHash],
    );
    if (updated.rows[0] === undefined) {
      throw new DataError(DATA_ERROR_CODES.userNotFound, '用户不存在');
    }

    await revokeAllAuthSessionsForUser(tx, input.targetUserId);
    // 重置后应能立刻用临时口令走改密，不能被重置前的改密失败计数继续锁住。
    await tx.query(
      `DELETE FROM login_attempts WHERE key_type = 'password_change_user' AND key_value = $1`,
      [input.targetUserId],
    );
    await recordAuthEvent(tx, {
      eventType: input.eventType ?? 'password_reset',
      actorUserId: input.actorUserId,
      targetUserId: input.targetUserId,
      ipAddress: input.ipAddress,
    });
  });

  return { temporaryPassword };
}