import { describe, expect, it } from 'vitest';

import { generateInitialPassword } from './tenant-create.ts';

describe('generateInitialPassword', () => {
  it('不包含演示口令包装，长度达标', () => {
    const password = generateInitialPassword();
    expect(password).toHaveLength(20);
    expect(password).not.toContain('测试-');
    expect(password).not.toContain('演示口令');
  });
});