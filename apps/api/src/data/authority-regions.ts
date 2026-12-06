/**
 * 主管部门地区离线行政区划目录（F-97-10 / CSP-287）。
 *
 * 数据来自同目录 `authority-regions.json`：国家统计局 2023 版统计用区划代码，
 * 31 个省级、342 个地级、3056 个县级（不含港澳台）。目录在进程启动时建成
 * 内存索引，选项接口按 code 直接取直接下级，不随每次请求遍历全树。
 *
 * 本模块只做读取、层级校验与名称推导，不修改目录数据，也不联网更新。
 */
import authorityRegionData from './authority-regions.json' with { type: 'json' };

export interface RegionDirectoryMeta {
  readonly name: string;
  readonly version: string;
  readonly source: string;
  readonly scope: string;
  readonly codeFormat: string;
  readonly updatePolicy: string;
}

/** 选项接口返回的直接下级。 */
export interface RegionOption {
  readonly code: string;
  readonly name: string;
  readonly hasChildren: boolean;
}

/** 已校验或回读的地区路径片段。 */
export interface RegionPathEntry {
  readonly code: string;
  readonly name: string;
}

export type RegionLevel = 1 | 2 | 3;

interface RegionJsonNode {
  readonly code: string;
  readonly name: string;
  readonly children?: readonly RegionJsonNode[];
}

interface RegionDirectoryFile {
  readonly meta: RegionDirectoryMeta;
  readonly provinces: readonly RegionJsonNode[];
}

interface IndexedRegion {
  readonly code: string;
  readonly name: string;
  readonly parentCode: string | null;
  readonly level: RegionLevel;
  readonly childCodes: readonly string[];
}

const DIRECTORY = authorityRegionData as RegionDirectoryFile;

const REGION_CODE_LENGTHS: readonly number[] = [2, 4, 6];
const REGION_CODE_PATTERN = /^\d+$/u;

const regionIndex = new Map<string, IndexedRegion>();
const provinceCodes: string[] = [];

function indexNode(node: RegionJsonNode, parentCode: string | null, level: RegionLevel): void {
  const childCodes = (node.children ?? []).map((child) => child.code);
  regionIndex.set(node.code, {
    code: node.code,
    name: node.name,
    parentCode,
    level,
    childCodes,
  });
  if (level === 1) {
    provinceCodes.push(node.code);
  }
  for (const child of node.children ?? []) {
    indexNode(child, node.code, (level + 1) as RegionLevel);
  }
}

for (const province of DIRECTORY.provinces) {
  indexNode(province, null, 1);
}

/** 目录元数据（版本与来源），供选项接口与结果文档引用。 */
export const regionDirectoryMeta: RegionDirectoryMeta = DIRECTORY.meta;

/**
 * 返回直接下级；不传 parent 返回省级。
 * parent 不在目录中时返回 null，由路由映射为 404。
 */
export function listRegionChildren(parentCode?: string): readonly RegionOption[] | null {
  const codes =
    parentCode === undefined
      ? provinceCodes
      : regionIndex.get(parentCode)?.childCodes;
  if (codes === undefined) {
    return null;
  }
  return codes.map((code) => {
    const node = regionIndex.get(code);
    if (node === undefined) {
      throw new Error(`行政区划目录索引不一致：缺少 ${code}`);
    }
    return { code: node.code, name: node.name, hasChildren: node.childCodes.length > 0 };
  });
}

/**
 * 校验完整路径并返回 `[{code,name}]`；任一规则不符返回 null。
 *
 * 规则：1–3 段、每段纯数字且长度依次 2/4/6、不重复、第一段为省级、
 * 后续每段的父代码必须是上一段（从省起连续，不允许缺层/断层）。
 */
export function resolveRegionPath(codes: readonly string[]): readonly RegionPathEntry[] | null {
  if (codes.length < 1 || codes.length > REGION_CODE_LENGTHS.length) {
    return null;
  }
  const seen = new Set<string>();
  const resolved: RegionPathEntry[] = [];
  for (const [index, code] of codes.entries()) {
    if (!REGION_CODE_PATTERN.test(code) || code.length !== REGION_CODE_LENGTHS[index]) {
      return null;
    }
    if (seen.has(code)) {
      return null;
    }
    seen.add(code);

    const node = regionIndex.get(code);
    if (node === undefined || node.level !== index + 1) {
      return null;
    }
    const expectedParent = index === 0 ? null : codes[index - 1];
    if (node.parentCode !== expectedParent) {
      return null;
    }
    resolved.push({ code: node.code, name: node.name });
  }
  return resolved;
}

/** level 恒由路径长度导出；长度不在 1–3 内时返回 null。 */
export function regionLevel(codes: readonly string[]): RegionLevel | null {
  if (codes.length < 1 || codes.length > REGION_CODE_LENGTHS.length) {
    return null;
  }
  return codes.length as RegionLevel;
}

/**
 * 回读已落库的路径：名称由目录推导，代码在目录中查不到时退回代码本身，
 * 不因目录版本差异报错。已落库路径不重复校验父子关系（写入时已校验）。
 */
export function describeRegionCodes(
  codes: readonly string[] | null,
): readonly RegionPathEntry[] | null {
  if (codes === null || codes.length === 0) {
    return null;
  }
  return codes.map((code) => ({ code, name: regionIndex.get(code)?.name ?? code }));
}