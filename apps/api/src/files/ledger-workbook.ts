import type { Readable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { buffer } from 'node:stream/consumers';
import { fromBufferPromise } from 'yauzl';
import { ZipFile } from 'yazl';

import type { ArchiveTable, PaymentOpening } from '../data/ledger-archive.ts';
import type { LedgerCell } from '../data/ledger-fields.ts';
import type { LedgerDefinition } from '../data/ledgers.ts';
import { addLedgerDrawings, readLedgerImage, type LedgerPicture } from './ledger-images.ts';
import { FileTooLargeError } from './storage.ts';
import { officeText } from './supervision-document.ts';

type Code = LedgerDefinition['code'];

// 只处理仓库内的固定模板，保留表头、字体、列宽及其他工作表。
const firstDetail: Partial<Record<Code, number>> = {
  technical_documents: 3, contract: 3,
  material_entry: 5, witness_sampling: 5, contractor_qualification: 6, equipment: 5,
  progress_payment: 5, investment_advice: 5, weather: 8,
};
// 仅转换原件明细中按文本存放的列，不改变查询值和公式。
const textColumns: Partial<Record<Code, string[]>> = {
  hazard_inspection: ['A', 'B'], hazard_side_station: ['A', 'B'],
  contact_sheet: ['A'], side_station: ['A'], check: ['A'],
  material_entry: ['A', 'F'], witness_sampling: ['A', 'E'],
  personnel_qualification: ['A'], equipment: ['A', 'D'],
  technical_documents: ['A'], construction_plan_review: ['A'],
  progress_payment: ['E'], investment_advice: ['C'], design_change: ['A'],
};
const footers = new Set<Code>([
  'contact_sheet', 'check', 'meeting', 'personnel_qualification', 'equipment',
  'supervision_plans', 'progress_payment', 'design_change', 'weather',
]);

function column(index: number): string {
  return String.fromCharCode(65 + index);
}

function cell(ref: string, style: string, value: LedgerCell, formula?: string): string {
  const start = '<c r="' + ref + '" s="' + style + '"';
  if (formula) return start + '><f>' + officeText(formula) + '</f></c>';
  if (value === '') return start + '/>';
  if (typeof value === 'number') return start + '><v>' + value + '</v></c>';
  return start + ' t="inlineStr"><is><t xml:space="preserve">' + officeText(value) + '</t></is></c>';
}

function put(row: string, ref: string, value: LedgerCell): string {
  const target = new RegExp('<c r="' + ref + '" s="(\\d+)"\\s*/>', 'u');
  if (!target.test(row)) throw new Error('模板缺少填充位置 ' + ref);
  return row.replace(target, (_, style: string) => cell(ref, style, value));
}

// 起始日之前的审批数据作为期初金额，表内只引用本合同的可见明细。
function paymentFormulas(row: number, current: readonly LedgerCell[], previous: number, opening: PaymentOpening) {
  const cumulative = (total: string, col: string, initial: string) => {
    if (previous) return total + previous + '+' + col + row;
    return Number(initial) === 0 ? col + row : initial + '+' + col + row;
  };
  const formulas: Record<string, string> = {
    J: cumulative('J', 'I', opening.completed),
    M: cumulative('M', 'K', opening.payable),
    N: cumulative('N', 'L', opening.paid),
    O: 'IF(C' + row + '=0,"",N' + row + '/C' + row + '*100)',
  };
  if (current[8] !== '' && current[10] === '') formulas['K'] = 'I' + row + '*D' + row;
  return formulas;
}

export class LedgerCapacityError extends Error {}

type Media = Map<string, Pick<LedgerPicture, 'file' | 'width' | 'height'>>;

function fillSheet(xml: string, code: Code, table: ArchiveTable, projectId: string, media: Media) {
  const hyperlinks: string[] = [];
  const relationships: string[] = [];
  const origin = new URL(process.env['LEDGER_WEB_ORIGIN'] || 'http://127.0.0.1:5173');
  if (!['http:', 'https:'].includes(origin.protocol)) throw new Error('台账系统地址无效');
  const base = origin.origin + '/projects/' + projectId + '/ledger#files=';
  const first = firstDetail[code] ?? 4;
  const original = new Map<number, string>();
  for (const match of xml.matchAll(/<row r="(\d+)"[^>]*>.*?<\/row>/gsu)) {
    original.set(Number(match[1]), match[0]);
  }
  const last = Math.max(...original.keys());
  const footer = footers.has(code) ? last : 0;
  const templateRow = (n: number) => {
    const row = original.get(n);
    if (!row) throw new Error('台账模板缺少第 ' + n + ' 行');
    return row;
  };
  if (first !== 3) {
    const target = ['contractor_qualification', 'schedule_claim', 'cost_claim'].includes(code) ? 'B2'
      : ['material_entry', 'witness_sampling'].includes(code) ? 'D2' : 'C2';
    original.set(2, put(templateRow(2), target, table.projectName));
  }
  if (code === 'weather') {
    const days = table.rows.filter((row) => row[5] === 1).length;
    original.set(3, put(templateRow(3), 'C3', table.total + '天'));
    original.set(4, put(templateRow(4), 'C4', days + '天'));
    original.set(last, put(templateRow(last), 'F35', days));
  }

  const header = first === 3 ? 2 : code === 'weather' ? 7 : 3;
  // 窄列的中文列名可能折成三行，保留原模板中更高的表头。
  original.set(header, templateRow(header).replace(/ ht="([\d.]+)"/u,
    (_, height: string) => ' ht="' + Math.max(60, Number(height)) + '"'));
  const width = [...templateRow(header).matchAll(/<c r="[A-Z]+\d+"[^>]*t="inlineStr"/gu)].length;
  const example = original.has(first) && first !== footer ? templateRow(first) : templateRow(header);
  const styles = new Map<string, string>();
  for (const match of example.matchAll(/<c r="([A-Z]+)\d+" s="(\d+)"/gu)) {
    styles.set(match[1]!, match[2]!);
  }
  const widths = Array<number>(width).fill(10);
  for (const match of xml.matchAll(/<col width="([\d.]+)"[^>]+min="(\d+)" max="(\d+)"/gu)) {
    widths.fill(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  }
  // 图、文分行。同一条记录的检查、整改等栏目各自排布，不合并不同记录。
  const split = code === 'side_station' ? 8 : code === 'personnel_qualification' ? 2 : -1;
  const pictures: LedgerPicture[] = [];
  const output = [...original].filter(([num]) => num < first).map(([, row]) => row);
  const merges: string[] = [];
  let next = first;
  let previousPayment = 0;
  for (const [index, values] of table.rows.entries()) {
    if (values.length !== width) throw new Error('台账模板列数不一致：' + code);
    const payment = table.payments?.[index];
    if (payment && table.payments?.[index - 1]?.contract !== payment.contract) previousPayment = 0;
    const formulas = payment ? paymentFormulas(next, values, previousPayment, payment) : {};
    if (payment) previousPayment = next;
    const columns = values.map((value, col) => {
      const links = table.links?.[index]?.[column(col)] ?? [];
      const files = links.filter(file => !file.imageKey);
      const photos = links.filter(file => file.imageKey);
      const lines = value === '' && photos.length ? [] : col === split ? String(value).split('\n') : [value];
      return { files, photos, lines, count: lines.length + photos.length };
    });
    const count = Math.max(...columns.map(item => item.count));
    if (next + count - 1 + (footer ? 1 : 0) > 1_048_576) throw new LedgerCapacityError();
    if (count > 1) {
      for (const [col, item] of columns.entries()) {
        if (item.count === 1 && !item.photos.length) {
          merges.push(column(col) + next + ':' + column(col) + (next + count - 1));
        }
      }
    }
    for (let line = 0; line < count; line++) {
      let lines = 1;
      const rowPictures: LedgerPicture[] = [];
      const cells = columns.map((item, j) => {
        const letter = column(j);
        const text = item.lines[line] ?? '';
        const photo = item.photos[line - item.lines.length];
        if (photo) {
          const image = media.get(photo.id)!;
          rowPictures.push({ ...image, row: next, col: j, columnWidth: widths[j]!, rowHeight: 0 });
        }
        if (typeof text === 'string' && text) {
          const capacity = Math.max(1, Math.floor(widths[j]! * 0.85));
          const wrapped = text.split('\n').reduce((sum, segment) => {
            const length = segment.replace(/[\u0100-\u{10FFFF}]/gu, 'xx').length;
            return sum + Math.max(1, Math.ceil(length / capacity));
          }, 0);
          lines = Math.max(lines, wrapped);
        }
        if (item.files.length && text !== '') {
          const fileIndex = line - (item.lines.length - item.files.length);
          const files = j !== split ? item.files : item.files.filter((_, i) => i === fileIndex);
          if (files.length) {
            const refs = files.map(({ id, kind, event, name }) => ({ id, kind, event, name }));
            const target = base + Buffer.from(JSON.stringify(refs)).toString('base64url');
            const rid = 'rId' + (relationships.length + 1);
            relationships.push('<Relationship Id="' + rid + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="' + officeText(target) + '" TargetMode="External"/>');
            hyperlinks.push('<hyperlink ref="' + letter + next + '" r:id="' + rid + '" tooltip="登录系统查看关联文件"/>');
          }
        }
        const outputValue = typeof text === 'number' && textColumns[code]?.includes(letter) ? String(text) : text;
        return cell(letter + next, styles.get(letter) ?? '0', outputValue, line === 0 ? formulas[letter] : undefined);
      });
      const height = Math.min(408, Math.max(rowPictures.length ? 138 : 26, lines * 21 + 5));
      for (const picture of rowPictures) pictures.push({ ...picture, rowHeight: height });
      output.push('<row r="' + next + '" ht="' + height + '" customHeight="1">' + cells.join('') + '</row>');
      next++;
    }
  }
  const end = next - 1;
  if (footer) {
    output.push(templateRow(footer).replace(/(<(?:row|c) r="[A-Z]*)\d+"/gu, (_, prefix: string) => prefix + next + '"'));
  }
  // 人员资格台账的表头还包含单格合并标记，按模板原样保留。
  for (const match of xml.matchAll(/<mergeCell ref="([A-Z]+)(\d+)"\/>/gu)) {
    if (Number(match[2]) < first) merges.push(match[1]! + match[2]);
  }
  for (const match of xml.matchAll(/<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"\/>/gu)) {
    if (Number(match[4]) < first) merges.push(match[1]! + match[2] + ':' + match[3] + match[4]);
    if (Number(match[2]) === footer) merges.push(match[1]! + next + ':' + match[3] + next);
  }
  const ranges = merges.map((ref) => '<mergeCell ref="' + ref + '"/>').join('');
  let sheet = xml
    // 打印时所有列保持同页，长表只沿行方向分页。
    .replace('<pageSetUpPr/>', '<pageSetUpPr fitToPage="1"/>')
    .replace('</worksheet>', '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>')
    .replace(/<dimension ref="[^"]+"\/>/u, '<dimension ref="A1:' + column(width - 1) + (footer ? next : end) + '"/>')
    .replace(/<autoFilter ref="([A-Z]+\d+:[A-Z]+)\d+"/u, (_, ref: string) => '<autoFilter ref="' + ref + end + '"')
    .replace(/<mergeCells .*?<\/mergeCells>/su, '<mergeCells count="' + merges.length + '">' + ranges + '</mergeCells>')
    .replace(/<sheetData>.*?<\/sheetData>/su, () => '<sheetData>' + output.join('') + '</sheetData>');
  if (hyperlinks.length) {
    const tag = '<hyperlinks xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + hyperlinks.join('') + '</hyperlinks>';
    sheet = sheet.replace(/<pageMargins|<\/worksheet>/u, (match) => tag + match);
  }
  if (pictures.length) {
    const id = 'rId' + (relationships.length + 1);
    const ns = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    relationships.push(`<Relationship Id="${id}" Type="${ns}/drawing" Target="../drawings/drawing1.xml"/>`);
    sheet = sheet.replace('</worksheet>', `<drawing xmlns:r="${ns}" r:id="${id}"/></worksheet>`);
  }
  return { sheet, end, relationships, pictures };
}

export async function ledgerWorkbook(
  code: Code, table: ArchiveTable, projectId: string, storage: { fileStorageDir: string; fileMaxBytes: number },
) {
  const file = new URL('../../templates/ledgers/' + code + '.xlsx', import.meta.url);
  const template = await fromBufferPromise(await readFile(file), { lazyEntries: true });
  const zip = new ZipFile();
  try {
    const parts = new Map<string, Buffer>();
    for await (const entry of template.eachEntry()) {
      parts.set(entry.fileName, await buffer(await template.openReadStreamPromise(entry)));
    }
    const sheetPath = 'xl/worksheets/sheet1.xml';
    const media: Media = new Map();
    let bytes = 0;
    for (const row of table.links ?? []) {
      for (const files of Object.values(row)) {
        for (const attachment of files) {
          if (!attachment.imageKey || media.has(attachment.id)) continue;
          const image = await readLedgerImage(storage.fileStorageDir, attachment.imageKey);
          bytes += image.bytes.length;
          if (bytes > storage.fileMaxBytes) throw new FileTooLargeError();
          const file = 'photo' + (media.size + 1) + '.' + image.extension;
          parts.set('xl/media/' + file, image.bytes);
          media.set(attachment.id, { file, width: image.width, height: image.height });
        }
      }
    }
    const { sheet, end, relationships, pictures } = fillSheet(parts.get(sheetPath)!.toString(), code, table, projectId, media);
    if (pictures.length) addLedgerDrawings(parts, pictures);
    if (relationships.length) {
      parts.set('xl/worksheets/_rels/sheet1.xml.rels', Buffer.from(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + relationships.join('') + '</Relationships>',
      ));
    }
    parts.set(sheetPath, Buffer.from(sheet));
    const book = parts.get('xl/workbook.xml')!.toString().replace(/(\$[A-Z]+\$\d+:\$[A-Z]+\$)\d+(?=<\/definedName>)/gu,
      (_, prefix: string) => prefix + end);
    parts.set('xl/workbook.xml', Buffer.from(book));
    // 固定压缩条目时间，让同一份台账的摘要只随内容变化。
    const mtime = new Date(2000, 0, 1);
    for (const [name, data] of parts) zip.addBuffer(data, name, { mtime });
    zip.end();
    return zip.outputStream as unknown as Readable;
  } finally {
    template.close();
  }
}
