import { describe, expect, it } from 'vitest';

import { constantTimeEqual } from './constant-time.ts';

const encoder = new TextEncoder();

// 全部是编造的测试值，带「测试-」标记。
const FAKE_VALUE = '测试-假令牌摘要-甲';
const FAKE_VALUE_OTHER = '测试-假令牌摘要-乙';

describe('constantTimeEqual', () => {
  it('相同内容判定相等', () => {
    expect(constantTimeEqual(encoder.encode(FAKE_VALUE), encoder.encode(FAKE_VALUE))).toBe(true);
  });

  it('只差一个字符判定不等', () => {
    expect(constantTimeEqual(encoder.encode(FAKE_VALUE), encoder.encode(`${FAKE_VALUE}-x`))).toBe(false);
  });

  it('长度不同判定不等（不会因长度差异提前返回而误判相等）', () => {
    expect(constantTimeEqual(encoder.encode(FAKE_VALUE), encoder.encode(''))).toBe(false);
    expect(constantTimeEqual(encoder.encode(''), encoder.encode(FAKE_VALUE))).toBe(false);
  });

  it('两个空值判定相等', () => {
    expect(constantTimeEqual(encoder.encode(''), encoder.encode(''))).toBe(true);
  });

  it('内容完全不同时判定不等', () => {
    expect(constantTimeEqual(encoder.encode(FAKE_VALUE), encoder.encode(FAKE_VALUE_OTHER))).toBe(false);
  });

  it('比较的是字节而不是字符数：同字符数的多字节内容也能区分', () => {
    // 两个都是 6 字节，但内容不同；如果按字符数比较会误判。
    expect(constantTimeEqual(encoder.encode('测试'), encoder.encode('测试'))).toBe(true);
    expect(constantTimeEqual(encoder.encode('测试'), encoder.encode('験试'))).toBe(false);
  });
});
