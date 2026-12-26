import { describe, expect, it, vi } from 'vitest';

import type { Db, DbQueryResult } from './db.ts';
import type { PlatformWriteScope } from './platform-system.ts';
import { deletePlatformTenant, setPlatformTenantActive } from './platform-tenants.ts';

const scope: PlatformWriteScope = { tokenVersion: 1, kind: 'platform-admin', userId: '平台管理员（测试）' };
const firstUserId = '00000000-0000-4000-8000-000000000001';
const secondUserId = '00000000-0000-4000-8000-000000000002';
const thirdUserId = '00000000-0000-4000-8000-000000000003';
const tenant = {
  id: '00000000-0000-4000-8000-000000000004',
  name: '平台公司（测试）',
  contact_name: null,
  contact_phone: null,
  remark: null,
  is_active: true,
  project_count: 0,
  created_at: new Date('2026-01-01T00:00:00Z'),
};

function mockTransaction() {
  const query = vi.fn<Db['query']>().mockResolvedValue({ rows: [], rowCount: 0 });
  query.mockResolvedValueOnce({ rows: [{ id: scope.userId }], rowCount: 1 });
  const tx: Db = {
    query: <Row>(sql: string, params?: readonly unknown[]) =>
      query(sql.replace(/\s+/gu, ' ').trim(), params) as Promise<DbQueryResult<Row>>,
    transaction: vi.fn(),
    close: vi.fn(),
  };
  const db: Db = { ...tx, transaction: (fn) => fn(tx) };
  return { db, query };
}

describe('平台公司成员会话吊销锁序', () => {
  it('停用查询显式按用户 ID 升序去重，只逐个吊销会话', async () => {
    const { db, query } = mockTransaction();
    query.mockResolvedValueOnce({ rows: [tenant], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ user_id: firstUserId }, { user_id: secondUserId }], rowCount: 2 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: tenant.id }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ ...tenant, is_active: false }], rowCount: 1 });

    const outcome = await setPlatformTenantActive(db, scope, tenant.id, false);
    expect(query).toHaveBeenNthCalledWith(1, expect.stringContaining('token_version=$2'), [scope.userId, 1, 'admin']);
    expect(outcome).toMatchObject({ kind: 'updated', tenant: { id: tenant.id, isActive: false } });
    expect(query).toHaveBeenNthCalledWith(3,
      'SELECT DISTINCT user_id FROM tenant_members WHERE tenant_id = $1 ORDER BY user_id', [tenant.id]);
    const revokeSession = 'UPDATE auth_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL';
    expect(query.mock.calls.filter(([sql]) => sql.startsWith('UPDATE '))).toEqual([
      [revokeSession, [firstUserId]],
      [revokeSession, [secondUserId]],
      ['UPDATE tenants SET is_active = $2 WHERE id = $1 RETURNING id', [tenant.id, false]],
    ]);
  });

  it('删除公司只更新失去全部归属的非平台账号，随后按用户 ID 顺序吊销会话', async () => {
    const { db, query } = mockTransaction();
    query.mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [tenant], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ exists: false, can_delete: true }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [
        { user_id: firstUserId, is_platform_admin: false },
        { user_id: secondUserId, is_platform_admin: false },
        { user_id: thirdUserId, is_platform_admin: true },
      ], rowCount: 3 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ exists: false }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ exists: true }], rowCount: 1 });

    expect(await deletePlatformTenant(db, scope, tenant.id)).toEqual({ kind: 'deleted' });
    const sqls = query.mock.calls.map(([sql]) => String(sql));
    const deleteAt = sqls.findIndex((sql) => sql.startsWith('DELETE FROM tenants WHERE id = $1'));
    const remainingAt = sqls.findIndex((sql) => sql.startsWith('SELECT EXISTS (SELECT 1 FROM tenant_members WHERE user_id = $1)'));
    expect(deleteAt).toBeGreaterThan(-1);
    expect(remainingAt).toBeGreaterThan(deleteAt);
    expect(query).toHaveBeenNthCalledWith(2, expect.stringMatching(/^SELECT pg_advisory_xact_lock/u), undefined);
    expect(query).toHaveBeenNthCalledWith(5, expect.stringMatching(/ ORDER BY tm\.user_id$/u), [tenant.id]);
    const revokeSession = 'UPDATE auth_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL';
    expect(query.mock.calls.filter(([sql]) => sql.startsWith('UPDATE '))).toEqual([
      ['UPDATE users SET is_active = FALSE, token_version = token_version + 1 WHERE id = $1', [firstUserId]],
      [revokeSession, [firstUserId]],
      [revokeSession, [secondUserId]],
      [revokeSession, [thirdUserId]],
    ]);
  });
});
