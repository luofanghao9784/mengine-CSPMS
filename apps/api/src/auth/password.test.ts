import { hash as rawHash } from '@node-rs/argon2';
import { describe, expect, it } from 'vitest';

import { MAX_PASSWORD_BYTES } from './constants.ts';
import { PasswordError } from './errors.ts';
import {
  DEFAULT_PASSWORD_HASH_POLICY,
  type PasswordHashPolicy,
  hashPassword,
  needsRehash,
  verifyPassword,
} from './password.ts';

// 全部是编造的测试口令，带「测试-」标记；不与任何真实账号相关。
const FAKE_PASSWORD = '测试-假口令-甲';
const FAKE_PASSWORD_OTHER = '测试-假口令-乙';

/**
 * 测试用轻量参数：比默认口径低一档，保证用例跑得快。
 * 参数只影响耗时与强度，不影响哈希、校验、升级判断的逻辑。
 */
const FAST_POLICY: PasswordHashPolicy = {
  memoryCost: 8_192,
  timeCost: 1,
  parallelism: 1,
  outputLen: 32,
};

const STRICTER_POLICY: PasswordHashPolicy = { ...FAST_POLICY, memoryCost: 16_384 };

/** 用底层库直接造一个 argon2i 哈希，用来验证「不是 argon2id 就要升级」。 */
async function makeArgon2iHash(password: string): Promise<string> {
  return rawHash(password, {
    algorithm: 1,
    memoryCost: FAST_POLICY.memoryCost,
    timeCost: FAST_POLICY.timeCost,
    parallelism: FAST_POLICY.parallelism,
    outputLen: FAST_POLICY.outputLen,
  });
}

async function captureError(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('预期抛出异常，但没有抛');
}

describe('hashPassword', () => {
  it('同一口令两次哈希结果不同（每次使用新盐）', async () => {
    const first = await hashPassword(FAKE_PASSWORD, FAST_POLICY);
    const second = await hashPassword(FAKE_PASSWORD, FAST_POLICY);

    expect(first).not.toBe(second);
    expect(first.startsWith('$argon2id$v=19$')).toBe(true);
    expect(second.startsWith('$argon2id$v=19$')).toBe(true);
  });

  it('哈希串里带上当前参数，便于事后识别', async () => {
    const encoded = await hashPassword(FAKE_PASSWORD, FAST_POLICY);

    expect(encoded).toContain('m=8192');
    expect(encoded).toContain('t=1');
    expect(encoded).toContain('p=1');
  });

  it('哈希结果里不含明文口令', async () => {
    const encoded = await hashPassword(FAKE_PASSWORD, FAST_POLICY);

    expect(encoded).not.toContain(FAKE_PASSWORD);
  });

  it('空口令抛 PASSWORD_EMPTY', async () => {
    const error = await captureError(() => hashPassword('', FAST_POLICY));

    expect(error).toBeInstanceOf(PasswordError);
    expect((error as PasswordError).code).toBe('PASSWORD_EMPTY');
  });

  it('UTF-8 编码后刚好等于上限的口令可以哈希', async () => {
    // 一个汉字 3 字节，补足够的 ASCII 字符凑到正好 MAX_PASSWORD_BYTES 字节。
    const chineseChars = Math.floor(MAX_PASSWORD_BYTES / 3);
    const atLimit = '测'.repeat(chineseChars) + 'a'.repeat(MAX_PASSWORD_BYTES - chineseChars * 3);

    expect(Buffer.byteLength(atLimit, 'utf8')).toBe(MAX_PASSWORD_BYTES);
    const encoded = await hashPassword(atLimit, FAST_POLICY);
    expect(encoded.startsWith('$argon2id$')).toBe(true);
  });

  it('UTF-8 编码后超过上限的口令抛 PASSWORD_TOO_LONG', async () => {
    const tooLong = '测'.repeat(Math.floor(MAX_PASSWORD_BYTES / 3) + 1);

    expect(Buffer.byteLength(tooLong, 'utf8')).toBeGreaterThan(MAX_PASSWORD_BYTES);
    const error = await captureError(() => hashPassword(tooLong, FAST_POLICY));
    expect((error as PasswordError).code).toBe('PASSWORD_TOO_LONG');
  });

  it('参数越界时抛 PASSWORD_PARAMETERS_INVALID，且一次列出全部问题', async () => {
    const error = await captureError(() =>
      hashPassword(FAKE_PASSWORD, { ...FAST_POLICY, memoryCost: 1024, timeCost: 0 }),
    );

    expect((error as PasswordError).code).toBe('PASSWORD_PARAMETERS_INVALID');
    expect((error as PasswordError).message).toContain('memoryCost');
    expect((error as PasswordError).message).toContain('timeCost');
  });

  it('参数不是整数时抛 PASSWORD_PARAMETERS_INVALID', async () => {
    const error = await captureError(() => hashPassword(FAKE_PASSWORD, { ...FAST_POLICY, timeCost: 1.5 }));

    expect((error as PasswordError).code).toBe('PASSWORD_PARAMETERS_INVALID');
  });
});

