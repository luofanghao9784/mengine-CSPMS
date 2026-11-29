/**
 * 资料归档目录清单（F-44）。
 *
 * 立达资料归档左侧只有一级目录；各类下面的子目录未获取，本任务一级目录下不建子目录。
 * 唯独「台账类」按台账查询的 33 张卡片建子目录（规格 §2.10）。
 * 名称集中写在本文件，方便负责人后续核对立达页面时只改一处。
 */

export interface ArchiveFolderDef {
  readonly code: string;
  readonly name: string;
}

/** 一级目录，顺序与规格 §2.8 一致。 */
export const ARCHIVE_TOP_FOLDERS = [
  { code: 'project_info', name: '项目信息' },
  { code: 'compilation', name: '编制类' },
  { code: 'issued', name: '签发类' },
  { code: 'review', name: '审验类' },
  { code: 'records', name: '记录类' },
  { code: 'ledger', name: '台账类' },
  { code: 'hazard', name: '危大工程类' },
  { code: 'self_compiled', name: '自编类' },
] as const satisfies readonly ArchiveFolderDef[];

/** 台账类子目录（代码不带 `ledger.` 前缀；F-45 台账查询直接引用）。 */
export const LEDGER_FOLDERS = [
  { code: 'hazard_inspection', name: '危大工程巡视检查记录台账' },
  { code: 'hazard_side_station', name: '危大工程旁站记录台账' },
  { code: 'hazard_acceptance', name: '危大工程验收记录台账' },
  { code: 'quality_notice', name: '质量通知单台账' },
  { code: 'safety_notice', name: '安全通知单台账' },
  { code: 'contact_sheet', name: '工作联系单台账' },
  { code: 'quality_nonconformity', name: '不合格项（质量）处理台账' },
  { code: 'safety_nonconformity', name: '不合格项（安全）处理台账' },
  { code: 'side_station', name: '旁站记录台账' },
  { code: 'check', name: '周检、专项、外部检查台账' },
  { code: 'meeting', name: '会议台账' },
  { code: 'material_entry', name: '材料、构配件、设备进场报验台账' },
  { code: 'witness_sampling', name: '见证取样送检台账' },
  { code: 'safety_acceptance', name: '安全验收台账' },
  { code: 'inspection_lot_acceptance', name: '检验批/分项工程验收台账' },
  { code: 'division_unit_acceptance', name: '分部/单位工程验收台账' },
  { code: 'contractor_qualification', name: '总、分包单位资质报审台账' },
  { code: 'personnel_qualification', name: '总、分包单位人员资质报审台账' },
  { code: 'equipment', name: '施工机械、设备、仪器管理台账' },
  { code: 'contractor_personnel', name: '施工单位人员台账' },
  { code: 'technical_documents', name: '工程技术文件资料台账' },
  { code: 'contract', name: '合同台账' },
  { code: 'construction_plan_review', name: '施工方案类审核台账' },
  { code: 'supervision_plans', name: '监理规划/见证取样计划/实施细则/旁站方案台账' },
  { code: 'progress_payment', name: '工程进度款支付台账' },
  { code: 'investment_advice', name: '投资控制建议书台账' },
  { code: 'site_visa', name: '工程签证台账' },
  { code: 'price_inquiry', name: '认质询价台账' },
  { code: 'design_change', name: '设计变更单台账' },
  { code: 'schedule_claim', name: '工期索赔台账' },
  { code: 'cost_claim', name: '费用索赔台账' },
  { code: 'migrant_worker_check', name: '农民工情况检查台账' },
  { code: 'weather', name: '天气情况台账' },
] as const satisfies readonly ArchiveFolderDef[];

export const LEDGER_FOLDER_PREFIX = 'ledger.';

export function ledgerFolderCode(code: string): string {
  return `${LEDGER_FOLDER_PREFIX}${code}`;
}

export interface ArchiveFolderNode extends ArchiveFolderDef {
  readonly children?: readonly ArchiveFolderDef[];
}

/** 目录树（接口返回给前端，前端不再另写一份）。 */
export function archiveFolderTree(): readonly ArchiveFolderNode[] {
  return ARCHIVE_TOP_FOLDERS.map((folder) =>
    folder.code === 'ledger'
      ? {
          ...folder,
          children: LEDGER_FOLDERS.map((item) => ({
            code: ledgerFolderCode(item.code),
            name: item.name,
          })),
        }
      : folder,
  );
}

const TOP_CODES = new Set<string>(ARCHIVE_TOP_FOLDERS.map((folder) => folder.code));
const LEDGER_CODES = new Set<string>(
  LEDGER_FOLDERS.map((folder) => ledgerFolderCode(folder.code)),
);

const FOLDER_NAME_BY_CODE = new Map<string, string>([
  ...ARCHIVE_TOP_FOLDERS.map((folder) => [folder.code, folder.name] as const),
  ...LEDGER_FOLDERS.map((folder) => [ledgerFolderCode(folder.code), folder.name] as const),
]);

/** 目录代码 → 中文名（F-46 搜索结果显示所在目录用）；未知代码原样返回。 */
export function archiveFolderNameOf(code: string): string {
  return FOLDER_NAME_BY_CODE.get(code) ?? code;
}

export function isArchiveFolderCode(code: string): boolean {
  return TOP_CODES.has(code) || LEDGER_CODES.has(code);
}

/** 叶子目录：一级目录里除「台账类」外都可直接上传；台账类只能传到某个台账子目录。 */
export function isLeafArchiveFolderCode(code: string): boolean {
  return code !== 'ledger' && isArchiveFolderCode(code);
}

/** 列表筛选：一级目录返回自身与全部子目录代码；叶子目录只返回自身。 */
export function archiveFolderMatchCodes(code: string): readonly string[] {
  if (code === 'ledger') {
    return [...LEDGER_CODES];
  }
  return [code];
}

/** 文件所属的一级目录代码（用于目录计数）。 */
export function archiveTopFolderCodeOf(folderCode: string): string | null {
  if (LEDGER_CODES.has(folderCode)) return 'ledger';
  return TOP_CODES.has(folderCode) ? folderCode : null;
}