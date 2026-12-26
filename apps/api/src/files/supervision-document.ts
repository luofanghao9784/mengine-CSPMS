import type { Formatting } from '../data/formatting.ts';
import type { Readable } from 'node:stream';
import { ZipFile } from 'yazl';

export interface DocumentSection {
  readonly title: string;
  readonly byline: string;
  readonly formatting?: Formatting;
  readonly fields: readonly (readonly [string, string])[];
}

/** OOXML 中的业务文字只写入文本节点，保留换行并过滤 XML 禁用字符。 */
export function officeText(value: string): string {
  return value.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
}

function paragraph(text: string, size: number, color: string, bold = false, center = false, keepNext = false, ranges: Formatting[string] = [], dailyLog = false): string {
  function run(value: string, style?: Formatting[string][number]): string {
    const lines = officeText(value).split(/\r?\n/u).map((line) =>
      `<w:t xml:space="preserve">${line}</w:t>`).join('<w:br/>');
    return `<w:r><w:rPr><w:rFonts w:ascii="${dailyLog ? '宋体' : 'Calibri'}" w:eastAsia="宋体"/>
      ${bold || style?.bold ? '<w:b/>' : ''}${style?.italic ? '<w:i/>' : ''}
      ${style?.underline ? '<w:u w:val="single"/>' : ''}${style?.strike ? '<w:strike/>' : ''}
      <w:color w:val="${color}"/><w:sz w:val="${size}"/></w:rPr>${lines}</w:r>`;
  }
  let runs = '';
  let offset = 0;
  for (const range of ranges) {
    if (range.from > offset) runs += run(text.slice(offset, range.from));
    runs += run(text.slice(range.from, range.to), range);
    offset = range.to;
  }
  if (offset < text.length || !ranges.length) runs += run(text.slice(offset));
  const spacing = dailyLog
    ? `<w:spacing w:before="0" w:after="0" w:line="${size === 32 ? 480 : 360}" w:lineRule="atLeast"/>`
    : '<w:spacing w:before="65" w:after="65" w:line="310" w:lineRule="auto"/>';
  // 表格内使用段内不分页，避免 ONLYOFFICE 把整行连同下一栏一起移到新页。
  const pagination = dailyLog && size === 24 ? '<w:keepLines/>' : '<w:keepNext/>';
  return `<w:p><w:pPr>${keepNext ? pagination : ''}
    ${spacing}
    ${center ? '<w:jc w:val="center"/>' : ''}</w:pPr>${runs}</w:p>`;
}

function fieldRow([label, value]: readonly [string, string], ranges?: Formatting[string]): string {
  return `<w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcW w:w="2700" w:type="dxa"/><w:shd w:fill="EFF4F8"/></w:tcPr>
    ${paragraph(label, 20, '264564', true)}</w:tc>
    <w:tc><w:tcPr><w:tcW w:w="6700" w:type="dxa"/></w:tcPr>
    ${paragraph(value || '—', 21, '182F41', false, false, false, ranges)}</w:tc></w:tr>`;
}

export interface LogSignature {
  bytes: Buffer;
  extension: 'png' | 'jpg';
}

export function imageDimensions({ bytes, extension }: LogSignature) {
  let width = 0;
  let height = 0;
  if (extension === 'png' && bytes.length >= 24 && bytes.toString('ascii', 12, 16) === 'IHDR') {
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
  } else if (extension === 'jpg') {
    // 跳过 EXIF 等段，在 JPEG 帧头读取尺寸。
    let pos = 2;
    while (pos + 9 <= bytes.length && bytes[pos] === 0xff) {
      const marker = bytes[pos + 1];
      const length = bytes.readUInt16BE(pos + 2);
      if (length < 2 || pos + 2 + length > bytes.length || marker === 0xda) break;
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        height = bytes.readUInt16BE(pos + 5);
        width = bytes.readUInt16BE(pos + 7);
        break;
      }
      pos += 2 + length;
    }
  }
  return width && height ? { width, height } : undefined;
}

