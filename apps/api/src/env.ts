import { tmpdir } from 'node:os';
import path from 'node:path';

import { z } from 'zod';

import { MAX_CLOCK_TOLERANCE_SECONDS, MAX_TOKEN_TTL_SECONDS, PASSWORD_POLICY_RANGES } from './auth/constants.ts';
import { assertProductionDatabaseUrlWithoutSchema } from './db/target.ts';
import { parseTrustProxyString, type TrustProxySetting } from './env/trust-proxy.ts';
import { LOG_LEVELS } from './logging.ts';
import {
  DEFAULT_FILE_CLEANUP_INTERVAL_MINUTES,
  DEFAULT_FILE_ORPHAN_GRACE_MINUTES,
  MIN_FILE_ORPHAN_GRACE_MINUTES,
} from './maintenance/cleanup-config.ts';

/**
 * 环境变量读取与校验。
 *
 * 缺少必需项、取值非法时抛 `EnvError`，由入口记录并让进程以非 0 退出码结束。
 * **错误信息只包含变量名与原因，绝不包含变量的值**：zod 默认的错误消息会带上收到的值，
 * 因此这里按 issue 的 code 重新组织文案，不直接使用 `issue.message`。
 */

const APP_ENVS = ['development', 'test', 'production'] as const;

/** HS256 密钥的字符数下限；UTF-8 编码后每个字符至少 1 字节，因此字符数达标即字节数达标。 */
const MIN_TOKEN_SECRET_CHARS = 32;

/** 「记住登录」默认有效期：7 天，与 `MAX_TOKEN_TTL_SECONDS` 上限一致。 */
const DEFAULT_REMEMBER_TTL_SECONDS = 7 * 24 * 60 * 60;

const LOGIN_RATE_LIMIT_RANGES = {
  maxFailures: { min: 1, max: 100 },
  windowSeconds: { min: 60, max: 86_400 },
  lockSeconds: { min: 60, max: 86_400 },
} as const;

/** development / test 缺省存储根目录；production 必须显式配置。 */
export const DEFAULT_FILE_STORAGE_DIR = path.join(tmpdir(), 'mengine-cspms-files');

/** 单文件上限默认 50 MiB（立达上限未获取，这是我方口径）。 */
export const DEFAULT_FILE_MAX_BYTES = 52_428_800;

/** 资料归档批量下载的单次总大小上限默认 500 MiB（我方口径）。 */
export const DEFAULT_FILE_BATCH_MAX_BYTES = 524_288_000;

