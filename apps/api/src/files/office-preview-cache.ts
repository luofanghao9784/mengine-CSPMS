import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AppLogger } from '../logging.ts';

export interface Converted {
  pdf: Buffer;
  size: string;
}

const MAX_BYTES = 1024 * 1024 * 1024;
const MAX_FILES = 4096;
const MAX_ITEM_BYTES = 64 * 1024 * 1024 + 64;
const DAY = 24 * 60 * 60 * 1000;

// 将原件版本、纸张尺寸与 PDF 绑定，防止截断、串文件或损坏后仍被当成命中。
function checksum(key: string, size: string, pdf: Buffer): Buffer {
  return createHash('sha256').update(key).update('\n').update(size).update('\n').update(pdf).digest();
}

export class OfficePreviewCache {
  private readonly directory: string;
  private readonly logger: AppLogger;
  private bytesUntilSweep = 0;
  private writesUntilSweep = 0;

  constructor(root: string, logger: AppLogger) {
    this.directory = join(root, '.office-previews', 'v1');
    this.logger = logger;
  }

  private path(key: string): string {
    // 仅更新表格预览的磁盘缓存，保留原件版本和待续跑任务的标识。
    const cacheKey = key.endsWith(':xlsx') ? key + ':fit-width-v2' : key;
    return join(this.directory, createHash('sha256').update(cacheKey).digest('hex') + '.cache');
  }

  async bytes(key: string): Promise<number> {
    try {
      const info = await stat(this.path(key));
      if (!info.isFile() || info.size > MAX_ITEM_BYTES || Date.now() - info.mtimeMs > 30 * DAY) return 0;
      return info.size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.logger.warn({}, '无法获取预览缓存大小');
      }
      return 0;
    }
  }

  async remove(key: string): Promise<boolean> {
    try {
      await rm(this.path(key), { force: true });
      return true;
    } catch (error) {
      this.logger.warn({ code: (error as NodeJS.ErrnoException).code }, '清理预览缓存失败');
      return false;
    }
  }

  async read(key: string): Promise<Converted | undefined> {
    try {
      const path = this.path(key);
      if (!await this.bytes(key)) return;
      const data = await readFile(path);
      const end = data.indexOf(10, 32);
      if (end < 35 || end > 60) return;
      const size = data.toString('utf8', 32, end);
      const pdf = data.subarray(end + 1);
      if (!/^\d+x\d+$/.test(size) || pdf.toString('utf8', 0, 5) !== '%PDF-') return;
      if (!data.subarray(0, 32).equals(checksum(key, size, pdf))) return;
      return { size, pdf };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.logger.warn({}, '读取磁盘预览缓存失败，改用原件转换');
      }
      return;
    }
  }

  async write(key: string, { size, pdf }: Converted): Promise<void> {
    const temp = join(this.directory, randomUUID() + '.part');
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const data = Buffer.concat([checksum(key, size, pdf), Buffer.from(size + '\n'), pdf]);
      await writeFile(temp, data, { flag: 'wx', mode: 0o600 });
      await rename(temp, this.path(key));
      this.bytesUntilSweep -= data.length;
      this.writesUntilSweep--;
      // 分批清理，避免每份归档都扫描全部历史文件。
      if (this.bytesUntilSweep <= 0 || this.writesUntilSweep <= 0) {
        this.bytesUntilSweep = 32 * 1024 * 1024;
        this.writesUntilSweep = 64;
        await this.sweep();
      }
    } catch (error) {
      this.logger.warn({ code: (error as NodeJS.ErrnoException).code }, '写入或清理磁盘预览缓存失败');
      await rm(temp, { force: true }).catch(() => this.logger.warn({}, '清理预览临时文件失败'));
    }
  }

  async sweep(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const files = [];
    const now = Date.now();
    for (const name of await readdir(this.directory)) {
      if (!/^(?:[a-f0-9]{64}\.cache|[a-f0-9-]{36}\.part)$/.test(name)) continue;
      const path = join(this.directory, name);
      // 另一任务可能已将临时文件原子替换为正式文件。
      const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      });
      if (!info) continue;
      const { size, mtimeMs } = info;
      if (name.endsWith('.part')) {
        if (now - mtimeMs > DAY) await rm(path, { force: true });
      } else {
        files.push({ path, size, mtimeMs });
      }
    }
    let bytes = 0;
    let count = 0;
    for (const file of files.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
      bytes += file.size;
      count++;
      if (bytes > MAX_BYTES || count > MAX_FILES || now - file.mtimeMs > 30 * DAY) {
        await rm(file.path, { force: true });
      }
    }
  }
}
