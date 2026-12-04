import { describe, expect, it } from 'vitest';

import {
  SUPERVISION_FEE_PROGRESS_MAX,
  parseSupervisionFeeProgress,
} from './projects.ts';

describe('监理费进度款：十进制文本解析与上限（不经过浮点）', () => {
  it('合法数字与字符串统一规范成两位小数文本', () => {
    expect(parseSupervisionFeeProgress(0)).toEqual({ ok: true, value: '0.00' });
    expect(parseSupervisionFeeProgress(0.5)).toEqual({ ok: true, value: '0.50' });
    expect(parseSupervisionFeeProgress(1234.5)).toEqual({ ok: true, value: '1234.50' });
    expect(parseSupervisionFeeProgress('1234.5')).toEqual({ ok: true, value: '1234.50' });
    expect(parseSupervisionFeeProgress('1234.50')).toEqual({ ok: true, value: '1234.50' });
    expect(parseSupervisionFeeProgress('0001.5')).toEqual({ ok: true, value: '1.50' });
  });

  it('null 表示清空，与非法输入区分', () => {
    expect(parseSupervisionFeeProgress(null)).toEqual({ ok: true, value: null });
  });

  it('上限按 NUMERIC(14,2) 为 999999999999.99；上限 + 0.01 拒绝', () => {
    expect(SUPERVISION_FEE_PROGRESS_MAX).toBe('999999999999.99');
    expect(parseSupervisionFeeProgress(SUPERVISION_FEE_PROGRESS_MAX)).toEqual({
      ok: true,
      value: SUPERVISION_FEE_PROGRESS_MAX,
    });
    expect(parseSupervisionFeeProgress('1000000000000.00')).toEqual({ ok: false });
    expect(parseSupervisionFeeProgress('999999999999.991')).toEqual({ ok: false });
  });

  it('非数字、指数、负数、超两位小数、空串与空白一律拒绝', () => {
    for (const value of [
      '1e3',
      'abc',
      '-1',
      '-0',
      -0,
      '1.234',
      '.5',
      '5.',
      '',
      '   ',
      '999999999999999999999',
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      true,
      {},
      [],
      undefined,
    ]) {
      expect(parseSupervisionFeeProgress(value)).toEqual({ ok: false });
    }
  });
});