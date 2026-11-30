/**
 * F-67：API 服务进程内的文件清理定时器（我方口径；立达无对应功能，这是运维改进）。
 *
 * 不用系统 cron、不加 systemd 单元：每 `FILE_CLEANUP_INTERVAL_MINUTES`（默认 60，
 * 0 关闭）分钟依次执行危大暂存清理、记录附件暂存清理、事件/文件孤儿清理。
 * 服务启动后先等一个随机 1–5 分钟再跑第一次，避免和部署冒烟挤在一起。
 *
 * 同一时刻只允许一个进程清理：每轮开始用 PostgreSQL `pg_try_advisory_lock`
 * 抢固定常量锁，拿不到就跳过本轮，结束释放。会话锁必须固定在同一个连接上，
 * 因此每轮单独建一个 `pg.Client`，不复用应用连接池。
 *
 * 连接只在「抢锁 → 执行任务 → 解锁」这一轮里存在：轮次之间不保留空闲连接。
 * 连接创建后先注册 `'error'` 监听再连接；空闲或查询中被服务端断开时，
 * 只记录错误名并把该连接标记为作废，不会因未处理的 `'error'` 事件让进程退出。
 *
 * 每轮只记一条 info 日志（三项各删几条、耗时、失败数）；单项失败只记错误名，
 * 不影响其它两项，也不让进程退出。停机时停止定时器并等待进行中的一轮结束。
 */

import pg from 'pg';

import { errorNameOf } from '../db/cleanup-common.ts';
import { cleanupOrphanAttachments } from '../db/event-attachment-cleanup.ts';
import { cleanupExpiredHazardUploads } from '../db/hazard-cleanup.ts';
import { cleanupExpiredRecordAttachments } from '../db/record-upload-cleanup.ts';
import { splitSchemaFromDatabaseUrl } from '../db/target.ts';
import type { Db } from '../data/db.ts';
import type { AppLogger } from '../logging.ts';
import {
  DEFAULT_FILE_CLEANUP_INTERVAL_MINUTES,
  DEFAULT_FILE_ORPHAN_GRACE_MINUTES,
} from './cleanup-config.ts';
import type { ApiEnv } from '../env.ts';
import type { CleanupOutcome } from '../db/cleanup-common.ts';

/** 固定 advisory lock 键：同一数据库上的所有 API 进程共用。 */
export const CLEANUP_ADVISORY_LOCK_KEY = 4_713_600_017;

/** 首次执行的随机等待范围：1–5 分钟。 */
const FIRST_RUN_MIN_DELAY_MS = 60_000;
const FIRST_RUN_MAX_DELAY_MS = 5 * 60_000;

const MINUTE_MS = 60_000;

export type CleanupTaskName = 'hazard' | 'record' | 'orphan';

export interface CleanupTask {
  readonly name: CleanupTaskName;
  run(): Promise<CleanupOutcome>;
}

export interface CleanupRoundResult {
  readonly hazard: number;
  readonly record: number;
  readonly orphan: number;
  readonly durationMs: number;
  readonly failureCount: number;
  /** 没抢到 advisory lock、本轮直接跳过时为 true。 */
  readonly skipped: boolean;
}

/** 会话级 advisory lock；连接按轮创建，stop 时由调度器负责 close。 */
export interface CleanupLock {
  tryAcquire(): Promise<boolean>;
  release(): Promise<void>;
  close(): Promise<void>;
}

/** 锁连接的最小接口：只用到 on/connect/query/end，测试可注入假连接。 */
export interface CleanupLockConnection {
  on(event: 'error', listener: (error: unknown) => void): unknown;
  connect(): Promise<unknown>;
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<pg.QueryResult<R>>;
  end(): Promise<void>;
}

export interface PostgresCleanupLockOptions {
  /** 测试注入假连接；不传时新建 `pg.Client`。 */
  readonly createConnection?: (connectionString: string) => CleanupLockConnection;
}

