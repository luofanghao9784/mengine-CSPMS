/**
 * F-46 批量下载 zip 组装的流式行为单元用例。
 *
 * 重点：`addReadStreamLazy` 按条目顺序懒加载（任何时候只打开一个读取流），
 * 以及中止/出错时销毁当前读取流、不再打开后续条目。
 */

import * as fileSystem from 'node:fs/promises';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createArchiveZipStream, type ArchiveBatchZipEntry } from './archive-batch.ts';
import * as storage from './storage.ts';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

const ENTRIES: readonly ArchiveBatchZipEntry[] = [
  { entryName: '演示-甲（测试）.pdf', absolutePath: '/tmp/演示-甲（测试）', mtime: new Date('2026-03-01T02:00:00Z') },
  { entryName: '演示-乙（测试）.pdf', absolutePath: '/tmp/演示-乙（测试）', mtime: new Date('2026-03-01T02:00:00Z') },
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe('F-46 批量下载 zip 流式组装', () => {
  it('按条目顺序懒加载：第 1 个读完前不打开第 2 个，且只走流式打开函数', async () => {
    const readStoredFile = vi.spyOn(storage, 'readStoredFile');
    const readFileFromFs = vi.mocked(fileSystem.readFile);
    readFileFromFs.mockClear();
    const opens: string[] = [];
    const opened: PassThrough[] = [];

    const handle = createArchiveZipStream(ENTRIES, {
      openReadStream: (absolutePath) => {
        opens.push(absolutePath);
        const stream = new PassThrough();
        opened.push(stream);
        return stream;
      },
    });
    handle.stream.on('error', () => undefined);

    try {
      // 只打开第 1 个条目；后面条目要等轮到才打开。
      expect(opens).toEqual([ENTRIES[0]?.absolutePath]);
      expect(opened).toHaveLength(1);

      opened[0]?.end('第一份内容');

      await vi.waitFor(() => {
        expect(opens).toEqual([ENTRIES[0]?.absolutePath, ENTRIES[1]?.absolutePath]);
      });
      expect(opened).toHaveLength(2);

      // 文件内容只能来自注入的流式打开函数，不走整读内存的存储/文件读取函数。
      expect(readStoredFile).not.toHaveBeenCalled();
      expect(readFileFromFs).not.toHaveBeenCalled();
    } finally {
      handle.destroy();
    }
  });

  it('destroy() 销毁当前读取流并销毁 zip 输出流', async () => {
    const opened: PassThrough[] = [];
    const handle = createArchiveZipStream(ENTRIES, {
      openReadStream: () => {
        const stream = new PassThrough();
        opened.push(stream);
        return stream;
      },
    });
    handle.stream.on('error', () => undefined);

    const first = opened[0];
    expect(first).toBeDefined();
    expect(first?.destroyed).toBe(false);

    handle.destroy();

    expect(first?.destroyed).toBe(true);
    expect(handle.stream.destroyed).toBe(true);
  });

  it('读取流出错时销毁当前读取流并终止输出，不再打开后续条目', async () => {
    const opens: string[] = [];
    const opened: PassThrough[] = [];
    const handle = createArchiveZipStream(ENTRIES, {
      openReadStream: (absolutePath) => {
        opens.push(absolutePath);
        const stream = new PassThrough();
        opened.push(stream);
        return stream;
      },
    });
    const streamError = new Promise<unknown>((resolve) => {
      handle.stream.once('error', resolve);
    });

    opened[0]?.destroy(new Error('演示-读取失败（测试）'));

    await streamError;
    expect(opened[0]?.destroyed).toBe(true);
    expect(handle.stream.destroyed).toBe(true);
    expect(opens).toHaveLength(1);

    handle.destroy();
  });
});