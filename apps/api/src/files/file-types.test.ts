/**
 * F-98b 知识库上传类型与文件头/包结构校验单测。
 *
 * 全部夹具均为测试专用字节或带「（测试）」的假数据，不含真实业务信息。
 */

import { describe, expect, it } from 'vitest';
import { ZipFile } from 'yazl';

import {
  ARCHIVE_FILE_EXTENSIONS,
  archiveHeaderMatches,
  KNOWLEDGE_FILE_EXTENSIONS,
  knowledgeFileContentMatches,
  knowledgeFileMagicMatches,
  normalizeArchiveExtension,
  normalizeKnowledgeExtension,
  type KnowledgeFileExtension,
} from './file-types.ts';

const OLE_HEADER = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ZIP_HEADER = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const PDF_CONTENT = Buffer.from('%PDF-1.4\n演示-知识库内容（测试）\n%%EOF\n', 'utf8');
const JPG_CONTENT = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PNG_CONTENT = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('演示-图片（测试）', 'utf8'),
]);
const GIF_CONTENT = Buffer.from('GIF89a演示图片（测试）', 'ascii');
const BMP_CONTENT = Buffer.from('BM演示位图（测试）', 'ascii');
const RAR_CONTENT = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00, 0x01]);
const TXT_CONTENT = Buffer.from('演示-知识库文本（测试）\n第二行\n', 'utf8');
const DWG_CONTENT = Buffer.from('AC1027演示图纸（测试）', 'ascii');
const DXF_ASCII_CONTENT = Buffer.from(
  '999\n演示图纸（测试）\n0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n',
  'utf8',
);
const DXF_BINARY_CONTENT = Buffer.concat([
  Buffer.from('AutoCAD Binary DXF\r\n\x1a\x00', 'latin1'),
  Buffer.from('演示二进制图纸（测试）', 'utf8'),
]);

interface BufferSource {
  readonly sizeBytes: number;
  readHead(length?: number): Promise<Buffer>;
}

function source(content: Buffer): BufferSource {
  return {
    sizeBytes: content.length,
    readHead: async (length = 8) =>
      content.subarray(0, Math.min(length, content.length)),
  };
}

function makeOleContent(streamNames: readonly string[]): Buffer {
  const sectorSize = 512;
  const content = Buffer.alloc(sectorSize * 3);
  OLE_HEADER.copy(content, 0);
  content.writeUInt16LE(0x003e, 0x18);
  content.writeUInt16LE(0x0003, 0x1a);
  content.writeUInt16LE(0xfffe, 0x1c);
  content.writeUInt16LE(9, 0x1e);
  content.writeUInt16LE(6, 0x20);
  content.writeUInt32LE(1, 0x2c);
  content.writeUInt32LE(1, 0x30);
  content.writeUInt32LE(4096, 0x38);
  content.writeUInt32LE(0xfffffffe, 0x3c);
  content.writeUInt32LE(0, 0x40);
  content.writeUInt32LE(0xfffffffe, 0x44);
  content.writeUInt32LE(0, 0x48);
  for (let index = 0; index < 109; index += 1) {
    content.writeUInt32LE(0xffffffff, 0x4c + index * 4);
  }
  content.writeUInt32LE(0, 0x4c);

  const fatOffset = sectorSize;
  for (let index = 0; index < sectorSize / 4; index += 1) {
    content.writeUInt32LE(0xffffffff, fatOffset + index * 4);
  }
  content.writeUInt32LE(0xfffffffd, fatOffset);
  content.writeUInt32LE(0xfffffffe, fatOffset + 4);

  const directoryOffset = sectorSize * 2;
  const writeEntry = (index: number, name: string, objectType: number) => {
    const entryOffset = directoryOffset + index * 128;
    const nameLength = (name.length + 1) * 2;
    content.writeUInt16LE(nameLength, entryOffset + 64);
    content.writeUInt8(objectType, entryOffset + 66);
    content.write(name, entryOffset, 'utf16le');
  };
  writeEntry(0, 'Root Entry', 5);
  streamNames.forEach((name, index) => writeEntry(index + 1, name, 2));
  return content;
}

