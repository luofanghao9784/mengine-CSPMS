import { expect, it } from 'vitest';

import type { AppHandle } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import type { Db } from '../data/db.ts';
import { addTenantMember, findRoleIdByCode, provisionTenantOwnerMember } from '../data/tenant-members.ts';
import { createTenant } from '../data/tenants.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { tScope } from '../data/test-scope.ts';
import { createUser } from '../data/users.ts';
import { withSchema } from '../db/test-database.ts';
import { connectPg, registerDatabaseSuite } from '../db/test-support.ts';
import { ACCESS_TEST_PASSWORD, loginToken } from './access-test-seed.ts';
import { expectRouteError, headers, onlyRow, withPartyEditHarness } from './platform-party-account-edit.test-support.ts';
import { runWithTestCleanup } from './test-cleanup.test-support.ts';

type App = AppHandle['app'];
type Response = Awaited<ReturnType<App['inject']>>;

async function waitForBlockedStatement(db: Db, blockerPid: number, statement: RegExp): Promise<number> {
  let pid: number | undefined;
  await expect.poll(async () => {
    const { rows } = await db.query<{ pid: number; query: string }>(
      `SELECT pid, query FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'
         AND $1::int = ANY(pg_blocking_pids(pid))`,
      [blockerPid],
    );
    pid = rows[0]?.pid;
    return rows.map((row) => row.query);
  }, { message: '未观察到目标 SQL 等待指定连接释放锁' }).toEqual([expect.stringMatching(statement)]);
  return pid!;
}

async function expectUserLockBeforeSessions(
  databaseUrl: string,
  db: Db,
  userId: string,
  sessionId: string,
  send: () => Promise<Response>,
): Promise<Response> {
  let request: Promise<Response> | undefined;
  let settled: Promise<unknown> | undefined;
  await runWithTestCleanup(async (defer) => {
    defer(async () => { await settled; });
    const userLocker = await connectPg(databaseUrl);
    defer(() => userLocker.end());
    await userLocker.query('BEGIN');
    defer(async () => { await userLocker.query('ROLLBACK'); });
    const lockedUser = await userLocker.query<{ id: string; pid: number }>(
      'SELECT id, pg_backend_pid() AS pid FROM users WHERE id = $1 FOR UPDATE', [userId]);
    expect(lockedUser.rows.map((row) => row.id)).toEqual([userId]);

    const sessionLocker = await connectPg(databaseUrl);
    defer(() => sessionLocker.end());
    await sessionLocker.query('BEGIN');
    defer(async () => { await sessionLocker.query('ROLLBACK'); });

    request = send();
    settled = Promise.allSettled([request]);
    await waitForBlockedStatement(db, lockedUser.rows[0]!.pid, /^UPDATE users SET token_version = token_version \+ 1/u);

    // 旧锁序下请求已经锁住会话行，NOWAIT 会立即报 55P03。
    const { rows } = await sessionLocker.query<{ id: string }>(
      'SELECT id FROM auth_sessions WHERE user_id = $1 FOR UPDATE NOWAIT', [userId]);
    expect(rows).toEqual([{ id: sessionId }]);
  });
  return await request!;
}

function readAccount(db: Db, userId: string) {
  return onlyRow<{ token_version: number; is_active: boolean }>(db,
    'SELECT token_version, is_active FROM users WHERE id = $1', userId);
}

function readSession(db: Db, userId: string) {
  return onlyRow<{ id: string; revoked_at: Date | null }>(db,
    'SELECT id, revoked_at FROM auth_sessions WHERE user_id = $1', userId);
}

function authMe(app: App, token: string) {
  return app.inject({ method: 'GET', url: '/auth/me', headers: headers(token) });
}

async function createTestStaff(db: Db, tenantIds: readonly string[]) {
  const user = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '锁序回归员工（测试）',
    passwordHash: await hashPassword(ACCESS_TEST_PASSWORD),
  });
  const roleId = await findRoleIdByCode(db, 'company_user');
  const members = [];
  for (const tenantId of tenantIds) {
    members.push(await addTenantMember(db, tScope(tenantId), { userId: user.id, kind: 'staff', roleId }));
  }
  return { user, members };
}

