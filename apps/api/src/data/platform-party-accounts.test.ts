import { describe, expect, it, vi } from 'vitest';

import type { Db, DbQueryResult } from './db.ts';
import { listPlatformPartyAccounts } from './platform-party-accounts.ts';
import type { PlatformAdminScope } from './platform-scope.ts';

describe('平台参建单位名册列探测', () => {
  it('首次探测失败后重新探测，后续复用成功的列信息', async () => {
    const failure = new Error('测试-瞬时数据库错误');
    const probe = vi.fn()
      .mockRejectedValueOnce(failure)
      .mockResolvedValue({ rows: [{ deleted_at: true, region_codes: false }], rowCount: 1 });
    const query = vi.fn<Db['query']>().mockImplementation(async (sql) => {
      if (sql.includes('information_schema.columns')) {
        return probe();
      }
      return { rows: [{ total: 0, id: null }], rowCount: 1 };
    });
    const db: Db = {
      query: <Row>(sql: string, params?: readonly unknown[]) =>
        query(sql, params) as Promise<DbQueryResult<Row>>,
      transaction: vi.fn(),
      close: vi.fn(),
    };
    const scope: PlatformAdminScope = { kind: 'platform-admin', userId: '测试-平台管理员' };
    const list = () => listPlatformPartyAccounts(db, scope, { type: 'authority', page: 1, pageSize: 1 });

    await expect(list()).rejects.toBe(failure);
    expect(query).toHaveBeenCalledTimes(1);
    await expect(list()).resolves.toEqual({ items: [], total: 0 });
    expect(probe).toHaveBeenCalledTimes(2);
    const listSql = query.mock.calls[2]?.[0];
    expect(listSql).toContain('p.deleted_at IS NULL');
    expect(listSql).not.toContain('p.region_codes');

    await expect(list()).resolves.toEqual({ items: [], total: 0 });
    expect(probe).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[3]?.[0]).toBe(listSql);
  });
});
