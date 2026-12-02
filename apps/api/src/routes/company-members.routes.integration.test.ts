/**
 * F-35 公司成员管理接口集成用例。
 */

import { describe, expect, it } from 'vitest';

import { redactIdCard } from '@mengine/shared';

import { buildApp, type AppHandle } from '../app.ts';
import { findCompanyMemberProfile, type CompanyMemberDetail } from '../data/company-members.ts';
import { createDb, type Db } from '../data/db.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { tScope } from '../data/test-scope.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  DATABASE_INTEGRATION_TIMEOUT_MS,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
import { ACCESS_TEST_PASSWORD, type AccessFixture, loginToken, seedAccessFixture } from './access-test-seed.ts';

const BASE_ENV: ApiEnv = {
  APP_ENV: 'test',
  PORT: 3100,
  HOST: '127.0.0.1',
  LOG_LEVEL: 'trace',
  TOKEN_SECRET: '测试-假签名密钥-0123456789abcdefghijklmnopqrstuvwxyz',
  TOKEN_TTL_SECONDS: 3600,
  TOKEN_REMEMBER_TTL_SECONDS: 604_800,
  TOKEN_CLOCK_TOLERANCE_SECONDS: 0,
  PASSWORD_HASH_MEMORY_COST_KIB: 19_456,
  PASSWORD_HASH_TIME_COST: 2,
  PASSWORD_HASH_PARALLELISM: 1,
  LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES: 50,
  LOGIN_RATE_LIMIT_PHONE_WINDOW_SECONDS: 900,
  LOGIN_RATE_LIMIT_PHONE_LOCK_SECONDS: 900,
  LOGIN_RATE_LIMIT_IP_MAX_FAILURES: 100,
  LOGIN_RATE_LIMIT_IP_WINDOW_SECONDS: 900,
  LOGIN_RATE_LIMIT_IP_LOCK_SECONDS: 900,
  TRUST_PROXY: '127.0.0.1',
  FILE_STORAGE_DIR: DEFAULT_FILE_STORAGE_DIR,
  FILE_MAX_BYTES: DEFAULT_FILE_MAX_BYTES,
  FILE_BATCH_MAX_BYTES: DEFAULT_FILE_BATCH_MAX_BYTES,
};

interface Harness {
  readonly app: AppHandle['app'];
  readonly database: AppHandle['database'];
  readonly appDb: Db;
  readonly fixture: AccessFixture;
  readonly logs: readonly string[];
}

function headersFor(tenantId: string, token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId };
}

