/**
 * 危大工程附件上传项与归档目录映射（F-50，按立达弹窗 7 个上传项）。
 *
 * 前 5 项立达上传时带目标目录 id，归档到 F-48 立达目录树的叶子目录；
 * 「业主审核上传」「危大工程结论」立达代码没有给目录，口径未获取，显示「待接入」并禁用。
 * 附件是我方资料域的项目文件，公开方式固定为「内部」（我方口径，立达口径未获取）。
 */

export interface HazardUploadItemDef {
  readonly key: string;
  readonly label: string;
  /** 归档目录代码；`null` 表示立达目录未获取、暂不开放。 */
  readonly folderCode: string | null;
}

export const HAZARD_UPLOAD_ITEMS: readonly HazardUploadItemDef[] = [
  { key: 'construction_plan', label: '专项施工方案上传', folderCode: 'f209' },
  { key: 'supervision_implementation_rules', label: '监理实施细则上传', folderCode: 'f210' },
  { key: 'supervision_review_comments', label: '监理审核意见上传', folderCode: 'f211' },
  { key: 'super_danger_review_conclusion', label: '超危大审查结论上传', folderCode: 'f212' },
  { key: 'expert_review', label: '专家论证意见', folderCode: 'f212' },
  {
    key: 'owner_review',
    label: '业主审核上传',
    // 立达口径未获取：立达代码没有给归档目录。
    folderCode: null,
  },
  {
    key: 'conclusion_of_the_critical_review',
    label: '危大工程结论',
    // 立达口径未获取：立达代码没有给归档目录。
    folderCode: null,
  },
];

const UPLOAD_ITEM_BY_KEY = new Map(HAZARD_UPLOAD_ITEMS.map((item) => [item.key, item] as const));

/** 上传项 key → 定义；未知 key 返回 undefined。 */
export function findHazardUploadItem(key: string): HazardUploadItemDef | undefined {
  return UPLOAD_ITEM_BY_KEY.get(key);
}

/** 可上传（已获取归档目录）的上传项 key。 */
export function implementedHazardUploadItemKeys(): readonly string[] {
  return HAZARD_UPLOAD_ITEMS.filter((item) => item.folderCode !== null).map((item) => item.key);
}