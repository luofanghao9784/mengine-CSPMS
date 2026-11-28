import { z } from 'zod';

import { LOG_LEVELS } from './logging.ts';

/**
 * 环境变量读取与校验。
 *
 * 缺少必需项、取值非法时抛 `EnvError`，由入口记录并让进程以非 0 退出码结束。
 * **错误信息只包含变量名与原因，绝不包含变量的值**：zod 默认的错误消息会带上收到的值，
 * 因此这里按 issue 的 code 重新组织文案，不直接使用 `issue.message`。
 */

const APP_ENVS = ['development', 'test', 'production'] as const;

const envSchema = z.object({
  APP_ENV: z.enum(APP_ENVS),
  PORT: z.coerce.number().int().min(1).max(65535),
  HOST: z.string().min(1).default('127.0.0.1'),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
});

export type AppEnv = (typeof APP_ENVS)[number];

export interface ApiEnv {
  readonly APP_ENV: AppEnv;
  readonly PORT: number;
  readonly HOST: string;
  readonly LOG_LEVEL: (typeof LOG_LEVELS)[number];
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
  return parsed.data;
}
