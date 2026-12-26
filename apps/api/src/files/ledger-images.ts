import { eventImageHeaderMatches } from './event-attachment-types.ts';
import { readStoredFile } from './storage.ts';
import { imageDimensions } from './supervision-document.ts';

const drawing = 'http://schemas.openxmlformats.org/drawingml/2006';
const relations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

export class LedgerImageError extends Error {
  constructor() {
    super('台账照片无法读取，请检查来源记录的照片后重新生成');
  }
}

// 只读取记录或事件实际挂接的图片。水印相机的原图不参与台账导出。
export async function readLedgerImage(directory: string, key: string) {
  const bytes = await readStoredFile(directory, key).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new LedgerImageError();
    throw error;
  });
  const extension = eventImageHeaderMatches('jpg', bytes) ? 'jpg' : 'png';
  if (!eventImageHeaderMatches(extension, bytes)) throw new LedgerImageError();
  const size = imageDimensions({ bytes, extension });
  if (!size || size.width * size.height > 64_000_000) throw new LedgerImageError();

  // 小图直接复用。大图按比例生成打印用副本，避免整本台账随原片大小膨胀。
  if (bytes.length < 240 * 1024 && Math.max(size.width, size.height) <= 2560) {
    return { ...size, bytes, extension };
  }
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const image = await loadImage(bytes).catch(() => { throw new LedgerImageError(); });
  const scale = Math.min(1, 1280 / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = 'white';
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  return { width, height, bytes: await canvas.encode('jpeg', 87), extension: 'jpg' };
}

export interface LedgerPicture {
  row: number;
  col: number;
  file: string;
  width: number;
  height: number;
  columnWidth: number;
  rowHeight: number;
}

export function addLedgerDrawings(parts: Map<string, Buffer>, pictures: LedgerPicture[]) {
  const images: string[] = [];
  const anchors = pictures.map((picture, index) => {
    const id = index + 1;
    // Excel 列宽为字符数，行高为磅，DrawingML 坐标为 EMU。
    const width = Math.round(picture.columnWidth * 7);
    const height = Math.round(picture.rowHeight * 4 / 3);
    const scale = Math.min((width - 12) / picture.width, (height - 12) / picture.height);
    const cx = Math.round(picture.width * scale * 9525);
    const cy = Math.round(picture.height * scale * 9525);
    const left = Math.round((width * 9525 - cx) / 2);
    const top = Math.round((height * 9525 - cy) / 2);
    images.push(`<Relationship Id="rId${id}" Type="${relations}/image" Target="../media/${picture.file}"/>`);
    return `<xdr:oneCellAnchor>
      <xdr:from><xdr:col>${picture.col}</xdr:col><xdr:colOff>${left}</xdr:colOff><xdr:row>${picture.row - 1}</xdr:row><xdr:rowOff>${top}</xdr:rowOff></xdr:from>
      <xdr:ext cx="${cx}" cy="${cy}"/>
      <xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${id}" name="台账照片 ${id}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>
        <xdr:blipFill><a:blip r:embed="rId${id}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>
        <xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic>
      <xdr:clientData/>
    </xdr:oneCellAnchor>`;
  });
  parts.set('xl/drawings/drawing1.xml', Buffer.from(
    `<xdr:wsDr xmlns:xdr="${drawing}/spreadsheetDrawing" xmlns:a="${drawing}/main" xmlns:r="${relations}">${anchors.join('')}</xdr:wsDr>`,
  ));
  parts.set('xl/drawings/_rels/drawing1.xml.rels', Buffer.from(
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + images.join('') + '</Relationships>',
  ));
  const types = parts.get('[Content_Types].xml')!.toString()
    .replace('<Override ', '<Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="png" ContentType="image/png"/><Override ')
    .replace('</Types>', '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/></Types>');
  parts.set('[Content_Types].xml', Buffer.from(types));
}
