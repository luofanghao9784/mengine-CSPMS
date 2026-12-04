import { describe, expect, it } from 'vitest';

import {
  PROJECT_COST_MAX_CENTS,
  projectCostCentsToNumeric,
  projectCostNumericToCents,
} from './projects.ts';

describe('项目使用费用：整数分与 NUMERIC(12,2) 文本换算', () => {
  it('整数分转元文本，不经过浮点', () => {
    expect(projectCostCentsToNumeric(29)).toBe('0.29');
    expect(projectCostCentsToNumeric(123450)).toBe('1234.50');
    expect(projectCostCentsToNumeric(0)).toBe('0.00');
    expect(projectCostCentsToNumeric(5)).toBe('0.05');
    expect(projectCostCentsToNumeric(PROJECT_COST_MAX_CENTS)).toBe('9999999999.99');
  });

  it('元文本转整数分，read-back 与写入一致', () => {
    expect(projectCostNumericToCents('0.29')).toBe(29);
    expect(projectCostNumericToCents('1234.50')).toBe(123450);
    expect(projectCostNumericToCents('0.00')).toBe(0);
    expect(projectCostNumericToCents('9999999999.99')).toBe(PROJECT_COST_MAX_CENTS);
    expect(projectCostNumericToCents(null)).toBeNull();
  });

  it('上限即 NUMERIC(12,2) 的最大值，JS 安全整数内', () => {
    expect(PROJECT_COST_MAX_CENTS).toBe(999_999_999_999);
    expect(Number.isSafeInteger(PROJECT_COST_MAX_CENTS)).toBe(true);
    expect(projectCostCentsToNumeric(1_000_000_000_000)).toBe('10000000000.00');
  });
});