const TEST_SECTOR_SIZE = 512;
const TEST_END_OF_CHAIN = 0xfffffffe;
const TEST_FREE_SECTOR = 0xffffffff;
const TEST_DIFAT_SECTOR = 0xfffffffc;
const TEST_FAT_SECTOR = 0xfffffffd;

/** 生成带合法 OLE 头的最小扇区骨架；FAT 扇区 0、目录扇区 1，其余为测试字节。 */
function makeOleSectors(sectorCount: number): Buffer {
  const content = Buffer.alloc(TEST_SECTOR_SIZE * sectorCount);
  OLE_HEADER.copy(content, 0);
  content.writeUInt16LE(0x003e, 0x18);
  content.writeUInt16LE(0x0003, 0x1a);
  content.writeUInt16LE(0xfffe, 0x1c);
  content.writeUInt16LE(9, 0x1e);
  content.writeUInt16LE(6, 0x20);
  content.writeUInt32LE(1, 0x2c);
  content.writeUInt32LE(1, 0x30);
  content.writeUInt32LE(4096, 0x38);
  content.writeUInt32LE(TEST_END_OF_CHAIN, 0x3c);
  content.writeUInt32LE(0, 0x40);
  content.writeUInt32LE(TEST_END_OF_CHAIN, 0x44);
  content.writeUInt32LE(0, 0x48);
  for (let index = 0; index < 109; index += 1) {
    content.writeUInt32LE(TEST_FREE_SECTOR, 0x4c + index * 4);
  }
  content.writeUInt32LE(0, 0x4c);

  // FAT 扇区 0 默认全空闲，并标记自身与目录链结束。
  for (let offset = 0; offset < TEST_SECTOR_SIZE; offset += 4) {
    content.writeUInt32LE(TEST_FREE_SECTOR, TEST_SECTOR_SIZE + offset);
  }
  content.writeUInt32LE(TEST_FAT_SECTOR, TEST_SECTOR_SIZE);
  content.writeUInt32LE(TEST_END_OF_CHAIN, TEST_SECTOR_SIZE + 4);
  return content;
}

function writeSectorEntry(
  content: Buffer,
  sectorId: number,
  index: number,
  value: number,
): void {
  content.writeUInt32LE(
    value,
    TEST_SECTOR_SIZE + sectorId * TEST_SECTOR_SIZE + index * 4,
  );
}

function writeDirectoryEntry(
  content: Buffer,
  sectorId: number,
  index: number,
  name: string,
  objectType: number,
): void {
  const entryOffset =
    TEST_SECTOR_SIZE + sectorId * TEST_SECTOR_SIZE + index * 128;
  const nameLength = (name.length + 1) * 2;
  content.writeUInt16LE(nameLength, entryOffset + 64);
  content.writeUInt8(objectType, entryOffset + 66);
  content.write(name, entryOffset, 'utf16le');
}

/** 把整个扇区填成指定值，便于构造 DIFAT/FAT 链。 */
function fillOleSector(content: Buffer, sectorId: number, value: number): void {
  for (let index = 0; index < TEST_SECTOR_SIZE / 4; index += 1) {
    writeSectorEntry(content, sectorId, index, value);
  }
}

async function makeZipContent(entries: Readonly<Record<string, string>>): Promise<Buffer> {
  const zip = new ZipFile();
  for (const [name, value] of Object.entries(entries)) {
    zip.addBuffer(Buffer.from(value, 'utf8'), name);
  }
  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) {
    chunks.push(Buffer.from(chunk as Buffer));
  }
  return Buffer.concat(chunks);
}

function makeOoxmlContent(
  directory: 'word/' | 'xl/' | 'ppt/',
  partName: string,
): Promise<Buffer> {
  return makeZipContent({
    '[Content_Types].xml': '<Types>演示（测试）</Types>',
    [`${directory}${partName}`]: '演示内容（测试）',
  });
}

