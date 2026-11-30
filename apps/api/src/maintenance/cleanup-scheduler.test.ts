/**
 * F-67 服务内清理定时器用例（不连数据库，注入假时钟、假定时器与假锁）。
 *
 * 覆盖验收 6（到点依次执行、单项失败不影响其它）、9（停机等待进行中的一轮）。
 */

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_FILE_STORAGE_DIR,
  loadEnv,
} from '../env.ts';
import type { AppLogger } from '../logging.ts';
import {
  cleanupSchedulerEnabled,
  startCleanupFromEnv,
  startCleanupScheduler,
  type CleanupLock,
  type CleanupTask,
  type CleanupTaskName,
  type CleanupTimerApi,
} from './cleanup-scheduler.ts';

const MINUTE_MS = 60_000;

/** 假定时器：`advance` 按到期时间顺序同步触发回调，时间由用例推进。 */
class FakeTimers implements CleanupTimerApi {
  now = 0;
  private nextHandle = 1;
  private entries = new Map<number, { at: number; callback: () => void }>();

  setTimeout(callback: () => void, delayMs: number): unknown {
    const handle = this.nextHandle++;
    this.entries.set(handle, { at: this.now + Math.max(0, delayMs), callback });
    return handle;
  }

  clearTimeout(handle: unknown): void {
    this.entries.delete(handle as number);
  }

  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      let nextHandle: number | null = null;
      let nextAt = Number.POSITIVE_INFINITY;
      for (const [handle, entry] of this.entries) {
        if (entry.at <= target && entry.at < nextAt) {
          nextHandle = handle;
          nextAt = entry.at;
        }
      }
      if (nextHandle === null) break;
      const entry = this.entries.get(nextHandle);
      this.entries.delete(nextHandle);
      if (entry === undefined) break;
      this.now = entry.at;
      entry.callback();
    }
    this.now = target;
  }

  pending(): number {
    return this.entries.size;
  }
}

