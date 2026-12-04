/**
 * F-91-3 平台重置密码用例的日志防泄露判定。
 *
 * 只按「敏感字段名作为 JSON 键 / 赋值左值」与「口令摘要形态」判定，不做
 * 不区分大小写的任意子串匹配：既有认证失败日志码 `TOKEN_VERSION_MISMATCH`
 * 包含 `TOKEN_VERSION`，用 `/token_version/iu` 会把这条正常 warn 误判为泄露，
 * 但它只是失败原因枚举，日志里没有任何字段值。
 */

const DB_FIELD_NAMES = [
  'password_hash',
  'passwordHash',
  'token_version',
  'tokenVersion',
  'must_change_password',
  'mustChangePassword',
] as const;

/** 日志里出现这些键名同样视为泄露（口令值即使被脱敏也不该以业务键名出现）。 */
const CREDENTIAL_KEY_NAMES = [
  ...DB_FIELD_NAMES,
  'password',
  'temporaryPassword',
  'newPassword',
  'oldPassword',
] as const;

const JSON_KEY_PATTERN = new RegExp(
  `"(?:${CREDENTIAL_KEY_NAMES.join('|')})"\\s*:`,
  'iu',
);

const ASSIGNMENT_PATTERN = new RegExp(
  `(?:^|[^A-Za-z0-9_])(?:${DB_FIELD_NAMES.join('|')})\\s*=`,
  'iu',
);

const PASSWORD_HASH_PATTERN = /\$argon2(?:id|i|d)?\$/iu;

export type SensitiveLogLeakKind = 'json-key' | 'assignment' | 'password-hash';

export interface SensitiveLogLeak {
  readonly kind: SensitiveLogLeakKind;
  readonly match: string;
}

const PATTERNS: readonly (readonly [SensitiveLogLeakKind, RegExp])[] = [
  ['json-key', JSON_KEY_PATTERN],
  ['assignment', ASSIGNMENT_PATTERN],
  ['password-hash', PASSWORD_HASH_PATTERN],
];

/** 命中一条即返回；没有命中返回 `null`。 */
export function findSensitiveLogLeak(text: string): SensitiveLogLeak | null {
  for (const [kind, pattern] of PATTERNS) {
    const match = pattern.exec(text);
    if (match !== null) {
      return { kind, match: match[0] };
    }
  }
  return null;
}