/** 可注入的定时器，测试用假时钟推进，不依赖真实等待。 */
export interface CleanupTimerApi {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

const SYSTEM_TIMERS: CleanupTimerApi = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

interface HeldConnection {
  readonly client: CleanupLockConnection;
  /** 触发过 `'error'` 的连接已作废：不再发解锁语句，直接关闭。 */
  broken: boolean;
}

/**
 * 独立的 advisory lock 连接：schema 参数由 `splitSchemaFromDatabaseUrl` 去掉，
 * 锁是库级的，不依赖 search_path。
 *
 * 每轮 `tryAcquire` 新建连接、`release` 解锁后关闭；轮次之间不保留空闲连接。
 */
export function createPostgresCleanupLock(
  databaseUrl: string,
  logger: AppLogger,
  options: PostgresCleanupLockOptions = {},
): CleanupLock {
  const { connectionString } = splitSchemaFromDatabaseUrl(databaseUrl);
  const createConnection =
    options.createConnection ??
    ((url: string): CleanupLockConnection => new pg.Client({ connectionString: url }));
  /** 仅在「已抢到锁、本轮任务执行中」持有；轮次之间必须为 null。 */
  let held: HeldConnection | null = null;

  async function discard(entry: HeldConnection): Promise<void> {
    if (held === entry) held = null;
    try {
      await entry.client.end();
    } catch (error) {
      // 连接已不可用，end 失败没有恢复动作；只记错误名，不记连接串。
      logger.error({ errorName: errorNameOf(error) }, '清理锁连接关闭失败');
    }
  }

  return {
    tryAcquire: async () => {
      if (held !== null) {
        // 正常调用每轮先 acquire 后 release；这里兜底关闭上一轮可能残留的连接。
        await discard(held);
      }
      const entry: HeldConnection = {
        client: createConnection(connectionString),
        broken: false,
      };
      // 先挂 'error' 监听再连接：空闲或查询中断线时不会变成未处理的 error 事件。
      entry.client.on('error', (error) => {
        entry.broken = true;
        // 只记错误名，不记连接串、路径或任何用户输入。
        logger.error({ errorName: errorNameOf(error) }, '清理锁连接出错');
      });
      held = entry;
      try {
        await entry.client.connect();
        const result = await entry.client.query<{ locked: boolean }>(
          'SELECT pg_try_advisory_lock($1) AS locked',
          [CLEANUP_ADVISORY_LOCK_KEY],
        );
        if (result.rows[0]?.locked !== true) {
          // 没抢到锁：本轮不执行，立刻关闭连接，不保留空闲会话。
          await discard(entry);
          return false;
        }
        return true;
      } catch (error) {
        // 连接可能已断：关闭后抛给调度器，下一轮重新连接。
        await discard(entry);
        throw error;
      }
    },
    release: async () => {
      const entry = held;
      if (entry === null) return;
      if (!entry.broken) {
        try {
          await entry.client.query('SELECT pg_advisory_unlock($1)', [CLEANUP_ADVISORY_LOCK_KEY]);
        } catch (error) {
          // 释放失败时关闭连接，让服务器回收会话锁，避免后续轮次一直被挡住。
          logger.error({ errorName: errorNameOf(error) }, '清理锁释放失败');
        }
      }
      // 已作废的连接不再发解锁语句；无论解锁成功与否，本轮结束都关闭连接。
      await discard(entry);
    },
    close: async () => {
      const entry = held;
      if (entry !== null) {
        await discard(entry);
      }
    },
  };
}

export interface CleanupSchedulerOptions {
  readonly logger: AppLogger;
  readonly tasks: readonly CleanupTask[];
  readonly lock: CleanupLock;
  readonly intervalMinutes: number;
  /** 当前时间（毫秒），测试注入假时钟。 */
  readonly now?: () => number;
  /** 首次等待的随机源，返回 [0, 1)；测试固定为 0。 */
  readonly random?: () => number;
  readonly timers?: CleanupTimerApi;
}

export interface CleanupScheduler {
  /** 立即跑一轮（抢锁 → 三项任务 → 释放），供定时器与测试调用。 */
  runRoundOnce(): Promise<CleanupRoundResult>;
  /** 停止定时器并等待进行中的一轮结束，最后关闭锁连接。 */
  stop(): Promise<void>;
}

export function startCleanupScheduler(options: CleanupSchedulerOptions): CleanupScheduler {
  const timers = options.timers ?? SYSTEM_TIMERS;
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const intervalMs = options.intervalMinutes * MINUTE_MS;

  async function runRoundOnce(): Promise<CleanupRoundResult> {
    const startedAt = now();
    const acquired = await options.lock.tryAcquire();
    if (!acquired) {
      // 拿不到锁说明另一个进程正在清理：跳过本轮，不记 info 日志。
      return {
        hazard: 0,
        record: 0,
        orphan: 0,
        durationMs: now() - startedAt,
        failureCount: 0,
        skipped: true,
      };
    }
    const counts: Record<CleanupTaskName, number> = { hazard: 0, record: 0, orphan: 0 };
    let failureCount = 0;
    try {
      for (const task of options.tasks) {
        try {
          const outcome = await task.run();
          counts[task.name] += outcome.deletedCount;
          failureCount += outcome.failureCount;
        } catch (error) {
          failureCount += 1;
          options.logger.error(
            { task: task.name, errorName: errorNameOf(error) },
            '文件清理任务失败',
          );
        }
      }
    } finally {
      await options.lock.release();
    }
    const durationMs = now() - startedAt;
    options.logger.info(
      {
        hazard: counts.hazard,
        record: counts.record,
        orphan: counts.orphan,
        durationMs,
        failureCount,
      },
      '文件清理完成',
    );
    return { ...counts, durationMs, failureCount, skipped: false };
  }

  let stopped = false;
  let timer: unknown = null;
  let running: Promise<void> | null = null;

  async function tick(): Promise<void> {
    try {
      await runRoundOnce();
    } catch (error) {
      options.logger.error({ errorName: errorNameOf(error) }, '文件清理轮次失败');
    }
  }

  function scheduleNext(delayMs: number): void {
    if (stopped) return;
    timer = timers.setTimeout(() => {
      timer = null;
      running = tick().then(() => {
        running = null;
        scheduleNext(intervalMs);
      });
    }, delayMs);
  }

  /** 首次等待 1–5 分钟（含两端），避免和部署后的冒烟挤在一起。 */
  const span = FIRST_RUN_MAX_DELAY_MS - FIRST_RUN_MIN_DELAY_MS + 1;
  const firstDelayMs = FIRST_RUN_MIN_DELAY_MS + Math.floor(random() * span);
  scheduleNext(firstDelayMs);

  return {
    runRoundOnce,
    stop: async () => {
      stopped = true;
      if (timer !== null) {
        timers.clearTimeout(timer);
        timer = null;
      }
      if (running !== null) {
        await running;
      }
      await options.lock.close();
    },
  };
}

/** 三项任务按「危大暂存 → 记录附件暂存 → 事件/文件孤儿」顺序执行。 */
export function createCleanupTasks(
  db: Db,
  env: Readonly<Record<string, string | undefined>>,
): readonly CleanupTask[] {
  return [
    { name: 'hazard', run: () => cleanupExpiredHazardUploads(db, env) },
    { name: 'record', run: () => cleanupExpiredRecordAttachments(db, env) },
    { name: 'orphan', run: () => cleanupOrphanAttachments(db, env) },
  ];
}

/**
 * 是否启动服务内定时器：
 * - `APP_ENV=test`：只有原始环境变量显式提供 `FILE_CLEANUP_INTERVAL_MINUTES` 且大于 0 才启动，
 *   避免 CI、单测、集成测试默默起定时器；
 * - 其他环境：未设置或设置 0 时关闭，未设置时按默认 60 启动；
 * - 没有数据库连接串时不启动（由 `startCleanupFromEnv` 判断并记日志）。
 */
export function cleanupSchedulerEnabled(env: ApiEnv): boolean {
  const interval =
    env.FILE_CLEANUP_INTERVAL_MINUTES ?? DEFAULT_FILE_CLEANUP_INTERVAL_MINUTES;
  if (env.APP_ENV === 'test') {
    return env.FILE_CLEANUP_INTERVAL_EXPLICIT === true && interval > 0;
  }
  return interval > 0;
}

export interface StartCleanupFromEnvOptions {
  readonly env: ApiEnv;
  readonly db: Db | null;
  readonly logger: AppLogger;
}

/**
 * 进程入口的接入点：条件不满足或没有数据库时返回 null，不注册任何定时器。
 *
 * F-69 起，非 test 环境在未启用时记一条 info 日志说明原因（间隔为 0 / 无数据库）；
 * test 环境保持安静，避免测试噪音。启用时只记间隔与宽限分钟数，不记任何路径。
 */
export function startCleanupFromEnv(options: StartCleanupFromEnvOptions): CleanupScheduler | null {
  const intervalMinutes =
    options.env.FILE_CLEANUP_INTERVAL_MINUTES ?? DEFAULT_FILE_CLEANUP_INTERVAL_MINUTES;
  const testEnvironment = options.env.APP_ENV === 'test';

  if (!cleanupSchedulerEnabled(options.env)) {
    if (!testEnvironment) {
      options.logger.info({ reason: 'interval=0' }, '文件清理定时未启用');
    }
    return null;
  }

  const databaseUrl = options.env.DATABASE_URL;
  if (databaseUrl === undefined || options.db === null) {
    if (!testEnvironment) {
      options.logger.info({ reason: 'no-database' }, '文件清理定时未启用');
    }
    return null;
  }

  const graceMinutes =
    options.env.FILE_ORPHAN_GRACE_MINUTES ?? DEFAULT_FILE_ORPHAN_GRACE_MINUTES;
  options.logger.info(
    { intervalMinutes, graceMinutes },
    '文件清理定时已启用',
  );
  return startCleanupScheduler({
    logger: options.logger,
    // 三个命令共用同一份环境；宽限转成字符串，与 CLI 的解析口径一致。
    tasks: createCleanupTasks(options.db, {
      APP_ENV: options.env.APP_ENV,
      FILE_STORAGE_DIR: options.env.FILE_STORAGE_DIR,
      FILE_ORPHAN_GRACE_MINUTES: String(graceMinutes),
    }),
    lock: createPostgresCleanupLock(databaseUrl, options.logger),
    intervalMinutes,
  });
}