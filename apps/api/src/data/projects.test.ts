import { describe, expect, it } from 'vitest';

import { daysSinceStart, generateProjectCode } from './projects.ts';

describe('generateProjectCode', () => {
  it('日期按 UTC+8 取当天，后缀为 8 位大写十六进制', () => {
    const code = generateProjectCode(new Date('2026-11-29T16:30:00.000Z'));
    expect(code).toMatch(/^PRJ-20261130-[0-9A-F]{8}$/u);
  });

  it('UTC 白天仍在同一天，不受时区回退影响', () => {
    const code = generateProjectCode(new Date('2026-11-29T01:00:00.000Z'));
    expect(code).toMatch(/^PRJ-20261129-[0-9A-F]{8}$/u);
  });
});

describe('daysSinceStart（UTC+8 自然日）', () => {
  it('UTC+8 当天 23:59 仍是同一天，差值为 0', () => {
    expect(daysSinceStart('2026-01-01', new Date('2026-01-01T15:59:59.000Z'))).toBe(0);
  });

  it('UTC+8 跨到次日 00:00 后差值为 1', () => {
    expect(daysSinceStart('2026-01-01', new Date('2026-01-01T16:00:00.000Z'))).toBe(1);
  });

  it('未开始（开始日在今天之后）为 0', () => {
    expect(daysSinceStart('2026-01-02', new Date('2026-01-01T16:00:00.000Z'))).toBe(0);
  });

  it('开始日当天按 UTC+8 计算，不受进程时区影响', () => {
    expect(daysSinceStart('2026-01-01', new Date('2026-01-01T04:00:00.000Z'))).toBe(0);
  });
});