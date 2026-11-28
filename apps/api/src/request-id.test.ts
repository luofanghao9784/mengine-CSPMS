import { describe, expect, it } from 'vitest';

import { MAX_REQUEST_ID_LENGTH, resolveRequestId } from './request-id.ts';

describe('resolveRequestId', () => {
  it('未传时让服务端生成', () => {
    expect(resolveRequestId(undefined)).toEqual({ kind: 'generated' });
  });

  it('空串按未传处理', () => {
    expect(resolveRequestId('')).toEqual({ kind: 'generated' });
  });

  it('合法值原样沿用', () => {
    expect(resolveRequestId('req-01_ab.3')).toEqual({ kind: 'given', value: 'req-01_ab.3' });
  });

  it('长度刚好等于上限时仍沿用', () => {
    const value = 'a'.repeat(MAX_REQUEST_ID_LENGTH);

    expect(resolveRequestId(value)).toEqual({ kind: 'given', value });
  });

  it('超过长度上限判为不合法', () => {
    expect(MAX_REQUEST_ID_LENGTH).toBe(64);
    expect(resolveRequestId('a'.repeat(MAX_REQUEST_ID_LENGTH + 1))).toEqual({ kind: 'invalid' });
  });

  it.each([
    ['空格', 'req id'],
    ['换行', 'req\nid'],
    ['尖括号', '<script>'],
    ['斜杠', 'req/1'],
    ['中文', '请求-1'],
    ['百分号', 'req%20id'],
  ])('含%s的请求 ID 判为不合法', (_label, value) => {
    expect(resolveRequestId(value)).toEqual({ kind: 'invalid' });
  });
});
