import { createHash } from 'node:crypto';

import type { Db } from '../data/db.ts';

/** 登录限流策略（来自环境变量，经校验后的数值）。 */
export interface LoginRateLimitPolicy {
  readonly phoneMaxFailures: number;
  readonly phoneWindowSeconds: number;
  readonly phoneLockSeconds: number;
  readonly ipMaxFailures: number;
  readonly ipWindowSeconds: number;
  readonly ipLockSeconds: number;
}

export type LoginRateLimitKeyType = 'phone' | 'ip';

export interface LoginRateLimitBlock {
  readonly blocked: true;
  readonly retryAfterSeconds: number;
}

export interface LoginRateLimitAllow {
  readonly blocked: false;
}

export type LoginRateLimitGate = LoginRateLimitBlock | LoginRateLimitAllow;

interface AttemptRow {
  fail_count: number;
  window_started_at: Date;
  locked_until: Date | null;
}

export type NowFn = () => Date;

let testNowOverride: NowFn | null = null;

/**
 * 测试专用：注入假时钟。仅在 `APP_ENV=test` 时生效。
 * 生产代码路径始终使用真实时间。
 */
export function setLoginRateLimitNowForTests(now: NowFn | null, appEnv: string): void {
  if (appEnv !== 'test') {
    throw new Error('假时钟仅允许在 test 环境注入');
  }
  testNowOverride = now;
}

function resolveNow(appEnv: string): NowFn {
  if (appEnv === 'test' && testNowOverride !== null) {
    return testNowOverride;
  }
  return () => new Date();
}

export function hashPhoneForRateLimit(phone: string): string {
  return createHash('sha256').update(phone, 'utf8').digest('hex');
}

function secondsUntil(now: Date, target: Date): number {
  const diffMs = target.getTime() - now.getTime();
  return Math.max(1, Math.ceil(diffMs / 1000));
}

function maxWindowSeconds(policy: LoginRateLimitPolicy): number {
  return Math.max(
    policy.phoneWindowSeconds + policy.phoneLockSeconds,
    policy.ipWindowSeconds + policy.ipLockSeconds,
  );
}

/** 删除超出计数/锁定窗口很久的记录，避免表无限增长。 */
export async function purgeStaleLoginAttempts(
  db: Db,
  policy: LoginRateLimitPolicy,
  now: Date,
): Promise<void> {
  const horizonSeconds = maxWindowSeconds(policy) * 2;
  const cutoff = new Date(now.getTime() - horizonSeconds * 1000);
  await db.query(
    `DELETE FROM login_attempts
     WHERE (locked_until IS NULL OR locked_until < $1)
       AND window_started_at < $1`,
    [cutoff],
  );
}

async function loadAttempt(db: Db, keyType: LoginRateLimitKeyType, keyValue: string): Promise<AttemptRow | null> {
  const result = await db.query<AttemptRow>(
    `SELECT fail_count, window_started_at, locked_until
     FROM login_attempts
     WHERE key_type = $1 AND key_value = $2
     FOR UPDATE`,
    [keyType, keyValue],
  );
  const row = result.rows[0];
  return row === undefined ? null : row;
}

function isLockedNow(row: AttemptRow | null, now: Date): Date | null {
  if (row?.locked_until === null || row?.locked_until === undefined) {
    return null;
  }
  return row.locked_until.getTime() > now.getTime() ? row.locked_until : null;
}

async function checkKeyLocked(
  db: Db,
  keyType: LoginRateLimitKeyType,
  keyValue: string,
  now: Date,
): Promise<Date | null> {
  const result = await db.query<{ locked_until: Date | null }>(
    `SELECT locked_until FROM login_attempts WHERE key_type = $1 AND key_value = $2`,
    [keyType, keyValue],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return null;
  }
  if (row.locked_until === null) {
    return null;
  }
  return row.locked_until.getTime() > now.getTime() ? row.locked_until : null;
}

/** 登录入口：若电话号或来源 IP 处于锁定期，返回剩余秒数。 */
export async function checkLoginRateLimit(
  db: Db,
  policy: LoginRateLimitPolicy,
  phone: string,
  sourceIp: string,
  appEnv: string,
): Promise<LoginRateLimitGate> {
  const now = resolveNow(appEnv)();
  await purgeStaleLoginAttempts(db, policy, now);

  const phoneKey = hashPhoneForRateLimit(phone);
  const phoneLock = await checkKeyLocked(db, 'phone', phoneKey, now);
  if (phoneLock !== null) {
    return { blocked: true, retryAfterSeconds: secondsUntil(now, phoneLock) };
  }

  const ipLock = await checkKeyLocked(db, 'ip', sourceIp, now);
  if (ipLock !== null) {
    return { blocked: true, retryAfterSeconds: secondsUntil(now, ipLock) };
  }

  return { blocked: false };
}

