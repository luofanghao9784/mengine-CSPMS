import { hash, parseOptions, verify } from '@node-rs/argon2';

import { MAX_PASSWORD_BYTES, PASSWORD_POLICY_RANGES } from './constants.ts';
import { PasswordError } from './errors.ts';

/**
 * 口令哈希：argon2id，参数由调用方传入（默认值只是本仓库当前口径）。
 *
 * 本模块不读环境变量、不写日志、不返回 `null`：失败一律抛 `PasswordError`，
 * 错误文案是固定字符串，不含口令或哈希值。
 */

/** `@node-rs/argon2` 的 `Algorithm.Argon2id`；该枚举是 const enum，开启 `verbatimModuleSyntax` 时无法导入。 */
const ARGON2ID = 2;
/** `Version.V0x13`，即 argon2 v1.3，也是库的默认版本。 */
const ARGON2_VERSION_V13 = 1;

/** argon2id 参数。所有值都必须显式给出，不做隐式默认，避免升级参数时漏改。 */
export interface PasswordHashPolicy {
  /** 内存开销，单位 KiB。 */
  readonly memoryCost: number;
  /** 迭代次数。 */
  readonly timeCost: number;
  /** 并行度。注意它参与摘要计算，改它会让已有哈希的校验结果不变、但新哈希串不同。 */
  readonly parallelism: number;
  /** 原始摘要字节数。 */
  readonly outputLen: number;
}

/**
 * 本仓库当前口径。参数按 OWASP 对 argon2id 的推荐下限取（m=19456 KiB、t=2、p=1）。
 * 换参数时只改这里或调用方传入的 policy，不要改校验逻辑。
 */
export const DEFAULT_PASSWORD_HASH_POLICY: PasswordHashPolicy = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
};

/** 校验结果。口令不符是一个正常结果；哈希本身损坏会抛错，不折成 `ok: false`。 */
export type PasswordVerification =
  | { readonly ok: true; readonly needsRehash: boolean }
  | { readonly ok: false; readonly code: 'PASSWORD_MISMATCH' };

const PASSWORD_MISMATCH: PasswordVerification = { ok: false, code: 'PASSWORD_MISMATCH' };

function assertPolicy(policy: PasswordHashPolicy): void {
  const problems: string[] = [];
  for (const [name, range] of Object.entries(PASSWORD_POLICY_RANGES)) {
    const value = policy[name as keyof PasswordHashPolicy];
    if (!Number.isInteger(value) || value < range.min || value > range.max) {
      problems.push(`${name} 必须是 ${range.min}-${range.max} 之间的整数`);
    }
  }
  if (problems.length > 0) {
    throw new PasswordError('PASSWORD_PARAMETERS_INVALID', `口令哈希参数不合法：${problems.join('；')}`);
  }
}

/**
 * 空口令与超长口令在这里统一拒绝。
 * 空口令不做「当作没填」的兜底，超长口令也不截断：截断会让两个不同的输入产生同一哈希。
 */
function assertPassword(password: string): void {
  if (password.length === 0) {
    throw new PasswordError('PASSWORD_EMPTY', '口令不能为空');
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    throw new PasswordError('PASSWORD_TOO_LONG', `口令过长：UTF-8 编码后不得超过 ${MAX_PASSWORD_BYTES} 字节`);
  }
}

/** 计算口令哈希。每次调用都生成新盐，因此同一口令两次哈希的结果不同。 */
export async function hashPassword(
  password: string,
  policy: PasswordHashPolicy = DEFAULT_PASSWORD_HASH_POLICY,
): Promise<string> {
  assertPolicy(policy);
  assertPassword(password);
  try {
    return await hash(password, {
      algorithm: ARGON2ID,
      memoryCost: policy.memoryCost,
      timeCost: policy.timeCost,
      parallelism: policy.parallelism,
      outputLen: policy.outputLen,
    });
  } catch (error) {
    throw new PasswordError('PASSWORD_HASH_FAILED', '口令哈希计算失败', { cause: error });
  }
}

function decodeHash(encodedHash: string): ReturnType<typeof parseOptions> {
  if (encodedHash.length === 0) {
    throw new PasswordError('PASSWORD_HASH_INVALID', '口令哈希为空');
  }
  try {
    return parseOptions(encodedHash);
  } catch (error) {
    throw new PasswordError('PASSWORD_HASH_INVALID', '口令哈希格式不合法', { cause: error });
  }
}

/**
 * 判断旧哈希是否需要按当前参数重算。
 *
 * 成本参数只有「低于当前口径」才要求升级：更高的成本说明当时配置更严，不必降回来。
 * 算法或版本不是 argon2id / v1.3 时一律要求升级（含 argon2i、argon2d 与 v1.0）。
 */
export function needsRehash(encodedHash: string, policy: PasswordHashPolicy = DEFAULT_PASSWORD_HASH_POLICY): boolean {
  assertPolicy(policy);
  const parsed = decodeHash(encodedHash);
  if (parsed.algorithm !== ARGON2ID || parsed.version !== ARGON2_VERSION_V13) {
    return true;
  }
  return (
    parsed.memoryCost < policy.memoryCost ||
    parsed.timeCost < policy.timeCost ||
    parsed.parallelism < policy.parallelism ||
    parsed.outputLen < policy.outputLen
  );
}

/**
 * 校验口令。
 *
 * 返回 `{ ok: true, needsRehash }` 或 `{ ok: false, code: 'PASSWORD_MISMATCH' }`；
 * 哈希本身为空或格式不合法时抛 `PASSWORD_HASH_INVALID`，与「口令不符」区分开。
 * 不做「异常一律当不匹配」的兜底：那会把存储损坏伪装成口令错误。
 */
export async function verifyPassword(
  encodedHash: string,
  password: string,
  policy: PasswordHashPolicy = DEFAULT_PASSWORD_HASH_POLICY,
): Promise<PasswordVerification> {
  assertPolicy(policy);
  assertPassword(password);
  const rehashNeeded = needsRehash(encodedHash, policy);
  let matches: boolean;
  try {
    matches = await verify(encodedHash, password);
  } catch (error) {
    throw new PasswordError('PASSWORD_HASH_INVALID', '口令哈希无法校验', { cause: error });
  }
  return matches ? { ok: true, needsRehash: rehashNeeded } : PASSWORD_MISMATCH;
}
