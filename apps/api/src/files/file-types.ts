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

/** 仅 PDF、JPG 可直接预览原件，Office 文件只提供转换后的正文。 */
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

/**
 * F-98b 知识库上传扩展名白名单（公司/项目知识库与平台知识库共用）。
 *
 * 只放宽知识库一侧；资料归档、危大、事件回复、记录附件仍使用
 * `ARCHIVE_FILE_EXTENSIONS`，不得因本表而放开 xlsx/png/txt/dwg 等。
 */
export const KNOWLEDGE_FILE_EXTENSIONS = [
  'rar',
  'zip',
  'doc',
  'docx',
  'pdf',
  'jpg',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'png',
  'gif',
  'bmp',
  'txt',
  'dwg',
  'dxf',
] as const;

export type KnowledgeFileExtension = (typeof KNOWLEDGE_FILE_EXTENSIONS)[number];

export const KNOWLEDGE_EXTENSION_MIME: Readonly<Record<KnowledgeFileExtension, string>> = {
  rar: 'application/vnd.rar',
  zip: 'application/zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  png: 'image/png',
  gif: 'image/gif',
  bmp: 'image/bmp',
  txt: 'text/plain',
  dwg: 'application/acad',
  dxf: 'application/dxf',
};

export const KNOWLEDGE_FILE_ALLOWED_MESSAGE = `只允许上传 ${KNOWLEDGE_FILE_EXTENSIONS.join('、')} 文件`;

const OLE_HEADER = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;
const ZIP_HEADER = [0x50, 0x4b, 0x03, 0x04] as const;

// OLE 复合文档扇区标记（MS-CFB）：目录链里出现 DIFSECT/FATSECT 视为畸形。
const OLE_END_OF_CHAIN = 0xfffffffe;
const OLE_FREE_SECTOR = 0xffffffff;
const OLE_DIFAT_SECTOR = 0xfffffffc;
const OLE_FAT_SECTOR = 0xfffffffd;
// 目录条目总数硬上限，避免目录链过长时把校验成本放大到文件大小之外。
const OLE_MAX_DIRECTORY_ENTRIES = 65_536;

const KNOWLEDGE_FIXED_HEADERS: Readonly<
  Partial<Record<KnowledgeFileExtension, readonly number[]>>
> = {
  rar: [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07],
  zip: ZIP_HEADER,
  doc: OLE_HEADER,
  docx: ZIP_HEADER,
  pdf: [...Buffer.from('%PDF-', 'ascii')],
  jpg: [0xff, 0xd8, 0xff],
  xls: OLE_HEADER,
  xlsx: ZIP_HEADER,
  ppt: OLE_HEADER,
  pptx: ZIP_HEADER,
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  bmp: [0x42, 0x4d],
};

const BINARY_FILE_HEADERS: readonly (readonly number[])[] = [
  [...Buffer.from('MZ', 'ascii')],
  [...Buffer.from('%PDF', 'ascii')],
  [...Buffer.from([0x89, 0x50, 0x4e, 0x47])],
  OLE_HEADER,
  ZIP_HEADER,
  [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07],
  [0x1f, 0x8b],
];

const DXF_BINARY_HEADER = Buffer.from('AutoCAD Binary DXF', 'ascii');
const DXF_SECTION_PATTERN = /(?:^|\r?\n)[ \t]*0[ \t]*\r?\nSECTION(?:\r?\n|$)/u;

function startsWithBytes(buffer: Buffer, expected: readonly number[]): boolean {
  if (buffer.length < expected.length) return false;
  return expected.every((byte, index) => buffer[index] === byte);
}

/** txt 无稳定魔数：拒绝 NUL、常见二进制文件头与控制字符过多的内容。 */
function isLikelyTextContent(content: Buffer): boolean {
  if (content.length === 0) return false;
  for (const header of BINARY_FILE_HEADERS) {
    if (startsWithBytes(content, header)) return false;
  }
  let controlBytes = 0;
  for (const byte of content) {
    if (byte === 0) return false;
    if (byte === 0x7f) {
      controlBytes += 1;
    } else if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) {
      controlBytes += 1;
    }
  }
  // 允许换行、制表符等少量控制字符；大量控制字符视为明显二进制。
  return controlBytes * 10 <= content.length;
}

