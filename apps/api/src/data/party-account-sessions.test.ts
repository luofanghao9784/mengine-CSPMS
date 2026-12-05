import { describe, expect, it } from 'vitest';

import { normalizeAffectedUserIds } from './party-account-sessions.ts';

describe('F-97-7 受影响用户 ID 去重排序', () => {
  it('重复 ID 只保留一次，并按固定升序输出', () => {
    expect(normalizeAffectedUserIds(['b', 'a', 'b', 'c', 'a'])).toEqual(['a', 'b', 'c']);
  });

  it('空数组与已排序数组内容不变', () => {
    expect(normalizeAffectedUserIds([])).toEqual([]);
    expect(normalizeAffectedUserIds(['a', 'b'])).toEqual(['a', 'b']);
  });

  it('同一用户在一次操作里被多条关系影响也只吊销一次', () => {
    const userId = '00000000-0000-4000-8000-000000000001';
    expect(normalizeAffectedUserIds([userId, userId, userId])).toEqual([userId]);
  });
});