/**
 * 资料归档批量下载的 zip 组装（F-46）。
 *
 * 安全口径：
 * - zip 内文件名只取库里的显示名，路径分隔符、`..` 与控制字符一律替换，防 zip slip；
 * - 同名文件自动加「（2）」「（3）」后缀；
 * - 用 yazl（纯 JS、流式）打包，避免把整批文件读进内存；
 * - 用 `addReadStreamLazy` 按顺序懒加载：轮到某个条目时才打开文件流，任何时刻最多
 *   只有一个文件读取流处于打开状态；中途断开或 zip 出错时销毁当前读取流并停止后续打开。
 */

import { createReadStream } from 'node:fs';
import type { Readable } from 'node:stream';

import { ZipFile } from 'yazl';

export interface ArchiveBatchZipEntry {
  readonly entryName: string;
  readonly absolutePath: string;
  readonly mtime: Date;
}

/** 打开单个条目的读取流；测试里可注入以观察懒加载顺序与句柄释放。 */
export type ArchiveOpenReadStream = (absolutePath: string) => Readable;

export interface ArchiveZipStreamOptions {
  readonly openReadStream?: ArchiveOpenReadStream;
}

export interface ArchiveZipStreamHandle {
  /** 直接交给响应发送的 zip 输出流。 */
  readonly stream: Readable;
  /** 中止打包：销毁当前读取流，并保证之后不再打开新的文件流。 */
  destroy(error?: Error): void;
}

/** 去掉会穿越目录或破坏 zip 结构的字符；控制字符也替换成下划线。 */
export function sanitizeZipEntryName(raw: string): string {
  let result = '';
  for (const character of raw) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f || character === '/' || character === '\\') {
      result += '_';
      continue;
    }
    result += character;
  }
  result = result.replaceAll('..', '_');
  const trimmed = result.trim();
  return trimmed.length > 0 ? trimmed : '资料';
}

/** 同名时在扩展名前加「（n）」，n 从 2 开始。 */
export function uniqueZipEntryName(name: string, used: Set<string>): string {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  const dotIndex = name.lastIndexOf('.');
  const base = dotIndex > 0 ? name.slice(0, dotIndex) : name;
  const extension = dotIndex > 0 ? name.slice(dotIndex) : '';
  let index = 2;
  let candidate = `${base}（${index}）${extension}`;
  while (used.has(candidate)) {
    index += 1;
    candidate = `${base}（${index}）${extension}`;
  }
  used.add(candidate);
  return candidate;
}

function defaultOpenReadStream(absolutePath: string): Readable {
  return createReadStream(absolutePath);
}

export function createArchiveZipStream(
  entries: readonly ArchiveBatchZipEntry[],
  options: ArchiveZipStreamOptions = {},
): ArchiveZipStreamHandle {
  const openReadStream = options.openReadStream ?? defaultOpenReadStream;
  const zip = new ZipFile();
  const output = zip.outputStream as unknown as Readable;
  let currentReadStream: Readable | null = null;
  let aborted = false;

  const releaseCurrent = (stream: Readable): void => {
    if (currentReadStream === stream) currentReadStream = null;
  };

  const destroyCurrent = (error?: Error): void => {
    const stream = currentReadStream;
    currentReadStream = null;
    if (stream !== null && !stream.destroyed) {
      stream.destroy(error);
    }
  };

  const abort = (error?: Error): void => {
    aborted = true;
    destroyCurrent(error);
    if (!output.destroyed) {
      output.destroy(error);
    }
  };

  // 客户端断开或下游销毁输出流时，释放当前正在读取的文件句柄。
  output.once('close', () => {
    aborted = true;
    destroyCurrent();
  });

  for (const entry of entries) {
    zip.addReadStreamLazy(entry.entryName, { mtime: entry.mtime }, (callback) => {
      if (aborted) {
        callback(new Error('批量下载已中止，不再打开新的文件流'), undefined as unknown as Readable);
        return;
      }
      let stream: Readable;
      try {
        stream = openReadStream(entry.absolutePath);
      } catch (error) {
        callback(
          error instanceof Error ? error : new Error('打开文件失败'),
          undefined as unknown as Readable,
        );
        return;
      }
      currentReadStream = stream;
      stream.once('close', () => releaseCurrent(stream));
      // yazl 用 pipe 串联读取流，不会自动转发源流错误；这里显式终止输出，
      // 避免出错后仍继续打开后续条目。
      stream.once('error', (error) => {
        releaseCurrent(stream);
        abort(error);
      });
      callback(null, stream);
    });
  }

  zip.on('error', (error) => {
    abort(error);
  });
  zip.end();
  return { stream: output, destroy: abort };
}

/** RFC 5987 编码；括号与星号也转义，避免各家客户端解析不一致。 */
export function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function batchContentDisposition(displayName: string, asciiFallback: string): string {
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeRfc5987(displayName)}`;
}

/** 旧版归档的下载名仅替换系统生成的后缀，不改原文件和存储键。 */
export function archiveDownloadName(name: string): string {
  return name
    .replace(/^(.*台账(?:（[^（）_]*）)*(?:_(?:全部期间|(?:起始|\d{4}-\d{2}-\d{2})至(?:今|\d{4}-\d{2}-\d{2})))?_|照片)(\d{13})(?=\.(?:xlsx|jpe?g|png)$)/iu,
      (_, title: string, stamp: string) => {
        const time = new Date(Number(stamp) + 8 * 3600000).toISOString().slice(0, 19);
        return title + time.replace('T', ' ').replace(':', '时').replace(':', '分') + '秒';
      })
    .replace(/^(监理通知单(?:复查记录)?|工作联系单(?:复查记录)?|施工单位整改回复)_(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})_[\da-f]{8}(?:_[\da-f]{8})?(?=\.docx$)/iu,
      '$1_$2-$3-$4 $5时$6分')
    .replace(/^(危大工程销项记录_\d{4}-\d{2}-\d{2})_[\da-f]{8}(?=\.docx$)/iu, '$1')
    .replace(/^现场照片-[\da-f]{8}-(\d+)(?=\.jpg$)/iu, '现场照片 第$1张');
}

/** 批量下载包名按北京时间显示，避免文件名包含冒号。 */
export function archiveBatchTimestamp(date: Date): string {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((item) => item.type === type)?.value ?? '';
  return [part('year'), part('month'), part('day')].join('-') + '_' + part('hour') + '-' + part('minute');
}

export function archiveBatchFileName(date: Date): string {
  return `资料归档-${archiveBatchTimestamp(date)}.zip`;
}

export function archiveBatchAsciiFallback(date: Date): string {
  return `archive-${archiveBatchTimestamp(date)}.zip`;
}