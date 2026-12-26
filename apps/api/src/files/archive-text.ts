import { SaxesParser } from 'saxes';
import { fromBufferPromise } from 'yauzl';
import type { StagedArchiveFile } from './storage.ts';

const MAX_XML_BYTES = 16 * 1024 * 1024;
const MAX_INPUT_BYTES = 24 * 1024 * 1024;
const MAX_CHARS = 1_000_000;
const MAX_PAGES = 300;

export function indexText(value: string): string {
  return value.replaceAll('\u0000', '').trim().slice(0, MAX_CHARS);
}

async function officeText(buffer: Buffer, spreadsheet: boolean): Promise<string> {
  const zip = await fromBufferPromise(buffer, { lazyEntries: true });
  const lines: string[] = [];
  let length = 0;
  let budget = MAX_XML_BYTES;
  const shared: string[] = [];
  try {
    if (zip.entryCount > 4096) return '';
    const entries = [];
    for await (const entry of zip.eachEntry()) {
      if (spreadsheet ? /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/u.test(entry.fileName)
        : entry.fileName === 'word/document.xml') entries.push(entry);
    }
    // 先读共享字符串表。只读取正文与单元格值，不解析外链、宏或公式。
    entries.sort((a, b) => a.fileName.localeCompare(b.fileName, 'en', { numeric: true }));
    for (const entry of entries) {
      if (entry.uncompressedSize > budget || entry.isEncrypted()) break;
      budget -= entry.uncompressedSize;
      const strings = entry.fileName === 'xl/sharedStrings.xml';
      const stream = await zip.openReadStreamPromise(entry);
      stream.setEncoding('utf8');
      const parser = new SaxesParser({ xmlns: true });
      let cell = '';
      let line = '';
      let reading = false;
      let reference = false;
      parser.on('doctype', () => { throw new Error('文档类型声明不受支持'); });
      parser.on('opentag', (tag) => {
        if (tag.local === 'c') reference = tag.attributes['t']?.value === 's';
        if (tag.local === 't' || (spreadsheet && tag.local === 'v')) reading = true;
        if (tag.local === 'br' || tag.local === 'tab') cell += ' ';
      });
      parser.on('text', (text) => { if (reading) cell += text; });
      parser.on('closetag', (tag) => {
        const local = tag.local;
        if (local === 't' || local === 'v') reading = false;
        if (length >= MAX_CHARS) return;
        if (strings && local === 'si') {
          shared.push(cell);
          cell = '';
        } else if (spreadsheet && local === 'c') {
          const text = reference ? shared[Number(cell)] ?? '' : cell;
          if (line.length + text.length > MAX_CHARS) throw new Error('单行文本过长');
          line += text + '\t';
          cell = '';
        } else if (spreadsheet ? local === 'row' : local === 'p') {
          const text = (spreadsheet ? line : cell).trimEnd();
          if (text) {
            lines.push(text.slice(0, MAX_CHARS - length));
            length += text.length + 1;
          }
          line = '';
          cell = '';
        }
      });
      for await (const chunk of stream) {
        parser.write(String(chunk));
        if (length >= MAX_CHARS) return indexText(lines.join('\n'));
      }
      parser.close();
    }
    return indexText(lines.join('\n'));
  } finally {
    zip.close();
  }
}

async function pdfText(buffer: Buffer): Promise<string> {
  const { getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buffer), { verbosity: 0 });
  const pages: string[] = [];
  let length = 0;
  try {
    for (let number = 1; number <= Math.min(pdf.numPages, MAX_PAGES) && length < MAX_CHARS; number++) {
      const page = await pdf.getPage(number);
      const data = await page.getTextContent();
      const text = data.items.map((item) => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '').join('');
      pages.push(text);
      length += text.length;
      page.cleanup();
    }
    return indexText(pages.join('\n'));
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/** 不可解析、加密及扫描文件仍能按名称和关键词查找，正文为空时不提供文字预览。 */
export async function archiveText(
  extension: string, size: number, read: () => Promise<Buffer>,
): Promise<string> {
  if (!['docx', 'xlsx', 'pdf'].includes(extension) || size > MAX_INPUT_BYTES) return '';
  const buffer = await read();
  try {
    return extension === 'pdf' ? await pdfText(buffer) : await officeText(buffer, extension === 'xlsx');
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return '';
  }
}

export function stagedText(extension: string, file: StagedArchiveFile): Promise<string> {
  return archiveText(extension, file.sizeBytes, () => file.readHead(file.sizeBytes));
}
