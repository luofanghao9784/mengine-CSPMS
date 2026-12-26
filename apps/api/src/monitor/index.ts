import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';

import { createDb, type Db } from '../data/db.ts';
import { observation, recordObservations, type Observation } from '../data/platform-monitors.ts';
import { assertProductionDatabaseUrlWithoutSchema, parseDatabaseUrl } from '../db/target.ts';
import { DEFAULT_FILE_STORAGE_DIR } from '../env.ts';
import { sampleSystem } from './probes.ts';
import { DailyBackup } from './backup.ts';
import { openAlerts } from './alerts.ts';

const httpUrl = z.url({ protocol: /^https?$/ }).transform(value => new URL(value))
  .refine(url => !url.username && !url.password);
const config = z.object({
  FILE_STORAGE_DIR: z.string().refine(isAbsolute).optional(),
  MONITOR_WEB_URL: httpUrl,
  MONITOR_API_URL: httpUrl,
  MONITOR_BACKUP_DIR: z.string().refine(isAbsolute),
  MONITOR_STATE_DIR: z.string().refine(isAbsolute),
  MONITOR_PG_BIN: z.string().refine(isAbsolute).optional(),
  MONITOR_BACKUP_HOUR: z.coerce.number().int().min(0).max(23).default(2),
  MONITOR_ALERT_URL: httpUrl.refine(url => url.protocol === 'https:').optional(),
});

// 先原子落盘。即便数据库不可用且进程重启，也能按原时间补报；提交后才清除对应文件。
async function deliver(db: Db, directory: string, samples: Observation[]) {
  const pending = join(directory, 'monitor-' + Date.now() + '.json');
  try {
    await writeFile(pending + '.tmp', JSON.stringify(samples), { mode: 0o600 });
    await rename(pending + '.tmp', pending);
  } catch {
    console.error('监测结果暂存失败，尝试直接写入数据库');
    return recordObservations(db, samples);
  }
  const files = (await readdir(directory)).filter(name => /^monitor-\d+\.json$/.test(name)).sort();
  let healthy = new Set<string>();
  for (const file of files) {
    const path = join(directory, file);
    const raw = await readFile(path, 'utf8');
    let batch: Observation[];
    try {
      batch = observation.array().parse(JSON.parse(raw));
    } catch {
      await rename(path, path + '.invalid');
      console.error('已隔离损坏的监测暂存文件');
      continue;
    }
    healthy = await recordObservations(db, batch);
    await unlink(path);
  }
  return healthy;
}

async function main() {
  process.umask(0o077);
  const env = config.parse(process.env);
  const database = new URL(parseDatabaseUrl(process.env.DATABASE_URL).url);
  assertProductionDatabaseUrlWithoutSchema(database.href, process.env.APP_ENV);
  if (env.MONITOR_PG_BIN && process.env.APP_ENV === 'production' && !env.FILE_STORAGE_DIR) {
    throw new Error('自动备份需指定业务附件目录');
  }
  const daily = env.MONITOR_PG_BIN ? new DailyBackup({
    database: new URL(database), bin: env.MONITOR_PG_BIN, hour: env.MONITOR_BACKUP_HOUR,
    directory: env.MONITOR_BACKUP_DIR, stateDir: env.MONITOR_STATE_DIR,
    storage: env.FILE_STORAGE_DIR ?? DEFAULT_FILE_STORAGE_DIR,
  }) : undefined;
  database.searchParams.set('query_timeout', '5000');
  database.searchParams.set('statement_timeout', '4000');
  const directory = env.MONITOR_STATE_DIR;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const db = createDb(database.href, { onPoolError: () => console.error('监测数据库连接中断') });
  const alerts = await openAlerts(directory, env.MONITOR_ALERT_URL);
  const controller = new AbortController();
  process.once('SIGTERM', () => controller.abort());
  process.once('SIGINT', () => controller.abort());
  try {
    while (!controller.signal.aborted) {
      const start = Date.now();
      const samples = await sampleSystem(db, env.MONITOR_WEB_URL, env.MONITOR_API_URL, env.MONITOR_BACKUP_DIR, daily);
      let healthy: Set<string> | undefined;
      try {
        healthy = await deliver(db, directory, samples);
      } catch {
        console.error('监测结果写入失败，下轮继续补报');
      }
      // 数据库中断时仍推送故障，恢复通知只在异常归档后发送。
      try {
        await alerts.capture(samples, healthy ?? new Set());
        await alerts.flush();
      } catch {
        console.error('告警队列写入失败，请检查暂存目录');
      }
      if (healthy) {
        try {
          await db.query(
            `UPDATE platform_alert_delivery SET enabled=$1,pending=$2,last_sent_at=$3,updated_at=now()
             WHERE singleton`, alerts.status(),
          );
        } catch {
          console.error('告警通道状态暂未同步');
        }
      }
      await delay(Math.max(0, start + 60_000 - Date.now()), undefined, { signal: controller.signal });
    }
  } catch (error) {
    if (!controller.signal.aborted || !(error instanceof Error && error.name === 'AbortError')) throw error;
  } finally {
    await daily?.finish();
    await db.close();
  }
}

main().catch(() => {
  console.error('自动监测未能运行，请检查监测配置、数据库连接配置及暂存目录权限');
  process.exitCode = 1;
});