/** 让已触发的异步 tick 走完微任务链。 */
async function flush(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

interface CapturedLog {
  readonly level: string;
  readonly message: string;
  readonly fields: Record<string, unknown>;
}

function captureLogger(): { logger: AppLogger; logs: CapturedLog[] } {
  const logs: CapturedLog[] = [];
  const write = (level: string) => (fields: Record<string, unknown>, message: string) => {
    logs.push({ level, message, fields });
  };
  return {
    logger: { info: write('info'), warn: write('warn'), error: write('error') },
    logs,
  };
}

interface LockState {
  readonly lock: CleanupLock;
  closeCount: number;
}

function fakeLock(): LockState {
  let held = false;
  const state: LockState = {
    lock: {
      tryAcquire: async () => {
        if (held) return false;
        held = true;
        return true;
      },
      release: async () => {
        held = false;
      },
      close: async () => {
        state.closeCount += 1;
      },
    },
    closeCount: 0,
  };
  return state;
}

function task(
  name: CleanupTaskName,
  run: CleanupTask['run'],
): CleanupTask {
  return { name, run };
}

describe('F-67 清理定时器', () => {
  it('验收6：到点依次执行三项清理，某项抛错时其余照跑、进程不退出', async () => {
    const timers = new FakeTimers();
    const { logger, logs } = captureLogger();
    const lock = fakeLock();
    const calls: string[] = [];
    const tasks: CleanupTask[] = [
      task('hazard', async () => {
        calls.push('hazard');
        return { deletedCount: 2, failureCount: 0 };
      }),
      task('record', async () => {
        calls.push('record');
        throw new Error('演示-本行不应进日志（测试）');
      }),
      task('orphan', async () => {
        calls.push('orphan');
        return { deletedCount: 3, failureCount: 1 };
      }),
    ];

    const scheduler = startCleanupScheduler({
      logger,
      tasks,
      lock: lock.lock,
      intervalMinutes: 60,
      now: () => timers.now,
      random: () => 0,
      timers,
    });

    // 首次等待随机 1–5 分钟：random=0 时是 1 分钟，59 秒前不该触发。
    timers.advance(MINUTE_MS - 1);
    await flush();
    expect(calls).toEqual([]);

    timers.advance(1);
    await flush();
    expect(calls).toEqual(['hazard', 'record', 'orphan']);

    const info = logs.filter((entry) => entry.level === 'info');
    expect(info).toHaveLength(1);
    expect(info[0]?.message).toBe('文件清理完成');
    expect(info[0]?.fields).toMatchObject({
      hazard: 2,
      record: 0,
      orphan: 3,
      failureCount: 2,
    });
    const errors = logs.filter((entry) => entry.level === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.fields['task']).toBe('record');
    expect(errors[0]?.fields['errorName']).toBe('Error');
    expect(JSON.stringify(logs)).not.toContain('演示-本行不应进日志');

    // 间隔到点再跑一轮，说明上一轮失败没有让定时器停掉。
    timers.advance(60 * MINUTE_MS);
    await flush();
    expect(calls).toEqual(['hazard', 'record', 'orphan', 'hazard', 'record', 'orphan']);
    expect(logs.filter((entry) => entry.level === 'info')).toHaveLength(2);

    await scheduler.stop();
    expect(lock.closeCount).toBe(1);
    expect(timers.pending()).toBe(0);
  });

  it('验收9：stop 停止定时器，并等正在进行的一轮结束后才关锁连接', async () => {
    const timers = new FakeTimers();
    const { logger } = captureLogger();
    const lock = fakeLock();
    let releaseRound: () => void = () => {};
    const roundGate = new Promise<void>((resolve) => {
      releaseRound = resolve;
    });
    let finished = false;
    const scheduler = startCleanupScheduler({
      logger,
      tasks: [
        task('orphan', async () => {
          await roundGate;
          finished = true;
          return { deletedCount: 1, failureCount: 0 };
        }),
      ],
      lock: lock.lock,
      intervalMinutes: 60,
      now: () => timers.now,
      random: () => 0,
      timers,
    });

    timers.advance(MINUTE_MS);
    await flush();

    let stopped = false;
    const stopPromise = scheduler.stop().then(() => {
      stopped = true;
    });
    await flush();
    expect(stopped).toBe(false);
    expect(finished).toBe(false);
    expect(lock.closeCount).toBe(0);

    releaseRound();
    await stopPromise;
    expect(finished).toBe(true);
    expect(stopped).toBe(true);
    expect(lock.closeCount).toBe(1);

    // 停机后再推进时间也不会再触发清理。
    timers.advance(120 * MINUTE_MS);
    await flush();
    expect(timers.pending()).toBe(0);
  });

  it('拿不到 advisory lock 时跳过本轮，不执行任务也不记 info 日志', async () => {
    const timers = new FakeTimers();
    const { logger, logs } = captureLogger();
    const lock = fakeLock();
    const calls: string[] = [];
    const scheduler = startCleanupScheduler({
      logger,
      tasks: [
        task('orphan', async () => {
          calls.push('orphan');
          return { deletedCount: 1, failureCount: 0 };
        }),
      ],
      lock: lock.lock,
      intervalMinutes: 60,
      now: () => timers.now,
      random: () => 0,
      timers,
    });

    // 另一个实例先拿住锁。
    expect(await lock.lock.tryAcquire()).toBe(true);
    const result = await scheduler.runRoundOnce();
    expect(result.skipped).toBe(true);
    expect(calls).toEqual([]);
    expect(logs.filter((entry) => entry.level === 'info')).toHaveLength(0);

    await scheduler.stop();
  });

  it('验收8：APP_ENV=test 或间隔为 0 时不启动定时器', () => {
    const testEnv = loadEnv({
      APP_ENV: 'test',
      PORT: '3100',
      TOKEN_SECRET: '测试-假签名密钥-0123456789abcdefghijklmnopqrstuvwxyz',
    });
    expect(cleanupSchedulerEnabled(testEnv)).toBe(false);
    expect(
      startCleanupFromEnv({ env: testEnv, db: null, logger: captureLogger().logger }),
    ).toBeNull();

    const productionBase = {
      APP_ENV: 'production',
      PORT: '3100',
      TOKEN_SECRET: '测试-假签名密钥-0123456789abcdefghijklmnopqrstuvwxyz',
      FILE_STORAGE_DIR: DEFAULT_FILE_STORAGE_DIR,
    };
    expect(cleanupSchedulerEnabled(loadEnv(productionBase))).toBe(true);
    expect(
      cleanupSchedulerEnabled(loadEnv({ ...productionBase, FILE_CLEANUP_INTERVAL_MINUTES: '0' })),
    ).toBe(false);
  });
});