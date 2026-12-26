import { ARCHIVE_FOLDERS, isLeafArchiveFolderCode } from './archive-catalog.ts';

const folders = ARCHIVE_FOLDERS.filter((folder) => isLeafArchiveFolderCode(folder.code));
const aliases: ReadonlyArray<[RegExp, string]> = [
  [/周报/u, 'f26'], [/月报|监理期报/u, 'f27'],
  [/安全监理日志|监理安全日志|安全日志|监理日志安全/u, 'f89'],
  [/质量监理日志|质量日志|监理日志质量/u, 'f88'],
  [/进度照片|形象进度照/u, 'f21'], [/监理规划|策划方案/u, 'f22'],
  [/危大.*施工方案|专项施工方案/u, 'f209'], [/危大.*监理实施细则/u, 'f210'],
  [/危大.*专家审核/u, 'f212'], [/危大.*两级交底/u, 'f213'],
  [/危大.*巡视检查/u, 'f214'], [/危大.*旁站/u, 'f233'], [/危大.*验收/u, 'f234'],
  [/施工进度计划报审/u, 'f69'], [/施工许可证/u, 'f11'],
  [/施工组织设计审验/u, 'f64'], [/图纸会审/u, 'f14'],
  [/监理例会.*照片/u, 'f108'], [/专题会议.*照片/u, 'f112'],
];

function classify(title: string): string | null {
  const text = title.replace(/[\s（）()_-]/gu, '');
  const exact = folders.filter((folder) =>
    folder.name.length >= 4 && text.includes(folder.name.replace(/[（）()]/gu, '')));
  const longest = exact.filter((folder) => !exact.some((other) =>
    other.code !== folder.code && other.name !== folder.name && other.name.includes(folder.name)));
  if (!text.includes('台账')) {
    const matches = aliases.filter(([pattern]) => pattern.test(text));
    if (matches.length > 1) return null;
    if (text.includes('通知单')) {
      if (text.includes('安全') === text.includes('质量')) return null;
      if (text.includes('安全')) return text.includes('回复') ? 'f52' : 'f51';
      return text.includes('回复') ? 'f50' : 'f49';
    }
    if (text.includes('工作联系单')) {
      if (text.includes('施工单位')) return text.includes('回复') ? 'f59' : 'f58';
      if (text.includes('监理单位')) return text.includes('回复') ? 'f57' : 'f56';
    }
    if (matches[0]) return matches[0][1];
    if (text.includes('监理日志')) return 'f88';
    if (text.includes('监理例会')) return 'f107';
    if (text.includes('专题会议')) return 'f111';
  }
  return longest.length === 1 ? longest[0]?.code ?? null : null;
}

/** 优先识别文件名，其次只取正文开头的标题，避免被文中提到的其他资料误导。 */
export function suggestArchiveFolder(fileName: string, content: string) {
  const fromName = classify(fileName);
  const code = fromName ?? classify(content.slice(0, 200).trim().split(/\r?\n/u)[0] ?? '');
  const folder = folders.find((item) => item.code === code);
  if (!folder) return { folderCode: null, keywords: [], source: null };
  const keywords = folder.name.split(/[、（），]/u).filter((word) => word.length > 1 && word.length <= 20);
  return { folderCode: folder.code, keywords: keywords.slice(0, 3), source: fromName ? '文件名' : '正文' };
}
