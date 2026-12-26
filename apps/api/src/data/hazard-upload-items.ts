/** 危大工程附件内部归档。业主审核随报审表，交底和最终结论分别归交底、验收目录。 */
export interface HazardUploadItemDef {
  readonly key: string;
  readonly label: string;
  readonly folderCode: string;
}

export const HAZARD_UPLOAD_ITEMS: readonly HazardUploadItemDef[] = [
  { key: 'construction_plan', label: '专项施工方案上传', folderCode: 'f209' },
  { key: 'supervision_implementation_rules', label: '监理实施细则上传', folderCode: 'f210' },
  { key: 'supervision_review_comments', label: '监理审核意见上传', folderCode: 'f211' },
  { key: 'super_danger_review_conclusion', label: '超危大审查结论上传', folderCode: 'f212' },
  { key: 'expert_review', label: '专家论证意见', folderCode: 'f212' },
  { key: 'owner_review', label: '业主审核上传', folderCode: 'f209' },
  { key: 'briefing', label: '施工单位两级交底记录', folderCode: 'f213' },
  { key: 'conclusion_of_the_critical_review', label: '危大工程结论', folderCode: 'f234' },
];

const UPLOAD_ITEM_BY_KEY = new Map(HAZARD_UPLOAD_ITEMS.map((item) => [item.key, item] as const));

/** 上传项 key → 定义；未知 key 返回 undefined。 */
export function findHazardUploadItem(key: string): HazardUploadItemDef | undefined {
  return UPLOAD_ITEM_BY_KEY.get(key);
}

/** 可上传（已获取归档目录）的上传项 key。 */
export function implementedHazardUploadItemKeys(): readonly string[] {
  return HAZARD_UPLOAD_ITEMS.map((item) => item.key);
}