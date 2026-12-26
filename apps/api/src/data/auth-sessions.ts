import type { Db } from './db.ts';

/**
 * 服务端会话（F-31）。令牌只携带会话 id，数据库只存会话元数据，不存令牌原文。
 * 会话不是租户业务表，访问时始终按 `id + user_id` 限定，避免拿别人的会话 id 吊销。
 */

interface AuthSessionRow {
  id: string;
  user_id: string;
  created_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
  last_seen_at: Date | null;
  is_wechat: boolean;
}

export interface AuthSessionRecord {
  readonly id: string;
  readonly userId: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly lastSeenAt: Date | null;
  readonly isWechat: boolean;
}

const SESSION_COLUMNS = `id, user_id, created_at, expires_at, revoked_at, last_seen_at, is_wechat`;

function toAuthSessionRecord(row: AuthSessionRow): AuthSessionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    lastSeenAt: row.last_seen_at,
    isWechat: row.is_wechat,
  };
}

export interface CreateAuthSessionInput {
  /** 由登录流程生成并写入令牌 `sid`，与返回值一致。 */
  readonly id: string;
  readonly userId: string;
  readonly expiresAt: Date;
  readonly isWechat?: boolean;
}

export async function createAuthSession(
  db: Db,
  input: CreateAuthSessionInput,
): Promise<AuthSessionRecord> {
  const result = await db.query<AuthSessionRow>(
    `INSERT INTO auth_sessions (id, user_id, expires_at, is_wechat)
     VALUES ($1, $2, $3, $4)
     RETURNING ${SESSION_COLUMNS}`,
    [input.id, input.userId, input.expiresAt, input.isWechat ?? false],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('创建会话失败：没有返回行');
  }
  return toAuthSessionRecord(row);
}

/** 鉴权时读取会话；同时限定 `user_id`，令牌里的 `sub` 与 `sid` 必须属于同一用户。 */
export async function findAuthSessionForUser(
  db: Db,
  sessionId: string,
  userId: string,
): Promise<AuthSessionRecord | null> {
  const result = await db.query<AuthSessionRow>(
    `SELECT ${SESSION_COLUMNS} FROM auth_sessions WHERE id = $1 AND user_id = $2`,
    [sessionId, userId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toAuthSessionRecord(row);
}

export interface RevokeAuthSessionInput {
  readonly sessionId: string;
  readonly userId: string;
}

/** 登出只吊销当前会话；已吊销或不属于该用户时返回 false。 */
export async function revokeAuthSession(db: Db, input: RevokeAuthSessionInput): Promise<boolean> {
  const result = await db.query(
    `UPDATE auth_sessions
     SET revoked_at = NOW()
     WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
    [input.sessionId, input.userId],
  );
  return result.rowCount === 1;
}

/**
 * 改密成功后吊销该用户全部未吊销会话（F-32）。
 * 调用方须与改密写入放在同一个事务里，任一步失败整体回滚。
 */
export async function revokeAllAuthSessionsForUser(db: Db, userId: string): Promise<number> {
  const result = await db.query(
    `UPDATE auth_sessions
     SET revoked_at = NOW()
     WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId],
  );
  return result.rowCount ?? 0;
}
