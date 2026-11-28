import { describe, expect, it } from 'vitest';

import { parseTrustProxyString } from './trust-proxy.ts';

describe('parseTrustProxyString', () => {
  it('false 关闭信任', () => {
    expect(parseTrustProxyString('false')).toBe(false);
    expect(parseTrustProxyString('FALSE')).toBe(false);
  });

  it('拒绝 true', () => {
    expect(() => parseTrustProxyString('true')).toThrow(/不允许/);
  });

  it('单地址原样返回', () => {
    expect(parseTrustProxyString('127.0.0.1')).toBe('127.0.0.1');
  });

  it('逗号分隔多个地址', () => {
    expect(parseTrustProxyString('127.0.0.1,::1')).toEqual(['127.0.0.1', '::1']);
  });
});