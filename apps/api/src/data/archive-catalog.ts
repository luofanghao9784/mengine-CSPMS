/**
 * 资料归档目录清单（F-48，对齐立达）。
 *
 * 目录树由 `archive-tree.ts` 的立达只读结构生成，目录代码统一为 `f<立达目录id>`；
 * 名称允许重名（如「其它」「验收图片」），以代码区分。最多三层。
 * 选非叶子目录等于选中该目录及全部后代；上传只允许叶子目录。
 */

import { LIDA_ARCHIVE_TREE } from './archive-tree.ts';

export interface ArchiveFolderDef {
  readonly code: string;
  readonly name: string;
  readonly parentCode: string | null;
  readonly depth: number;
}

/** 立达目录 id → 目录代码。 */
export function archiveFolderCodeOfId(id: number): string {
  return `f${id}`;
}

const PARENT_CODE_BY_ID = new Map<number, number | null>(
  LIDA_ARCHIVE_TREE.map((node) => [node.id, node.parentId] as const),
);

function depthOf(id: number): number {
  let depth = 0;
  let current = PARENT_CODE_BY_ID.get(id) ?? null;
  while (current !== null) {
    depth += 1;
    current = PARENT_CODE_BY_ID.get(current) ?? null;
  }
  return depth;
}

/** 全部目录（数组顺序即立达显示顺序，一级目录在前、子目录紧随其后）。 */
export const ARCHIVE_FOLDERS: readonly ArchiveFolderDef[] = LIDA_ARCHIVE_TREE.map((node) => ({
  code: archiveFolderCodeOfId(node.id),
  name: node.name,
  parentCode: node.parentId === null ? null : archiveFolderCodeOfId(node.parentId),
  depth: depthOf(node.id),
}));

const FOLDER_BY_CODE = new Map(ARCHIVE_FOLDERS.map((folder) => [folder.code, folder] as const));

const CHILDREN_BY_PARENT = new Map<string | null, ArchiveFolderDef[]>();
for (const folder of ARCHIVE_FOLDERS) {
  const siblings = CHILDREN_BY_PARENT.get(folder.parentCode);
  if (siblings === undefined) CHILDREN_BY_PARENT.set(folder.parentCode, [folder]);
  else siblings.push(folder);
}

export interface ArchiveFolderNode extends ArchiveFolderDef {
  readonly children?: readonly ArchiveFolderNode[];
}

function buildNode(folder: ArchiveFolderDef): ArchiveFolderNode {
  const children = CHILDREN_BY_PARENT.get(folder.code);
  return children === undefined
    ? { code: folder.code, name: folder.name, parentCode: folder.parentCode, depth: folder.depth }
    : {
        code: folder.code,
        name: folder.name,
        parentCode: folder.parentCode,
        depth: folder.depth,
        children: children.map(buildNode),
      };
}

/** 目录树（接口返回给前端，前端不再另写一份）。 */
export function archiveFolderTree(): readonly ArchiveFolderNode[] {
  return (CHILDREN_BY_PARENT.get(null) ?? []).map(buildNode);
}

/** 目录代码 → 从一级目录到当前目录的完整路径（搜索结果显示所在目录用）。 */
export function archiveFolderPathOf(code: string): readonly string[] {
  const names: string[] = [];
  let current = FOLDER_BY_CODE.get(code);
  let guard = 0;
  while (current !== undefined && guard <= ARCHIVE_FOLDERS.length) {
    names.unshift(current.name);
    current = current.parentCode === null ? undefined : FOLDER_BY_CODE.get(current.parentCode);
    guard += 1;
  }
  return names;
}

/** 目录代码 → 完整目录路径（「 / 」连接）；未知代码原样返回。 */
export function archiveFolderNameOf(code: string): string {
  const path = archiveFolderPathOf(code);
  return path.length === 0 ? code : path.join(' / ');
}

export function isArchiveFolderCode(code: string): boolean {
  return FOLDER_BY_CODE.has(code);
}

/** 叶子目录：没有子目录，上传只允许传到叶子目录。 */
export function isLeafArchiveFolderCode(code: string): boolean {
  if (!FOLDER_BY_CODE.has(code)) return false;
  const children = CHILDREN_BY_PARENT.get(code);
  return children === undefined || children.length === 0;
}

/** 列表筛选：选中目录返回自身与全部后代目录代码。 */
export function archiveFolderMatchCodes(code: string): readonly string[] {
  const root = FOLDER_BY_CODE.get(code);
  if (root === undefined) return [];
  const codes: string[] = [];
  const stack: ArchiveFolderDef[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) break;
    codes.push(current.code);
    const children = CHILDREN_BY_PARENT.get(current.code);
    if (children !== undefined) stack.push(...children);
  }
  return codes;
}

/** 文件所属的一级目录代码（用于目录计数）。 */
export function archiveTopFolderCodeOf(folderCode: string): string | null {
  const folder = FOLDER_BY_CODE.get(folderCode);
  if (folder === undefined) return null;
  let current = folder;
  let guard = 0;
  while (current.parentCode !== null && guard <= ARCHIVE_FOLDERS.length) {
    const parent = FOLDER_BY_CODE.get(current.parentCode);
    if (parent === undefined) return null;
    current = parent;
    guard += 1;
  }
  return current.code;
}
