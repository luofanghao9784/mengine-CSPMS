/**
 * 鉴权库的数值边界。
 *
 * 集中在这里是为了让环境变量校验（`env.ts`）与库本身用同一份上下限，
 * 不出现「环境变量放行、库拒绝」或反过来的缝隙。
 */

/** HS256 的密钥长度下限（字节）。RFC 7518 要求密钥不短于摘要长度，SHA-256 即 32 字节。 */
export const MIN_SECRET_BYTES = 32;

/** 访问令牌有效期上限，7 天。 */
export const MAX_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;

/** 时钟漂移容忍上限，5 分钟。 */
export const MAX_CLOCK_TOLERANCE_SECONDS = 300;

/** argon2id 成本参数的允许范围。 */
export const PASSWORD_POLICY_RANGES = {
  memoryCost: { min: 8_192, max: 1_048_576 },
  timeCost: { min: 1, max: 64 },
  parallelism: { min: 1, max: 16 },
  outputLen: { min: 16, max: 64 },
} as const;

/** 口令的字节上限（UTF-8 编码后）。超长输入直接拒绝，避免用超长输入拖慢哈希。 */
export const MAX_PASSWORD_BYTES = 1024;

/** 登录/改密请求体中电话号字符数上限（zod 层）。 */
export const MAX_PHONE_CHARS = 32;

/** 登录/改密请求体中口令字段字符数上限（zod 层，另受字节上限约束）。 */
export const MAX_PASSWORD_CHARS = 256;
