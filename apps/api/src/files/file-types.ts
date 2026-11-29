/** 资料文件扩展名白名单与文件头校验（F-44）。 */

export const ARCHIVE_FILE_EXTENSIONS = ['rar', 'zip', 'doc', 'docx', 'pdf', 'jpg'] as const;

export type ArchiveFileExtension = (typeof ARCHIVE_FILE_EXTENSIONS)[number];

export const ARCHIVE_EXTENSION_MIME: Readonly<Record<ArchiveFileExtension, string>> = {
  rar: 'application/vnd.rar',
  zip: 'application/zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
};

/** 预览仅对 PDF、JPG 开放。 */
export const ARCHIVE_PREVIEW_EXTENSIONS = ['pdf', 'jpg'] as const satisfies readonly ArchiveFileExtension[];

const HEADER_BY_EXTENSION: Readonly<Record<ArchiveFileExtension, readonly number[]>> = {
  pdf: [...Buffer.from('%PDF-', 'ascii')],
  jpg: [0xff, 0xd8, 0xff],
  zip: [0x50, 0x4b, 0x03, 0x04],
  docx: [0x50, 0x4b, 0x03, 0x04],
  rar: [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07],
  doc: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
};

/** 取文件名最后一个扩展名并转小写；`.jpeg` 按 jpg 接受。 */
export function normalizeArchiveExtension(fileName: string): ArchiveFileExtension | null {
  const index = fileName.lastIndexOf('.');
  if (index <= 0 || index === fileName.length - 1) {
    return null;
  }
  const raw = fileName.slice(index + 1).toLowerCase();
  const normalized = raw === 'jpeg' ? 'jpg' : raw;
  return (ARCHIVE_FILE_EXTENSIONS as readonly string[]).includes(normalized)
    ? (normalized as ArchiveFileExtension)
    : null;
}

/** 去掉最终扩展名的显示名；用户文件名只存库，不参与服务器路径。 */
export function defaultArchiveFileName(originalName: string): string {
  const base = originalName.split(/[\\/]/u).pop() ?? originalName;
  const index = base.lastIndexOf('.');
  return index > 0 ? base.slice(0, index) : base;
}

/** 文件头是否与扩展名匹配；不信任客户端声明的 Content-Type。 */
export function archiveHeaderMatches(
  extension: ArchiveFileExtension,
  head: Buffer,
): boolean {
  const expected = HEADER_BY_EXTENSION[extension];
  if (head.length < expected.length) return false;
  return expected.every((byte, index) => head[index] === byte);
}

export function isArchivePreviewable(extension: string): boolean {
  return (ARCHIVE_PREVIEW_EXTENSIONS as readonly string[]).includes(extension);
}