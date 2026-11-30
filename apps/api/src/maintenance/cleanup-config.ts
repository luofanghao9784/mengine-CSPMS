/**
 * F-67 文件清理的运维参数（我方口径，立达无对应功能）。
 *
 * 两个变量都有默认值，不新增部署必需键：
 * - `FILE_ORPHAN_GRACE_MINUTES`：孤儿文件宽限，分钟，最小 5，默认 60；
 * - `FILE_CLEANUP_INTERVAL_MINUTES`：服务内定时清理间隔，分钟，0 关闭，默认 60。
 *
 * 非法值只报变量名与原因，不回显收到的值（与 `env.ts` 的口径一致）。
 * 手工命令不经过 `loadEnv`，所以这里同时给 CLI 提供同一套解析。
 */

export const DEFAULT_FILE_ORPHAN_GRACE_MINUTES = 60;
export const MIN_FILE_ORPHAN_GRACE_MINUTES = 5;
export const DEFAULT_FILE_CLEANUP_INTERVAL_MINUTES = 60;

/** 环境变量不合法；`message` 只含变量名与原因。 */
export class CleanupConfigError extends Error {
  readonly variable: string;

  constructor(variable: string, reason: string) {
    super(`${variable}：${reason}`);
    this.name = 'CleanupConfigError';
    this.variable = variable;
  }
}

function readInteger(
  source: Readonly<Record<string, string | undefined>>,
  variable: string,
  defaultValue: number,
  minimum: number,
): number {
  const raw = source[variable];
  if (raw === undefined || raw.trim().length === 0) {
    return defaultValue;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/u.test(trimmed)) {
    throw new CleanupConfigError(variable, '必须是整数');
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) {
    throw new CleanupConfigError(variable, '必须是整数');
  }
  if (value < minimum) {
    throw new CleanupConfigError(variable, `不得小于 ${minimum}`);
  }
  return value;
}

/** 解析孤儿文件宽限；未配置时返回默认 60 分钟。 */
export function parseFileOrphanGraceMinutes(
  source: Readonly<Record<string, string | undefined>>,
): number {
  return readInteger(
    source,
    'FILE_ORPHAN_GRACE_MINUTES',
    DEFAULT_FILE_ORPHAN_GRACE_MINUTES,
    MIN_FILE_ORPHAN_GRACE_MINUTES,
  );
}

/** 解析服务内定时清理间隔；未配置时返回默认 60 分钟。 */
export function parseFileCleanupIntervalMinutes(
  source: Readonly<Record<string, string | undefined>>,
): number {
  return readInteger(
    source,
    'FILE_CLEANUP_INTERVAL_MINUTES',
    DEFAULT_FILE_CLEANUP_INTERVAL_MINUTES,
    0,
  );
}