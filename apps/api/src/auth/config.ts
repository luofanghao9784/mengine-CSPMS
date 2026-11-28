import type { PasswordHashPolicy } from './password.ts';
import { DEFAULT_PASSWORD_HASH_POLICY } from './password.ts';
import type { TokenServiceConfig } from './token.ts';

/**
 * 把已校验的配置映射成库的入参。
 *
 * 这里只做字段映射，不读 `process.env`：环境变量的读取与校验在 `env.ts`，
 * 保持 `auth/` 是「不读环境变量、不读库、不写日志」的纯库。
 *
 * 传入结构只要求具备这些键，`env.ts` 的 `ApiEnv` 天然满足，不必反向依赖。
 */
export interface AuthSettings {
  readonly TOKEN_SECRET: string;
  readonly TOKEN_TTL_SECONDS: number;
  readonly TOKEN_CLOCK_TOLERANCE_SECONDS: number;
  readonly PASSWORD_HASH_MEMORY_COST_KIB: number;
  readonly PASSWORD_HASH_TIME_COST: number;
  readonly PASSWORD_HASH_PARALLELISM: number;
}

/** 由配置得到令牌服务参数；密钥只在这里被搬运一次，不做任何格式化或回显。 */
export function tokenServiceConfigFrom(settings: AuthSettings): TokenServiceConfig {
  return {
    secret: settings.TOKEN_SECRET,
    ttlSeconds: settings.TOKEN_TTL_SECONDS,
    clockToleranceSeconds: settings.TOKEN_CLOCK_TOLERANCE_SECONDS,
  };
}

/** 由配置得到口令哈希参数；摘要长度不在环境变量里，固定取当前口径。 */
export function passwordHashPolicyFrom(settings: AuthSettings): PasswordHashPolicy {
  return {
    memoryCost: settings.PASSWORD_HASH_MEMORY_COST_KIB,
    timeCost: settings.PASSWORD_HASH_TIME_COST,
    parallelism: settings.PASSWORD_HASH_PARALLELISM,
    outputLen: DEFAULT_PASSWORD_HASH_POLICY.outputLen,
  };
}
