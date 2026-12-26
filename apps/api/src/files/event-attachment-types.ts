/**
 * F-63 事件回复文件与图片的扩展名白名单与文件头校验（我方口径）。
 *
 * 回复文件沿用资料文件白名单；图片只接受 jpg/jpeg/png，单独定义，不改
 * `ARCHIVE_FILE_EXTENSIONS` 与资料归档的上传/下载行为。文件头一律校验，
 * 不信任客户端声明的 Content-Type。
 */

import {
  ARCHIVE_EXTENSION_MIME,
  ARCHIVE_FILE_EXTENSIONS,
  archiveHeaderMatches,
  normalizeArchiveExtension,
  type ArchiveFileExtension,
} from './file-types.ts';

export const EVENT_REPLY_FILE_EXTENSIONS = ARCHIVE_FILE_EXTENSIONS;

export type EventReplyFileExtension = ArchiveFileExtension;

export const EVENT_IMAGE_EXTENSIONS = ['jpg', 'png'] as const;

export type EventImageExtension = (typeof EVENT_IMAGE_EXTENSIONS)[number];

export const EVENT_IMAGE_EXTENSION_MIME: Readonly<Record<EventImageExtension, string>> = {
  jpg: 'image/jpeg',
  png: 'image/png',
};

/** 直接返回的原件仅限 PDF、JPG、PNG。Office 附件另行转换为 PDF。 */
export const EVENT_ATTACHMENT_PREVIEW_EXTENSIONS = ['pdf', 'jpg', 'png'] as const;

const IMAGE_HEADER_BY_EXTENSION: Readonly<Record<EventImageExtension, readonly number[]>> = {
  jpg: [0xff, 0xd8, 0xff],
  // 新增 PNG 文件头；不要合并进资料文件的 HEADER_BY_EXTENSION。
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
};

/** `.jpeg` 按 jpg 接受；其余大小写不敏感。 */
export function normalizeEventImageExtension(fileName: string): EventImageExtension | null {
  const index = fileName.lastIndexOf('.');
  if (index <= 0 || index === fileName.length - 1) {
    return null;
  }
  const raw = fileName.slice(index + 1).toLowerCase();
  const normalized = raw === 'jpeg' ? 'jpg' : raw;
  return (EVENT_IMAGE_EXTENSIONS as readonly string[]).includes(normalized)
    ? (normalized as EventImageExtension)
    : null;
}

export function eventReplyFileHeaderMatches(
  extension: EventReplyFileExtension,
  head: Buffer,
): boolean {
  return archiveHeaderMatches(extension, head);
}

export function eventImageHeaderMatches(extension: EventImageExtension, head: Buffer): boolean {
  const expected = IMAGE_HEADER_BY_EXTENSION[extension];
  return (
    head.length >= expected.length &&
    expected.every((byte, index) => head[index] === byte)
  );
}

export function eventReplyFileMime(extension: EventReplyFileExtension): string {
  return ARCHIVE_EXTENSION_MIME[extension];
}

export function eventImageMime(extension: EventImageExtension): string {
  return EVENT_IMAGE_EXTENSION_MIME[extension];
}

/** 回复文件扩展名沿用资料文件口径（rar/zip/doc/docx/pdf/jpg）。 */
export function normalizeEventReplyFileExtension(fileName: string): EventReplyFileExtension | null {
  return normalizeArchiveExtension(fileName);
}

/** 按最终扩展名判断是否允许直接预览原件。 */
export function isEventAttachmentPreviewable(fileName: string): boolean {
  const image = normalizeEventImageExtension(fileName);
  if (image !== null) return true;
  const reply = normalizeEventReplyFileExtension(fileName);
  return reply === 'pdf';
}