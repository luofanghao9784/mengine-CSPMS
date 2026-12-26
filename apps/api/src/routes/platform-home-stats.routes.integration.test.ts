/**
 * F-87 平台首页统计接口集成用例：只读聚合，双向权限与数字抽样。
 *
 * 数字断言全部拿接口响应与同库直接 SQL 对照，不写死易漂移的固定值。
 */

import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { createDb } from '../data/db.ts';
import { deactivateUser } from '../data/users.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  DATABASE_INTEGRATION_TIMEOUT_MS,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import {
  DEFAULT_FILE_BATCH_MAX_BYTES,
  DEFAULT_FILE_MAX_BYTES,
  DEFAULT_FILE_STORAGE_DIR,
  type ApiEnv,
} from '../env.ts';
import { loginToken, seedAccessFixture } from './access-test-seed.ts';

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
  LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES: 5,
  LOGIN_RATE_LIMIT_PHONE_WINDOW_SECONDS: 900,
  LOGIN_RATE_LIMIT_PHONE_LOCK_SECONDS: 900,
  LOGIN_RATE_LIMIT_IP_MAX_FAILURES: 20,
  LOGIN_RATE_LIMIT_IP_WINDOW_SECONDS: 900,
  LOGIN_RATE_LIMIT_IP_LOCK_SECONDS: 900,
  TRUST_PROXY: '127.0.0.1',
  FILE_STORAGE_DIR: DEFAULT_FILE_STORAGE_DIR,
  FILE_MAX_BYTES: DEFAULT_FILE_MAX_BYTES,
  FILE_BATCH_MAX_BYTES: DEFAULT_FILE_BATCH_MAX_BYTES,
};

const OVERVIEW_URL = '/platform/home/overview';
const USER_STATS_URL = '/platform/home/user-stats';
const PRICE_STATS_URL = '/platform/home/price-stats';

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  return url;
}

interface UserStatsBody {
  readonly accountCounts: {
    readonly total: number;
    readonly supervisionCompany: number;
    readonly ownerUnit: number;
    readonly contractorUnit: number;
    readonly authorityUnit: number;
  };
  readonly usage: {
    readonly totalUserCount: number;
    readonly activeUserCount: number;
    readonly byTenant: ReadonlyArray<{
      readonly tenantId: string;
      readonly name: string;
      readonly userCount: number;
      readonly activeUserCount: number;
    }>;
  };
  readonly customerTop: ReadonlyArray<{
    readonly tenantId: string;
    readonly name: string;
    readonly userCount: number;
    readonly activeUserCount: number;
  }>;
}