describe('verifyPassword', () => {
  it('正确口令通过，且参数与当前口径一致时不需要升级', async () => {
    const encoded = await hashPassword(FAKE_PASSWORD, FAST_POLICY);

    const result = await verifyPassword(encoded, FAKE_PASSWORD, FAST_POLICY);

    expect(result).toEqual({ ok: true, needsRehash: false });
  });

  it('错误口令不通过，返回类型化的不匹配结果而不是抛错', async () => {
    const encoded = await hashPassword(FAKE_PASSWORD, FAST_POLICY);

    const result = await verifyPassword(encoded, FAKE_PASSWORD_OTHER, FAST_POLICY);

    expect(result).toEqual({ ok: false, code: 'PASSWORD_MISMATCH' });
  });

  it('同一口令换一个哈希（不同盐）后仍能校验通过', async () => {
    const first = await hashPassword(FAKE_PASSWORD, FAST_POLICY);
    const second = await hashPassword(FAKE_PASSWORD, FAST_POLICY);

    expect(first).not.toBe(second);
    expect(await verifyPassword(first, FAKE_PASSWORD, FAST_POLICY)).toEqual({ ok: true, needsRehash: false });
    expect(await verifyPassword(second, FAKE_PASSWORD, FAST_POLICY)).toEqual({ ok: true, needsRehash: false });
  });

  it('旧参数（成本低于当前口径）校验通过，但提示需要升级', async () => {
    const oldHash = await hashPassword(FAKE_PASSWORD, FAST_POLICY);

    const result = await verifyPassword(oldHash, FAKE_PASSWORD, STRICTER_POLICY);

    expect(result).toEqual({ ok: true, needsRehash: true });
  });

  it('成本高于当前口径时不需要升级（不把更严的配置降级）', async () => {
    const strongHash = await hashPassword(FAKE_PASSWORD, STRICTER_POLICY);

    const result = await verifyPassword(strongHash, FAKE_PASSWORD, FAST_POLICY);

    expect(result).toEqual({ ok: true, needsRehash: false });
  });

  it('空口令抛 PASSWORD_EMPTY，而不是当作不匹配', async () => {
    const encoded = await hashPassword(FAKE_PASSWORD, FAST_POLICY);

    const error = await captureError(() => verifyPassword(encoded, '', FAST_POLICY));

    expect((error as PasswordError).code).toBe('PASSWORD_EMPTY');
  });

  it('空哈希串抛 PASSWORD_HASH_INVALID', async () => {
    const error = await captureError(() => verifyPassword('', FAKE_PASSWORD, FAST_POLICY));

    expect((error as PasswordError).code).toBe('PASSWORD_HASH_INVALID');
  });

  it('格式不对的哈希串抛 PASSWORD_HASH_INVALID，不折成「口令不符」', async () => {
    const error = await captureError(() => verifyPassword('测试-不是合法的哈希串', FAKE_PASSWORD, FAST_POLICY));

    expect(error).toBeInstanceOf(PasswordError);
    expect((error as PasswordError).code).toBe('PASSWORD_HASH_INVALID');
  });

  it('错误信息里不含口令原文', async () => {
    const error = await captureError(() => verifyPassword('测试-不是合法的哈希串', FAKE_PASSWORD, FAST_POLICY));

    expect((error as PasswordError).message).not.toContain(FAKE_PASSWORD);
  });
});

describe('needsRehash', () => {
  it('argon2id v1.3 且参数与口径一致时不需要升级', async () => {
    const encoded = await hashPassword(FAKE_PASSWORD, FAST_POLICY);

    expect(needsRehash(encoded, FAST_POLICY)).toBe(false);
  });

  it('成本参数低于当前口径时要求升级', async () => {
    const cases = [
      [{ ...FAST_POLICY, memoryCost: 8_192 }, { ...FAST_POLICY, memoryCost: 16_384 }],
      [{ ...FAST_POLICY, timeCost: 1 }, { ...FAST_POLICY, timeCost: 3 }],
      [{ ...FAST_POLICY, parallelism: 1 }, { ...FAST_POLICY, parallelism: 2 }],
      [{ ...FAST_POLICY, outputLen: 16 }, { ...FAST_POLICY, outputLen: 32 }],
    ] as const;

    for (const [hashPolicy, currentPolicy] of cases) {
      const encoded = await hashPassword(FAKE_PASSWORD, hashPolicy);
      expect(needsRehash(encoded, currentPolicy)).toBe(true);
    }
  });

  it('不是 argon2id（例如 argon2i）时要求升级，即使成本参数与口径一致', async () => {
    const argon2i = await makeArgon2iHash(FAKE_PASSWORD);

    expect(argon2i.startsWith('$argon2i$')).toBe(true);
    expect(needsRehash(argon2i, FAST_POLICY)).toBe(true);
  });

  it('哈希串不合法时抛 PASSWORD_HASH_INVALID，而不是返回 false', () => {
    expect(() => needsRehash('测试-不是合法的哈希串', FAST_POLICY)).toThrow(PasswordError);
  });
});

describe('DEFAULT_PASSWORD_HASH_POLICY', () => {
  it('默认口径不低于 OWASP 推荐下限', () => {
    expect(DEFAULT_PASSWORD_HASH_POLICY.memoryCost).toBeGreaterThanOrEqual(19_456);
    expect(DEFAULT_PASSWORD_HASH_POLICY.timeCost).toBeGreaterThanOrEqual(2);
    expect(DEFAULT_PASSWORD_HASH_POLICY.parallelism).toBeGreaterThanOrEqual(1);
    expect(DEFAULT_PASSWORD_HASH_POLICY.outputLen).toBeGreaterThanOrEqual(32);
  });
});
