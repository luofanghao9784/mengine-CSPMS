/**
 * F-67 服务内清理定时器用例（不连数据库，注入假时钟、假定时器与假锁）。
 *
 * 覆盖验收 6（到点依次执行、单项失败不影响其它）、9（停机等待进行中的一轮）。
 */

import { EventEmitter } from 'node:events';

import type pg from 'pg';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_FILE_STORAGE_DIR,
  loadEnv,
} from '../env.ts';
import type { Db } from '../data/db.ts';
import type { AppLogger } from '../logging.ts';
import {
  cleanupSchedulerEnabled,
  createPostgresCleanupLock,
  startCleanupFromEnv,
  startCleanupScheduler,
  type CleanupLock,
  type CleanupLockConnection,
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

/**
 * 假锁连接：`'error'` 用 Node 的 EventEmitter 语义触发。
 * 没有监听器时 `emit('error')` 会同步抛出，正好模拟「未处理 error 让进程退出」。
 */
class FakeConnection extends EventEmitter implements CleanupLockConnection {
  connectCalls = 0;
  endCalls = 0;
  readonly queries: string[] = [];
  /** 下一次抢锁查询是否拿到锁。 */
  lockAvailable = true;
  /** 为 true 时抢锁查询模拟连接中断：先触发 'error'，再拒绝查询。 */
  failNextQuery = false;

  async connect(): Promise<void> {
    this.connectCalls += 1;
  }

  async query<R extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
  ): Promise<pg.QueryResult<R>> {
    this.queries.push(text);
    if (this.failNextQuery) {
      this.failNextQuery = false;
      this.emit('error', new Error('演示-假连接中断（测试）'));
      throw new Error('演示-假查询失败（测试）');
    }
    const rows = text.includes('pg_try_advisory_lock')
      ? [{ locked: this.lockAvailable }]
      : [{ unlocked: true }];
    return {
      command: 'SELECT',
      rowCount: rows.length,
      oid: 0,
      fields: [],
      rows,
    } as unknown as pg.QueryResult<R>;
  }

  async end(): Promise<void> {
    this.endCalls += 1;
  }
}

/** 建一个记录所有假连接的锁工厂，连接串里带假口令用于验证日志不泄露。 */
const FAKE_LOCK_URL = 'postgresql://测试用户:fake-password-not-real@127.0.0.1:5432/演示库_test';

