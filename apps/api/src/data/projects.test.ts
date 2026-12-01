import { describe, expect, it } from 'vitest';

import {
  daysSinceStart,
  generateProjectCode,
  overviewTrendMonthDates,
  overviewWorkerTrendDates,
} from './projects.ts';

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

describe('overviewTrendMonthDates（12 个月度点）', () => {
  it('最后一点是今天，往前逐月；日号超当月天数时取月末', () => {
    const dates = overviewTrendMonthDates(new Date('2026-03-31T02:00:00.000Z'));
    expect(dates).toEqual([
      '2025-04-30',
      '2025-05-31',
      '2025-06-30',
      '2025-07-31',
      '2025-08-31',
      '2025-09-30',
      '2025-10-31',
      '2025-11-30',
      '2025-12-31',
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
    ]);
    expect(dates).toHaveLength(12);
  });

  it('UTC+8 跨日时「今天」按当地日期取，不受 UTC 日期影响', () => {
    const dates = overviewTrendMonthDates(new Date('2025-12-31T16:00:00.000Z'));
    expect(dates[dates.length - 1]).toBe('2026-01-01');
  });
});

describe('overviewWorkerTrendDates（12 个周点）', () => {
  it('每 7 天一个点，最后一点是今天', () => {
    expect(overviewWorkerTrendDates(new Date('2026-07-15T02:00:00.000Z'))).toEqual([
      '2026-04-29',
      '2026-05-06',
      '2026-05-13',
      '2026-05-20',
      '2026-05-27',
      '2026-06-03',
      '2026-06-10',
      '2026-06-17',
      '2026-06-24',
      '2026-07-01',
      '2026-07-08',
      '2026-07-15',
    ]);
  });
});