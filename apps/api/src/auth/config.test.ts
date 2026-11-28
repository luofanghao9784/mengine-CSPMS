import { describe, expect, it } from 'vitest';

import { type AuthSettings, passwordHashPolicyFrom, tokenServiceConfigFrom } from './config.ts';
import { DEFAULT_PASSWORD_HASH_POLICY } from './password.ts';
import { MIN_SECRET_BYTES } from './constants.ts';

// 全部是编造的测试值，带「测试-」标记；密钥只用于本地用例。
const FAKE_SECRET = '测试-假签名密钥-0123456789abcdefghijklmnopqrstuvwxyz';

const SETTINGS: AuthSettings = {
  TOKEN_SECRET: FAKE_SECRET,
  TOKEN_TTL_SECONDS: 900,
  TOKEN_CLOCK_TOLERANCE_SECONDS: 15,
  PASSWORD_HASH_MEMORY_COST_KIB: 32_768,
  PASSWORD_HASH_TIME_COST: 3,
  PASSWORD_HASH_PARALLELISM: 2,
};

describe('tokenServiceConfigFrom', () => {
  it('把配置原样映射为令牌服务参数', () => {
    expect(tokenServiceConfigFrom(SETTINGS)).toEqual({
      secret: FAKE_SECRET,
      ttlSeconds: 900,
      clockToleranceSeconds: 15,
    });
  });

  it('密钥长度满足 HS256 要求（至少 32 字节）', () => {
    expect(new TextEncoder().encode(tokenServiceConfigFrom(SETTINGS).secret as string).byteLength).toBeGreaterThanOrEqual(
      MIN_SECRET_BYTES,
    );
  });
});

describe('passwordHashPolicyFrom', () => {
  it('成本参数取自配置，摘要长度固定用当前口径', () => {
    expect(passwordHashPolicyFrom(SETTINGS)).toEqual({
      memoryCost: 32_768,
      timeCost: 3,
      parallelism: 2,
      outputLen: DEFAULT_PASSWORD_HASH_POLICY.outputLen,
    });
  });

  it('默认口径的摘要长度不低于 32 字节', () => {
    expect(passwordHashPolicyFrom(SETTINGS).outputLen).toBeGreaterThanOrEqual(32);
  });
});
