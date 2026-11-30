/**
 * 公司知识库/项目「规范查询」目录清单（F-49，对齐立达）。
 *
 * 来源：立达只读接口 `/file_tree/common_file_tree_list`，核对日期 2026-11-30，
 * 结构保存在 `lida-kb-tree.json`。7 个平级目录，无子目录，顺序即立达显示顺序。
 * 目录代码统一用 `kb<立达目录id>`，公司与项目共用同一棵树、同一批文件。
 *
 * 「平台知识库（国标）」由平台级维护；我方没有平台级，因此该目录只读，
 * 公司和项目都不能上传，界面上传时不可选并显示「待接入」。
 */

export interface KnowledgeFolderDef {
  /** 目录代码，形如 `kb270`。 */
  readonly code: string;
  /** 立达目录 id。 */
  readonly lidaId: number;
  readonly name: string;
}

/** 立达公司知识库目录（平级 7 个，无子目录）。 */
export const KNOWLEDGE_FOLDERS = [
  { code: 'kb270', lidaId: 270, name: '平台知识库（国标）' },
  { code: 'kb272', lidaId: 272, name: '主管部门下发文件' },
  { code: 'kb273', lidaId: 273, name: '建设单位下发文件' },
  { code: 'kb274', lidaId: 274, name: '公司下发文件' },
  { code: 'kb275', lidaId: 275, name: '项目上报文件' },
  { code: 'kb276', lidaId: 276, name: '规范标准' },
  { code: 'kb277', lidaId: 277, name: '公司标准' },
] as const satisfies readonly KnowledgeFolderDef[];

export type KnowledgeFolderCode = (typeof KNOWLEDGE_FOLDERS)[number]['code'];

/** 平台维护目录：只读，不接受上传。 */
export const KNOWLEDGE_PLATFORM_FOLDER_CODE = 'kb270';

/** 项目「规范查询」上传的固定归档路径。 */
export const KNOWLEDGE_PROJECT_UPLOAD_FOLDER_CODE = 'kb275';

const FOLDER_BY_CODE = new Map<string, KnowledgeFolderDef>(
  KNOWLEDGE_FOLDERS.map((folder) => [folder.code, folder] as const),
);

export function isKnowledgeFolderCode(value: string): value is KnowledgeFolderCode {
  return FOLDER_BY_CODE.has(value);
}

export function knowledgeFolderName(code: string): string | undefined {
  return FOLDER_BY_CODE.get(code)?.name;
}

export function isKnowledgeUploadFolder(code: string): boolean {
  return isKnowledgeFolderCode(code) && code !== KNOWLEDGE_PLATFORM_FOLDER_CODE;
}

/** 全部可上传目录代码（公司级上传弹窗用，平台目录不在内）。 */
export const KNOWLEDGE_UPLOAD_FOLDER_CODES = KNOWLEDGE_FOLDERS.filter(
  (folder) => folder.code !== KNOWLEDGE_PLATFORM_FOLDER_CODE,
).map((folder) => folder.code);