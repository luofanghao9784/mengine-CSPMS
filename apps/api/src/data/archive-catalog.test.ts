/**
 * F-48 资料归档目录树：立达 8 个一级目录、173 个节点、多层筛选与叶子判断。
 */

import { describe, expect, it } from 'vitest';

import {
  ARCHIVE_FOLDERS,
  archiveFolderMatchCodes,
  archiveFolderNameOf,
  archiveFolderPathOf,
  archiveFolderTree,
  archiveTopFolderCodeOf,
  isArchiveFolderCode,
  isLeafArchiveFolderCode,
} from './archive-catalog.ts';
import { LIDA_ARCHIVE_TREE } from './archive-tree.ts';

function collect(nodes: readonly { code: string; children?: readonly unknown[] }[]): string[] {
  const codes: string[] = [];
  const stack = [...nodes];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined) break;
    codes.push(node.code);
    if (node.children !== undefined) {
      stack.push(...(node.children as readonly { code: string; children?: readonly unknown[] }[]));
    }
  }
  return codes;
}

describe('F-48 资料归档目录树', () => {
  it('验收 1：目录树 173 个节点、一级 8 个，顺序与立达一致', () => {
    expect(LIDA_ARCHIVE_TREE).toHaveLength(173);
    expect(ARCHIVE_FOLDERS).toHaveLength(173);
    const tree = archiveFolderTree();
    expect(tree).toHaveLength(8);
    expect(tree.map((folder) => folder.name)).toEqual([
      '项目信息',
      '编制类',
      '签发类',
      '审验类',
      '记录类',
      '台账类',
      '危大工程类',
      '自编类',
    ]);
    expect(collect(tree)).toHaveLength(173);
  });

  it('验收 1：目录代码统一为 f<立达目录id>，最多三层', () => {
    for (const folder of ARCHIVE_FOLDERS) {
      expect(folder.code).toMatch(/^f\d+$/u);
      expect(folder.depth).toBeGreaterThanOrEqual(0);
      expect(folder.depth).toBeLessThanOrEqual(2);
    }
    expect(archiveFolderNameOf('f1')).toBe('项目信息');
    expect(archiveFolderNameOf('f29')).toBe('编制类 / 分部工程验收资料 / 质量评估报告、验收方案');
    expect(archiveTopFolderCodeOf('f29')).toBe('f2');
    expect(archiveFolderPathOf('f119')).toEqual(['台账类', '材料、构配件、设备进场报验台账']);
  });

  it('验收 1：一级目录选全部后代，叶子目录只选自身', () => {
    const projectInfo = archiveFolderMatchCodes('f1');
    expect(projectInfo).toContain('f1');
    expect(projectInfo).toContain('f8');
    expect(projectInfo).not.toContain('f119');
    expect(projectInfo).toHaveLength(1 + 14);

    const ledgerTop = archiveFolderMatchCodes('f6');
    expect(ledgerTop).toContain('f119');
    expect(ledgerTop).toHaveLength(1 + 15);

    const leaf = archiveFolderMatchCodes('f119');
    expect(leaf).toEqual(['f119']);
  });

  it('验收 1：只有末级目录是叶子；未知代码不是合法目录', () => {
    expect(isArchiveFolderCode('f1')).toBe(true);
    expect(isArchiveFolderCode('project_info')).toBe(false);
    expect(isArchiveFolderCode('ledger.check')).toBe(false);
    expect(isLeafArchiveFolderCode('f1')).toBe(false);
    expect(isLeafArchiveFolderCode('f6')).toBe(false);
    expect(isLeafArchiveFolderCode('f28')).toBe(false);
    expect(isLeafArchiveFolderCode('f119')).toBe(true);
    expect(isLeafArchiveFolderCode('f29')).toBe(true);
    expect(isLeafArchiveFolderCode('f255')).toBe(true);
    expect(isLeafArchiveFolderCode('no_such_folder')).toBe(false);
  });

  it('验收 1：不同父目录下的重名目录以代码区分', () => {
    const others = ARCHIVE_FOLDERS.filter((folder) => folder.name === '其它');
    expect(others.map((folder) => folder.code)).toEqual(['f20', 'f43']);
    expect(archiveFolderNameOf('f20')).toBe('项目信息 / 其它');
    expect(archiveFolderNameOf('f43')).toBe('编制类 / 其它');
  });
});