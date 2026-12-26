import process from 'node:process';

import { buildApp } from './app.ts';
import { createDb } from './data/db.ts';
import { EnvError, loadEnv } from './env.ts';
import { createLogger } from './logging.ts';
import { startCleanupFromEnv } from './maintenance/cleanup-scheduler.ts';
import { startWeatherScheduler } from './maintenance/weather-scheduler.ts';
import { installUnhandledRejectionHandler } from './startup.ts';

function describeThrown(error: unknown): string {
  if (error instanceof Error && error.stack !== undefined) {
    return error.stack;
  }
  return String(error);
}

/**
 * 进程入口：读取环境变量 → 注册未处理拒绝的处理 → 创建应用 → 监听端口。
 *
 * 环境变量不合法时把错误写到 stderr 并以退出码 1 结束；错误信息只含变量名与原因，不含变量值。
 */
async function main(): Promise<void> {
  const env = loadEnv(process.env);
  const bootstrapLogger = createLogger(env.LOG_LEVEL, { write: (chunk) => process.stderr.write(chunk) });
  const appDb =
    env.DATABASE_URL !== undefined
      ? createDb(env.DATABASE_URL, {
        onPoolError: (detail) => {
          bootstrapLogger.error(
            { pgCode: detail.code, errorName: 'PoolError' },
            'database pool error',
          );
        },
      })
      : null;
  const { app, logger, database, appDb: injectedDb } = buildApp({ env, db: appDb });

  // F-67 服务内定时清理：拿不到数据库、测试环境或间隔为 0 时不启动，不碰系统 cron。
  const cleanupScheduler = startCleanupFromEnv({ env, db: injectedDb, logger });
  let stopWeather: (() => Promise<void>) | undefined;

  // 复用应用自己的 logger 记录未处理的拒绝；进程随后以非 0 退出码结束，不带着未知状态继续服务。
  installUnhandledRejectionHandler({ logger });

  const shutdown = (signal: string): void => {
    logger.info({ signal }, 'shutting down');
    // 先停定时清理并等进行中的一轮结束，再关应用、释放数据库连接池；
    // 任一步失败都以非 0 退出码结束。
    Promise.all([cleanupScheduler?.stop(), stopWeather?.()])
      .then(() => app.close())
      .then(() => database.close())
      .then(() => injectedDb?.close())
      .then(
        () => {
          process.exitCode = 0;
        },
        (error: unknown) => {
          process.stderr.write(`关闭时出错：${describeThrown(error)}\n`);
          process.exitCode = 1;
        },
      );
  };
  process.on('SIGINT', () => {
    shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
  });

  await app.listen({ port: env.PORT, host: env.HOST });
  if (injectedDb && env.APP_ENV !== 'test') stopWeather = startWeatherScheduler(injectedDb, logger);
  logger.info({ port: env.PORT, host: env.HOST, appEnv: env.APP_ENV }, 'api started');
}

main().catch((error: unknown) => {
  if (error instanceof EnvError) {
    process.stderr.write(`${error.message}\n`);
  } else {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`启动失败：${message}\n`);
  }
  process.exitCode = 1;
});