// 立达签名宽 1.2 英寸，高度按原图比例计算。竖长图限制高度，避免挤出签名栏。
function signatureExtent(image: LogSignature): string | undefined {
  const size = imageDimensions(image);
  if (!size || size.width * size.height > 16_000_000) return undefined;
  const { width, height } = size;
  const scale = Math.min(1097280 / width, 1097280 / height);
  return `cx="${Math.round(width * scale)}" cy="${Math.round(height * scale)}"`;
}

export interface DailyLogLayout {
  writerImages?: LogSignature[];
  approverImages?: LogSignature[];
  safety: boolean;
  weather: string | null;
  wind: string | null;
  high: string | null;
  low: string | null;
  entries: readonly { group: string; type: string; writer: string; approver: string | null; section: DocumentSection }[];
}

function dailyLogBody(project: string, day: string, log: DailyLogLayout): string {
  const { safety, entries } = log;
  function cell(width: number, span: number, body: string): string {
    const merge = span > 1 ? `<w:gridSpan w:val="${span}"/>` : '';
    return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${merge}<w:vAlign w:val="center"/></w:tcPr>${body}</w:tc>`;
  }
  function row(height: number, cells: string, together = false): string {
    const size = height ? `<w:trPr>${together ? '<w:cantSplit/>' : ''}<w:trHeight w:val="${height}"/></w:trPr>` : '';
    return `<w:tr>${size}${cells}</w:tr>`;
  }
  function table(widths: number[], rows: string, bordered: boolean): string {
    const grid = widths.map(width => `<w:gridCol w:w="${width}"/>`).join('');
    const edges = ['top', 'left', 'right', 'bottom', 'insideH', 'insideV']
      .map(edge => `<w:${edge} w:val="single" w:sz="4" w:color="000000"/>`).join('');
    const borders = bordered ? `<w:tblBorders>${edges}</w:tblBorders>` : '';
    const width = widths.reduce((sum, value) => sum + value, 0);
    return `<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/><w:jc w:val="center"/>${borders}<w:tblLayout w:type="fixed"/></w:tblPr>
      <w:tblGrid>${grid}</w:tblGrid>${rows}</w:tbl>`;
  }
  const text = (value: string, center = false) => paragraph(value, 24, '000000', false, center, false, [], true);
  const content = { site: '', progress: '', work: '', issues: '', other: '' };
  for (const { group, type, section } of entries) {
    let area: keyof typeof content = 'work';
    if (group === 'construction') area = type === 'progress' ? 'progress' : 'site';
    else if (group === 'document') area = 'issues';
    else if (!safety && ['meeting', 'other', 'payment_claim'].includes(group)) area = 'other';
    const groups = new Map<keyof typeof content, { text: string; ranges: Formatting[string] }>();
    for (const [label, value] of section.fields) {
      const issue = ['存在问题及处理情况', '发现的问题及处理情况', '整改要求', '提醒时间设置'].includes(label);
      const target = (group === 'inspection' || group === 'side_station') && issue ? 'issues' : area;
      const block = groups.get(target) ?? { text: '', ranges: [] };
      if (block.text) block.text += '；';
      block.text += label + '：';
      const offset = block.text.length;
      for (const range of section.formatting?.[label] ?? []) {
        block.ranges.push({ ...range, from: range.from + offset, to: range.to + offset });
      }
      block.text += /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(value) ? value.replace('T', ' ') : value;
      groups.set(target, block);
    }
    const heading = paragraph(section.title + '　' + section.byline, 24, '000000', false, false, true, [], true);
    if (!groups.size) content[area] += text(section.title + '　' + section.byline);
    for (const [target, block] of groups) {
      content[target] += heading + paragraph(block.text, 24, '000000', false, false, false, block.ranges, true);
    }
  }
  const [year, month, date] = day.split('-');
  const title = safety ? '监理日志（安全）' : '监理日志';
  const heading = table([8306], row(0, cell(8306, 1, text('工程名称：' + project))), false);
  const weather = text(`天气：${log.weather ?? (safety ? '　　　' : '　　　　')}　最高温度：${log.high ?? ''}℃`) +
    text(`风力：${log.wind ?? (safety ? '' : '　')}　最低温度：${log.low ?? ''}℃`);
  let rows = row(475, cell(1018, 1, text('日期', true)) +
    cell(2340, 1, text(`${year}年${month}月${date}日`, true)) +
    cell(1268, 1, text('天气情况', true)) + cell(4628, 2, weather));
  const full = (height: number, label: string, body: string) => row(height, cell(9254, 5, paragraph(label, 24, '000000', false, false, Boolean(body), [], true) + (body || '<w:p/>')));
  if (safety) {
    rows += full(501, '施工现场安全生产状况：包括现场安全状况、安全管理人员到岗、安全技术交底等情况', content.site + content.progress);
    rows += full(4106, '安全生产管理的监理工作情况：包括关于安全的审查审核、巡视检查、旁站、验收、检查、会议等情况', content.work);
    rows += full(501, '发现安全隐患或问题处理情况：包括签发工作联系单、监理通知单或工程暂停令等情况', content.issues);
  } else {
    rows += row(475, cell(1018, 1, text('施工环境情况', true)) +
      cell(8236, 4, text('记录自然环境、社会环境等对施工的影响情况') + (content.site || '<w:p/>')));
    rows += full(501, '工程施工进展情况:包括施工部位、形象进度、管理人员到岗、劳动力、机械设备使用等情况', content.progress);
    rows += full(939, '监理工作情况:包括巡视检查、旁站、报验记录、见证取样和平行检验、审查审核、质量验收等', content.work);
    rows += full(501, '存在问题及处理情况：', content.issues);
    rows += full(501, '其他有关事项：应包括各种会议情况，各方人员变动情况、外部检查情况，工作联系单、监理通知单等情况', content.other);
  }
  const writers = [...new Set(entries.map(item => item.writer))].join('、');
  const approvers = [...new Set(entries.map(item => item.approver).filter(Boolean))].join('、');
  let imageId = 1;
  function signedCell(label: string, images: LogSignature[] = []) {
    if (!images.length) return text(label);
    const drawings = images.map(image => {
      const id = ++imageId;
      const ns = 'http://schemas.openxmlformats.org/drawingml/2006/';
      const extent = signatureExtent(image);
      if (!extent) return '';
      return `<w:r><w:drawing xmlns:wp="${ns}wordprocessingDrawing" xmlns:a="${ns}main" xmlns:pic="${ns}picture">
        <wp:inline><wp:extent ${extent}/><wp:docPr id="${id}" name="签名${id}"/>
          <a:graphic><a:graphicData uri="${ns}picture"><pic:pic>
            <pic:nvPicPr><pic:cNvPr id="${id}" name="签名${id}"/><pic:cNvPicPr/></pic:nvPicPr>
            <pic:blipFill><a:blip r:embed="rId${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
            <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${extent}/></a:xfrm>
              <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
          </pic:pic></a:graphicData></a:graphic>
        </wp:inline></w:drawing></w:r>`;
    });
    return text(label) + '<w:p>' + drawings.join('') + '</w:p>';
  }
  rows += row(954, cell(4703, 4, signedCell('记录人（专业监理工程师）: ' + writers, log.writerImages)) +
    cell(4551, 1, signedCell('总监理工程师：' + approvers, log.approverImages)), true);
  return paragraph(title, 32, '000000', true, true, true, [], true) + heading +
    '<w:p><w:pPr><w:spacing w:line="20" w:lineRule="exact"/></w:pPr></w:p>' +
    table([1018, 2340, 1268, 77, 4551], rows, true);
}

export function supervisionDocument(
  title: string,
  projectName: string,
  period: string,
  sections: readonly DocumentSection[],
  log?: DailyLogLayout,
): Readable {
  const border = ['top', 'left', 'right', 'bottom', 'insideH', 'insideV']
    .map((edge) => `<w:${edge} w:val="single" w:sz="4" w:color="BDCBD8"/>`).join('');
  const layout = log && {
    ...log,
    writerImages: (log.writerImages ?? []).filter(signatureExtent),
    approverImages: (log.approverImages ?? []).filter(signatureExtent),
  };
  const body = layout ? dailyLogBody(projectName, period, layout) : sections.map((section) => `
    ${section.title === title ? '' : paragraph(section.title, 25, '173F65', true, false, true)}
    ${paragraph(section.byline, 19, '485E70', false, false, true)}
    <w:tbl><w:tblPr><w:tblW w:w="9400" w:type="dxa"/><w:jc w:val="center"/>
      <w:tblBorders>${border}</w:tblBorders>
      <w:tblCellMar><w:left w:w="125" w:type="dxa"/><w:right w:w="125" w:type="dxa"/></w:tblCellMar>
    </w:tblPr>
      <w:tblGrid><w:gridCol w:w="2700"/><w:gridCol w:w="6700"/></w:tblGrid>
      ${section.fields.map((field) => fieldRow(field, section.formatting?.[field[0]])).join('')}
    </w:tbl><w:p/>`).join('');
  const zip = new ZipFile();
  const images = [...(layout?.writerImages ?? []), ...(layout?.approverImages ?? [])];
  const media = images.map(({ bytes, extension }, index) => {
    const path = 'media/signature' + (index + 2) + '.' + extension;
    zip.addBuffer(bytes, 'word/' + path);
    return path;
  });
  zip.addBuffer(Buffer.from(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="png" ContentType="image/png"/>
    <Default Extension="jpg" ContentType="image/jpeg"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/word/footer1.xml"
      ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
    <Override PartName="/word/document.xml"
      ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  </Types>`), '[Content_Types].xml');
  zip.addBuffer(Buffer.from(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
    <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument"
      Target="word/document.xml"/>
  </Relationships>`), '_rels/.rels');
  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const relations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  zip.addBuffer(Buffer.from(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
    ${media.map((path, i) => `<Relationship Id="rId${i + 2}" Type="${relations}/image" Target="${path}"/>`).join('')}
    <Relationship Id="rId1" Type="${relations}/footer" Target="footer1.xml"/>
  </Relationships>`), 'word/_rels/document.xml.rels');
  zip.addBuffer(Buffer.from(`<w:ftr xmlns:w="${word}">
    <w:p><w:pPr><w:jc w:val="center"/></w:pPr>
      <w:fldSimple w:instr="PAGE"/><w:r><w:t xml:space="preserve"> / </w:t></w:r><w:fldSimple w:instr="NUMPAGES"/>
    </w:p>
  </w:ftr>`), 'word/footer1.xml');
  zip.addBuffer(Buffer.from(`<w:document xmlns:w="${word}" xmlns:r="${relations}">
    <w:body>${log ? '' : paragraph(title, 36, '173F65', true, true)}
    ${log ? '' : paragraph(projectName, 24, '253E56', false, true)}
    ${log ? '' : paragraph(period, 21, '485E70', false, true)}
    ${body}
    <w:sectPr><w:footerReference w:type="default" r:id="rId1"/>
      <w:pgSz w:w="11906" w:h="16838"/>
      ${log ? '<w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="851" w:footer="992" w:gutter="0"/>' :
        '<w:pgMar w:top="1200" w:bottom="1200" w:left="1253" w:right="1253" w:footer="570"/>'}
    </w:sectPr></w:body></w:document>`), 'word/document.xml');
  const output = zip.outputStream as unknown as Readable;
  zip.on('error', (error) => output.destroy(error));
  zip.end();
  return output;
}
