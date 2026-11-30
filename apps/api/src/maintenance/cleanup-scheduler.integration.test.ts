/**
 * F-67 advisory lock 并发用例（真实数据库）。
 *
 * 覆盖验收 7：两个调度实例同时到点，只有一个真正执行清理。
 * 锁是库级的会话锁，必须用独立连接；这里直接验证锁的抢占/释放与调度器跳过行为。
 */

import { randomBytes } from 'node:crypto';

import pg from 'pg';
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

/** 给测试连接串加上唯一的 application_name，便于在 pg_stat_activity 里定位本连接。 */
function withApplicationName(url: string, applicationName: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('application_name', applicationName);
  return parsed.toString();
}

async function countSessions(observer: pg.Client, applicationName: string): Promise<number> {
  const result = await observer.query<{ count: string }>(
    `SELECT count(*)::text AS count
       FROM pg_stat_activity
      WHERE application_name = $1
        AND pid <> pg_backend_pid()`,
    [applicationName],
  );
  return Number(result.rows[0]?.count ?? '0');
}

/** 连接关闭到服务端会话消失可能有一小段延迟，短暂轮询等待目标数量。 */
async function waitForSessions(
  observer: pg.Client,
  applicationName: string,
  expected: number,
): Promise<number> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const count = await countSessions(observer, applicationName);
    if (count === expected || Date.now() >= deadline) return count;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 25);
    });
  }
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

    it('验收7：每轮结束关闭锁连接，不残留会话且锁可被另一实例立即抢到', async () => {
      const applicationName = `f67_cleanup_${randomBytes(6).toString('hex')}`;
      const url = withApplicationName(database.config.migrationUrl, applicationName);
      const logger = noopLogger();
      const observer = new pg.Client({ connectionString: database.config.migrationUrl });
      await observer.connect();
      const lock = createPostgresCleanupLock(url, logger);
      try {
        expect(await lock.tryAcquire()).toBe(true);
        // 抢到锁的这段时间，本连接确实在 pg_stat_activity 里可被观察到。
        expect(await countSessions(observer, applicationName)).toBe(1);

        await lock.release();
        // 一轮结束即关闭连接，服务端不残留本连接的会话。
        expect(await waitForSessions(observer, applicationName, 0)).toBe(0);

        // 会话关闭同时释放了 advisory lock：另一实例能立即抢到。
        const second = createPostgresCleanupLock(url, logger);
        try {
          expect(await second.tryAcquire()).toBe(true);
        } finally {
          await second.release();
        }
        expect(await waitForSessions(observer, applicationName, 0)).toBe(0);
      } finally {
        await lock.close();
        await observer.end();
      }
    });
  });
});