const VALID_CONTENTS: Readonly<Record<KnowledgeFileExtension, Buffer | Promise<Buffer>>> = {
  rar: RAR_CONTENT,
  zip: Buffer.concat([ZIP_HEADER, Buffer.from('演示压缩包（测试）', 'utf8')]),
  doc: makeOleContent(['WordDocument', '1Table']),
  docx: makeOoxmlContent('word/', 'document.xml'),
  pdf: PDF_CONTENT,
  jpg: JPG_CONTENT,
  xls: makeOleContent(['Workbook']),
  xlsx: makeOoxmlContent('xl/', 'workbook.xml'),
  ppt: makeOleContent(['PowerPoint Document']),
  pptx: makeOoxmlContent('ppt/', 'presentation.xml'),
  png: PNG_CONTENT,
  gif: GIF_CONTENT,
  bmp: BMP_CONTENT,
  txt: TXT_CONTENT,
  dwg: DWG_CONTENT,
  dxf: DXF_ASCII_CONTENT,
};

describe('F-98b 知识库上传白名单', () => {
  it('白名单包含新增 Office、图片、txt 与 CAD，且大小写不敏感、jpeg 按 jpg', () => {
    expect(KNOWLEDGE_FILE_EXTENSIONS).toEqual([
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
    ]);
    for (const extension of KNOWLEDGE_FILE_EXTENSIONS) {
      expect(normalizeKnowledgeExtension(`演示-文件（测试）.${extension.toUpperCase()}`)).toBe(
        extension,
      );
    }
    expect(normalizeKnowledgeExtension('演示-照片（测试）.JPEG')).toBe('jpg');
    expect(normalizeKnowledgeExtension('演示-无扩展名（测试）')).toBeNull();
    expect(normalizeKnowledgeExtension('演示-空扩展名（测试）.')).toBeNull();
  });

  it('允许类型在文件头/包结构正确时均可通过', async () => {
    for (const extension of KNOWLEDGE_FILE_EXTENSIONS) {
      const content = await VALID_CONTENTS[extension];
      await expect(
        knowledgeFileContentMatches(extension, source(content)),
        extension,
      ).resolves.toBe(true);
    }
  });

  it('dxf 同时接受 ASCII 的 0/SECTION 结构与二进制 DXF 头', async () => {
    await expect(
      knowledgeFileContentMatches('dxf', source(DXF_ASCII_CONTENT)),
    ).resolves.toBe(true);
    await expect(
      knowledgeFileContentMatches('dxf', source(DXF_BINARY_CONTENT)),
    ).resolves.toBe(true);
    expect(knowledgeFileMagicMatches('dxf', DXF_BINARY_CONTENT)).toBe(true);
  });
});

describe('F-98b 拒绝可执行与脚本', () => {
  it('exe/js/html/svg/sh 等一律不进入知识库白名单', () => {
    const rejected = [
      'exe',
      'bat',
      'cmd',
      'com',
      'msi',
      'dll',
      'scr',
      'sh',
      'bash',
      'ps1',
      'js',
      'mjs',
      'vbs',
      'wsf',
      'py',
      'php',
      'jar',
      'html',
      'htm',
      'xhtml',
      'svg',
    ];
    for (const extension of rejected) {
      expect(normalizeKnowledgeExtension(`演示-文件（测试）.${extension}`), extension).toBeNull();
    }
  });
});

