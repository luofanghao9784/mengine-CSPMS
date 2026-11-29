import { describe, expect, it } from 'vitest';

import { generateProjectCode } from './projects.ts';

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