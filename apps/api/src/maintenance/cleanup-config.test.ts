/**
 * F-67 清理参数解析用例（手工命令不经过 `loadEnv`，单独验证一遍）。
 */

import { describe, expect, it } from 'vitest';

import {
  CleanupConfigError,
  DEFAULT_FILE_CLEANUP_INTERVAL_MINUTES,
  DEFAULT_FILE_ORPHAN_GRACE_MINUTES,
  parseFileCleanupIntervalMinutes,
  parseFileOrphanGraceMinutes,
} from './cleanup-config.ts';

describe('F-67 清理参数', () => {
  it('验收5：未配置时使用默认值 60 分钟', () => {
    expect(parseFileOrphanGraceMinutes({})).toBe(DEFAULT_FILE_ORPHAN_GRACE_MINUTES);
    expect(parseFileCleanupIntervalMinutes({})).toBe(DEFAULT_FILE_CLEANUP_INTERVAL_MINUTES);
    expect(DEFAULT_FILE_ORPHAN_GRACE_MINUTES).toBe(60);
    expect(DEFAULT_FILE_CLEANUP_INTERVAL_MINUTES).toBe(60);
  });

  it.each(['3', 'abc', '3.5'])(
    '验收5：孤儿宽限 %s 非法时抛错，信息只含变量名与原因',
    (value) => {
      let caught: unknown;
      try {
        parseFileOrphanGraceMinutes({ FILE_ORPHAN_GRACE_MINUTES: value });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(CleanupConfigError);
      const error = caught as CleanupConfigError;
      expect(error.variable).toBe('FILE_ORPHAN_GRACE_MINUTES');
      expect(error.message).toContain('FILE_ORPHAN_GRACE_MINUTES');
      expect(error.message).not.toContain(value);
    },
  );

  it('间隔为 0 是合法的关闭值，负值非法', () => {
    expect(parseFileCleanupIntervalMinutes({ FILE_CLEANUP_INTERVAL_MINUTES: '0' })).toBe(0);
    expect(() => parseFileCleanupIntervalMinutes({ FILE_CLEANUP_INTERVAL_MINUTES: '-1' })).toThrow(
      CleanupConfigError,
    );
  });

  it('接受合法的显式值', () => {
    expect(parseFileOrphanGraceMinutes({ FILE_ORPHAN_GRACE_MINUTES: '5' })).toBe(5);
    expect(parseFileCleanupIntervalMinutes({ FILE_CLEANUP_INTERVAL_MINUTES: '120' })).toBe(120);
  });
});