describe('F-98b 扩展名白名单但内容不符时拒绝', () => {
  it('伪造 PDF/JPG、PNG 改名 JPG、EXE 改名 PDF 均拒绝', async () => {
    await expect(
      knowledgeFileContentMatches('pdf', source(Buffer.from('not a pdf', 'utf8'))),
    ).resolves.toBe(false);
    await expect(
      knowledgeFileContentMatches('jpg', source(PDF_CONTENT)),
    ).resolves.toBe(false);
    await expect(
      knowledgeFileContentMatches('jpg', source(PNG_CONTENT)),
    ).resolves.toBe(false);
    await expect(
      knowledgeFileContentMatches('pdf', source(Buffer.from('MZ演示（测试）', 'ascii'))),
    ).resolves.toBe(false);
  });

  it('普通 zip 与其它 Office 包改后缀均拒绝', async () => {
    const plainZip = await makeZipContent({ '演示（测试）.txt': '演示内容（测试）' });
    const docx = await makeOoxmlContent('word/', 'document.xml');
    const xlsx = await makeOoxmlContent('xl/', 'workbook.xml');
    await expect(knowledgeFileContentMatches('xlsx', source(plainZip))).resolves.toBe(false);
    await expect(knowledgeFileContentMatches('xlsx', source(docx))).resolves.toBe(false);
    await expect(knowledgeFileContentMatches('docx', source(xlsx))).resolves.toBe(false);
    await expect(knowledgeFileContentMatches('pptx', source(docx))).resolves.toBe(false);
    await expect(
      knowledgeFileContentMatches(
        'xlsx',
        source(
          await makeZipContent({
            '[Content_Types].xml': '<Types>演示（测试）</Types>',
            'custom/data.xml': '演示内容（测试）',
          }),
        ),
      ),
    ).resolves.toBe(false);
  });

  it('OLE 流名称用于区分 doc/xls/ppt，改后缀拒绝', async () => {
    const doc = makeOleContent(['WordDocument']);
    const xls = makeOleContent(['Workbook']);
    const ppt = makeOleContent(['PowerPoint Document']);
    await expect(knowledgeFileContentMatches('doc', source(doc))).resolves.toBe(true);
    await expect(knowledgeFileContentMatches('xls', source(xls))).resolves.toBe(true);
    await expect(knowledgeFileContentMatches('ppt', source(ppt))).resolves.toBe(true);
    await expect(knowledgeFileContentMatches('xls', source(doc))).resolves.toBe(false);
    await expect(knowledgeFileContentMatches('doc', source(xls))).resolves.toBe(false);
    await expect(knowledgeFileContentMatches('ppt', source(doc))).resolves.toBe(false);
    await expect(knowledgeFileContentMatches('doc', source(ppt))).resolves.toBe(false);
  });

  it('xls 同时接受 Workbook 与 Book 两种流名', async () => {
    await expect(
      knowledgeFileContentMatches('xls', source(makeOleContent(['Workbook']))),
    ).resolves.toBe(true);
    await expect(
      knowledgeFileContentMatches('xls', source(makeOleContent(['Book']))),
    ).resolves.toBe(true);
  });

  it('txt 拒绝 NUL 与明显二进制文件头', async () => {
    await expect(
      knowledgeFileContentMatches('txt', source(Buffer.from([0x41, 0x00, 0x42]))),
    ).resolves.toBe(false);
    await expect(
      knowledgeFileContentMatches('txt', source(Buffer.from('%PDF-1.4演示（测试）', 'ascii'))),
    ).resolves.toBe(false);
    await expect(
      knowledgeFileContentMatches('txt', source(Buffer.from('MZ演示（测试）', 'ascii'))),
    ).resolves.toBe(false);
    await expect(
      knowledgeFileContentMatches('txt', source(Buffer.from('演示文本（测试）', 'utf8'))),
    ).resolves.toBe(true);
  });

  it('dwg/dxf 文件头不符时拒绝', async () => {
    await expect(
      knowledgeFileContentMatches('dwg', source(Buffer.from('AC9999演示（测试）', 'ascii'))),
    ).resolves.toBe(false);
    await expect(
      knowledgeFileContentMatches('dwg', source(Buffer.from('演示图纸（测试）', 'utf8'))),
    ).resolves.toBe(false);
    await expect(
      knowledgeFileContentMatches('dxf', source(Buffer.from('演示图纸（测试）', 'utf8'))),
    ).resolves.toBe(false);
    await expect(
      knowledgeFileContentMatches('dxf', source(Buffer.from('0\nTEXT\n演示（测试）\n', 'utf8'))),
    ).resolves.toBe(false);
  });
});

