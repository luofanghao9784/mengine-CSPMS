import { randomUUID } from 'node:crypto';

import { expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { createDb, type Db } from '../data/db.ts';
import type { UserRecord } from '../data/types.ts';
import { createUser } from '../data/users.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import { connectPg, registerDatabaseSuite, runCli } from '../db/test-support.ts';
import { loadEnv } from '../env.ts';

const TEST_PHONE = '19900000380';
const TEST_PASSWORD = '测试-登录绑定-原口令';
const NEW_PASSWORD = '测试-登录绑定-新口令';
const TEST_ENV = loadEnv({ APP_ENV: 'test', PORT: '3100', TOKEN_SECRET: randomUUID() });

interface LoginHarness {
  readonly app: AppHandle['app'];
  readonly db: Db;
  readonly dbUrl: string;
  readonly tenantId: string;
  readonly user: UserRecord;
}

async function createLoginUser(
  db: Db,
  tenantId: string,
  phone: string,
  displayName: string,
  password: string,
): Promise<UserRecord> {
  const user = await createUser(db, { phone, displayName, passwordHash: await hashPassword(password) });
  const membership = await db.query(
    `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id)
     SELECT $1, $2, 'staff', id FROM roles WHERE code = 'company_user'`,
    [tenantId, user.id],
  );
  expect(membership.rowCount).toBe(1);
  return user;
}

async function login(app: AppHandle['app'], password = TEST_PASSWORD) {
  return app.inject({ method: 'POST', url: '/auth/login', payload: { phone: TEST_PHONE, password } });
}

async function loginWhileUserLocked(
  { app, db, dbUrl, user }: LoginHarness,
  change?: (locker: Awaited<ReturnType<typeof connectPg>>) => Promise<void>,
) {
  const locker = await connectPg(dbUrl);
  let request: ReturnType<typeof login> | undefined;
  try {
    await locker.query('BEGIN');
    const locked = await locker.query<{ id: string; pid: number }>(
      'SELECT id, pg_backend_pid() AS pid FROM users WHERE id = $1 FOR UPDATE',
      [user.id],
    );
    const row = locked.rows[0];
    if (row === undefined) {
      throw new Error('测试准备失败：待登录用户不存在');
    }

    request = login(app);
    const completed = request.then(() => null);
    let waitingPid: number | null | undefined;
    while (waitingPid === undefined) {
      const activity = db.query<{ pid: number }>(
        `SELECT pid FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'
           AND $1::int = ANY(pg_blocking_pids(pid))`,
        [row.pid],
      );
      waitingPid = await Promise.race([completed, activity.then(({ rows }) => rows[0]?.pid)]);
    }
    // 等锁状态可能比同一快照中的 SQL 文本更新。确认阻塞后，用新快照读取同一连接的语句。
    const activity = await db.query<{ query: string }>(
      `SELECT query FROM pg_stat_activity
       WHERE pid = $1 AND wait_event_type = 'Lock' AND $2::int = ANY(pg_blocking_pids(pid))`,
      [waitingPid, row.pid],
    );
    const waitingQuery = activity.rows[0]?.query;
    // 用户外键也会等待该行，必须确认阻塞点是签发前的凭据复核。
    expect(waitingQuery, '登录须等到凭据复核取得用户行锁').toMatch(/FROM users WHERE id = \$1 FOR SHARE/u);

    if (change === undefined) {
      await locker.query('ROLLBACK');
    } else {
      await change(locker);
      await locker.query('COMMIT');
    }
  } finally {
    try {
      await locker.end();
    } finally {
      if (request !== undefined) await Promise.allSettled([request]);
    }
  }
  return request;
}

async function expectBindingRejected(db: Db, response: Awaited<ReturnType<typeof login>>): Promise<void> {
  expect(response.statusCode).toBe(401);
  const body = response.json<{ code: string; message: string; token?: string }>();
  expect(body.code).toBe('INVALID_CREDENTIALS');
  expect(body.message).toBe('未能获取您的权限信息，请确认用户名或密码是否正确');
  expect(body.token).toBeUndefined();
  const sessions = await db.query('SELECT user_id FROM auth_sessions');
  expect(sessions.rows).toEqual([]);
}

async function readLoginAttempts(db: Db) {
  const attempts = await db.query<{
    key_type: string;
    key_value: string;
    fail_count: number;
    window_started_at: Date;
    locked_until: Date | null;
  }>(
    `SELECT key_type, key_value, fail_count, window_started_at, locked_until
     FROM login_attempts ORDER BY key_type, key_value`,
  );
  return attempts.rows;
}

registerDatabaseSuite('CSP-380 登录凭据绑定', ({ config }) => {
  async function withHarness(suffix: string, run: (harness: LoginHarness) => Promise<void>): Promise<void> {
    const schema = `${config.schema}_login_binding_${suffix}`;
    const dbUrl = withSchema(config.migrationUrl, schema);
    const db = createDb(dbUrl);
    const handle = buildApp({ env: TEST_ENV, db, sink: { write: () => {} } });
    try {
      expect((await runCli(['migrate'], { DATABASE_URL: dbUrl })).code).toBe(0);
      const tenant = await db.query<{ id: string }>(
        `INSERT INTO tenants (name) VALUES ('登录绑定公司（测试）') RETURNING id`,
      );
      const tenantId = tenant.rows[0]?.id;
      if (tenantId === undefined) throw new Error('测试准备失败：登录公司未创建');
      const user = await createLoginUser(db, tenantId, TEST_PHONE, '原手机号用户（测试）', TEST_PASSWORD);
      await handle.app.ready();
      await run({ app: handle.app, db, dbUrl, tenantId, user });
    } finally {
      try {
        await handle.app.close();
      } finally {
        try {
          await Promise.all([handle.database.close(), db.close()]);
        } finally {
          await dropSchema(config.migrationUrl, schema);
        }
      }
    }
  }

  it('验密后手机号转给另一用户，返回 401，双方无会话且失败计数原样保留', async () => {
    await withHarness('phone', async (harness) => {
      const { app, db, tenantId, user } = harness;
      const other = await createLoginUser(db, tenantId, '19900000381', '接收手机号用户（测试）', NEW_PASSWORD);
      const wrongPassword = await login(app, '测试-登录绑定-错误口令');
      expect(wrongPassword.statusCode).toBe(401);
      const before = await readLoginAttempts(db);
      expect(before.map(({ key_type, fail_count }) => [key_type, fail_count])).toEqual([['ip', 1], ['phone', 1]]);

      const response = await loginWhileUserLocked(harness, async (locker) => {
        const moved = await locker.query('UPDATE users SET phone = $2 WHERE id = $1', [user.id, '19900000382']);
        expect(moved.rowCount).toBe(1);
        const reassigned = await locker.query('UPDATE users SET phone = $2 WHERE id = $1', [other.id, TEST_PHONE]);
        expect(reassigned.rowCount).toBe(1);
      });

      await expectBindingRejected(db, response);
      expect(await readLoginAttempts(db)).toEqual(before);
    });
  });

  it.each([
    {
      suffix: 'reset',
      change: '重置口令并递增令牌版本',
      sql: 'UPDATE users SET password_hash = $2, token_version = token_version + 1, must_change_password = TRUE WHERE id = $1',
      changesHash: true,
    },
    {
      suffix: 'version',
      change: '仅递增令牌版本',
      sql: 'UPDATE users SET token_version = token_version + 1 WHERE id = $1',
      changesHash: false,
    },
    {
      suffix: 'hash',
      change: '仅替换密码哈希',
      sql: 'UPDATE users SET password_hash = $2 WHERE id = $1',
      changesHash: true,
    },
    {
      suffix: 'deleted',
      change: '删除原用户',
      sql: 'DELETE FROM users WHERE id = $1',
      changesHash: false,
    },
  ])('验密后$change，返回 401 且无新会话', async ({ suffix, sql, changesHash }) => {
    await withHarness(suffix, async (harness) => {
      const params = [harness.user.id];
      if (changesHash) params.push(await hashPassword(NEW_PASSWORD));
      const response = await loginWhileUserLocked(harness, async (locker) => {
        expect((await locker.query(sql, params)).rowCount).toBe(1);
      });
      await expectBindingRejected(harness.db, response);
    });
  });

  it('持锁事务回滚后登录 200，令牌可访问原用户的 /auth/me', async () => {
    await withHarness('rollback', async (harness) => {
      const { app, db, user } = harness;
      await db.query('UPDATE users SET token_version = 1 WHERE id = $1', [user.id]);
      const response = await loginWhileUserLocked(harness);
      expect(response.statusCode).toBe(200);
      const body = response.json<{ token: string; user: { id: string } }>();
      expect(body.user.id).toBe(user.id);
      const sessions = await db.query('SELECT user_id FROM auth_sessions');
      expect(sessions.rows).toEqual([{ user_id: user.id }]);

      const me = await app.inject({ method: 'GET', url: '/auth/me', headers: { authorization: `Bearer ${body.token}` } });
      expect(me.statusCode).toBe(200);
      expect(me.json<{ user: { id: string } }>().user.id).toBe(user.id);
    });
  });
});