const envSchema = z.object({
  APP_ENV: z.enum(APP_ENVS),
  PORT: z.coerce.number().int().min(1).max(65535),
  HOST: z.string().min(1).default('127.0.0.1'),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  // 令牌签名密钥：缺失或过短都拒绝启动。校验失败时文案里只有变量名与原因，不回显密钥。
  // 全是空白的值长度可能达标但没有任何熵，等同于没配，一并拒绝。
  TOKEN_SECRET: z
    .string()
    .min(MIN_TOKEN_SECRET_CHARS)
    .refine((value) => value.trim().length > 0, { message: '密钥不能全是空白字符' }),
  TOKEN_TTL_SECONDS: z.coerce.number().int().min(1).max(MAX_TOKEN_TTL_SECONDS).default(3600),
  // 「记住登录」时使用的有效期，默认 7 天；同样不得超过令牌有效期上限。
  TOKEN_REMEMBER_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_TOKEN_TTL_SECONDS)
    .default(DEFAULT_REMEMBER_TTL_SECONDS),
  TOKEN_CLOCK_TOLERANCE_SECONDS: z.coerce.number().int().min(0).max(MAX_CLOCK_TOLERANCE_SECONDS).default(0),
  PASSWORD_HASH_MEMORY_COST_KIB: z.coerce
    .number()
    .int()
    .min(PASSWORD_POLICY_RANGES.memoryCost.min)
    .max(PASSWORD_POLICY_RANGES.memoryCost.max)
    .default(19_456),
  PASSWORD_HASH_TIME_COST: z.coerce
    .number()
    .int()
    .min(PASSWORD_POLICY_RANGES.timeCost.min)
    .max(PASSWORD_POLICY_RANGES.timeCost.max)
    .default(2),
  PASSWORD_HASH_PARALLELISM: z.coerce
    .number()
    .int()
    .min(PASSWORD_POLICY_RANGES.parallelism.min)
    .max(PASSWORD_POLICY_RANGES.parallelism.max)
    .default(1),

  LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES: z.coerce
    .number()
    .int()
    .min(LOGIN_RATE_LIMIT_RANGES.maxFailures.min)
    .max(LOGIN_RATE_LIMIT_RANGES.maxFailures.max)
    .default(5),
  LOGIN_RATE_LIMIT_PHONE_WINDOW_SECONDS: z.coerce
    .number()
    .int()
    .min(LOGIN_RATE_LIMIT_RANGES.windowSeconds.min)
    .max(LOGIN_RATE_LIMIT_RANGES.windowSeconds.max)
    .default(900),
  LOGIN_RATE_LIMIT_PHONE_LOCK_SECONDS: z.coerce
    .number()
    .int()
    .min(LOGIN_RATE_LIMIT_RANGES.lockSeconds.min)
    .max(LOGIN_RATE_LIMIT_RANGES.lockSeconds.max)
    .default(900),
  LOGIN_RATE_LIMIT_IP_MAX_FAILURES: z.coerce
    .number()
    .int()
    .min(LOGIN_RATE_LIMIT_RANGES.maxFailures.min)
    .max(LOGIN_RATE_LIMIT_RANGES.maxFailures.max)
    .default(20),
  LOGIN_RATE_LIMIT_IP_WINDOW_SECONDS: z.coerce
    .number()
    .int()
    .min(LOGIN_RATE_LIMIT_RANGES.windowSeconds.min)
    .max(LOGIN_RATE_LIMIT_RANGES.windowSeconds.max)
    .default(900),
  LOGIN_RATE_LIMIT_IP_LOCK_SECONDS: z.coerce
    .number()
    .int()
    .min(LOGIN_RATE_LIMIT_RANGES.lockSeconds.min)
    .max(LOGIN_RATE_LIMIT_RANGES.lockSeconds.max)
    .default(900),

  /** 反代信任：默认只信 127.0.0.1；填 false 关闭；禁止 true。 */
  TRUST_PROXY: z
    .string()
    .default('127.0.0.1')
    .transform((value, ctx) => {
      try {
        return parseTrustProxyString(value);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.addIssue({ code: 'custom', message });
        return z.NEVER;
      }
    }),

  /**
   * 资料文件存储根目录（F-44）。必须是绝对路径；production 必填。
   * development/test 缺省用系统临时目录下的子目录，便于本地直接启动。
   */
  FILE_STORAGE_DIR: z.string().min(1).optional(),

  /** 单文件上限（字节），默认 50 MiB。立达上限未获取，这是我方口径。 */
  FILE_MAX_BYTES: z.coerce.number().int().min(1).max(1_073_741_824).default(DEFAULT_FILE_MAX_BYTES),

  /** 批量下载单次总大小上限（字节），默认 500 MiB；我方口径，测试里可调小。 */
  FILE_BATCH_MAX_BYTES: z.coerce
    .number()
    .int()
    .min(1)
    .max(1_073_741_824)
    .default(DEFAULT_FILE_BATCH_MAX_BYTES),

  /**
   * F-67 孤儿文件宽限（我方口径）：只删「最后修改时间早于 当前时间 − 宽限」的孤儿文件。
   * 单位分钟，最小 5，默认 60。非法值启动失败，错误信息只有变量名与原因。
   */
  FILE_ORPHAN_GRACE_MINUTES: z.coerce
    .number()
    .int()
    .min(MIN_FILE_ORPHAN_GRACE_MINUTES)
    .default(DEFAULT_FILE_ORPHAN_GRACE_MINUTES),

  /** F-67 服务内定时清理间隔，分钟；0 关闭，默认 60。 */
  FILE_CLEANUP_INTERVAL_MINUTES: z.coerce
    .number()
    .int()
    .min(0)
    .default(DEFAULT_FILE_CLEANUP_INTERVAL_MINUTES),

  /**
   * 数据库连接串（F-13），选填：不填时 `/readyz` 判未就绪（503），进程仍可启动，
   * 便于还没接数据库的本地环境跑 `pnpm dev:api`。填了必须是 postgresql:// 形式。
   * 校验失败时错误信息只报变量名与原因，不回显连接串内容。
   */
  DATABASE_URL: z
    .string()
    .min(1)
    .refine((value) => /^postgres(?:ql)?:\/\//u.test(value), {
      message: '协议必须是 postgresql://',
    })
    .optional(),
}).superRefine((value, ctx) => {
  if (value.FILE_STORAGE_DIR !== undefined && !path.isAbsolute(value.FILE_STORAGE_DIR)) {
    ctx.addIssue({
      code: 'custom',
      path: ['FILE_STORAGE_DIR'],
      message: '必须是绝对路径',
    });
  }
  if (value.APP_ENV === 'production' && value.FILE_STORAGE_DIR === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['FILE_STORAGE_DIR'],
      message: '生产环境必填',
    });
  }
});

export type AppEnv = (typeof APP_ENVS)[number];

