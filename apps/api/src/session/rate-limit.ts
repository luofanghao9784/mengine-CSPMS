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

export type LoginRateLimitKeyType = 'phone' | 'ip' | 'password_change_user' | 'password_change_ip';

export interface LoginRateLimitBlock {
  readonly blocked: true;
  readonly retryAfterSeconds: number;
}

export interface LoginRateLimitAllow {
  readonly blocked: false;
}

export type LoginRateLimitGate = LoginRateLimitBlock | LoginRateLimitAllow;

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

const PURGE_BATCH_LIMIT = 500;

/** 改密限流专用固定策略：账号与 IP 两维均为 5 次失败、900 秒统计窗口、900 秒锁定。 */
const PASSWORD_CHANGE_RATE_LIMIT = {
  maxFailures: 5,
  windowSeconds: 900,
  lockSeconds: 900,
} as const;

function maxWindowSeconds(policy: LoginRateLimitPolicy): number {
  return Math.max(
    policy.phoneWindowSeconds + policy.phoneLockSeconds,
    policy.ipWindowSeconds + policy.ipLockSeconds,
  );
}

/**
 * 删除超出计数/锁定窗口很久的记录，避免表无限增长（单次有行数上限，不阻塞登录过久）。
 * 改密键按改密固定窗口清理，不随登录窗口配置提前或延后。
 */
export async function purgeStaleLoginAttempts(
  db: Db,
  policy: LoginRateLimitPolicy,
  now: Date,
): Promise<void> {
  const loginHorizonSeconds = maxWindowSeconds(policy) * 2;
  const loginCutoff = new Date(now.getTime() - loginHorizonSeconds * 1000);
  const changeHorizonSeconds =
    (PASSWORD_CHANGE_RATE_LIMIT.windowSeconds + PASSWORD_CHANGE_RATE_LIMIT.lockSeconds) * 2;
  const changeCutoff = new Date(now.getTime() - changeHorizonSeconds * 1000);
  await db.query(
    `DELETE FROM login_attempts
     WHERE ctid IN (
       SELECT ctid FROM login_attempts
       WHERE CASE
         WHEN key_type IN ('password_change_user', 'password_change_ip') THEN
           (locked_until IS NULL OR locked_until < $2)
           AND window_started_at < $2
         ELSE
           (locked_until IS NULL OR locked_until < $1)
           AND window_started_at < $1
       END
       LIMIT ${PURGE_BATCH_LIMIT}
     )`,
    [loginCutoff, changeCutoff],
  );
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
  await db.query(
    `INSERT INTO login_attempts AS la (key_type, key_value, fail_count, window_started_at, locked_until)
     VALUES (
       $1, $2, 1, $3::timestamptz,
       CASE WHEN 1 >= $4 THEN $3::timestamptz + ($5::integer * INTERVAL '1 second') ELSE NULL END
     )
     ON CONFLICT (key_type, key_value) DO UPDATE SET
       fail_count = CASE
         WHEN la.locked_until IS NOT NULL AND la.locked_until > $3::timestamptz THEN la.fail_count
         WHEN la.window_started_at <= $3::timestamptz - ($6::integer * INTERVAL '1 second') THEN 1
         ELSE la.fail_count + 1
       END,
       window_started_at = CASE
         WHEN la.locked_until IS NOT NULL AND la.locked_until > $3::timestamptz THEN la.window_started_at
         WHEN la.window_started_at <= $3::timestamptz - ($6::integer * INTERVAL '1 second') THEN $3::timestamptz
         ELSE la.window_started_at
       END,
       locked_until = CASE
         WHEN la.locked_until IS NOT NULL AND la.locked_until > $3::timestamptz THEN la.locked_until
         WHEN (
           CASE
             WHEN la.window_started_at <= $3::timestamptz - ($6::integer * INTERVAL '1 second') THEN 1
             ELSE la.fail_count + 1
           END
         ) >= $4 THEN $3::timestamptz + ($5::integer * INTERVAL '1 second')
         ELSE NULL
       END`,
  [
    key.keyType,
    key.keyValue,
    now,
    key.maxFailures,
    key.lockSeconds,
    key.windowSeconds,
  ],
  );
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

/**
 * 改密入口（F-94）：账号或来源 IP 只要有一个处于锁定期就拒绝。
 * 账号维度用 `users.id` 作为键，不含手机号；锁定期内旧密码正确也会在进入校验前被拒。
 */
export async function checkPasswordChangeRateLimit(
  db: Db,
  policy: LoginRateLimitPolicy,
  userId: string,
  sourceIp: string,
  appEnv: string,
): Promise<LoginRateLimitGate> {
  const now = resolveNow(appEnv)();
  await purgeStaleLoginAttempts(db, policy, now);

  const userLock = await checkKeyLocked(db, 'password_change_user', userId, now);
  if (userLock !== null) {
    return { blocked: true, retryAfterSeconds: secondsUntil(now, userLock) };
  }

  const ipLock = await checkKeyLocked(db, 'password_change_ip', sourceIp, now);
  if (ipLock !== null) {
    return { blocked: true, retryAfterSeconds: secondsUntil(now, ipLock) };
  }

  return { blocked: false };
}

/** 旧密码校验失败后递增账号与来源 IP 的改密失败计数（使用改密专用固定策略）。 */
export async function recordPasswordChangeFailure(
  db: Db,
  userId: string,
  sourceIp: string,
  appEnv: string,
): Promise<void> {
  const now = resolveNow(appEnv)();

  await recordFailureForKey(db, {
    keyType: 'password_change_user',
    keyValue: userId,
    maxFailures: PASSWORD_CHANGE_RATE_LIMIT.maxFailures,
    windowSeconds: PASSWORD_CHANGE_RATE_LIMIT.windowSeconds,
    lockSeconds: PASSWORD_CHANGE_RATE_LIMIT.lockSeconds,
  }, now);

  await recordFailureForKey(db, {
    keyType: 'password_change_ip',
    keyValue: sourceIp,
    maxFailures: PASSWORD_CHANGE_RATE_LIMIT.maxFailures,
    windowSeconds: PASSWORD_CHANGE_RATE_LIMIT.windowSeconds,
    lockSeconds: PASSWORD_CHANGE_RATE_LIMIT.lockSeconds,
  }, now);
}

/** 改密成功后只清账号维度计数；IP 维度按登录同一口径保留。 */
export async function clearPasswordChangeFailuresForUser(db: Db, userId: string): Promise<void> {
  await db.query(
    `DELETE FROM login_attempts WHERE key_type = 'password_change_user' AND key_value = $1`,
    [userId],
  );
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