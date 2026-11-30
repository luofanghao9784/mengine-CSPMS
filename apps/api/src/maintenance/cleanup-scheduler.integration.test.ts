/**
 * F-67 advisory lock 并发用例（真实数据库）。
 *
 * 覆盖验收 7：两个调度实例同时到点，只有一个真正执行清理。
 * 锁是库级的会话锁，必须用独立连接；这里直接验证锁的抢占/释放与调度器跳过行为。
 */

import { describe, expect, it } from 'vitest';

import type { AppLogger } from '../logging.ts';
import { type DatabaseSuite, registerDatabaseSuite } from '../db/test-support.ts';
import {
  createPostgresCleanupLock,
  startCleanupScheduler,
  type CleanupTask,
  type CleanupTimerApi,
} from './cleanup-scheduler.ts';

/** 不真正触发的定时器：并发用例手动调用 runRoundOnce。 */
const INERT_TIMERS: CleanupTimerApi = {
  setTimeout: () => 1,
  clearTimeout: () => {},
};

function noopLogger(): AppLogger {
  return {
    info: () => {},
    warn: () => {},
    error: () => {},
  };
}

describe('F-67 清理 advisory lock', () => {
  registerDatabaseSuite('文件清理并发锁', (database: DatabaseSuite) => {
    it('验收7：同一库上的两个锁实例，只有先抢到的能执行', async () => {
      const logger = noopLogger();
      const first = createPostgresCleanupLock(database.config.migrationUrl, logger);
      const second = createPostgresCleanupLock(database.config.migrationUrl, logger);
      try {
        expect(await first.tryAcquire()).toBe(true);
        expect(await second.tryAcquire()).toBe(false);
        await first.release();
        expect(await second.tryAcquire()).toBe(true);
        await second.release();
      } finally {
        await first.close();
        await second.close();
      }
    });

    it('验收7：两个调度实例同时到点，第二个跳过且不执行任务', async () => {
      const logger = noopLogger();
      const shared = { executed: 0 };
      let releaseRound: () => void = () => {};
      const roundGate = new Promise<void>((resolve) => {
        releaseRound = resolve;
      });
      let signalStarted: () => void = () => {};
      const started = new Promise<void>((resolve) => {
        signalStarted = resolve;
      });

      const blockingTask: CleanupTask = {
        name: 'hazard',
        run: async () => {
          signalStarted();
          shared.executed += 1;
          await roundGate;
          return { deletedCount: 2, failureCount: 0 };
        },
      };
      const secondTask: CleanupTask = {
        name: 'hazard',
        run: async () => {
          shared.executed += 1;
          return { deletedCount: 1, failureCount: 0 };
        },
      };

      const firstScheduler = startCleanupScheduler({
        logger,
        tasks: [blockingTask],
        lock: createPostgresCleanupLock(database.config.migrationUrl, logger),
        intervalMinutes: 60,
        random: () => 0,
        timers: INERT_TIMERS,
      });
      const secondScheduler = startCleanupScheduler({
        logger,
        tasks: [secondTask],
        lock: createPostgresCleanupLock(database.config.migrationUrl, logger),
        intervalMinutes: 60,
        random: () => 0,
        timers: INERT_TIMERS,
      });

      try {
        const firstRound = firstScheduler.runRoundOnce();
        await started;
        const secondRound = await secondScheduler.runRoundOnce();
        expect(secondRound.skipped).toBe(true);
        expect(secondRound.hazard).toBe(0);
        expect(shared.executed).toBe(1);

        releaseRound();
        const firstResult = await firstRound;
        expect(firstResult.skipped).toBe(false);
        expect(firstResult.hazard).toBe(2);
      } finally {
        releaseRound();
        await firstScheduler.stop();
        await secondScheduler.stop();
      }
    });
  });
});