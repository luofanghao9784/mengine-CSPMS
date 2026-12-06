import { describe, expect, it } from 'vitest';

import {
  describeRegionCodes,
  listRegionChildren,
  regionDirectoryMeta,
  regionLevel,
  resolveRegionPath,
} from './authority-regions.ts';

/**
 * F-97-10 地区目录单测：覆盖总数与直辖市、省直辖县、重庆、新疆、
 * 普通省市区的抽样路径，防止用少量测试选项冒充正式目录。
 */
describe('F-97-10 行政区划目录', () => {
  it('元数据带版本与来源，覆盖 31 省 / 342 市 / 3056 区', () => {
    expect(regionDirectoryMeta.version).toContain('2023');
    expect(regionDirectoryMeta.source.length).toBeGreaterThan(0);
    expect(regionDirectoryMeta.scope).toContain('不含港澳台');

    const provinces = listRegionChildren();
    expect(provinces).not.toBeNull();
    expect(provinces).toHaveLength(31);

    let cityCount = 0;
    let districtCount = 0;
    for (const province of provinces ?? []) {
      const cities = listRegionChildren(province.code);
      expect(cities).not.toBeNull();
      cityCount += cities?.length ?? 0;
      for (const city of cities ?? []) {
        const districts = listRegionChildren(city.code);
        expect(districts).not.toBeNull();
        districtCount += districts?.length ?? 0;
      }
    }
    expect(cityCount).toBe(342);
    expect(districtCount).toBe(3056);
  });

  it('直辖市北京：11 → 1101 → 110101 逐级存在', () => {
    expect(listRegionChildren('11')?.map((item) => item.code)).toContain('1101');
    expect(listRegionChildren('1101')?.map((item) => item.code)).toContain('110101');
    expect(resolveRegionPath(['11', '1101', '110101'])).toEqual([
      { code: '11', name: '北京市' },
      { code: '1101', name: '市辖区' },
      { code: '110101', name: '东城区' },
    ]);
  });

  it('省直辖县海南：46 → 4690 → 469001 保留中间层', () => {
    expect(listRegionChildren('46')?.map((item) => item.code)).toContain('4690');
    expect(listRegionChildren('4690')?.map((item) => item.code)).toContain('469001');
    expect(resolveRegionPath(['46', '4690', '469001'])).toEqual([
      { code: '46', name: '海南省' },
      { code: '4690', name: '省直辖县级行政区划' },
      { code: '469001', name: '五指山市' },
    ]);
  });

  it('重庆 5001 市辖区 / 5002 县 均作为市级层', () => {
    const cityCodes = listRegionChildren('50')?.map((item) => item.code) ?? [];
    expect(cityCodes).toEqual(expect.arrayContaining(['5001', '5002']));
    expect(resolveRegionPath(['50', '5001'])?.map((item) => item.name)).toEqual([
      '重庆市',
      '市辖区',
    ]);
    expect(resolveRegionPath(['50', '5002'])?.map((item) => item.name)).toEqual([
      '重庆市',
      '县',
    ]);
  });

  it('新疆 6590 自治区直辖县级行政区划可逐级解析', () => {
    const cities = listRegionChildren('65');
    expect(cities?.find((item) => item.code === '6590')?.name).toBe('自治区直辖县级行政区划');
    expect(resolveRegionPath(['65', '6590', '659001'])).toEqual([
      { code: '65', name: '新疆维吾尔自治区' },
      { code: '6590', name: '自治区直辖县级行政区划' },
      { code: '659001', name: '石河子市' },
    ]);
  });

  it('普通省市区贵州：52 → 5201 → 520102', () => {
    expect(resolveRegionPath(['52', '5201', '520102'])).toEqual([
      { code: '52', name: '贵州省' },
      { code: '5201', name: '贵阳市' },
      { code: '520102', name: '南明区' },
    ]);
  });

  it('非法父子、断层、非法长度一律不解析', () => {
    expect(resolveRegionPath(['11', '110101'])).toBeNull();
    expect(resolveRegionPath(['1101'])).toBeNull();
    expect(resolveRegionPath(['11', '1102'])).toBeNull();
    expect(resolveRegionPath(['11', '1101', '520102'])).toBeNull();
    expect(resolveRegionPath(['11', '1101', '110101', '110101'])).toBeNull();
    expect(resolveRegionPath([])).toBeNull();
    expect(resolveRegionPath(['11', '1101', '110101', '110101'].slice(0, 2))).not.toBeNull();
  });

  it('level 由路径长度导出，路径 1/2/3 段分别对应省/市/区', () => {
    expect(regionLevel(['11'])).toBe(1);
    expect(regionLevel(['11', '1101'])).toBe(2);
    expect(regionLevel(['11', '1101', '110101'])).toBe(3);
    expect(regionLevel([])).toBeNull();
    expect(regionLevel(['11', '1101', '110101', '110101'])).toBeNull();
  });

  it('回读目录里查不到的代码时名称退回代码本身，不报错', () => {
    expect(describeRegionCodes(['99', '9999'])).toEqual([
      { code: '99', name: '99' },
      { code: '9999', name: '9999' },
    ]);
    expect(describeRegionCodes(null)).toBeNull();
    expect(describeRegionCodes([])).toBeNull();
  });
});