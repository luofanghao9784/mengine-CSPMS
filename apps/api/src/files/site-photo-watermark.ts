import { dailyRecordSubTypeLabel } from '../data/daily-records-catalog.ts';
import { imageDimensions } from './supervision-document.ts';

export class PhotoError extends Error {}

interface PhotoStamp {
  project: string;
  author: string;
  weather: string;
  source: 'camera' | 'album';
  capturedAt: string;
  location: string;
  category: string;
  part: string;
  subject: string;
  extra: string;
}

function stampLines(info: PhotoStamp): string[] {
  const [group, type] = info.category.split('.');
  const material: Record<string, string> = { material: '材料报验', component: '构配件报验', equipment: '设备报验' };
  const category = group === 'material_inspection'
    ? material[type!]
    : dailyRecordSubTypeLabel(group!, type ?? '');
  // 顺序和显示值与电脑端 site-photos/scenes.ts 一致，原始枚举留给表单回填。
  const checkLabels: Record<string, string> = { safety: '安全类', quality: '质量类' };
  const part = info.category === 'check.special' ? checkLabels[info.part] : info.part;
  const extra = info.extra.replace(/^(\d{4}-\d\d-\d\d)T/, '$1 ');
  let fields = [part, info.subject, extra];
  if (group === 'meeting' || info.category === 'acceptance.equipment_entry') {
    fields = [info.subject, extra, part];
  } else if (info.category === 'check.migrant_worker') fields = [part, extra, info.subject];
  else if (group === 'check' || group === 'material_inspection' || info.category === 'sampling.witness') fields = [info.subject, part, extra];
  const details = info.category === 'photo' ? info.part : [category, ...fields.map((value) => {
    const text = (value ?? '').replace(/\s+/gu, ' ').trim();
    const chars = Array.from(text);
    return chars.length > 40 ? chars.slice(0, 39).join('') + '…' : text;
  })].filter(Boolean).join(' · ');
  const time = new Date(Date.parse(info.capturedAt) + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
  return [
    info.project, details,
    (info.source === 'album' ? '相册导入' : '现场拍摄') + ' · ' + info.author + ' · ' + time,
    info.source === 'camera' ? [info.location, info.weather].filter(Boolean).join(' · ') : '',
  ].filter(Boolean);
}

// 对齐电脑端 site-photos/photos.ts 的像素比例与岚云浅色水印。原图始终单独保存。
export async function markSitePhoto(bytes: Buffer, mime: string, info: PhotoStamp): Promise<Buffer> {
  const size = imageDimensions({ bytes, extension: mime === 'image/png' ? 'png' : 'jpg' });
  if (!size || size.width * size.height > 64_000_000 || Math.min(size.width, size.height) < 160) {
    throw new PhotoError('照片尺寸不符合要求，请选择短边至少 160 像素且不超过 6400 万像素的照片');
  }
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const image = await loadImage(bytes).catch(() => { throw new PhotoError('照片无法解码，请重新选择'); });
  const scale = Math.min(1, 2560 / Math.max(image.width, image.height));
  const canvas = createCanvas(Math.round(image.width * scale), Math.round(image.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const font = Math.max(8, Math.round(Math.min(canvas.width, canvas.height) / 26));
  const margin = Math.round(font * 0.85);
  const step = Math.ceil(font * 1.42);
  ctx.font = `500 ${font}px "PingFang SC", "Noto Sans CJK SC", sans-serif`;
  const rows: string[] = [];
  for (const line of stampLines(info)) {
    let row = '';
    for (const char of line) {
      if (ctx.measureText(row + char).width > canvas.width - margin * 2) {
        rows.push(row);
        row = '';
      }
      row += char;
    }
    if (row) rows.push(row);
  }
  const top = canvas.height - margin - rows.length * step;
  if (top < margin) throw new PhotoError('水印过长，请缩短部位或工作名称');
  const backdrop = ctx.createLinearGradient(0, top - step, 0, canvas.height);
  backdrop.addColorStop(0, 'transparent');
  backdrop.addColorStop(1 / (rows.length + 1), '#1f2341');
  ctx.fillStyle = backdrop;
  ctx.globalAlpha = 0.8;
  ctx.fillRect(0, top - step, canvas.width, canvas.height - top + step);
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  rows.forEach((line, index) => ctx.fillText(line, margin, top + (index + 0.5) * step));
  return canvas.encode('jpeg', 90);
}