function fakeLockWithConnections(logger: AppLogger): {
  lock: CleanupLock;
  created: FakeConnection[];
} {
  const created: FakeConnection[] = [];
  const lock = createPostgresCleanupLock(FAKE_LOCK_URL, logger, {
    createConnection: () => {
      const connection = new FakeConnection();
      created.push(connection);
      return connection;
    },
  });
  return { lock, created };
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

  it('验收1：APP_ENV=test 且未显式设置间隔时不启动，也不记日志', () => {
    const env = loadEnv({
      APP_ENV: 'test',
      PORT: '3100',
      TOKEN_SECRET: '测试-假签名密钥-0123456789abcdefghijklmnopqrstuvwxyz',
      DATABASE_URL: 'postgresql://mengine_app:local-fake-app@127.0.0.1:55432/mengine_f69_test',
    });
    const { logger, logs } = captureLogger();

    expect(env.FILE_CLEANUP_INTERVAL_EXPLICIT).toBe(false);
    expect(cleanupSchedulerEnabled(env)).toBe(false);
    expect(startCleanupFromEnv({ env, db: {} as Db, logger })).toBeNull();
    expect(logs).toEqual([]);
  });

  it('验收2、5：APP_ENV=test 显式设置间隔时启动，并记录间隔与宽限（不含路径）', async () => {
    const env = loadEnv({
      APP_ENV: 'test',
      PORT: '3100',
      TOKEN_SECRET: '测试-假签名密钥-0123456789abcdefghijklmnopqrstuvwxyz',
      DATABASE_URL: 'postgresql://mengine_app:local-fake-app@127.0.0.1:55432/mengine_f69_test',
      FILE_STORAGE_DIR: DEFAULT_FILE_STORAGE_DIR,
      FILE_CLEANUP_INTERVAL_MINUTES: '60',
      FILE_ORPHAN_GRACE_MINUTES: '90',
    });
    const { logger, logs } = captureLogger();

    expect(env.FILE_CLEANUP_INTERVAL_EXPLICIT).toBe(true);
    expect(cleanupSchedulerEnabled(env)).toBe(true);
    const scheduler = startCleanupFromEnv({ env, db: {} as Db, logger });
    expect(scheduler).not.toBeNull();

    expect(logs).toEqual([
      {
        level: 'info',
        message: '文件清理定时已启用',
        fields: { intervalMinutes: 60, graceMinutes: 90 },
      },
    ]);
    // 日志只写分钟数，不写存储根目录。
    expect(JSON.stringify(logs)).not.toContain(DEFAULT_FILE_STORAGE_DIR);

    await scheduler!.stop();
  });

  it('验收3：APP_ENV=test 显式设置 0 时不启动，test 环境不记日志', () => {
    const env = loadEnv({
      APP_ENV: 'test',
      PORT: '3100',
      TOKEN_SECRET: '测试-假签名密钥-0123456789abcdefghijklmnopqrstuvwxyz',
      DATABASE_URL: 'postgresql://mengine_app:local-fake-app@127.0.0.1:55432/mengine_f69_test',
      FILE_CLEANUP_INTERVAL_MINUTES: '0',
    });
    const { logger, logs } = captureLogger();

    expect(env.FILE_CLEANUP_INTERVAL_EXPLICIT).toBe(true);
    expect(cleanupSchedulerEnabled(env)).toBe(false);
    expect(startCleanupFromEnv({ env, db: {} as Db, logger })).toBeNull();
    expect(logs).toEqual([]);
  });

  it('验收4：development / production 未设置时按默认 60 启动，0 关闭', () => {
    const base = {
      PORT: '3100',
      TOKEN_SECRET: '测试-假签名密钥-0123456789abcdefghijklmnopqrstuvwxyz',
      FILE_STORAGE_DIR: DEFAULT_FILE_STORAGE_DIR,
    };
    for (const appEnv of ['development', 'production'] as const) {
      const env = loadEnv({ ...base, APP_ENV: appEnv });
      expect(env.FILE_CLEANUP_INTERVAL_EXPLICIT).toBe(false);
      expect(env.FILE_CLEANUP_INTERVAL_MINUTES).toBe(60);
      expect(cleanupSchedulerEnabled(env)).toBe(true);
      expect(
        cleanupSchedulerEnabled(loadEnv({ ...base, APP_ENV: appEnv, FILE_CLEANUP_INTERVAL_MINUTES: '0' })),
      ).toBe(false);
    }
  });

  it('验收5：非 test 环境未启用时记一条 info 日志并说明原因', () => {
    const base = {
      APP_ENV: 'production',
      PORT: '3100',
      TOKEN_SECRET: '测试-假签名密钥-0123456789abcdefghijklmnopqrstuvwxyz',
      FILE_STORAGE_DIR: DEFAULT_FILE_STORAGE_DIR,
    };

    const intervalZero = captureLogger();
    expect(
      startCleanupFromEnv({
        env: loadEnv({ ...base, FILE_CLEANUP_INTERVAL_MINUTES: '0' }),
        db: null,
        logger: intervalZero.logger,
      }),
    ).toBeNull();
    expect(intervalZero.logs).toEqual([
      { level: 'info', message: '文件清理定时未启用', fields: { reason: 'interval=0' } },
    ]);

    const noDatabase = captureLogger();
    expect(
      startCleanupFromEnv({
        env: loadEnv(base),
        db: null,
        logger: noDatabase.logger,
      }),
    ).toBeNull();
    expect(noDatabase.logs).toEqual([
      { level: 'info', message: '文件清理定时未启用', fields: { reason: 'no-database' } },
    ]);
    expect(JSON.stringify(noDatabase.logs)).not.toContain(DEFAULT_FILE_STORAGE_DIR);
  });

  it('锁连接空闲时触发 error 不抛未处理错误，下一轮重新连接并正常执行', async () => {
    const { logger, logs } = captureLogger();
    const { lock, created } = fakeLockWithConnections(logger);

    expect(await lock.tryAcquire()).toBe(true);
    expect(created).toHaveLength(1);
    const first = created[0]!;
    expect(first.connectCalls).toBe(1);

    // 本轮任务执行期间锁连接空闲，被数据库重启/网络中断断开。
    // 有 'error' 监听时 emit 不会抛出；去掉监听后这一步会直接抛错。
    expect(() => first.emit('error', new Error('演示-假连接中断（测试）'))).not.toThrow();
    expect(logs).toHaveLength(1);
    expect(logs[0]?.message).toBe('清理锁连接出错');
    expect(logs[0]?.fields).toEqual({ errorName: 'Error' });
    expect(JSON.stringify(logs)).not.toContain('fake-password-not-real');

    // 已作废的连接不发解锁语句，本轮结束直接关闭。
    await lock.release();
    expect(first.endCalls).toBe(1);
    expect(first.queries.some((sql) => sql.includes('pg_advisory_unlock'))).toBe(false);

    // 下一轮按需重新连接，抢锁与解锁都正常。
    expect(await lock.tryAcquire()).toBe(true);
    expect(created).toHaveLength(2);
    const second = created[1]!;
    expect(second.connectCalls).toBe(1);
    expect(second.queries.some((sql) => sql.includes('pg_try_advisory_lock'))).toBe(true);
    await lock.release();
    expect(second.endCalls).toBe(1);
    expect(second.queries.some((sql) => sql.includes('pg_advisory_unlock'))).toBe(true);

    await lock.close();
    expect(created.every((connection) => connection.endCalls >= 1)).toBe(true);
  });

  it('抢锁查询中触发 error 不抛未处理错误，连接作废后下一轮可重连', async () => {
    const { logger, logs } = captureLogger();
    const { lock, created } = fakeLockWithConnections(logger);

    // 让抢锁查询模拟断线：先触发 'error'，再拒绝查询。
    const acquiring = lock.tryAcquire();
    const connection = created[0]!;
    connection.failNextQuery = true;
    await expect(acquiring).rejects.toThrow('演示-假查询失败（测试）');
    expect(logs.some((entry) => entry.message === '清理锁连接出错')).toBe(true);
    expect(connection.endCalls).toBe(1);

    // 连接已作废也不会留下未处理的 error；下一轮重新连接成功。
    expect(await lock.tryAcquire()).toBe(true);
    expect(created).toHaveLength(2);
    await lock.release();
    expect(created[1]!.endCalls).toBe(1);

    await lock.close();
  });

  it('没抢到锁时立刻关闭连接，轮次之间不保留空闲连接', async () => {
    const { logger } = captureLogger();
    const { lock, created } = fakeLockWithConnections(logger);

    const firstAttempt = lock.tryAcquire();
    const first = created[0]!;
    first.lockAvailable = false;
    expect(await firstAttempt).toBe(false);
    expect(first.endCalls).toBe(1);

    // 下一轮换新连接，抢到锁后再释放关闭。
    expect(await lock.tryAcquire()).toBe(true);
    expect(created).toHaveLength(2);
    await lock.release();
    expect(created[1]!.endCalls).toBe(1);

    await lock.close();
  });
});