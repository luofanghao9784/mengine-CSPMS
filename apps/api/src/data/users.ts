import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import type { UserCredential, UserRecord } from './types.ts';

interface UserRow {
  id: string;
  phone: string;
  display_name: string;
  password_hash: string;
  is_active: boolean;
  is_platform_admin: boolean;
  token_version: number;
  id_card_last6: string | null;
  created_at: Date;
  updated_at: Date;
}

function toUserRecord(row: UserRow): UserRecord {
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
  const result = await db.query<UserRow>(
    `SELECT id, phone, display_name, password_hash, is_active, is_platform_admin,
            token_version, id_card_last6, created_at, updated_at
     FROM users WHERE phone = $1`,
    [phone],
  );
  const row = result.rows[0];
  return row === undefined ? null : toUserRecord(row);
}

export async function findUserById(db: Db, userId: string): Promise<UserRecord | null> {
  const result = await db.query<UserRow>(
    `SELECT id, phone, display_name, password_hash, is_active, is_platform_admin,
            token_version, id_card_last6, created_at, updated_at
     FROM users WHERE id = $1`,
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
  const result = await db.query<UserRow>(
    `INSERT INTO users (phone, display_name, password_hash)
     VALUES ($1, $2, $3)
     RETURNING id, phone, display_name, password_hash, is_active, is_platform_admin,
               token_version, id_card_last6, created_at, updated_at`,
    [input.phone, input.displayName, input.passwordHash],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('创建用户失败：没有返回行');
  }
  return toUserRecord(row);
}

export async function setUserActive(db: Db, userId: string, isActive: boolean): Promise<UserRecord> {
  const result = await db.query<UserRow>(
    `UPDATE users SET is_active = $2 WHERE id = $1
     RETURNING id, phone, display_name, password_hash, is_active, is_platform_admin,
               token_version, id_card_last6, created_at, updated_at`,
    [userId, isActive],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new DataError(DATA_ERROR_CODES.userNotFound, '用户不存在');
  }
  return toUserRecord(row);
}

export async function bumpTokenVersion(db: Db, userId: string): Promise<UserRecord> {
  const result = await db.query<UserRow>(
    `UPDATE users SET token_version = token_version + 1 WHERE id = $1
     RETURNING id, phone, display_name, password_hash, is_active, is_platform_admin,
               token_version, id_card_last6, created_at, updated_at`,
    [userId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new DataError(DATA_ERROR_CODES.userNotFound, '用户不存在');
  }
  return toUserRecord(row);
}

/** 用户是否为任一租户的主管理员（尚未转移所有权时不得停用）。 */
export async function userIsOwnerAnywhere(db: Db, userId: string): Promise<boolean> {
  const result = await db.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM tenant_members
       WHERE user_id = $1 AND is_owner = TRUE AND is_active = TRUE
     ) AS exists`,
    [userId],
  );
  return result.rows[0]?.exists === true;
}

/** 在一个事务里停用用户、其全部成员关系，并递增 token_version。 */
export async function deactivateUser(db: Db, userId: string): Promise<UserRecord> {
  if (await userIsOwnerAnywhere(db, userId)) {
    throw new DataError(DATA_ERROR_CODES.cannotDeactivateOwner, '主管理员须先转移所有权后才能停用');
  }
  return db.transaction(async (tx) => {
    await tx.query('UPDATE tenant_members SET is_active = FALSE WHERE user_id = $1', [userId]);
    await tx.query('UPDATE users SET is_active = FALSE, token_version = token_version + 1 WHERE id = $1', [
      userId,
    ]);
    const user = await findUserById(tx, userId);
    if (user === null) {
      throw new DataError(DATA_ERROR_CODES.userNotFound, '用户不存在');
    }
    return user;
  });
}