describe('F-98b OLE 畸形结构拒绝且不拖垮解析', () => {
  it('DIFAT 链成环（A→B→A）时拒绝', async () => {
    const content = makeOleSectors(5);
    content.writeUInt32LE(3, 0x30); // 目录扇区 3
    content.writeUInt32LE(1, 0x44); // DIFAT 起始扇区 1
    content.writeUInt32LE(2, 0x48); // 声明 2 个 DIFAT 扇区
    fillOleSector(content, 1, TEST_FREE_SECTOR);
    fillOleSector(content, 2, TEST_FREE_SECTOR);
    writeSectorEntry(content, 1, 127, 2); // 1 → 2
    writeSectorEntry(content, 2, 127, 1); // 2 → 1
    writeSectorEntry(content, 0, 3, TEST_END_OF_CHAIN);
    writeDirectoryEntry(content, 3, 0, 'Root Entry', 5);
    writeDirectoryEntry(content, 3, 1, 'WordDocument', 2);

    await expect(knowledgeFileContentMatches('doc', source(content))).resolves.toBe(false);
  });

  it('合法 DIFAT 链引用唯一 FAT 扇区时仍通过', async () => {
    const content = makeOleSectors(4);
    content.writeUInt32LE(2, 0x30); // 目录扇区 2
    content.writeUInt32LE(1, 0x44); // DIFAT 起始扇区 1
    content.writeUInt32LE(1, 0x48);
    content.writeUInt32LE(TEST_FREE_SECTOR, 0x4c); // 头部不提供 FAT 引用
    fillOleSector(content, 1, TEST_FREE_SECTOR);
    writeSectorEntry(content, 1, 0, 0); // DIFAT 指向唯一的 FAT 扇区 0
    writeSectorEntry(content, 1, 127, TEST_END_OF_CHAIN);
    writeSectorEntry(content, 0, 2, TEST_END_OF_CHAIN);
    writeDirectoryEntry(content, 2, 0, 'Root Entry', 5);
    writeDirectoryEntry(content, 2, 1, 'WordDocument', 2);

    await expect(knowledgeFileContentMatches('doc', source(content))).resolves.toBe(true);
  });

  it('头部 109 槽重复引用同一 FAT 扇区时拒绝', async () => {
    const content = makeOleContent(['WordDocument']);
    content.writeUInt32LE(0, 0x50); // 与 0x4c 的 FAT 扇区 0 重复

    await expect(knowledgeFileContentMatches('doc', source(content))).resolves.toBe(false);
  });

  it('DIFAT 扇区内重复引用同一 FAT 扇区时拒绝', async () => {
    const content = makeOleSectors(4);
    content.writeUInt32LE(2, 0x30); // 目录扇区 2
    content.writeUInt32LE(1, 0x44); // DIFAT 起始扇区 1
    content.writeUInt32LE(1, 0x48);
    content.writeUInt32LE(TEST_FREE_SECTOR, 0x4c); // 头部不提供 FAT 引用
    fillOleSector(content, 1, TEST_FREE_SECTOR);
    writeSectorEntry(content, 1, 0, 0); // FAT 扇区 0
    writeSectorEntry(content, 1, 1, 0); // 重复 FAT 扇区 0
    writeSectorEntry(content, 1, 127, TEST_END_OF_CHAIN);
    writeSectorEntry(content, 0, 2, TEST_END_OF_CHAIN);
    writeDirectoryEntry(content, 2, 0, 'Root Entry', 5);

    await expect(knowledgeFileContentMatches('doc', source(content))).resolves.toBe(false);
  });

  it('大量 DIFAT 扇区各自重复 127 次引用时快速拒绝且不抛异常', async () => {
    const difatSectorCount = 200;
    const directorySector = difatSectorCount + 1;
    const content = makeOleSectors(directorySector + 2);
    content.writeUInt32LE(directorySector, 0x30);
    content.writeUInt32LE(1, 0x44);
    content.writeUInt32LE(difatSectorCount, 0x48);
    content.writeUInt32LE(TEST_FREE_SECTOR, 0x4c);
    for (let sector = 1; sector <= difatSectorCount; sector += 1) {
      // 每个 DIFAT 扇区 127 个数据槽全部重复指向 FAT 扇区 0。
      fillOleSector(content, sector, 0);
      writeSectorEntry(
        content,
        sector,
        127,
        sector === difatSectorCount ? TEST_END_OF_CHAIN : sector + 1,
      );
    }
    writeSectorEntry(content, 0, directorySector, TEST_END_OF_CHAIN);
    writeDirectoryEntry(content, directorySector, 0, 'Root Entry', 5);

    const startedAt = Date.now();
    await expect(knowledgeFileContentMatches('doc', source(content))).resolves.toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });

  it('FAT 扇区号、DIFAT 起始扇区、目录起始扇区越界时拒绝且不抛异常', async () => {
    const fatOutOfRange = makeOleSectors(3);
    fatOutOfRange.writeUInt32LE(2, 0x4c); // maxSectors = 2
    await expect(
      knowledgeFileContentMatches('doc', source(fatOutOfRange)),
    ).resolves.toBe(false);

    const difatOutOfRange = makeOleSectors(3);
    difatOutOfRange.writeUInt32LE(2, 0x44);
    difatOutOfRange.writeUInt32LE(1, 0x48);
    await expect(
      knowledgeFileContentMatches('doc', source(difatOutOfRange)),
    ).resolves.toBe(false);

    const directoryOutOfRange = makeOleSectors(3);
    directoryOutOfRange.writeUInt32LE(2, 0x30);
    await expect(
      knowledgeFileContentMatches('doc', source(directoryOutOfRange)),
    ).resolves.toBe(false);
  });

  it('目录链成环时拒绝', async () => {
    const content = makeOleSectors(4);
    content.writeUInt32LE(1, 0x30);
    writeSectorEntry(content, 0, 1, 2);
    writeSectorEntry(content, 0, 2, 1);
    writeDirectoryEntry(content, 1, 0, 'Root Entry', 5);
    writeDirectoryEntry(content, 2, 0, 'WordDocument', 2);

    await expect(knowledgeFileContentMatches('doc', source(content))).resolves.toBe(false);
  });

  it('目录链经过保留值 0xfffffffd / 0xfffffffc 时拒绝', async () => {
    for (const reserved of [TEST_FAT_SECTOR, TEST_DIFAT_SECTOR]) {
      const content = makeOleSectors(3);
      content.writeUInt32LE(1, 0x30);
      writeSectorEntry(content, 0, 1, reserved);
      writeDirectoryEntry(content, 1, 0, 'Root Entry', 5);

      await expect(
        knowledgeFileContentMatches('doc', source(content)),
      ).resolves.toBe(false);
    }
  });

  it('合法 OLE 头后紧跟垃圾字节时 doc/xls/ppt 均拒绝且不抛异常', async () => {
    const garbage = Buffer.alloc(2048);
    for (let index = 0; index < garbage.length; index += 1) {
      garbage[index] = (index * 37 + 11) & 0xff;
    }
    OLE_HEADER.copy(garbage, 0);
    garbage.writeUInt16LE(9, 0x1e);

    for (const extension of ['doc', 'xls', 'ppt'] as const) {
      await expect(
        knowledgeFileContentMatches(extension, source(garbage)),
        extension,
      ).resolves.toBe(false);
    }
  });
});

describe('F-98b 资料归档白名单不随知识库放宽', () => {
  it('ARCHIVE_FILE_EXTENSIONS 保持 rar/zip/doc/docx/pdf/jpg 不变', () => {
    expect(ARCHIVE_FILE_EXTENSIONS).toEqual(['rar', 'zip', 'doc', 'docx', 'pdf', 'jpg']);
  });

  it('资料归档不接受 xlsx/png/txt/dwg/dxf 等新增知识库类型', () => {
    for (const extension of ['xls', 'xlsx', 'ppt', 'pptx', 'png', 'gif', 'bmp', 'txt', 'dwg', 'dxf']) {
      expect(normalizeArchiveExtension(`演示-资料（测试）.${extension}`), extension).toBeNull();
    }
  });

  it('原有资料文件头校验行为不变', () => {
    expect(archiveHeaderMatches('pdf', PDF_CONTENT)).toBe(true);
    expect(archiveHeaderMatches('pdf', Buffer.from('MZ演示（测试）', 'ascii'))).toBe(false);
  });
});