interface KeyPolicy {
  readonly keyType: LoginRateLimitKeyType;
  readonly keyValue: string;
  readonly maxFailures: number;
  readonly windowSeconds: number;
  readonly lockSeconds: number;
}

async function recordFailureForKey(db: Db, key: KeyPolicy, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const existing = await loadAttempt(tx, key.keyType, key.keyValue);
    const lockDeadline = isLockedNow(existing, now);
    if (lockDeadline !== null) {
      return;
    }

    if (existing === null) {
      const initialCount = 1;
      const lockedUntil =
        initialCount >= key.maxFailures
          ? new Date(now.getTime() + key.lockSeconds * 1000)
          : null;
      await tx.query(
        `INSERT INTO login_attempts (key_type, key_value, fail_count, window_started_at, locked_until)
         VALUES ($1, $2, $3, $4, $5)`,
        [key.keyType, key.keyValue, initialCount, now, lockedUntil],
      );
      return;
    }

    const windowAgeMs = now.getTime() - existing.window_started_at.getTime();
    const windowExpired = windowAgeMs > key.windowSeconds * 1000;

    let failCount = windowExpired ? 1 : existing.fail_count + 1;
    const windowStartedAt = windowExpired ? now : existing.window_started_at;

    let lockedUntil: Date | null = null;
    if (failCount >= key.maxFailures) {
      lockedUntil = new Date(now.getTime() + key.lockSeconds * 1000);
    } else if (existing.locked_until !== null && existing.locked_until.getTime() > now.getTime()) {
      lockedUntil = existing.locked_until;
    }

    await tx.query(
      `UPDATE login_attempts
       SET fail_count = $3, window_started_at = $4, locked_until = $5
       WHERE key_type = $1 AND key_value = $2`,
      [key.keyType, key.keyValue, failCount, windowStartedAt, lockedUntil],
    );
  });
}

/** 登录失败（401 凭据错误）后递增电话号与来源 IP 计数。 */
export async function recordLoginFailure(
  db: Db,
  policy: LoginRateLimitPolicy,
  phone: string,
  sourceIp: string,
  appEnv: string,
): Promise<void> {
  const now = resolveNow(appEnv)();
  const phoneKey = hashPhoneForRateLimit(phone);

  await recordFailureForKey(db, {
    keyType: 'phone',
    keyValue: phoneKey,
    maxFailures: policy.phoneMaxFailures,
    windowSeconds: policy.phoneWindowSeconds,
    lockSeconds: policy.phoneLockSeconds,
  }, now);

  await recordFailureForKey(db, {
    keyType: 'ip',
    keyValue: sourceIp,
    maxFailures: policy.ipMaxFailures,
    windowSeconds: policy.ipWindowSeconds,
    lockSeconds: policy.ipLockSeconds,
  }, now);
}

/** 登录成功后清零该电话号的失败计数（来源 IP 计数保留）。 */
export async function clearLoginFailuresForPhone(db: Db, phone: string): Promise<void> {
  const phoneKey = hashPhoneForRateLimit(phone);
  await db.query(`DELETE FROM login_attempts WHERE key_type = 'phone' AND key_value = $1`, [phoneKey]);
}

export function loginRateLimitPolicyFrom(env: {
  readonly LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES: number;
  readonly LOGIN_RATE_LIMIT_PHONE_WINDOW_SECONDS: number;
  readonly LOGIN_RATE_LIMIT_PHONE_LOCK_SECONDS: number;
  readonly LOGIN_RATE_LIMIT_IP_MAX_FAILURES: number;
  readonly LOGIN_RATE_LIMIT_IP_WINDOW_SECONDS: number;
  readonly LOGIN_RATE_LIMIT_IP_LOCK_SECONDS: number;
}): LoginRateLimitPolicy {
  return {
    phoneMaxFailures: env.LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES,
    phoneWindowSeconds: env.LOGIN_RATE_LIMIT_PHONE_WINDOW_SECONDS,
    phoneLockSeconds: env.LOGIN_RATE_LIMIT_PHONE_LOCK_SECONDS,
    ipMaxFailures: env.LOGIN_RATE_LIMIT_IP_MAX_FAILURES,
    ipWindowSeconds: env.LOGIN_RATE_LIMIT_IP_WINDOW_SECONDS,
    ipLockSeconds: env.LOGIN_RATE_LIMIT_IP_LOCK_SECONDS,
  };
}