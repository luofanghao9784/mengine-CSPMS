import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { OfficePreviewCache } from './office-preview-cache.ts';
import { OfficePreviews } from './office-preview.ts';
import { maintenanceDay, PreviewJournal } from './office-preview-jobs.ts';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const preview = { pdf: Buffer.from('%PDF-测试预览'), size: '800x1100' };
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'test-office-cache-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it('新实例可读取原版本，不能命中新版本或其他项目', async () => {
  await new OfficePreviewCache(root, logger).write('测试甲:版本一:xlsx', preview);
  const cache = new OfficePreviewCache(root, logger);
  expect(await cache.read('测试甲:版本一:xlsx')).toEqual(preview);
  expect(await cache.read('测试甲:版本二:xlsx')).toBeUndefined();
  expect(await cache.read('测试乙:版本一:xlsx')).toBeUndefined();
});

it('损坏和过期缓存不返回，重新写入可修复', async () => {
  const cache = new OfficePreviewCache(root, logger);
  const key = '测试甲:版本一:xlsx';
  await cache.write(key, preview);
  const dir = join(root, '.office-previews', 'v1');
  const [name] = await readdir(dir);
  const path = join(dir, name!);
  await writeFile(path, '测试-截断');
  expect(await cache.read(key)).toBeUndefined();
  await cache.write(key, preview);
  expect(await cache.read(key)).toEqual(preview);
  await utimes(path, 0, 0);
  expect(await cache.read(key)).toBeUndefined();
});

it('内存命中不能让排队中的历史资料跳过磁盘校验', async () => {
  const previews = new OfficePreviews(root, logger, '测试转换器');
  const read = vi.spyOn(OfficePreviewCache.prototype, 'read').mockResolvedValue(preview);
  const file = { storageKey: '测试原件', sha256: '测试版本', extension: 'xlsx' };
  try {
    previews.prepare(file);
    const status = async () => (await previews.inspect([{ ...file, id: '测试', originalName: '测试.xlsx' }])).items[0]?.state;
    await vi.waitFor(async () => expect(await status()).toBe('memory'));
    const batch = [{ ...file, storageKey: '测试甲' }, { ...file, storageKey: '测试乙' }, file];
    expect(previews.warmHistory(batch, false)).toBe(3);
    previews.prepare(file);
    await vi.waitFor(async () => expect(await status()).toBe('memory'));
    expect(read.mock.calls.map(([key]) => key)).toEqual([
      '测试原件:测试版本:xlsx', '测试甲:测试版本:xlsx', '测试乙:测试版本:xlsx', '测试原件:测试版本:xlsx',
    ]);
  } finally {
    previews.close();
    read.mockRestore();
  }
});

it('北京时间凌晨两点执行维护，同一周期重启不会重复扫描', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date('2026-12-17T01:59:00+08:00'));
  const db = { query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }), transaction: vi.fn(), close: vi.fn() };
  const previews = new OfficePreviews(root, logger, '测试转换器');
  const restarted = new OfficePreviews(root, logger, '测试转换器');
  try {
    await previews.start(db);
    expect(db.query).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(db.query).toHaveBeenCalledTimes(1));
    await previews.close();
    await restarted.start(db);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(db.query).toHaveBeenCalledTimes(1);
  } finally {
    await previews.close();
    await restarted.close();
    vi.useRealTimers();
  }
});

it('重启仅恢复数据库中仍存在的版本，并保留原件缺失的失败原因', async () => {
  const file = { storageKey: '测试原件', sha256: '当前版本', extension: 'xlsx' };
  const db = { query: vi.fn().mockResolvedValue({ rows: [file], rowCount: 1 }), transaction: vi.fn(), close: vi.fn() };
  const journal = new PreviewJournal(root, logger);
  await journal.save(() => ({
    day: maintenanceDay(Date.now()),
    pending: ['测试原件:旧版本:xlsx', '测试原件:当前版本:xlsx'],
    failures: [],
  }));
  const previews = new OfficePreviews(root, logger, '测试转换器');
  await previews.start(db);
  try {
    await vi.waitFor(async () => {
      const saved = await journal.read();
      expect(saved?.pending).toEqual([]);
      expect(saved?.failures).toEqual([['测试原件:当前版本:xlsx', 'missing']]);
    });
  } finally {
    await previews.close();
  }
  const restarted = new OfficePreviews(root, logger, '测试转换器');
  await restarted.start(db);
  try {
    const status = await restarted.inspect([{ ...file, id: '测试', originalName: '测试.xlsx' }]);
    expect(status.items[0]?.failure).toBe('missing');
    expect(status.items[0]?.state).toBe('failed');
  } finally {
    await restarted.close();
  }
});