interface PriceStatsBody {
  readonly summary: {
    readonly totalProjectCount: number;
    readonly totalUserCount: number;
    readonly totalCost: null;
    readonly totalAllCost: null;
  };
  readonly items: ReadonlyArray<{
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly startDate: string;
    readonly endDate: string | null;
    readonly memberCount: number;
    readonly feePerDay: null;
    readonly totalFee: null;
  }>;
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

describe('F-87 平台首页统计接口', () => {
  registerDatabaseSuite('平台首页统计', (database: DatabaseSuite) => {
    const { config } = database;

    it(
      '平台管理员 200；公司管理员 / 特殊 / 普通 / 只读 / 外部 / 他租户 403；匿名 401；停用后旧令牌 401',
      async () => {
        const schema = `${config.schema}_platform_stats_gate`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const urls = [OVERVIEW_URL, USER_STATS_URL, PRICE_STATS_URL] as const;

          for (const endpoint of urls) {
            const anonymous = await handle.app.inject({ method: 'GET', url: endpoint });
            expect(anonymous.statusCode, endpoint).toBe(401);
            expect(anonymous.json<{ code: string }>().code, endpoint).toBe('UNAUTHENTICATED');
          }

          const platformToken = await loginToken(handle.app, fixture.users.platformAdmin.phone);
          const platformHeaders = { authorization: `Bearer ${platformToken}` };
          for (const endpoint of urls) {
            const allowed = await handle.app.inject({
              method: 'GET',
              url: endpoint,
              headers: platformHeaders,
            });
            expect(allowed.statusCode, endpoint).toBe(200);
            expect(JSON.stringify(allowed.json())).not.toMatch(
              /password_hash|token_version|is_platform_admin|"phone"/u,
            );
          }

          const deniedPhones = {
            companyAdmin: fixture.tenantA.ownerPhone,
            specialUser: fixture.users.specialUser.phone,
            plainUser: fixture.users.plainUser.phone,
            readonlyInspector: fixture.users.readonlyInspector.phone,
            externalContractor: fixture.users.extContractor.phone,
            otherTenantAdmin: fixture.users.otherTenantAdmin.phone,
          } as const;

          for (const [label, phone] of Object.entries(deniedPhones)) {
            const token = await loginToken(handle.app, phone);
            for (const endpoint of urls) {
              const denied = await handle.app.inject({
                method: 'GET',
                url: endpoint,
                headers: { authorization: `Bearer ${token}` },
              });
              expect(denied.statusCode, `${label} ${endpoint}`).toBe(403);
              expect(denied.json<{ code: string }>().code, `${label} ${endpoint}`).toBe(
                'FORBIDDEN',
              );
            }
          }

          // 停用平台管理员后，已发出的旧令牌立即失效（与平台级加固一致）。
          await deactivateUser(db, fixture.users.platformAdmin.id);
          for (const endpoint of urls) {
            const afterDeactivate = await handle.app.inject({
              method: 'GET',
              url: endpoint,
              headers: platformHeaders,
            });
            expect(afterDeactivate.statusCode, endpoint).toBe(401);
            expect(afterDeactivate.json<{ code: string }>().code, endpoint).toBe('UNAUTHENTICATED');
          }
        } finally {
          await handle.app.close();
          await handle.database.close();
          await db.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '数字抽样：账户/用户/客户 TOP 与直接 SQL 一致，价目清单与 SQL 一致且收费待核',
      async () => {
        const schema = `${config.schema}_platform_stats_numbers`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
        await handle.app.ready();
        try {
          const fixture = await seedAccessFixture(db);
          const platformToken = await loginToken(handle.app, fixture.users.platformAdmin.phone);
          const headers = { authorization: `Bearer ${platformToken}` };

          const userResponse = await handle.app.inject({
            method: 'GET',
            url: USER_STATS_URL,
            headers,
          });
          expect(userResponse.statusCode).toBe(200);
          const userStats = userResponse.json<UserStatsBody>();

          const accountSql = await db.query<{
            supervision_company: number;
            owner_unit: number;
            contractor_unit: number;
            authority_unit: number;
          }>(
            `SELECT
               (SELECT COUNT(*)::int FROM tenants) AS supervision_company,
               (SELECT COUNT(*)::int FROM parties WHERE type = 'owner') AS owner_unit,
               (SELECT COUNT(*)::int FROM parties WHERE type = 'contractor') AS contractor_unit,
               (SELECT COUNT(*)::int FROM parties WHERE type = 'authority') AS authority_unit`,
          );
          const expectedAccounts = accountSql.rows[0]!;

          // 账户统计 5 项全部与 SQL 对照。
          expect(userStats.accountCounts.supervisionCompany).toBe(
            expectedAccounts.supervision_company,
          );
          expect(userStats.accountCounts.ownerUnit).toBe(expectedAccounts.owner_unit);
          expect(userStats.accountCounts.contractorUnit).toBe(expectedAccounts.contractor_unit);
          expect(userStats.accountCounts.authorityUnit).toBe(expectedAccounts.authority_unit);
          expect(userStats.accountCounts.total).toBe(
            expectedAccounts.supervision_company +
              expectedAccounts.owner_unit +
              expectedAccounts.contractor_unit +
              expectedAccounts.authority_unit,
          );

          const usersSql = await db.query<{ total: number; active: number }>(
            `SELECT COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE is_active)::int AS active
             FROM users`,
          );
          expect(userStats.usage.totalUserCount).toBe(usersSql.rows[0]!.total);
          expect(userStats.usage.activeUserCount).toBe(usersSql.rows[0]!.active);

          const tenantUsersSql = await db.query<{
            tenant_count: number;
            member_total: number;
            active_total: number;
          }>(
            `SELECT (SELECT COUNT(*)::int FROM tenants) AS tenant_count,
                    COUNT(tm.id)::int AS member_total,
                    COUNT(tm.id) FILTER (WHERE tm.is_active AND u.is_active)::int AS active_total
             FROM tenant_members tm
             INNER JOIN users u ON u.id = tm.user_id`,
          );
          const tenantUsers = tenantUsersSql.rows[0]!;
          expect(userStats.usage.byTenant).toHaveLength(tenantUsers.tenant_count);
          expect(
            userStats.usage.byTenant.reduce((sum, row) => sum + row.userCount, 0),
          ).toBe(tenantUsers.member_total);
          expect(
            userStats.usage.byTenant.reduce((sum, row) => sum + row.activeUserCount, 0),
          ).toBe(tenantUsers.active_total);
          expect(userStats.customerTop).toHaveLength(Math.min(5, tenantUsers.tenant_count));
          expect(userStats.customerTop[0]?.userCount).toBe(
            Math.max(...userStats.usage.byTenant.map((row) => row.userCount)),
          );

          const priceResponse = await handle.app.inject({
            method: 'GET',
            url: `${PRICE_STATS_URL}?page=1&pageSize=10`,
            headers,
          });
          expect(priceResponse.statusCode).toBe(200);
          const priceStats = priceResponse.json<PriceStatsBody>();

          const projectCountSql = await db.query<{ projects: number; users: number }>(
            `SELECT (SELECT COUNT(*)::int FROM projects) AS projects,
                    (SELECT COUNT(*)::int FROM users) AS users`,
          );
          expect(priceStats.summary.totalProjectCount).toBe(projectCountSql.rows[0]!.projects);
          expect(priceStats.summary.totalUserCount).toBe(projectCountSql.rows[0]!.users);
          expect(priceStats.total).toBe(projectCountSql.rows[0]!.projects);
          expect(priceStats.page).toBe(1);
          expect(priceStats.pageSize).toBe(10);
          expect(priceStats.summary.totalCost).toBeNull();
          expect(priceStats.summary.totalAllCost).toBeNull();
          expect(priceStats.items).toHaveLength(Math.min(10, projectCountSql.rows[0]!.projects));

          const memberSql = await db.query<{ id: string; member_count: number }>(
            `SELECT p.id,
                    (SELECT COUNT(*)::int
                     FROM project_members pm
                     INNER JOIN tenant_members tm
                       ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
                     INNER JOIN users u ON u.id = tm.user_id
                     WHERE pm.tenant_id = p.tenant_id
                       AND pm.project_id = p.id
                       AND pm.is_active = TRUE
                       AND tm.is_active = TRUE
                       AND u.is_active = TRUE
                       AND tm.kind = 'staff') AS member_count
             FROM projects p`,
          );
          const expectedMembers = new Map(
            memberSql.rows.map((row) => [row.id, row.member_count] as const),
          );
          for (const item of priceStats.items) {
            expect(item.memberCount, item.code).toBe(expectedMembers.get(item.id));
            expect(item.feePerDay, item.code).toBeNull();
            expect(item.totalFee, item.code).toBeNull();
          }

          const secondPage = await handle.app.inject({
            method: 'GET',
            url: `${PRICE_STATS_URL}?page=2&pageSize=2`,
            headers,
          });
          expect(secondPage.statusCode).toBe(200);
          const secondPageBody = secondPage.json<PriceStatsBody>();
          expect(secondPageBody.page).toBe(2);
          expect(secondPageBody.pageSize).toBe(2);
          expect(secondPageBody.items.length).toBeLessThanOrEqual(2);
          expect(secondPageBody.items[0]?.id).not.toBe(priceStats.items[0]?.id);

          const readStats = async () => {
            const result = await handle.app.inject({ method: 'GET', url: USER_STATS_URL, headers });
            expect(result.statusCode).toBe(200);
            return result.json<UserStatsBody>();
          };
          const tenantId = fixture.tenantA.tenantId;
          const company = (stats: UserStatsBody) => stats.usage.byTenant.find((row) => row.tenantId === tenantId)!;
          expect(company(userStats)).toMatchObject({ staffCount: 8, contactCount: 3, activeUserCount: 11 });
          await db.query('UPDATE tenants SET is_active=false WHERE id=$1', [tenantId]);
          const dashboard = await handle.app.inject({ method: 'GET', url: OVERVIEW_URL, headers });
          expect(dashboard.statusCode).toBe(200);
          const overview = dashboard.json();
          const activeCustomers = await handle.app.inject({ method: 'GET', url: '/platform/tenants?state=active', headers });
          const serving = await handle.app.inject({ method: 'GET', url: PRICE_STATS_URL + '?status=serving', headers });
          expect(overview.companies).toBe(2);
          const page2 = await handle.app.inject({ method: 'GET', url: OVERVIEW_URL + '?page=2', headers });
          expect(page2.json()).toMatchObject({ page: 2, pageSize: 5, customers: [], companies: 2, projects: overview.projects });
          const invalid = await handle.app.inject({ method: 'GET', url: OVERVIEW_URL + '?page=0', headers });
          expect(invalid.statusCode).toBe(400);
          expect(activeCustomers.json().total).toBe(overview.companies);
          expect(overview.customers.map((row: { id: string }) => row.id).sort()).toEqual([fixture.tenantB.tenantId, fixture.tenantC.tenantId].sort());
          expect(serving.json().total).toBe(overview.projects);
          expect(overview.trend).toHaveLength(6);
          expect(Number(overview.trend[5].net)).toBe(0);
          const inactive = await readStats();
          expect(company(inactive)).toMatchObject({ userCount: 11, activeUserCount: 0 });
          // 跨公司用户仍有一家可用公司，只扣除本公司独有的可用账号。
          expect(inactive.usage.activeUserCount).toBe(userStats.usage.activeUserCount - 10);
          await db.query('UPDATE tenant_members SET is_active=false WHERE user_id=$1', [fixture.users.plainUser.id]);
          await db.query('UPDATE tenants SET is_active=true WHERE id=$1', [tenantId]);
          expect(company(await readStats()).activeUserCount).toBe(10);
          await db.query(`UPDATE tenant_members SET is_active=false, deleted_at=now() WHERE tenant_id=$1 AND kind='external'`, [tenantId]);
          await db.query('UPDATE parties SET is_active=false, deleted_at=now() WHERE tenant_id=$1', [tenantId]);
          const removed = await readStats();
          expect(removed.accountCounts).toMatchObject({ ownerUnit: 0, authorityUnit: 0, contractorUnit: 0 });
          expect(company(removed)).toMatchObject({ userCount: 8, contactCount: 0, activeUserCount: 7 });
        } finally {
          await handle.app.close();
          await handle.database.close();
          await db.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});