registerDatabaseSuite('CSP-381 会话吊销锁序', (database) => {
  const databaseUrl = (suffix: string) => withSchema(database.config.migrationUrl, `${database.schema}_${suffix}`);

  it('平台停用联系人先等用户行，放锁后只递增一次版本并吊销旧会话', async () => {
    const suffix = 'contact_lock_order';
    await withPartyEditHarness(database, suffix, async ({ app, db, fixture }) => {
      const { tenantId, party, contact, member } = fixture.a;
      const query = `type=owner&tenantId=${tenantId}`;
      const url = `/platform/parties/${party.id}/contacts/${member.id}/status?${query}`;
      const list = (token: string) => app.inject({
        method: 'GET', url: `/platform/party-accounts?${query}`, headers: headers(token),
      });
      const deactivate = (token: string) => app.inject({
        method: 'PATCH', url, headers: headers(token), payload: { isActive: false },
      });

      expectRouteError(await list(fixture.companyToken), 403, 'FORBIDDEN');
      expectRouteError(await deactivate(fixture.companyToken), 403, 'FORBIDDEN');
      const allowedList = await list(fixture.platformToken);
      expect(allowedList.statusCode).toBe(200);
      expect(allowedList.json<{ items: { id: string }[] }>().items.map((item) => item.id)).toEqual([party.id]);
      expect((await authMe(app, fixture.contactToken)).statusCode).toBe(200);

      const before = await readAccount(db, contact.id);
      const session = await readSession(db, contact.id);
      expect(session.revoked_at).toBeNull();
      const off = await expectUserLockBeforeSessions(databaseUrl(suffix), db, contact.id, session.id,
        () => deactivate(fixture.platformToken));
      expect(off.statusCode).toBe(200);
      expect(off.json<{ account: { memberId: string; isActive: boolean } }>().account).toMatchObject({
        memberId: member.id, isActive: false,
      });
      expectRouteError(await authMe(app, fixture.contactToken), 401, 'UNAUTHENTICATED');
      expect(await readAccount(db, contact.id)).toEqual({ ...before, token_version: before.token_version + 1 });
      expect(await readSession(db, contact.id)).toEqual({ id: session.id, revoked_at: expect.any(Date) });
    });
  });

  it('公司删除成员并停用最后归属时先等用户行，放锁后只递增一次版本并吊销旧会话', async () => {
    const suffix = 'staff_lock_order';
    await withPartyEditHarness(database, suffix, async ({ app, db, fixture }) => {
      const { tenantId } = fixture.a;
      const { user, members: [member] } = await createTestStaff(db, [tenantId]);
      const token = await loginToken(app, user.phone);
      const url = `/company/members/${member!.id}`;
      const detail = (actorToken: string) => app.inject({
        method: 'GET', url, headers: headers(actorToken, tenantId),
      });
      const remove = (actorToken: string) => app.inject({
        method: 'DELETE', url, headers: headers(actorToken, tenantId),
      });

      expectRouteError(await detail(token), 403, 'FORBIDDEN');
      expectRouteError(await remove(token), 403, 'FORBIDDEN');
      const allowedDetail = await detail(fixture.companyToken);
      expect(allowedDetail.statusCode).toBe(200);
      expect(allowedDetail.json<{ id: string; canDelete: boolean }>()).toMatchObject({
        id: member!.id, canDelete: true,
      });
      expect((await authMe(app, token)).statusCode).toBe(200);

      const before = await readAccount(db, user.id);
      const session = await readSession(db, user.id);
      expect(session.revoked_at).toBeNull();
      const deleted = await expectUserLockBeforeSessions(databaseUrl(suffix), db, user.id, session.id,
        () => remove(fixture.companyToken));
      expect(deleted.statusCode).toBe(200);
      expect(deleted.json()).toEqual({ id: member!.id, ok: true });
      expectRouteError(await authMe(app, token), 401, 'UNAUTHENTICATED');
      expect(await readAccount(db, user.id)).toEqual({ ...before, token_version: before.token_version + 1 });
      expect(await readSession(db, user.id)).toEqual({ id: session.id, revoked_at: expect.any(Date) });
    });
  });
  it('平台并发删除同一用户的两家公司时，最后一个删除事务停用账号且只递增一次版本', async () => {
    const suffix = 'tenant_delete_shared_user';
    await withPartyEditHarness(database, suffix, async ({ app, db, fixture }) => {
      const first = await createTenant(db, '锁序回归甲公司（测试）');
      const second = await createTenant(db, '锁序回归乙公司（测试）');
      // 只允许删除未激活且没有普通成员的公司。两家误开户共享一个仍须首次改密的主管理员。
      const user = await createUser(db, {
        phone: nextUniqueTestPhone(),
        displayName: '锁序回归主管理员（测试）',
        passwordHash: await hashPassword(ACCESS_TEST_PASSWORD),
        mustChangePassword: true,
      });
      const adminRoleId = await findRoleIdByCode(db, 'company_admin');
      for (const tenantId of [first.id, second.id]) {
        await provisionTenantOwnerMember(db, { tenantId, userId: user.id, adminRoleId });
      }
      const token = await loginToken(app, user.phone);
      expect((await authMe(app, token)).statusCode).toBe(200);
      const before = await readAccount(db, user.id);
      const session = await readSession(db, user.id);
      expect(session.revoked_at).toBeNull();
      const remove = (tenantId: string) => app.inject({
        method: 'DELETE', url: `/platform/tenants/${tenantId}`, headers: headers(fixture.platformToken),
      });

      const requests: Promise<Response>[] = [];
      const settled: Promise<unknown>[] = [];
      await runWithTestCleanup(async (defer) => {
        defer(async () => { await Promise.all(settled); });
        const sessionLocker = await connectPg(databaseUrl(suffix));
        defer(() => sessionLocker.end());
        await sessionLocker.query('BEGIN');
        defer(async () => { await sessionLocker.query('ROLLBACK'); });
        const sessionLock = await sessionLocker.query<{ id: string; pid: number }>(
          'SELECT id, pg_backend_pid() AS pid FROM auth_sessions WHERE id = $1 FOR UPDATE', [session.id]);
        expect(sessionLock.rows.map((row) => row.id)).toEqual([session.id]);

        const firstDelete = remove(first.id);
        requests.push(firstDelete);
        settled.push(Promise.allSettled([firstDelete]));
        const firstPid = await waitForBlockedStatement(db, sessionLock.rows[0]!.pid, /^UPDATE auth_sessions/u);
        const secondDelete = remove(second.id);
        requests.push(secondDelete);
        settled.push(Promise.allSettled([secondDelete]));
        await waitForBlockedStatement(db, firstPid, /^SELECT pg_advisory_xact_lock/u);
      });

      expect((await Promise.all(requests)).map((response) => response.statusCode)).toEqual([204, 204]);
      expectRouteError(await authMe(app, token), 401, 'UNAUTHENTICATED');
      expect(await readAccount(db, user.id)).toEqual({ is_active: false, token_version: before.token_version + 1 });
      expect(await readSession(db, user.id)).toEqual({ id: session.id, revoked_at: expect.any(Date) });
    });
  });
});