export interface ApiEnv {
  readonly APP_ENV: AppEnv;
  readonly PORT: number;
  readonly HOST: string;
  readonly LOG_LEVEL: (typeof LOG_LEVELS)[number];
  readonly TOKEN_SECRET: string;
  readonly TOKEN_TTL_SECONDS: number;
  readonly TOKEN_REMEMBER_TTL_SECONDS: number;
  readonly TOKEN_CLOCK_TOLERANCE_SECONDS: number;
  readonly PASSWORD_HASH_MEMORY_COST_KIB: number;
  readonly PASSWORD_HASH_TIME_COST: number;
  readonly PASSWORD_HASH_PARALLELISM: number;
  readonly LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES: number;
  readonly LOGIN_RATE_LIMIT_PHONE_WINDOW_SECONDS: number;
  readonly LOGIN_RATE_LIMIT_PHONE_LOCK_SECONDS: number;
  readonly LOGIN_RATE_LIMIT_IP_MAX_FAILURES: number;
  readonly LOGIN_RATE_LIMIT_IP_WINDOW_SECONDS: number;
  readonly LOGIN_RATE_LIMIT_IP_LOCK_SECONDS: number;
  readonly TRUST_PROXY: TrustProxySetting;
  readonly DATABASE_URL?: string | undefined;
  /**
   * 资料文件存储根目录；production 必填，其他环境缺省落到系统临时目录。
   * `loadEnv` 总会补齐，production 缺该项会在启动前拒绝。
   */
  readonly FILE_STORAGE_DIR: string;
  readonly FILE_MAX_BYTES: number;
  readonly FILE_BATCH_MAX_BYTES: number;
  /**
   * F-67 文件清理参数。`loadEnv` 总会补默认值；直接构造 `ApiEnv` 的测试夹具可以省略，
   * 定时器与命令按 `maintenance/cleanup-config.ts` 的默认值处理。
   */
  readonly FILE_ORPHAN_GRACE_MINUTES?: number | undefined;
  readonly FILE_CLEANUP_INTERVAL_MINUTES?: number | undefined;
  /**
   * F-69：原始环境变量里是否显式提供了 `FILE_CLEANUP_INTERVAL_MINUTES`。
   * 选项字段上默认会补 60，单看数值无法区分「没写」和「写了 60」；测试环境只在
   * 显式提供且大于 0 时启动定时清理。直接构造 `ApiEnv` 的测试夹具可省略（按未显式处理）。
   */
  readonly FILE_CLEANUP_INTERVAL_EXPLICIT?: boolean | undefined;
}

/** 环境变量校验失败；`problems` 逐条列出变量名与原因。 */
export class EnvError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`环境变量校验失败，进程无法启动：\n${problems.map((problem) => `- ${problem}`).join('\n')}`);
    this.name = 'EnvError';
    this.problems = problems;
  }
}

// 只翻译本 schema 真的会产生的 issue；未列出的一律落到「未通过校验」，文案里同样不含变量值。
const REASON_BY_CODE: Record<string, string> = {
  invalid_type: '缺失或类型不正确',
  // 枚举字段缺失时 zod 报的也是 invalid_value，所以这里把「缺失」和「不在范围内」写在一条里。
  invalid_value: '缺失，或取值不在允许范围内',
  too_small: '小于允许的最小值',
  too_big: '超过允许的最大值',
  // 来自 refine 的额外校验（例如密钥全是空白）；同样不拼接收到的值。
  custom: '取值不符合要求',
};

type EnvIssue = z.ZodError['issues'][number];

function describeIssue(issue: EnvIssue): string {
  const key = issue.path.length > 0 ? issue.path.join('.') : '（未知变量）';
  const reason = REASON_BY_CODE[issue.code] ?? '未通过校验';
  return `${key}：${reason}`;
}

/** 读取并校验环境变量；只返回白名单里的键，未声明的变量一律忽略。 */
export function loadEnv(source: Record<string, string | undefined>): ApiEnv {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new EnvError(parsed.error.issues.map(describeIssue));
  }
  const data = parsed.data;
  if (data.DATABASE_URL !== undefined) {
    try {
      assertProductionDatabaseUrlWithoutSchema(data.DATABASE_URL, data.APP_ENV);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new EnvError([`DATABASE_URL：${message}`]);
    }
  }
  return {
    ...data,
    FILE_STORAGE_DIR: data.FILE_STORAGE_DIR ?? DEFAULT_FILE_STORAGE_DIR,
    // 在 schema 之外单独记录原始来源：`data` 里的数值会被默认值补齐，无法区分真假。
    FILE_CLEANUP_INTERVAL_EXPLICIT:
      source.FILE_CLEANUP_INTERVAL_MINUTES !== undefined &&
      source.FILE_CLEANUP_INTERVAL_MINUTES.trim().length > 0,
  };
}
