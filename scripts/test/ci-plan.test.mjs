import { describe, expect, it } from 'vitest';
import { apiFiles, splitDatabase, verifySet } from '../ci/plan.mjs';

describe('CI 覆盖检查', () => {
  it('拒绝空清单、数量相同但漏跑、重复执行和未计划的文件', () => {
    expect(() => verifySet([], [], '测试')).toThrow();
    expect(() => verifySet(['a', 'b'], ['a', 'a'], '测试')).toThrow();
    expect(() => verifySet(['a'], ['a', 'a'], '测试')).toThrow();
    expect(() => verifySet(['a'], ['b'], '测试')).toThrow();
    expect(() => verifySet(['a', 'b'], ['b', 'a'], '测试')).not.toThrow();
  });

  it('混合权限文件只进数据库分片，纯单测单独运行', () => {
    const mixed = 'src/permissions/role-matrix.test.ts';
    const integration = 'src/db/roles.integration.test.ts';
    const unit = 'src/db/test-database.test.ts';
    expect(apiFiles([mixed, integration, unit])).toEqual({ unit: [unit], database: [mixed, integration] });
  });

  it('四分片按耗时分配，新增文件也不能漏跑', () => {
    const groups = splitDatabase(['a', 'b', 'c', 'd', 'new'], { a: 60, b: 60, c: 60, d: 30 });
    expect(groups.map(group => group.seconds)).toEqual([60, 60, 60, 60]);
    expect(groups.flatMap(group => group.files).sort()).toEqual(['a', 'b', 'c', 'd', 'new']);
  });
});
