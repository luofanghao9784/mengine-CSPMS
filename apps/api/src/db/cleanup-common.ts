/**
 * 手工清理命令与定时清理共用的小工具（F-67）。
 *
 * 只存放三项清理都要用的存储目录解析与错误名提取；
 * 不改变各命令原来的输出文案与退出码口径。
 */

import path from 'node:path';

import { DEFAULT_FILE_STORAGE_DIR } from '../env.ts';

/** 一轮清理的结果：成功删除条数与失败条数（失败只记名字，不记文件信息）。 */
export interface CleanupOutcome {
  readonly deletedCount: number;
  readonly failureCount: number;
}

/** 单项失败时通知调用方；手工命令写 stderr，定时任务只看计数。 */
export type CleanupFailureHandler = (errorName: string) => void;

/** 存储根目录：production 必须显式配置绝对路径，其他环境落到系统临时目录。 */
export function resolveCleanupStorageDir(
  env: Readonly<Record<string, string | undefined>>,
): string {
  const configured = env['FILE_STORAGE_DIR'];
  if (configured === undefined || configured.length === 0) {
    // 生产环境不能落到临时目录，否则会删库行却删不到真实文件。
    if (env['APP_ENV'] === 'production') {
      throw new Error('FILE_STORAGE_DIR 未配置');
    }
    return DEFAULT_FILE_STORAGE_DIR;
  }
  if (!path.isAbsolute(configured)) {
    throw new Error('FILE_STORAGE_DIR 必须是绝对路径');
  }
  return configured;
}

/** 只取错误名进日志或命令输出，避免把文件名、存储键、路径带出去。 */
export function errorNameOf(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}

/** 文件在遍历与删除之间消失（如另一进程先删了）不算失败，静默跳过。 */
export function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}