async function findMemberId(db: Db, tenantId: string, userId: string): Promise<string> {
  const result = await db.query<{ id: string }>(
    `SELECT id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
    [tenantId, userId],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) {
    throw new Error('测试成员不存在');
  }
  return id;
}

describe('F-35 公司成员管理接口', () => {
  registerDatabaseSuite('公司成员管理', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(
      tag: string,
      run: (harness: Harness) => Promise<void>,
    ): Promise<void> {
      const schema = `${config.schema}_${tag}`;
      const url = withSchema(config.migrationUrl, schema);
      expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
      const db = createDb(url);
      const logs: string[] = [];
      const handle = buildApp({
        env: BASE_ENV,
        db,
        sink: {
          write: (chunk) => {
            logs.push(chunk);
          },
        },
      });
      await handle.app.ready();
      try {
        const fixture = await seedAccessFixture(db);
        await run({ app: handle.app, database: handle.database, appDb: db, fixture, logs });
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    }

    it(
      '验收 1/2：公司管理员列表脱敏、排除外部联系人；无 view 权限 403',
      async () => {
        await withHarness('list_case', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const response = await app.inject({ method: 'GET', url: '/company/members', headers });
          expect(response.statusCode).toBe(200);
          const body = response.json<{
            items: Record<string, unknown>[];
            total: number;
            viewer: { isOwner: boolean; canManage: boolean };
          }>();
          expect(body.total).toBe(8);
          expect(body.items).toHaveLength(8);
          expect(body.viewer.isOwner).toBe(true);
          const owner = body.items.find((item) => item.name === '测试-租户甲主管理（演示）');
          expect(owner).toBeDefined();
          const rawPhone = fixture.tenantA.ownerPhone;
          const expectedMask = `${rawPhone.slice(0, 3)}${'*'.repeat(rawPhone.length - 7)}${rawPhone.slice(-4)}`;
          expect(owner?.phoneMasked).toBe(expectedMask);
          expect(owner?.phoneMasked).toMatch(/^\d{3}\*+\d{4}$/);
          expect(owner?.phoneMasked).not.toBe(rawPhone);
          expect(Object.keys(owner ?? {}).sort()).toEqual(
            [
              'createdAt',
              'employeeCode',
              'id',
              'isOwner',
              'isSelf',
              'name',
              'phoneMasked',
              'roleCode',
              'roleName',
              'status',
            ].sort(),
          );
          expect(owner?.employeeCode).toMatch(/^YG\d{4}$/);
          expect(JSON.stringify(body)).not.toMatch(/password|hash/iu);
          expect(body.items.map((item) => String(item.name))).not.toContain('测试-建设单位外部（演示）');
          expect(body.items.map((item) => String(item.name))).not.toContain('测试-主管部门外部（演示）');

          const filtered = await app.inject({
            method: 'GET',
            url: '/company/members?name=%E6%99%AE%E9%80%9A%E4%B8%93%E7%9B%91',
            headers,
          });
          const filteredBody = filtered.json<{ items: { name: string }[] }>();
          expect(filteredBody.items.map((item) => item.name)).toEqual(['测试-普通专监（演示）']);

          const byRole = await app.inject({
            method: 'GET',
            url: '/company/members?role=company_readonly',
            headers,
          });
          const byRoleBody = byRole.json<{ items: { name: string; roleName: string }[] }>();
          expect(byRoleBody.items.map((item) => item.name)).toEqual(['测试-只读监理员（演示）']);
          expect(byRoleBody.items[0]?.roleName).toBe('只读用户');

          for (const pattern of ['%25', '_']) {
            const literal = await app.inject({
              method: 'GET',
              url: `/company/members?name=${pattern}`,
              headers,
            });
            expect(literal.statusCode).toBe(200);
            const literalBody = literal.json<{ items: unknown[]; total: number }>();
            expect(literalBody.items).toHaveLength(0);
            expect(literalBody.total).toBe(0);
          }

          for (const user of [fixture.users.plainUser, fixture.users.readonlyInspector]) {
            const token = await loginToken(app, user.phone);
            const denied = await app.inject({
              method: 'GET',
              url: '/company/members',
              headers: headersFor(fixture.tenantA.tenantId, token),
            });
            expect(denied.statusCode).toBe(403);
            expect(denied.json<{ code: string }>().code).toBe('FORBIDDEN');
          }

          const plainToken = await loginToken(app, fixture.users.plainUser.phone);
          const readonlyToken = await loginToken(app, fixture.users.readonlyInspector.phone);
          const plainHeaders = headersFor(fixture.tenantA.tenantId, plainToken);
          const readonlyHeaders = headersFor(fixture.tenantA.tenantId, readonlyToken);
          const plainMemberId = await findMemberId(appDb, fixture.tenantA.tenantId, fixture.users.plainUser.id);
          const writeAttempts = [
            app.inject({
              method: 'POST',
              url: '/company/members',
              headers: plainHeaders,
              payload: { phone: nextUniqueTestPhone(), name: '测试-无权限新增（演示）', password: '测试口令-123', roleCode: 'company_user' },
            }),
            app.inject({
              method: 'PATCH',
              url: `/company/members/${plainMemberId}/role`,
              headers: plainHeaders,
              payload: { roleCode: 'company_user' },
            }),
            app.inject({
              method: 'POST',
              url: `/company/members/${plainMemberId}/deactivate`,
              headers: readonlyHeaders,
            }),
          ];
          for (const attempt of await Promise.all(writeAttempts)) {
            expect(attempt.statusCode).toBe(403);
            expect(attempt.json<{ code: string }>().code).toBe('FORBIDDEN');
          }
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 3：新增成功并可登录、重复成员 409、非主管理员不能指定公司管理员',
      async () => {
        await withHarness('create_case', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const phone = nextUniqueTestPhone();
          const initialPassword = '测试-初始口令-甲乙';
          const created = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers,
            payload: {
              phone,
              name: '测试-新增成员（演示）',
              password: initialPassword,
              roleCode: 'company_user',
              isActive: true,
            },
          });
          expect(created.statusCode).toBe(201);
          const createdBody = created.json<{ id: string; name: string; roleCode: string; phoneMasked: string }>();
          expect(createdBody.name).toBe('测试-新增成员（演示）');
          expect(createdBody.roleCode).toBe('company_user');
          expect(createdBody.phoneMasked).toBe(
            `${phone.slice(0, 3)}${'*'.repeat(phone.length - 7)}${phone.slice(-4)}`,
          );
          expect(JSON.stringify(createdBody)).not.toMatch(/password|hash/iu);

          const login = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone, password: initialPassword },
          });
          expect(login.statusCode).toBe(200);
          const token = login.json<{ token: string }>().token;
          const me = await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(me.statusCode).toBe(200);
          const meBody = me.json<{ tenants: { tenantId: string }[] }>();
          expect(meBody.tenants.map((tenant) => tenant.tenantId)).toEqual([fixture.tenantA.tenantId]);

          const duplicate = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers,
            payload: {
              phone,
              name: '测试-重复成员（演示）',
              password: '测试-另一口令-123',
              roleCode: 'company_user',
              isActive: true,
            },
          });
          expect(duplicate.statusCode).toBe(409);
          expect(duplicate.json<{ code: string }>().code).toBe('MEMBER_ALREADY_EXISTS');

          const existingPhone = fixture.users.otherTenantAdmin.phone;
          const linked = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers,
            payload: {
              phone: existingPhone,
              name: '测试-关联既有用户（演示）',
              password: '测试-不应生效口令',
              roleCode: 'company_readonly',
              isActive: true,
            },
          });
          expect(linked.statusCode).toBe(201);
          const oldPasswordLogin = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone: existingPhone, password: ACCESS_TEST_PASSWORD },
          });
          expect(oldPasswordLogin.statusCode).toBe(200);
          const ignoredPasswordLogin = await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { phone: existingPhone, password: '测试-不应生效口令' },
          });
          expect(ignoredPasswordLogin.statusCode).toBe(401);

          const directAdminPhone = nextUniqueTestPhone();
          const directAdmin = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers,
            payload: {
              phone: directAdminPhone,
              name: '测试-主管理员直接新增管理员（演示）',
              password: '测试-管理员口令-甲乙',
              roleCode: 'company_admin',
              isActive: true,
            },
          });
          expect(directAdmin.statusCode).toBe(201);
          const directAdminBody = directAdmin.json<{ roleCode: string; isOwner: boolean; status: string }>();
          expect(directAdminBody.roleCode).toBe('company_admin');
          expect(directAdminBody.isOwner).toBe(false);
          expect(directAdminBody.status).toBe('active');

          const plainMemberId = await findMemberId(appDb, fixture.tenantA.tenantId, fixture.users.plainUser.id);
          const promote = await app.inject({
            method: 'PATCH',
            url: `/company/members/${plainMemberId}/role`,
            headers,
            payload: { roleCode: 'company_admin' },
          });
          expect(promote.statusCode).toBe(200);
          expect(promote.json<{ roleCode: string; isOwner: boolean }>().roleCode).toBe('company_admin');
          expect(promote.json<{ isOwner: boolean }>().isOwner).toBe(false);

          const nonOwnerAdminToken = await loginToken(app, fixture.users.plainUser.phone);
          const denied = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers: headersFor(fixture.tenantA.tenantId, nonOwnerAdminToken),
            payload: {
              phone: nextUniqueTestPhone(),
              name: '测试-副管理员新增管理员（演示）',
              password: '测试-初始口令-丙丁',
              roleCode: 'company_admin',
              isActive: true,
            },
          });
          expect(denied.statusCode).toBe(403);
          expect(denied.json<{ code: string }>().code).toBe('FORBIDDEN');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'P2-2：新增公司管理员整体事务回滚，失败重试不再 409',
      async () => {
        await withHarness('create_transaction', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const phone = nextUniqueTestPhone();
          const payload = {
            phone,
            name: '测试-事务回滚成员（演示）',
            password: '测试-事务口令-123',
            roleCode: 'company_admin',
            isActive: false,
          };

          await appDb.query(
            `CREATE FUNCTION test_fail_promotion() RETURNS trigger
             LANGUAGE plpgsql AS $$
             BEGIN
               IF NEW.role_id = (SELECT id FROM roles WHERE code = 'company_admin') THEN
                 RAISE EXCEPTION '测试-注入角色提升失败';
               END IF;
               RETURN NEW;
             END;
             $$`,
          );
          await appDb.query(
            `CREATE TRIGGER test_fail_promotion
             BEFORE UPDATE OF role_id ON tenant_members
             FOR EACH ROW EXECUTE FUNCTION test_fail_promotion()`,
          );
          try {
            const failed = await app.inject({ method: 'POST', url: '/company/members', headers, payload });
            expect(failed.statusCode).toBe(500);
          } finally {
            await appDb.query('DROP TRIGGER test_fail_promotion ON tenant_members');
            await appDb.query('DROP FUNCTION test_fail_promotion()');
          }

          const orphanUsers = await appDb.query<{ count: number }>(
            `SELECT count(*)::int AS count FROM users WHERE phone = $1`,
            [phone],
          );
          expect(orphanUsers.rows[0]?.count).toBe(0);
          const orphanMembers = await appDb.query<{ count: number }>(
            `SELECT count(*)::int AS count FROM tenant_members WHERE tenant_id = $1 AND user_id IN (
               SELECT id FROM users WHERE phone = $2
             )`,
            [fixture.tenantA.tenantId, phone],
          );
          expect(orphanMembers.rows[0]?.count).toBe(0);

          const retry = await app.inject({ method: 'POST', url: '/company/members', headers, payload });
          expect(retry.statusCode).toBe(201);
          const retryBody = retry.json<{ roleCode: string; isOwner: boolean; status: string }>();
          expect(retryBody.roleCode).toBe('company_admin');
          expect(retryBody.isOwner).toBe(false);
          expect(retryBody.status).toBe('inactive');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'P2-3：唯一约束冲突映射 409 且日志不写 DETAIL 里的电话',
      async () => {
        await withHarness('unique_conflict', async ({ app, appDb, fixture, logs }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const phone = nextUniqueTestPhone();
          const detailMarker = '19900001234';
          const payload = {
            phone,
            name: '测试-唯一冲突成员（演示）',
            password: '测试-冲突口令-123',
            roleCode: 'company_user',
            isActive: true,
          };

          await appDb.query(
            `CREATE FUNCTION test_unique_violation() RETURNS trigger
             LANGUAGE plpgsql AS $$
             BEGIN
               RAISE EXCEPTION USING
                 ERRCODE = '23505',
                 MESSAGE = 'duplicate key value violates unique constraint "tenant_members_tenant_user_key"',
                 DETAIL = 'Key (phone)=(${detailMarker}) already exists.';
               RETURN NEW;
             END;
             $$`,
          );
          await appDb.query(
            `CREATE TRIGGER test_unique_violation
             BEFORE INSERT ON tenant_members
             FOR EACH ROW EXECUTE FUNCTION test_unique_violation()`,
          );
          const conflict = await (async () => {
            try {
              return await app.inject({ method: 'POST', url: '/company/members', headers, payload });
            } finally {
              await appDb.query('DROP TRIGGER test_unique_violation ON tenant_members');
              await appDb.query('DROP FUNCTION test_unique_violation()');
            }
          })();

          expect(conflict.statusCode).toBe(409);
          const conflictBody = conflict.json<{ code: string; requestId: string }>();
          expect(conflictBody.code).toBe('MEMBER_ALREADY_EXISTS');
          const conflictLogs = logs.filter((line) => line.includes(conflictBody.requestId));
          expect(conflictLogs.some((line) => line.includes('unique constraint violation'))).toBe(true);
          for (const line of conflictLogs) {
            expect(line).not.toContain(detailMarker);
            expect(line).not.toContain('DETAIL');
            expect(line).not.toContain('already exists');
          }

          const orphanUsers = await appDb.query<{ count: number }>(
            `SELECT count(*)::int AS count FROM users WHERE phone = $1`,
            [phone],
          );
          expect(orphanUsers.rows[0]?.count).toBe(0);

          const retry = await app.inject({ method: 'POST', url: '/company/members', headers, payload });
          expect(retry.statusCode).toBe(201);
          expect(retry.json<{ roleCode: string }>().roleCode).toBe('company_user');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 4/5：不能改/停自己与主管理员；主管理员可提升普通用户，非主管理员不能动管理员',
      async () => {
        await withHarness('admin_rules', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const ownerMemberId = await findMemberId(appDb, fixture.tenantA.tenantId, fixture.tenantA.ownerUserId);
          const plainMemberId = await findMemberId(appDb, fixture.tenantA.tenantId, fixture.users.plainUser.id);
          const readonlyMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.readonlyInspector.id,
          );

          const selfRole = await app.inject({
            method: 'PATCH',
            url: `/company/members/${ownerMemberId}/role`,
            headers,
            payload: { roleCode: 'company_user' },
          });
          expect(selfRole.statusCode).toBe(409);
          expect(selfRole.json<{ code: string }>().code).toBe('CANNOT_MODIFY_SELF');

          const selfDeactivate = await app.inject({
            method: 'POST',
            url: `/company/members/${ownerMemberId}/deactivate`,
            headers,
          });
          expect(selfDeactivate.statusCode).toBe(409);
          expect(selfDeactivate.json<{ code: string }>().code).toBe('CANNOT_MODIFY_SELF');

          for (const memberId of [plainMemberId, readonlyMemberId]) {
            const promoted = await app.inject({
              method: 'PATCH',
              url: `/company/members/${memberId}/role`,
              headers,
              payload: { roleCode: 'company_admin' },
            });
            expect(promoted.statusCode).toBe(200);
            expect(promoted.json<{ roleCode: string }>().roleCode).toBe('company_admin');
          }

          const plainAdminToken = await loginToken(app, fixture.users.plainUser.phone);
          const plainAdminHeaders = headersFor(fixture.tenantA.tenantId, plainAdminToken);

          const ownerRole = await app.inject({
            method: 'PATCH',
            url: `/company/members/${ownerMemberId}/role`,
            headers: plainAdminHeaders,
            payload: { roleCode: 'company_user' },
          });
          expect(ownerRole.statusCode).toBe(409);
          expect(ownerRole.json<{ code: string }>().code).toBe('CANNOT_MODIFY_OWNER');

          const ownerDeactivate = await app.inject({
            method: 'POST',
            url: `/company/members/${ownerMemberId}/deactivate`,
            headers: plainAdminHeaders,
          });
          expect(ownerDeactivate.statusCode).toBe(409);
          expect(ownerDeactivate.json<{ code: string }>().code).toBe('CANNOT_MODIFY_OWNER');

          const peerRole = await app.inject({
            method: 'PATCH',
            url: `/company/members/${readonlyMemberId}/role`,
            headers: plainAdminHeaders,
            payload: { roleCode: 'company_user' },
          });
          expect(peerRole.statusCode).toBe(403);
          expect(peerRole.json<{ code: string }>().code).toBe('FORBIDDEN');

          const peerDeactivate = await app.inject({
            method: 'POST',
            url: `/company/members/${readonlyMemberId}/deactivate`,
            headers: plainAdminHeaders,
          });
          expect(peerDeactivate.statusCode).toBe(403);
          expect(peerDeactivate.json<{ code: string }>().code).toBe('FORBIDDEN');

          const peer = await appDb.query<{ role_id: string; is_active: boolean }>(
            `SELECT m.role_id, m.is_active FROM tenant_members m WHERE m.tenant_id = $1 AND m.id = $2`,
            [fixture.tenantA.tenantId, readonlyMemberId],
          );
          const adminRole = await appDb.query<{ id: string }>(`SELECT id FROM roles WHERE code = 'company_admin'`);
          expect(peer.rows[0]?.role_id).toBe(adminRole.rows[0]?.id);
          expect(peer.rows[0]?.is_active).toBe(true);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 6：停用后旧令牌立即 401，启用后重新登录可用',
      async () => {
        await withHarness('deactivate_case', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const plainMemberId = await findMemberId(appDb, fixture.tenantA.tenantId, fixture.users.plainUser.id);
          const promoted = await app.inject({
            method: 'PATCH',
            url: `/company/members/${plainMemberId}/role`,
            headers,
            payload: { roleCode: 'company_admin' },
          });
          expect(promoted.statusCode).toBe(200);
          const plainToken = await loginToken(app, fixture.users.plainUser.phone);
          const plainHeaders = headersFor(fixture.tenantA.tenantId, plainToken);

          const before = await app.inject({ method: 'GET', url: '/company/members', headers: plainHeaders });
          expect(before.statusCode).toBe(200);

          const deactivated = await app.inject({
            method: 'POST',
            url: `/company/members/${plainMemberId}/deactivate`,
            headers,
          });
          expect(deactivated.statusCode).toBe(200);
          expect(deactivated.json<{ status: string }>().status).toBe('inactive');

          const oldToken = await app.inject({ method: 'GET', url: '/company/members', headers: plainHeaders });
          expect(oldToken.statusCode).toBe(401);
          expect(oldToken.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

          const activated = await app.inject({
            method: 'POST',
            url: `/company/members/${plainMemberId}/activate`,
            headers,
          });
          expect(activated.statusCode).toBe(200);
          expect(activated.json<{ status: string }>().status).toBe('active');

          const stillOld = await app.inject({ method: 'GET', url: '/company/members', headers: plainHeaders });
          expect(stillOld.statusCode).toBe(401);

          const freshToken = await loginToken(app, fixture.users.plainUser.phone);
          const fresh = await app.inject({
            method: 'GET',
            url: '/company/members',
            headers: headersFor(fixture.tenantA.tenantId, freshToken),
          });
          expect(fresh.statusCode).toBe(200);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      'P2-1：停用本租户成员只影响本租户，另一公司旧令牌仍 200；本租户 403',
      async () => {
        await withHarness('multi_tenant_deactivate', async ({ app, appDb, fixture }) => {
          const bToken = await loginToken(app, fixture.users.otherTenantAdmin.phone);
          const bHeaders = headersFor(fixture.tenantB.tenantId, bToken);
          const aOwnerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const aHeaders = headersFor(fixture.tenantA.tenantId, aOwnerToken);

          const linked = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers: aHeaders,
            payload: {
              phone: fixture.users.otherTenantAdmin.phone,
              name: '测试-跨公司管理员（演示）',
              password: '测试-不会生效口令-123',
              roleCode: 'company_admin',
              isActive: true,
            },
          });
          expect(linked.statusCode).toBe(201);
          const linkedBody = linked.json<{ id: string; roleCode: string; isOwner: boolean }>();
          expect(linkedBody.roleCode).toBe('company_admin');
          expect(linkedBody.isOwner).toBe(false);

          const beforeA = await app.inject({ method: 'GET', url: '/company/members', headers: {
            authorization: `Bearer ${bToken}`,
            'x-tenant-id': fixture.tenantA.tenantId,
          } });
          expect(beforeA.statusCode).toBe(200);

          const versionBefore = await appDb.query<{ token_version: number }>(
            `SELECT token_version FROM users WHERE id = $1`,
            [fixture.users.otherTenantAdmin.id],
          );

          const deactivated = await app.inject({
            method: 'POST',
            url: `/company/members/${linkedBody.id}/deactivate`,
            headers: aHeaders,
          });
          expect(deactivated.statusCode).toBe(200);
          expect(deactivated.json<{ status: string }>().status).toBe('inactive');

          const afterA = await app.inject({
            method: 'GET',
            url: '/company/members',
            headers: {
              authorization: `Bearer ${bToken}`,
              'x-tenant-id': fixture.tenantA.tenantId,
            },
          });
          expect(afterA.statusCode).toBe(403);
          expect(afterA.json<{ code: string }>().code).toBe('FORBIDDEN');

          const afterB = await app.inject({ method: 'GET', url: '/company/members', headers: bHeaders });
          expect(afterB.statusCode).toBe(200);
          expect(afterB.json<{ viewer: { isOwner: boolean } }>().viewer.isOwner).toBe(true);

          const versionAfter = await appDb.query<{ token_version: number }>(
            `SELECT token_version FROM users WHERE id = $1`,
            [fixture.users.otherTenantAdmin.id],
          );
          expect(versionAfter.rows[0]?.token_version).toBe(versionBefore.rows[0]?.token_version);

          const membership = await appDb.query<{ tenant_id: string; is_active: boolean }>(
            `SELECT tenant_id, is_active FROM tenant_members
             WHERE user_id = $1 ORDER BY tenant_id`,
            [fixture.users.otherTenantAdmin.id],
          );
          expect(membership.rows).toHaveLength(2);
          const byTenant = new Map(membership.rows.map((row) => [row.tenant_id, row.is_active]));
          expect(byTenant.get(fixture.tenantA.tenantId)).toBe(false);
          expect(byTenant.get(fixture.tenantB.tenantId)).toBe(true);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 7：跨公司 memberId 改角色/停用 404 且乙公司数据不变；乙管理员可正常操作',
      async () => {
        await withHarness('cross_tenant', async ({ app, appDb, fixture }) => {
          const bOwnerToken = await loginToken(app, fixture.users.otherTenantAdmin.phone);
          const bHeaders = headersFor(fixture.tenantB.tenantId, bOwnerToken);
          const bPhone = nextUniqueTestPhone();
          const created = await app.inject({
            method: 'POST',
            url: '/company/members',
            headers: bHeaders,
            payload: {
              phone: bPhone,
              name: '测试-乙公司成员（演示）',
              password: '测试-乙口令-123456',
              roleCode: 'company_user',
              isActive: true,
            },
          });
          expect(created.statusCode).toBe(201);
          const bMemberId = created.json<{ id: string }>().id;

          const aOwnerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const aHeaders = headersFor(fixture.tenantA.tenantId, aOwnerToken);
          const aRole = await app.inject({
            method: 'PATCH',
            url: `/company/members/${bMemberId}/role`,
            headers: aHeaders,
            payload: { roleCode: 'company_readonly' },
          });
          expect(aRole.statusCode).toBe(404);
          expect(aRole.json<{ code: string }>().code).toBe('NOT_FOUND');
          const aDeactivate = await app.inject({
            method: 'POST',
            url: `/company/members/${bMemberId}/deactivate`,
            headers: aHeaders,
          });
          expect(aDeactivate.statusCode).toBe(404);
          expect(aDeactivate.json<{ code: string }>().code).toBe('NOT_FOUND');

          const externalMemberId = fixture.users.extOwner.memberId;
          const externalRole = await app.inject({
            method: 'PATCH',
            url: `/company/members/${externalMemberId}/role`,
            headers: aHeaders,
            payload: { roleCode: 'company_user' },
          });
          expect(externalRole.statusCode).toBe(404);
          expect(externalRole.json<{ code: string }>().code).toBe('NOT_FOUND');
          for (const action of ['deactivate', 'activate']) {
            const externalAction = await app.inject({
              method: 'POST',
              url: `/company/members/${externalMemberId}/${action}`,
              headers: aHeaders,
            });
            expect(externalAction.statusCode).toBe(404);
            expect(externalAction.json<{ code: string }>().code).toBe('NOT_FOUND');
          }
          const externalRow = await appDb.query<{ role_id: string | null; is_active: boolean }>(
            `SELECT role_id, is_active FROM tenant_members
             WHERE tenant_id = $1 AND id = $2`,
            [fixture.tenantA.tenantId, externalMemberId],
          );
          expect(externalRow.rows[0]?.role_id).toBeNull();
          expect(externalRow.rows[0]?.is_active).toBe(true);

          const unchanged = await appDb.query<{ role_id: string; is_active: boolean }>(
            `SELECT m.role_id, m.is_active FROM tenant_members m WHERE m.tenant_id = $1 AND m.id = $2`,
            [fixture.tenantB.tenantId, bMemberId],
          );
          const userRole = await appDb.query<{ id: string }>(`SELECT id FROM roles WHERE code = 'company_user'`);
          expect(unchanged.rows[0]?.role_id).toBe(userRole.rows[0]?.id);
          expect(unchanged.rows[0]?.is_active).toBe(true);

          const bUpdate = await app.inject({
            method: 'PATCH',
            url: `/company/members/${bMemberId}/role`,
            headers: bHeaders,
            payload: { roleCode: 'company_readonly' },
          });
          expect(bUpdate.statusCode).toBe(200);
          expect(bUpdate.json<{ roleCode: string }>().roleCode).toBe('company_readonly');

          const aList = await app.inject({ method: 'GET', url: '/company/members', headers: aHeaders });
          expect(aList.statusCode).toBe(200);
          expect(JSON.stringify(aList.json())).not.toContain(bPhone);
          expect(JSON.stringify(aList.json())).not.toContain('测试-乙公司成员（演示）');
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 8：未登录访问公司成员接口 401 UNAUTHENTICATED',
      async () => {
        await withHarness('unauth_case', async ({ app, fixture }) => {
          const memberId = '00000000-0000-4000-8000-000000000000';
          const requests = [
            { method: 'GET' as const, url: '/company/members' },
            { method: 'POST' as const, url: '/company/members', payload: {} },
            {
              method: 'PATCH' as const,
              url: `/company/members/${memberId}/role`,
              payload: { roleCode: 'company_user' },
            },
            { method: 'POST' as const, url: `/company/members/${memberId}/deactivate` },
            { method: 'POST' as const, url: `/company/members/${memberId}/activate` },
          ];
          for (const request of requests) {
            const response = await app.inject({
              method: request.method,
              url: request.url,
              headers: { 'x-tenant-id': fixture.tenantA.tenantId },
              ...('payload' in request ? { payload: request.payload } : {}),
            });
            expect(response.statusCode).toBe(401);
            expect(response.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
          }
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-95a 详情：字段与列表一致、后 6 位按权限脱敏、无口令字段；不存在/他公司/越权按 404/403/401',
      async () => {
        await withHarness('member_detail_case', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const plainMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.plainUser.id,
          );
          const original = await appDb.query<{ display_name: string; id_card_last6: string | null }>(
            `SELECT display_name, id_card_last6 FROM users WHERE id = $1`,
            [fixture.users.plainUser.id],
          );
          await appDb.query(`UPDATE users SET id_card_last6 = '123456' WHERE id = $1`, [
            fixture.users.plainUser.id,
          ]);
          try {
            const detailResponse = await app.inject({
              method: 'GET',
              url: `/company/members/${plainMemberId}`,
              headers,
            });
            expect(detailResponse.statusCode).toBe(200);
            const detail = detailResponse.json<CompanyMemberDetail>();
            expect(Object.keys(detail).sort()).toEqual(
              [
                'createdAt',
                'employeeCode',
                'id',
                'idCardLast6',
                'isOwner',
                'isSelf',
                'name',
                'phoneMasked',
                'roleCode',
                'roleName',
                'status',
                'updatedAt',
              ].sort(),
            );
            expect(detail.id).toBe(plainMemberId);
            expect(detail.name).toBe('测试-普通专监（演示）');
            expect(detail.roleCode).toBe('company_user');
            expect(detail.roleName).toBe('普通用户');
            expect(detail.employeeCode).toMatch(/^YG\d{4}$/);
            expect(detail.phoneMasked).toMatch(/^\d{3}\*+\d{4}$/);
            expect(detail.idCardLast6).toBe('123456');

            const updatedRow = await appDb.query<{ updated_at: Date }>(
              `SELECT updated_at FROM users WHERE id = $1`,
              [fixture.users.plainUser.id],
            );
            expect(detail.updatedAt).toBe(updatedRow.rows[0]?.updated_at.toISOString());

            const listResponse = await app.inject({ method: 'GET', url: '/company/members', headers });
            expect(listResponse.statusCode).toBe(200);
            const listBody = listResponse.json<{ items: CompanyMemberDetail[] }>();
            const fromList = listBody.items.find((item) => item.id === plainMemberId);
            expect(fromList).toBeDefined();
            expect({
              name: fromList?.name,
              employeeCode: fromList?.employeeCode,
              roleCode: fromList?.roleCode,
              phoneMasked: fromList?.phoneMasked,
              status: fromList?.status,
              createdAt: fromList?.createdAt,
            }).toEqual({
              name: detail.name,
              employeeCode: detail.employeeCode,
              roleCode: detail.roleCode,
              phoneMasked: detail.phoneMasked,
              status: detail.status,
              createdAt: detail.createdAt,
            });
            expect(JSON.stringify({ detail, listBody })).not.toMatch(/password|passwordHash|hash/iu);

            const viewOnly = await findCompanyMemberProfile(
              appDb,
              tScope(fixture.tenantA.tenantId),
              plainMemberId,
              fixture.tenantA.ownerUserId,
              false,
            );
            expect(viewOnly?.idCardLast6).toBe(redactIdCard('123456'));
            expect(viewOnly?.idCardLast6).not.toBe('123456');
            const managerView = await findCompanyMemberProfile(
              appDb,
              tScope(fixture.tenantA.tenantId),
              plainMemberId,
              fixture.tenantA.ownerUserId,
              true,
            );
            expect(managerView?.idCardLast6).toBe('123456');

            const otherTenantMemberId = await findMemberId(
              appDb,
              fixture.tenantB.tenantId,
              fixture.users.otherTenantAdmin.id,
            );
            for (const memberId of [otherTenantMemberId, '00000000-0000-4000-8000-000000000000']) {
              const missing = await app.inject({
                method: 'GET',
                url: `/company/members/${memberId}`,
                headers,
              });
              expect(missing.statusCode).toBe(404);
              const body = missing.json<{ code: string; message: string }>();
              expect(body.code).toBe('NOT_FOUND');
              expect(body.message).toBe('成员不存在');
            }

            const unauthenticated = await app.inject({
              method: 'GET',
              url: `/company/members/${plainMemberId}`,
              headers: { 'x-tenant-id': fixture.tenantA.tenantId },
            });
            expect(unauthenticated.statusCode).toBe(401);
            expect(unauthenticated.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

            for (const user of [
              fixture.users.plainUser,
              fixture.users.readonlyInspector,
              fixture.users.extOwner,
            ]) {
              const token = await loginToken(app, user.phone);
              const denied = await app.inject({
                method: 'GET',
                url: `/company/members/${plainMemberId}`,
                headers: headersFor(fixture.tenantA.tenantId, token),
              });
              expect(denied.statusCode).toBe(403);
              expect(denied.json<{ code: string }>().code).toBe('FORBIDDEN');
            }
          } finally {
            await appDb.query(
              `UPDATE users SET display_name = $2, id_card_last6 = $3 WHERE id = $1`,
              [fixture.users.plainUser.id, original.rows[0]?.display_name, original.rows[0]?.id_card_last6],
            );
          }
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-95a 资料编辑：姓名/手机/后 6 位成功且列表回读一致；撞号 409 不泄露他租户；不改角色',
      async () => {
        await withHarness('member_profile_update_case', async ({ app, appDb, fixture, logs }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const plainMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.plainUser.id,
          );
          const original = await appDb.query<{
            phone: string;
            display_name: string;
            id_card_last6: string | null;
            role_id: string;
          }>(
            `SELECT u.phone, u.display_name, u.id_card_last6, m.role_id
             FROM users u
             INNER JOIN tenant_members m ON m.user_id = u.id
             WHERE m.tenant_id = $1 AND m.id = $2`,
            [fixture.tenantA.tenantId, plainMemberId],
          );
          const newPhone = nextUniqueTestPhone();
          const newName = '演示-成员甲（测试）';
          const newIdCardLast6 = '654321';
          try {
            const before = await app.inject({
              method: 'GET',
              url: `/company/members/${plainMemberId}`,
              headers,
            });
            expect(before.statusCode).toBe(200);
            const beforeBody = before.json<CompanyMemberDetail>();

            const patched = await app.inject({
              method: 'PATCH',
              url: `/company/members/${plainMemberId}`,
              headers,
              payload: {
                name: newName,
                phone: newPhone,
                idCardLast6: newIdCardLast6,
                updatedAt: beforeBody.updatedAt,
              },
            });
            expect(patched.statusCode).toBe(200);
            const patchedBody = patched.json<CompanyMemberDetail>();
            expect(patchedBody.id).toBe(plainMemberId);
            expect(patchedBody.name).toBe(newName);
            expect(patchedBody.phoneMasked).toBe(
              `${newPhone.slice(0, 3)}${'*'.repeat(newPhone.length - 7)}${newPhone.slice(-4)}`,
            );
            expect(patchedBody.idCardLast6).toBe(newIdCardLast6);
            expect(Number.isNaN(Date.parse(patchedBody.updatedAt))).toBe(false);
            expect(JSON.stringify(patchedBody)).not.toMatch(/password|passwordHash|hash/iu);

            const stored = await appDb.query<{
              phone: string;
              display_name: string;
              id_card_last6: string | null;
              role_id: string;
            }>(
              `SELECT u.phone, u.display_name, u.id_card_last6, m.role_id
               FROM users u
               INNER JOIN tenant_members m ON m.user_id = u.id
               WHERE m.tenant_id = $1 AND m.id = $2`,
              [fixture.tenantA.tenantId, plainMemberId],
            );
            expect(stored.rows[0]?.phone).toBe(newPhone);
            expect(stored.rows[0]?.display_name).toBe(newName);
            expect(stored.rows[0]?.id_card_last6).toBe(newIdCardLast6);
            expect(stored.rows[0]?.role_id).toBe(original.rows[0]?.role_id);

            const list = await app.inject({ method: 'GET', url: '/company/members', headers });
            expect(list.statusCode).toBe(200);
            const listItem = list.json<{ items: CompanyMemberDetail[] }>().items.find(
              (item) => item.id === plainMemberId,
            );
            expect(listItem?.name).toBe(newName);
            expect(listItem?.phoneMasked).toBe(patchedBody.phoneMasked);

            const after = await app.inject({
              method: 'GET',
              url: `/company/members/${plainMemberId}`,
              headers,
            });
            expect(after.statusCode).toBe(200);
            const afterBody = after.json<CompanyMemberDetail>();
            expect(afterBody.name).toBe(newName);
            expect(afterBody.phoneMasked).toBe(patchedBody.phoneMasked);
            expect(afterBody.idCardLast6).toBe(newIdCardLast6);
            expect(afterBody.updatedAt).toBe(patchedBody.updatedAt);

            const foreignPhone = fixture.users.otherTenantAdmin.phone;
            const conflict = await app.inject({
              method: 'PATCH',
              url: `/company/members/${plainMemberId}`,
              headers,
              payload: { phone: foreignPhone },
            });
            expect(conflict.statusCode).toBe(409);
            const conflictBody = conflict.json<{ code: string; message: string }>();
            expect(conflictBody.code).toBe('MEMBER_PHONE_EXISTS');
            expect(conflictBody.message).toBe('手机号已存在');
            expect(new Set(['MEMBER_ALREADY_EXISTS', conflictBody.code, 'MEMBER_UPDATE_CONFLICT']).size).toBe(3);
            const conflictText = JSON.stringify(conflictBody);
            expect(conflictText).not.toContain(foreignPhone);
            expect(conflictText).not.toContain(fixture.tenantB.tenantId);
            expect(conflictText).not.toContain(fixture.users.otherTenantAdmin.id);
            const unchanged = await appDb.query<{ phone: string }>(
              `SELECT phone FROM users WHERE id = $1`,
              [fixture.users.plainUser.id],
            );
            expect(unchanged.rows[0]?.phone).toBe(newPhone);

            for (const payload of [{ idCardLast6: '12345A' }, { idCardLast6: '1234567' }]) {
              const invalid = await app.inject({
                method: 'PATCH',
                url: `/company/members/${plainMemberId}`,
                headers,
                payload,
              });
              expect(invalid.statusCode).toBe(400);
              expect(invalid.json<{ code: string }>().code).toBe('INVALID_REQUEST');
            }

            const roleAttempt = await app.inject({
              method: 'PATCH',
              url: `/company/members/${plainMemberId}`,
              headers,
              payload: { name: newName, roleCode: 'company_admin' },
            });
            expect(roleAttempt.statusCode).toBe(200);
            const roleAfter = await appDb.query<{ role_id: string }>(
              `SELECT role_id FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
              [fixture.tenantA.tenantId, plainMemberId],
            );
            expect(roleAfter.rows[0]?.role_id).toBe(original.rows[0]?.role_id);

            expect(logs.join('\n')).not.toMatch(/password_hash/iu);
          } finally {
            await appDb.query(
              `UPDATE users SET phone = $2, display_name = $3, id_card_last6 = $4 WHERE id = $1`,
              [
                fixture.users.plainUser.id,
                original.rows[0]?.phone,
                original.rows[0]?.display_name,
                original.rows[0]?.id_card_last6,
              ],
            );
          }
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '验收 F-95a 权限与并发：非主管理员编辑管理员 403、主管理员可编辑；过期 updatedAt 409；普通/只读/外部/未登录/他公司按 403/401/404',
      async () => {
        await withHarness('member_profile_permissions_case', async ({ app, appDb, fixture }) => {
          const ownerToken = await loginToken(app, fixture.tenantA.ownerPhone);
          const headers = headersFor(fixture.tenantA.tenantId, ownerToken);
          const ownerMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.tenantA.ownerUserId,
          );
          const plainMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.plainUser.id,
          );
          const readonlyMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.readonlyInspector.id,
          );
          const specialMemberId = await findMemberId(
            appDb,
            fixture.tenantA.tenantId,
            fixture.users.specialUser.id,
          );
          const roles = await appDb.query<{ code: string; id: string }>(
            `SELECT code, id FROM roles WHERE code IN ('company_admin', 'company_user', 'company_readonly', 'company_special')`,
          );
          const roleIdByCode = new Map(roles.rows.map((row) => [row.code, row.id]));
          const originalRoles = await appDb.query<{ id: string; role_id: string | null }>(
            `SELECT id, role_id FROM tenant_members WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
            [
              fixture.tenantA.tenantId,
              [plainMemberId, readonlyMemberId, specialMemberId],
            ],
          );
          const originalRolesById = new Map(originalRoles.rows.map((row) => [row.id, row.role_id]));

          try {
            const readonlyToken = await loginToken(app, fixture.users.readonlyInspector.phone);
            const readonlyHeaders = headersFor(fixture.tenantA.tenantId, readonlyToken);
            for (const request of [
              { method: 'GET' as const, payload: undefined },
              { method: 'PATCH' as const, payload: { name: '演示-只读写（测试）' } },
            ]) {
              const denied = await app.inject({
                method: request.method,
                url: `/company/members/${plainMemberId}`,
                headers: readonlyHeaders,
                ...(request.payload !== undefined ? { payload: request.payload } : {}),
              });
              expect(denied.statusCode).toBe(403);
              expect(denied.json<{ code: string }>().code).toBe('FORBIDDEN');
            }

            const inspectorToken = await loginToken(app, fixture.users.inspectorStaff.phone);
            const inspectorHeaders = headersFor(fixture.tenantA.tenantId, inspectorToken);
            for (const request of [
              { method: 'GET' as const, payload: undefined },
              { method: 'PATCH' as const, payload: { name: '演示-普通写（测试）' } },
            ]) {
              const denied = await app.inject({
                method: request.method,
                url: `/company/members/${plainMemberId}`,
                headers: inspectorHeaders,
                ...(request.payload !== undefined ? { payload: request.payload } : {}),
              });
              expect(denied.statusCode).toBe(403);
              expect(denied.json<{ code: string }>().code).toBe('FORBIDDEN');
            }

            const extToken = await loginToken(app, fixture.users.extOwner.phone);
            const extHeaders = headersFor(fixture.tenantA.tenantId, extToken);
            for (const request of [
              { method: 'GET' as const, payload: undefined },
              { method: 'PATCH' as const, payload: { name: '演示-外部写（测试）' } },
            ]) {
              const denied = await app.inject({
                method: request.method,
                url: `/company/members/${plainMemberId}`,
                headers: extHeaders,
                ...(request.payload !== undefined ? { payload: request.payload } : {}),
              });
              expect(denied.statusCode).toBe(403);
              expect(denied.json<{ code: string }>().code).toBe('FORBIDDEN');
            }

            for (const request of [
              { method: 'GET' as const, payload: undefined },
              { method: 'PATCH' as const, payload: { name: '演示-未登录写（测试）' } },
            ]) {
              const unauthenticated = await app.inject({
                method: request.method,
                url: `/company/members/${plainMemberId}`,
                headers: { 'x-tenant-id': fixture.tenantA.tenantId },
                ...(request.payload !== undefined ? { payload: request.payload } : {}),
              });
              expect(unauthenticated.statusCode).toBe(401);
              expect(unauthenticated.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
            }

            for (const memberId of [plainMemberId, readonlyMemberId]) {
              const promoted = await app.inject({
                method: 'PATCH',
                url: `/company/members/${memberId}/role`,
                headers,
                payload: { roleCode: 'company_admin' },
              });
              expect(promoted.statusCode).toBe(200);
              expect(promoted.json<{ roleCode: string }>().roleCode).toBe('company_admin');
            }

            const plainAdminToken = await loginToken(app, fixture.users.plainUser.phone);
            const plainAdminHeaders = headersFor(fixture.tenantA.tenantId, plainAdminToken);

            const nonOwnerEditsAdmin = await app.inject({
              method: 'PATCH',
              url: `/company/members/${readonlyMemberId}`,
              headers: plainAdminHeaders,
              payload: { name: '演示-副管理员改管理员（测试）' },
            });
            expect(nonOwnerEditsAdmin.statusCode).toBe(403);
            expect(nonOwnerEditsAdmin.json<{ code: string }>().code).toBe('FORBIDDEN');

            const nonOwnerEditsOwner = await app.inject({
              method: 'PATCH',
              url: `/company/members/${ownerMemberId}`,
              headers: plainAdminHeaders,
              payload: { name: '演示-副管理员改主管理员（测试）' },
            });
            expect(nonOwnerEditsOwner.statusCode).toBe(409);
            expect(nonOwnerEditsOwner.json<{ code: string }>().code).toBe('CANNOT_MODIFY_OWNER');

            const nonOwnerEditsSpecial = await app.inject({
              method: 'PATCH',
              url: `/company/members/${specialMemberId}`,
              headers: plainAdminHeaders,
              payload: { name: '演示-副管理员改特殊（测试）' },
            });
            expect(nonOwnerEditsSpecial.statusCode).toBe(200);
            expect(nonOwnerEditsSpecial.json<{ name: string }>().name).toBe('演示-副管理员改特殊（测试）');

            const ownerEditsAdmin = await app.inject({
              method: 'PATCH',
              url: `/company/members/${readonlyMemberId}`,
              headers,
              payload: { name: '演示-主管理员改管理员（测试）' },
            });
            expect(ownerEditsAdmin.statusCode).toBe(200);
            expect(ownerEditsAdmin.json<{ name: string }>().name).toBe('演示-主管理员改管理员（测试）');

            const afterRoles = await appDb.query<{ id: string; role_id: string | null }>(
              `SELECT id, role_id FROM tenant_members WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
              [fixture.tenantA.tenantId, [plainMemberId, readonlyMemberId, specialMemberId]],
            );
            const afterRolesById = new Map(afterRoles.rows.map((row) => [row.id, row.role_id]));
            expect(afterRolesById.get(plainMemberId)).toBe(roleIdByCode.get('company_admin'));
            expect(afterRolesById.get(readonlyMemberId)).toBe(roleIdByCode.get('company_admin'));
            expect(afterRolesById.get(specialMemberId)).toBe(roleIdByCode.get('company_special'));

            const beforeConflict = await app.inject({
              method: 'GET',
              url: `/company/members/${specialMemberId}`,
              headers,
            });
            expect(beforeConflict.statusCode).toBe(200);
            const beforeConflictBody = beforeConflict.json<CompanyMemberDetail>();
            const firstEdit = await app.inject({
              method: 'PATCH',
              url: `/company/members/${specialMemberId}`,
              headers,
              payload: {
                name: '演示-并发甲（测试）',
                updatedAt: beforeConflictBody.updatedAt,
              },
            });
            expect(firstEdit.statusCode).toBe(200);
            const staleEdit = await app.inject({
              method: 'PATCH',
              url: `/company/members/${specialMemberId}`,
              headers,
              payload: {
                name: '演示-并发乙（测试）',
                updatedAt: '2000-01-01T00:00:00.000Z',
              },
            });
            expect(staleEdit.statusCode).toBe(409);
            const staleBody = staleEdit.json<{ code: string; message: string }>();
            expect(staleBody.code).toBe('MEMBER_UPDATE_CONFLICT');
            expect(new Set(['MEMBER_ALREADY_EXISTS', 'MEMBER_PHONE_EXISTS', staleBody.code]).size).toBe(3);
            const specialAfterConflict = await appDb.query<{ display_name: string }>(
              `SELECT display_name FROM users WHERE id = $1`,
              [fixture.users.specialUser.id],
            );
            expect(specialAfterConflict.rows[0]?.display_name).toBe('演示-并发甲（测试）');

            const otherTenantMemberId = await findMemberId(
              appDb,
              fixture.tenantB.tenantId,
              fixture.users.otherTenantAdmin.id,
            );
            const crossTenantGet = await app.inject({
              method: 'GET',
              url: `/company/members/${otherTenantMemberId}`,
              headers,
            });
            expect(crossTenantGet.statusCode).toBe(404);
            expect(crossTenantGet.json<{ code: string }>().code).toBe('NOT_FOUND');
            const crossTenantPatch = await app.inject({
              method: 'PATCH',
              url: `/company/members/${otherTenantMemberId}`,
              headers,
              payload: { name: '演示-跨公司编辑（测试）' },
            });
            expect(crossTenantPatch.statusCode).toBe(404);
            expect(crossTenantPatch.json<{ code: string }>().code).toBe('NOT_FOUND');

            const inspectorAfter = await appDb.query<{ display_name: string }>(
              `SELECT display_name FROM users WHERE id = $1`,
              [fixture.users.inspectorStaff.id],
            );
            expect(inspectorAfter.rows[0]?.display_name).toBe('测试-普通监理员（演示）');
          } finally {
            for (const memberId of [plainMemberId, readonlyMemberId, specialMemberId]) {
              const roleId = originalRolesById.get(memberId);
              if (roleId !== undefined) {
                await appDb.query(
                  `UPDATE tenant_members SET role_id = $3 WHERE tenant_id = $1 AND id = $2`,
                  [fixture.tenantA.tenantId, memberId, roleId],
                );
              }
            }
            await appDb.query(
              `UPDATE users SET display_name = $2 WHERE id = $1`,
              [fixture.users.specialUser.id, '测试-特殊用户（演示）'],
            );
            await appDb.query(
              `UPDATE users SET display_name = $2 WHERE id = $1`,
              [fixture.users.readonlyInspector.id, '测试-只读监理员（演示）'],
            );
          }
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});
