/**
 * 资料归档批量下载的 zip 组装（F-46）。
 *
 * 安全口径：
 * - zip 内文件名只取库里的显示名，路径分隔符、`..` 与控制字符一律替换，防 zip slip；
 * - 同名文件自动加「（2）」「（3）」后缀；
 * - 用 yazl（纯 JS、流式）打包，避免把整批文件读进内存。
 */

import { createReadStream } from 'node:fs';
import type { Readable } from 'node:stream';

import { ZipFile } from 'yazl';

export interface ArchiveBatchZipEntry {
  readonly entryName: string;
  readonly absolutePath: string;
  readonly mtime: Date;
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

export function createArchiveZipStream(
  entries: readonly ArchiveBatchZipEntry[],
): Readable {
  const zip = new ZipFile();
  for (const entry of entries) {
    zip.addReadStream(createReadStream(entry.absolutePath), entry.entryName, {
      mtime: entry.mtime,
    });
  }
  zip.on('error', (error) => {
    (zip.outputStream as unknown as Readable).destroy(error);
  });
  zip.end();
  return zip.outputStream as unknown as Readable;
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

/** 批量下载包名里的时间戳：UTC+8 的 YYYYMMDDHHmm。 */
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
  return `${part('year')}${part('month')}${part('day')}${part('hour')}${part('minute')}`;
}

export function archiveBatchFileName(date: Date): string {
  return `资料归档-${archiveBatchTimestamp(date)}.zip`;
}

export function archiveBatchAsciiFallback(date: Date): string {
  return `archive-${archiveBatchTimestamp(date)}.zip`;
}