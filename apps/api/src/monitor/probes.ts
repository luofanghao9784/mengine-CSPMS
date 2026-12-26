import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

import type { Db } from '../data/db.ts';
import type { Observation } from '../data/platform-monitors.ts';
import type { DailyBackup } from './backup.ts';

async function webFailure(url: URL, signal: AbortSignal) {
  const response = await fetch(url, { redirect: 'error', signal });
  if (response.status !== 200) return '网页返回 HTTP ' + response.status;
  const html = await response.text();
  const scripts = html.match(/<script\b[^>]*>/gi) ?? [];
  const entry = scripts.findLast(tag => /\btype=["']module["']/i.test(tag) && /\bsrc=/i.test(tag));
  const src = entry?.match(/\bsrc=["']([^"']+)["']/i)?.[1];
  if (!/\bid=["']root["']/.test(html) || !src) return '缺少网页入口';
  const asset = new URL(src, url);
  if (asset.origin !== url.origin) return '网页入口资源来源异常';
  const script = await fetch(asset, { redirect: 'error', signal });
  if (script.status !== 200) return '网页资源返回 HTTP ' + script.status;
  if (!script.headers.get('content-type')?.includes('javascript') || !(await script.text()).trim()) {
    return '网页入口资源无效';
  }
  return null;
}

const ready = z.object({
  status: z.literal('ready'),
  checks: z.object({ process: z.literal('up'), database: z.literal('up') }),
});

async function apiFailure(url: URL, signal: AbortSignal) {
  const response = await fetch(url, { redirect: 'error', signal });
  if (response.status !== 200) return '接口返回 HTTP ' + response.status;
  const data = await response.json();
  return ready.safeParse(data).success ? null : '接口未就绪';
}

async function timed(target: 'web' | 'api' | 'database', limit: number,
  check: (signal: AbortSignal) => Promise<string | null>): Promise<Observation> {
  const start = performance.now();
  const signal = AbortSignal.timeout(5_000);
  let failure: string | null;
  try {
    failure = await check(signal);
  } catch {
    failure = signal.aborted ? '响应超时' : target === 'database' ? '数据库连接或查询失败' : '连接失败或响应无效';
  }
  const latency = Math.round(performance.now() - start);
  if (failure === null && latency > limit) failure = `响应耗时 ${latency} ms，超过 ${limit} ms`;
  return { target, at: new Date().toISOString(), failure, latency };
}

// 与现有 pg_dump 纯 SQL 备份约定一致。只读取首尾，不把路径、SQL 或驱动报错带入异常记录。
export async function checkBackup(directory: string): Promise<Observation> {
  const sample: Observation = { target: 'backup', at: new Date().toISOString(), failure: null };
  try {
    let newest: { path: string; modified: number } | undefined;
    for (const item of await readdir(directory, { withFileTypes: true })) {
      if (!item.isFile() || !item.name.endsWith('.sql')) continue;
      const path = join(directory, item.name);
      const info = await lstat(path);
      if (info.isFile() && (!newest || info.mtimeMs > newest.modified)) {
        newest = { path, modified: info.mtimeMs };
      }
    }
    if (!newest) return { ...sample, failure: '未找到数据库备份' };
    const file = await open(newest.path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const { size, mtime } = await file.stat();
      sample.backupAt = mtime.toISOString();
      sample.bytes = size;
      const age = Date.now() - mtime.getTime();
      if (age < -60_000) return { ...sample, failure: '备份时间异常' };
      if (age > 26 * 3_600_000) return { ...sample, failure: '超过 26 小时未更新备份' };
      if (!size) return { ...sample, failure: '最新备份为空' };
      const length = Math.min(size, 16_384);
      const first = await file.read(Buffer.alloc(length), 0, length, 0);
      const last = await file.read(Buffer.alloc(length), 0, length, size - length);
      const header = first.buffer.toString('utf8', 0, first.bytesRead).split(/\r?\n/).slice(0, 30);
      const footer = last.buffer.toString('utf8', 0, last.bytesRead).trimEnd().split(/\r?\n/).slice(-30);
      if (!header.includes('-- PostgreSQL database dump') || !footer.includes('-- PostgreSQL database dump complete')) {
        return { ...sample, failure: '最新备份缺少文件头或完成标记' };
      }
      return sample;
    } finally {
      await file.close();
    }
  } catch {
    return { ...sample, failure: '无法读取备份目录或文件' };
  }
}

export async function sampleSystem(db: Db, web: URL, api: URL, backups: string, daily?: DailyBackup) {
  const results = await Promise.all([
    timed('web', 3_000, signal => webFailure(web, signal)),
    timed('api', 2_000, signal => apiFailure(api, signal)),
    timed('database', 1_000, async () => {
      await db.query('SELECT 1');
      return null;
    }),
    daily ? daily.sample() : checkBackup(backups),
  ]);
  return results.filter((item): item is Observation => item !== undefined);
}
