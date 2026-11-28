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
  created_at: Date;
  updated_at: Date;
}

const USER_PUBLIC_COLUMNS = `id, phone, display_name, is_active, is_platform_admin,
            token_version, id_card_last6, created_at, updated_at`;

function toUserRecord(row: UserRowPublic): UserRecord {
  return {
    id: row.id,
    phone: row.phone,
    displayName: row.display_name,
    isActive: row.is_active,
    isPlatformAdmin: row.is_platform_admin,
    tokenVersion: row.token_version,
    idCardLast6: row.id_card_last6,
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
  readonly phone: string;
  readonly displayName: string;
  /** 必须是已哈希的口令，明文不得传入本层。 */
  readonly passwordHash: string;
}

export async function createUser(db: Db, input: CreateUserInput): Promise<UserRecord> {
  const result = await db.query<UserRowPublic>(
    `INSERT INTO users (phone, display_name, password_hash)
     VALUES ($1, $2, $3)
     RETURNING ${USER_PUBLIC_COLUMNS}`,
    [input.phone, input.displayName, input.passwordHash],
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
 * 改密：更新哈希并递增 token_version（使旧令牌立即失效）。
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
     SET password_hash = $4, token_version = token_version + 1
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