import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { findHazardType, HAZARD_TYPES, isHazardContentInCategory } from './hazard-catalog.ts';

/**
 * 立达接口 `get_major_highrisk_project_type` 的只读快照（8 类 47 条）。
 * 用例逐条核对类别、条目文字与 `is_super_danger`，防止后续改动偏离立达口径。
 */
async function loadFixture(): Promise<unknown> {
  const content = await readFile(
    path.join(import.meta.dirname, 'hazard-catalog.fixture.json'),
    'utf8',
  );
  return JSON.parse(content) as unknown;
}

describe('F-50 危大工程类型字典', () => {
  it('8 个类别、47 条条目，与立达 JSON 逐条一致', async () => {
    expect(HAZARD_TYPES).toHaveLength(8);
    expect(HAZARD_TYPES.reduce((sum, type) => sum + type.children.length, 0)).toBe(47);
    expect(HAZARD_TYPES).toEqual(await loadFixture());
  });

  it('类别 value 0～7 且名称逐字照立达', () => {
    expect(HAZARD_TYPES.map((type) => type.value)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(HAZARD_TYPES.map((type) => type.name)).toEqual([
      '基坑工程',
      '模板工程',
      '起重吊装及安装拆卸工程',
      '脚手架工程',
      '建筑边坡工程',
      '拆除工程',
      '暗挖工程',
      '其他',
    ]);
  });

  it('每个类别的超危大标记逐条核对（含同文条目分属危大/超危大）', () => {
    expect(HAZARD_TYPES.map((type) => type.children.map((item) => item.is_super_danger))).toEqual([
      [false, false, true],
      [false, false, false, true, true, true],
      [false, false, false, true, true],
      [false, false, false, false, false, false, true, true, true],
      [false, false, true, true],
      [false, true, true],
      [false, true],
      [false, false, false, false, false, false, false, false, false, true, true, true, true, true, true],
    ]);
  });

  it('按类别校验内容；跨类别与未知类别不通过', () => {
    expect(findHazardType(0)?.name).toBe('基坑工程');
    expect(findHazardType(99)).toBeUndefined();
    expect(
      isHazardContentInCategory(0, '开挖深度超过 3m(含 3m)的基坑(槽)的土方开挖、支护、降水工程。'),
    ).toBe(true);
    expect(isHazardContentInCategory(1, '各类工具式模板工程:包括滑模、爬模、飞模、挂篮、隧道模等工程')).toBe(
      true,
    );
    expect(isHazardContentInCategory(99, '建筑幕墙安装工程。')).toBe(false);
    expect(isHazardContentInCategory(0, '建筑幕墙安装工程。')).toBe(false);
  });
});