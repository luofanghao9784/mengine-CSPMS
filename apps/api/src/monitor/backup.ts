import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import { z } from 'zod';

import type { Observation } from '../data/platform-monitors.ts';
import { checksum, packBackup, unpackBackup } from './attachments.ts';
import { dumpSnapshot, verifyRestore } from './restore.ts';

const entry = z.object({
  name: z.string().regex(/^cspms-auto-\d{4}-\d{2}-\d{2}-[\da-f-]{36}\.(?:sql|zip)$/),
  day: z.iso.date(), verifiedAt: z.iso.datetime(), bytes: z.number().int().positive(),
  attachmentCount: z.number().int().nonnegative().optional(),
  attachmentBytes: z.number().int().nonnegative().optional(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});
const journal = z.object({
  copies: z.array(entry),
  failed: z.enum(['backup', 'attachments', 'restore']).nullable(),
  retryAt: z.number(),
});
type Journal = z.infer<typeof journal>;

async function readJournal(path: string): Promise<Journal> {
  try {
    return journal.parse(JSON.parse(await readFile(path, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { copies: [], failed: null, retryAt: 0 };
    throw error;
  }
}

async function saveJournal(path: string, state: Journal) {
  await writeFile(path + '.tmp', JSON.stringify(state), { mode: 0o600 });
  await rename(path + '.tmp', path);
}

// 以北京时间的计划时刻划分备份日。启动或唤醒后只补最近一次，不反复备份同一天。
export function backupDay(now: number, hour: number) {
  return new Date(now + (8 - hour) * 3_600_000).toISOString().slice(0, 10);
}

interface Settings {
  bin: string;
  directory: string;
  stateDir: string;
  storage: string;
  database: URL;
  hour: number;
}

export class DailyBackup {
  private settings: Settings;
  private path: string;
  private running?: Promise<void>;
  private checkedFile = '';
  private storageError = false;

  constructor(settings: Settings) {
    this.settings = settings;
    this.path = join(settings.stateDir, 'daily-backup.json');
  }

  private async intact(copy: z.infer<typeof entry>) {
    if (!copy.name.endsWith('.zip') || copy.attachmentCount === undefined || copy.attachmentBytes === undefined) return false;
    const file = join(this.settings.directory, copy.name);
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.size !== copy.bytes) return false;
      const key = [copy.digest, info.ino, info.ctimeMs, info.mtimeMs].join(':');
      if (this.checkedFile === key) return true;
      if (await checksum(file) !== copy.digest) return false;
      this.checkedFile = key;
      return true;
    } catch {
      return false;
    }
  }

  // 导出和恢复可能耗时数分钟，在后台执行，网页、接口和数据库继续按分钟监测。
  async sample(): Promise<Observation | undefined> {
    const sample: Observation = { target: 'backup', at: new Date().toISOString(), failure: null };
    try {
      const now = Date.now();
      const day = backupDay(now, this.settings.hour);
      const state = await readJournal(this.path);
      // 旧 SQL 副本保留参与轮换，首次升级当天也要生成完整备份。
      const latest = state.copies.find(copy => copy.name.endsWith('.zip'));
      const intact = latest && await this.intact(latest);
      if (intact) {
        sample.backupAt = latest.verifiedAt;
        sample.verifiedAt = latest.verifiedAt;
        sample.bytes = latest.bytes;
        sample.attachmentCount = latest.attachmentCount;
        sample.attachmentBytes = latest.attachmentBytes;
      }
      if ((!intact || latest.day !== day || state.failed) && !this.running && now >= state.retryAt) {
        this.running = this.run(day).then(() => { this.storageError = false; }).catch(() => {
          this.storageError = true;
          console.error('自动备份状态写入失败');
        }).finally(() => { this.running = undefined; });
      }
      if (this.storageError) sample.failure = '无法保存备份状态';
      else if (state.failed === 'attachments') sample.failure = '附件缺失、不可读或与登记信息不符';
      else if (state.failed === 'restore') {
        sample.failure = '备份解包、隔离恢复或数据核对未通过';
        sample.restoreFailed = true;
      } else if (state.failed) sample.failure = '每日备份生成失败';
      else if (!latest) return undefined;
      else if (!intact) sample.failure = '已验证的备份丢失或内容发生变化';
      else if (now - Date.parse(latest.verifiedAt) > 26 * 3_600_000) sample.failure = '超过 26 小时未完成备份';
    } catch {
      sample.failure = '无法读取自动备份状态';
    }
    return sample;
  }

  async finish() {
    await this.running;
  }

  private async run(day: string) {
    const { bin, directory, database } = this.settings;
    const source = new pg.Client({ connectionString: database.href, connectionTimeoutMillis: 5000, query_timeout: 30_000 });
    source.on('error', () => console.error('备份连接中断'));
    let state = await readJournal(this.path);
    let changed = false;
    let stage: NonNullable<Journal['failed']> = 'backup';
    let work: string | undefined;
    try {
      if (database.searchParams.has('schema')) throw new Error('自动备份仅支持独立数据库');
      await source.connect();
      const lock = await source.query("SELECT pg_try_advisory_lock(hashtext('cspms-daily-backup')) AS acquired");
      if (!lock.rows[0].acquired) return;
      state = await readJournal(this.path);
      const current = state.copies[0];
      if (current?.day === day && !state.failed && await this.intact(current)) return;
      await mkdir(directory, { recursive: true, mode: 0o700 });
      work = await mkdtemp(join(directory, '.building-'));
      const file = join(work, 'snapshot.sql');
      const expected = await dumpSnapshot(bin, database, source, file);
      stage = 'attachments';
      const bundle = await packBackup(work, this.settings.storage, expected.files);
      const info = await lstat(bundle.archive);
      const digest = await checksum(bundle.archive);
      stage = 'restore';
      const recovery = join(work, 'restored');
      await unpackBackup(bundle.archive, bundle.expected, recovery);
      await verifyRestore(bin, join(recovery, 'snapshot.sql'), expected);
      stage = 'backup';
      const name = `cspms-auto-${day}-${randomUUID()}.zip`;
      await rename(bundle.archive, join(directory, name));
      state.copies.unshift({
        name, day, bytes: info.size, digest, verifiedAt: new Date().toISOString(),
        attachmentCount: expected.files.size, attachmentBytes: bundle.attachmentBytes,
      });
      state.failed = null;
      state.retryAt = 0;
      changed = true;
    } catch {
      changed = true;
      state.failed = stage;
      state.retryAt = Date.now() + 15 * 60_000;
      console.error(stage === 'restore' ? '备份恢复验证失败' : '每日备份生成失败');
    } finally {
      try {
        if (work) await rm(work, { recursive: true, force: true });
        if (changed) await saveJournal(this.path, state);
      } finally {
        await source.end();
      }
    }
    // 只处理本任务成功登记的文件，先保存新备份，再轮换历史副本。
    if (state.copies.length > 7 && !state.failed) {
      for (const old of state.copies.slice(7)) {
        try {
          await unlink(join(directory, old.name));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
      state.copies = state.copies.slice(0, 7);
      await saveJournal(this.path, state);
    }
  }
}