function dxfContentMatches(content: Buffer): boolean {
  if (
    content.length >= DXF_BINARY_HEADER.length &&
    content.subarray(0, DXF_BINARY_HEADER.length).equals(DXF_BINARY_HEADER)
  ) {
    return true;
  }
  if (content.includes(0)) return false;
  const head = content.subarray(0, Math.min(content.length, 65_536)).toString('latin1');
  return DXF_SECTION_PATTERN.test(head);
}

const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CENTRAL_HEADER_SIGNATURE = 0x02014b50;

/** 读取 ZIP 中央目录中的条目名；不是完整 ZIP 时返回 null。 */
function readZipEntryNames(content: Buffer): readonly string[] | null {
  if (content.length < 22) return null;
  let eocdOffset = -1;
  const earliest = Math.max(0, content.length - 22 - 0xffff);
  for (let offset = content.length - 22; offset >= earliest; offset -= 1) {
    if (content.readUInt32LE(offset) === ZIP_EOCD_SIGNATURE) {
      eocdOffset = offset;
      break;
    }
  }
  if (eocdOffset < 0) return null;

  const totalEntries = content.readUInt16LE(eocdOffset + 10);
  const directorySize = content.readUInt32LE(eocdOffset + 12);
  const directoryOffset = content.readUInt32LE(eocdOffset + 16);
  // 本项目单文件上限 50 MiB，不处理 ZIP64；遇到 ZIP64 标记直接视为不符。
  if (totalEntries === 0xffff || directoryOffset === 0xffffffff) return null;
  if (directoryOffset + directorySize > content.length) return null;

  const names: string[] = [];
  let offset = directoryOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    if (
      offset + 46 > content.length ||
      content.readUInt32LE(offset) !== ZIP_CENTRAL_HEADER_SIGNATURE
    ) {
      return null;
    }
    const nameLength = content.readUInt16LE(offset + 28);
    const extraLength = content.readUInt16LE(offset + 30);
    const commentLength = content.readUInt16LE(offset + 32);
    if (offset + 46 + nameLength > content.length) return null;
    names.push(content.toString('utf8', offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return names;
}

const OOXML_DIRECTORY_BY_EXTENSION: Readonly<Record<'docx' | 'xlsx' | 'pptx', string>> = {
  docx: 'word/',
  xlsx: 'xl/',
  pptx: 'ppt/',
};

function ooxmlContentMatches(
  extension: 'docx' | 'xlsx' | 'pptx',
  content: Buffer,
): boolean {
  const names = readZipEntryNames(content);
  if (names === null) return false;
  const directory = OOXML_DIRECTORY_BY_EXTENSION[extension];
  return names.some((name) => name.startsWith(directory));
}

const OLE_STREAM_BY_EXTENSION: Readonly<Record<'doc' | 'xls' | 'ppt', readonly string[]>> = {
  doc: ['WordDocument'],
  xls: ['Workbook', 'Book'],
  ppt: ['PowerPoint Document'],
};

/**
 * 解析 OLE 复合文档的目录流名称；结构不完整或畸形时返回 null。
 *
 * 扇区号一律相对文件内「头扇区之后」的扇区计算，硬上限由实际 Buffer 长度
 * 推算（maxSectors），不依赖文件声明值或外部配置。FAT 引用必须唯一且落在
 * 文件内，避免重复 DIFAT 引用把 FAT 展开成远大于文件的数组。
 */
function readOleStreamNames(content: Buffer): ReadonlySet<string> | null {
  if (content.length < 512 || !startsWithBytes(content, OLE_HEADER)) return null;

  const sectorShift = content.readUInt16LE(0x1e);
  if (sectorShift < 7 || sectorShift > 12) return null;
  const sectorSize = 1 << sectorShift;
  if (content.length < sectorSize * 2) return null;

  // 头扇区之外的完整扇区数；任何扇区号都必须严格小于该值。
  const maxSectors = Math.floor(content.length / sectorSize) - 1;
  if (maxSectors < 1) return null;
  const perSector = sectorSize / 4;

  const fatSectorCount = content.readUInt32LE(0x2c);
  if (fatSectorCount > maxSectors) return null;

  const directoryStart = content.readUInt32LE(0x30);
  if (directoryStart >= maxSectors) return null;

  const difatStart = content.readUInt32LE(0x44);
  const difatSectorCount = content.readUInt32LE(0x48);
  if (difatSectorCount > maxSectors) return null;
  const hasDifatChain = difatStart !== OLE_END_OF_CHAIN && difatStart !== OLE_FREE_SECTOR;
  if (hasDifatChain) {
    if (difatStart >= maxSectors) return null;
  } else if (difatSectorCount !== 0) {
    // 声明了 DIFAT 扇区数却没有起始扇区，头部与文件不符。
    return null;
  }

  // 头部 109 个 DIFAT 槽与 DIFAT 链共享同一个唯一集合。
  const fatSectorIds = new Set<number>();
  const addFatSectorId = (sectorId: number): boolean => {
    if (sectorId >= maxSectors || fatSectorIds.has(sectorId)) return false;
    fatSectorIds.add(sectorId);
    return fatSectorIds.size <= maxSectors;
  };

  for (let index = 0; index < 109; index += 1) {
    const sectorId = content.readUInt32LE(0x4c + index * 4);
    if (sectorId >= OLE_END_OF_CHAIN) break;
    if (!addFatSectorId(sectorId)) return null;
  }

  const seenDifat = new Set<number>();
  let difatSector = difatStart;
  while (difatSector !== OLE_END_OF_CHAIN && difatSector !== OLE_FREE_SECTOR) {
    if (difatSector >= maxSectors) return null;
    if (seenDifat.has(difatSector)) return null;
    seenDifat.add(difatSector);
    // DIFAT 链长度不得超过文件实际扇区数。
    if (seenDifat.size > maxSectors) return null;
    const start = sectorSize + difatSector * sectorSize;
    if (start + sectorSize > content.length) return null;
    for (let index = 0; index < perSector - 1; index += 1) {
      const sectorId = content.readUInt32LE(start + index * 4);
      if (sectorId >= OLE_END_OF_CHAIN) break;
      if (!addFatSectorId(sectorId)) return null;
    }
    difatSector = content.readUInt32LE(start + (perSector - 1) * 4);
  }

  if (fatSectorIds.size === 0) return null;

  // 唯一性 + 文件内范围已经保证 FAT 总长度不超过 content.length / 4。
  const fat = new Uint32Array(fatSectorIds.size * perSector);
  let fatIndex = 0;
  for (const sectorId of fatSectorIds) {
    const start = sectorSize + sectorId * sectorSize;
    if (start + sectorSize > content.length) return null;
    for (let index = 0; index < perSector; index += 1) {
      fat[fatIndex] = content.readUInt32LE(start + index * 4);
      fatIndex += 1;
    }
  }

  const names = new Set<string>();
  const entriesPerSector = sectorSize / 128;
  const seenDirectorySectors = new Set<number>();
  let directorySector = directoryStart;
  let directoryEntries = 0;
  while (directorySector !== OLE_END_OF_CHAIN && directorySector !== OLE_FREE_SECTOR) {
    if (directorySector >= maxSectors) return null;
    if (directorySector >= fat.length) return null;
    if (seenDirectorySectors.has(directorySector)) return null;
    seenDirectorySectors.add(directorySector);
    // 目录链长度与目录条目总数都设硬上限。
    if (seenDirectorySectors.size > maxSectors) return null;
    directoryEntries += entriesPerSector;
    if (directoryEntries > OLE_MAX_DIRECTORY_ENTRIES) return null;
    const start = sectorSize + directorySector * sectorSize;
    if (start + sectorSize > content.length) return null;
    for (let offset = 0; offset + 128 <= sectorSize; offset += 128) {
      const entryStart = start + offset;
      const nameLength = content.readUInt16LE(entryStart + 64);
      const objectType = content.readUInt8(entryStart + 66);
      if (objectType !== 2 || nameLength < 4 || nameLength > 64 || nameLength % 2 !== 0) {
        continue;
      }
      names.add(content.toString('utf16le', entryStart, entryStart + nameLength - 2));
    }
    const nextSector = fat[directorySector] ?? OLE_END_OF_CHAIN;
    // 目录链中不允许出现 DIFSECT/FATSECT 等保留标记。
    if (nextSector === OLE_DIFAT_SECTOR || nextSector === OLE_FAT_SECTOR) return null;
    directorySector = nextSector;
  }
  return names;
}

function oleContentMatches(
  extension: 'doc' | 'xls' | 'ppt',
  content: Buffer,
): boolean {
  try {
    const names = readOleStreamNames(content);
    if (names === null) return false;
    return OLE_STREAM_BY_EXTENSION[extension].some((name) => names.has(name));
  } catch {
    // 畸形 OLE 文件的解析异常（如 Buffer 越界 RangeError）按「内容与扩展名不符」处理。
    return false;
  }
}

/** 只按文件头/包结构判断扩展名是否匹配；dxf、txt 需要传入足够的开头内容。 */
export function knowledgeFileMagicMatches(
  extension: KnowledgeFileExtension,
  head: Buffer,
): boolean {
  if (extension === 'gif') {
    const signature = head.subarray(0, 6).toString('ascii');
    return signature === 'GIF87a' || signature === 'GIF89a';
  }
  if (extension === 'dwg') {
    return head.subarray(0, 4).toString('ascii') === 'AC10';
  }
  if (extension === 'dxf') return dxfContentMatches(head);
  if (extension === 'txt') return isLikelyTextContent(head);
  const expected = KNOWLEDGE_FIXED_HEADERS[extension];
  return expected !== undefined && startsWithBytes(head, expected);
}

export interface KnowledgeFileSource {
  readonly sizeBytes: number;
  readHead(length?: number): Promise<Buffer>;
}

/**
 * 知识库上传内容校验：先看文件头，再按类型检查 Office 包结构、txt 与 CAD。
 * 调用方负责在失败时返回既有「文件内容与扩展名不符」400。
 */
export async function knowledgeFileContentMatches(
  extension: KnowledgeFileExtension,
  source: KnowledgeFileSource,
): Promise<boolean> {
  if (extension === 'txt') {
    return knowledgeFileMagicMatches(extension, await source.readHead(source.sizeBytes));
  }
  if (extension === 'dxf') {
    const head = await source.readHead(Math.min(source.sizeBytes, 65_536));
    return knowledgeFileMagicMatches(extension, head);
  }

  const head = await source.readHead(16);
  if (!knowledgeFileMagicMatches(extension, head)) return false;

  if (extension === 'doc' || extension === 'xls' || extension === 'ppt') {
    // 解析异常由 oleContentMatches 内部处理；readHead 的读盘错误应继续向上抛。
    return oleContentMatches(extension, await source.readHead(source.sizeBytes));
  }
  if (extension === 'docx' || extension === 'xlsx' || extension === 'pptx') {
    return ooxmlContentMatches(extension, await source.readHead(source.sizeBytes));
  }
  return true;
}

/** 取文件名最后一个扩展名并转小写；`.jpeg` 按 jpg 接受。 */
export function normalizeKnowledgeExtension(fileName: string): KnowledgeFileExtension | null {
  const index = fileName.lastIndexOf('.');
  if (index <= 0 || index === fileName.length - 1) {
    return null;
  }
  const raw = fileName.slice(index + 1).toLowerCase();
  const normalized = raw === 'jpeg' ? 'jpg' : raw;
  return (KNOWLEDGE_FILE_EXTENSIONS as readonly string[]).includes(normalized)
    ? (normalized as KnowledgeFileExtension)
    : null;
}