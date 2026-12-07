/**
 * F-90-5 平台越租户参建单位只读详情与项目候选 API 集成用例。
 *
 * 覆盖：平台管理员在显式 `tenantId` 下读取目标公司的单位详情（形状与公司侧
 * `GET /company/parties/:partyId` 一致、手机号只回脱敏、联系人 memberId 与项目关系
 * 可展开）与项目候选（只取目标公司、分页、pageSize 上限 50、按稳定顺序）；
 * `tenantId` 缺失/非 UUID 400；公司不存在或停用、单位不属于目标公司、类型不符 404；
 * 带他公司 `X-Tenant-Id` 也只作用于 `tenantId` 指定公司；权限矩阵（未登录 401、
 * 公司管理员/外部联系人 403、纯平台管理员成功）；失败请求前后单位/成员/项目关系零变化。
 *
 * 初始化（建 schema、迁移、`app.ready()`）一律在 `try/finally` 内，失败也清理 schema
 * （issue#371 第 7 条）；零写入断言先确认目标行恰有一条，失败后立即比对前后状态
 * （issue#371 第 2/6 条）。本机没有测试库时由 `registerDatabaseSuite` 明确跳过。
 */

import { expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { createSchema, dropSchema, withSchema } from '../db/test-database.ts';
import {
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
import { loginToken, seedAccessFixture, type AccessFixture } from './access-test-seed.ts';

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
  readonly appDb: Db;
  readonly fixture: AccessFixture;
  readonly logs: string[];
}

async function withHarness(
  database: DatabaseSuite,
  suffix: string,
  run: (harness: Harness) => Promise<void>,
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  const logs: string[] = [];
  let db: Db | null = null;
  let handle: AppHandle | null = null;
  try {
    await createSchema(database.config.migrationUrl, schema);
    expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
    db = createDb(url);
    handle = buildApp({
      env: BASE_ENV,
      db,
      sink: { write: (chunk) => logs.push(chunk) },
    });
    await handle.app.ready();
    const fixture = await seedAccessFixture(db);
    await run({ app: handle.app, appDb: db, fixture, logs });
  } finally {
    if (handle !== null) {
      await handle.app.close();
      await handle.database.close();
    }
    if (db !== null) {
      await db.close();
    }
    await dropSchema(database.config.migrationUrl, schema);
  }
}

interface RequestOptions {
  readonly token?: string;
  readonly tenantHeader?: string;
}

async function inject(
  h: Harness,
  url: string,
  options: RequestOptions = {},
) {
  const headers: Record<string, string> = {};
  if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`;
  if (options.tenantHeader !== undefined) headers['x-tenant-id'] = options.tenantHeader;
  return h.app.inject({
    method: 'GET',
    url,
    ...(Object.keys(headers).length === 0 ? {} : { headers }),
  });
}

interface PartyDetailBody {
  readonly party: {
    readonly id: string;
    readonly name: string;
    readonly type: string;
    readonly contactPhone: string | null;
  };
  readonly legacyContact: { readonly name: string | null; readonly phoneMasked: string | null } | null;
  readonly accounts: ReadonlyArray<{
    readonly memberId: string;
    readonly name: string;
    readonly phoneMasked: string | null;
    readonly isActive: boolean;
    readonly partyAccess: number | null;
    readonly projectIds: readonly string[];
    readonly accountStatus: 'opened';
  }>;
  readonly projects: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}

interface ProjectOptionsBody {
  readonly items: ReadonlyArray<{ readonly id: string; readonly name: string; readonly code: string }>;
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

interface ErrorBody {
  readonly code: string;
  readonly message: string;
}

async function partyIdOf(
  db: Db,
  tenantId: string,
  type: string,
  name: string,
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `SELECT id FROM parties WHERE tenant_id = $1 AND type = $2 AND name = $3 AND deleted_at IS NULL`,
    [tenantId, type, name],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('测试种子缺少目标单位');
  return row.id;
}

async function count(db: Db, sql: string, params: readonly unknown[] = []): Promise<number> {
  const result = await db.query<{ count: number }>(sql, params);
  return result.rows[0]?.count ?? -1;
}

interface ReadSnapshot {
  readonly parties: number;
  readonly members: number;
  readonly projectLinks: number;
  readonly projects: number;
}

async function readSnapshot(
  db: Db,
  tenantId: string,
  partyId: string,
): Promise<ReadSnapshot> {
  return {
    parties: await count(
      db,
      `SELECT count(*)::int AS count FROM parties WHERE tenant_id = $1 AND id = $2`,
      [tenantId, partyId],
    ),
    members: await count(
      db,
      `SELECT count(*)::int AS count FROM tenant_members WHERE tenant_id = $1 AND party_id = $2`,
      [tenantId, partyId],
    ),
    projectLinks: await count(
      db,
      `SELECT count(*)::int AS count FROM project_parties WHERE tenant_id = $1 AND party_id = $2`,
      [tenantId, partyId],
    ),
    projects: await count(
      db,
      `SELECT count(*)::int AS count FROM projects WHERE tenant_id = $1`,
      [tenantId],
    ),
  };
}

function detailUrl(partyId: string, query: { tenantId?: string; type?: string } = {}): string {
  const params = new URLSearchParams();
  if (query.type !== undefined) params.set('type', query.type);
  if (query.tenantId !== undefined) params.set('tenantId', query.tenantId);
  return `/platform/parties/${partyId}?${params.toString()}`;
}

function projectOptionsUrl(query: { tenantId?: string; page?: number; pageSize?: number } = {}): string {
  const params = new URLSearchParams();
  if (query.tenantId !== undefined) params.set('tenantId', query.tenantId);
  if (query.page !== undefined) params.set('page', String(query.page));
  if (query.pageSize !== undefined) params.set('pageSize', String(query.pageSize));
  return `/platform/project-options?${params.toString()}`;
}

registerDatabaseSuite('routes/platform-party-account-reads', (database) => {
  it('平台管理员读取目标公司单位详情，形状与公司侧一致且手机号脱敏', async () => {
    await withHarness(database, 'detail', async (h) => {
      const { tenantId, projectAId } = h.fixture.tenantA;
      const partyId = await partyIdOf(h.appDb, tenantId, 'authority', '测试-主管部门（演示）');
      const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);

      const response = await inject(h, detailUrl(partyId, { tenantId, type: 'authority' }), { token });
      expect(response.statusCode).toBe(200);
      const body = response.json() as PartyDetailBody;
      expect(body.party.id).toBe(partyId);
      expect(body.party.name).toBe('测试-主管部门（演示）');
      expect(body.party.type).toBe('authority');
      expect(body.party.contactPhone).toBeNull();
      expect(body.accounts).toHaveLength(1);
      const account = body.accounts[0]!;
      expect(account.memberId).toHaveLength(36);
      expect(account.name).toBe('测试-主管部门外部（演示）');
      expect(account.phoneMasked).not.toBe(h.fixture.users.extAuthority.phone);
      expect(account.phoneMasked).toMatch(/\*/u);
      expect(account.accountStatus).toBe('opened');
      expect(account.projectIds).toEqual([projectAId]);
      expect(body.projects.map((project) => project.id)).toEqual([projectAId]);
      expect(body.projects.map((project) => project.name)).toEqual(['测试-项目甲（演示）']);
      expect(response.body).not.toContain(h.fixture.users.extAuthority.phone);

      // 与公司侧同入口响应形状对齐（仅平台侧额外 owner 也不影响结构）。
      const companyToken = await loginToken(h.app, h.fixture.tenantA.ownerPhone);
      const companyResponse = await h.app.inject({
        method: 'GET',
        url: `/company/parties/${partyId}?type=authority`,
        headers: {
          authorization: `Bearer ${companyToken}`,
          'x-tenant-id': tenantId,
        },
      });
      expect(companyResponse.statusCode).toBe(200);
      const companyBody = companyResponse.json() as PartyDetailBody;
      expect(Object.keys(body).sort()).toEqual(Object.keys(companyBody).sort());
      expect(Object.keys(body.party).sort()).toEqual(Object.keys(companyBody.party).sort());
      expect(Object.keys(account).sort()).toEqual(Object.keys(companyBody.accounts[0]!).sort());
      expect(account.projectIds).toEqual(companyBody.accounts[0]!.projectIds);
    });
  });

  it('项目候选只取显式目标公司并分页，pageSize 上限 50', async () => {
    await withHarness(database, 'options', async (h) => {
      const { tenantId, projectAId, projectBId } = h.fixture.tenantA;
      const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);

      const response = await inject(h, projectOptionsUrl({ tenantId }), { token });
      expect(response.statusCode).toBe(200);
      const body = response.json() as ProjectOptionsBody;
      expect(body.total).toBe(2);
      expect(body.items.map((item) => item.id)).toEqual([projectAId, projectBId]);
      expect(body.items[0]).toMatchObject({
        code: '测试-PRJ-A',
        name: '测试-项目甲（演示）',
      });
      expect(Object.keys(body.items[0]!).sort()).toEqual(['code', 'id', 'name']);

      const secondPage = await inject(h, projectOptionsUrl({ tenantId, page: 2, pageSize: 1 }), {
        token,
      });
      expect(secondPage.statusCode).toBe(200);
      const secondBody = secondPage.json() as ProjectOptionsBody;
      expect(secondBody.total).toBe(2);
      expect(secondBody.items.map((item) => item.id)).toEqual([projectBId]);

      const tooLarge = await inject(h, projectOptionsUrl({ tenantId, pageSize: 51 }), { token });
      expect(tooLarge.statusCode).toBe(400);
    });
  });

  it('tenantId 缺失/非法 400，公司不存在或停用 404，且失败前后读取目标零变化', async () => {
    await withHarness(database, 'invalid', async (h) => {
      const { tenantId } = h.fixture.tenantA;
      const partyId = await partyIdOf(h.appDb, tenantId, 'authority', '测试-主管部门（演示）');
      const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);

      // 零写入断言先确认目标行恰有一条，失败后立即比对完整读取快照。
      const before = await readSnapshot(h.appDb, tenantId, partyId);
      expect(before.parties).toBe(1);

      const missing = await inject(h, detailUrl(partyId, { type: 'authority' }), { token });
      expect(missing.statusCode).toBe(400);
      expect((missing.json() as ErrorBody).code).toBe('INVALID_REQUEST');

      const invalid = await inject(h, detailUrl(partyId, { tenantId: 'not-uuid', type: 'authority' }), {
        token,
      });
      expect(invalid.statusCode).toBe(400);

      const missingOptions = await inject(h, projectOptionsUrl(), { token });
      expect(missingOptions.statusCode).toBe(400);

      const otherTenant = h.fixture.tenantB.tenantId;
      const crossTenant = await inject(h, detailUrl(partyId, { tenantId: otherTenant, type: 'authority' }), {
        token,
      });
      expect(crossTenant.statusCode).toBe(404);
      expect((crossTenant.json() as ErrorBody).message).toBe('该单位不存在');

      const wrongType = await inject(h, detailUrl(partyId, { tenantId, type: 'owner' }), { token });
      expect(wrongType.statusCode).toBe(404);

      await h.appDb.query(`UPDATE tenants SET is_active = FALSE WHERE id = $1`, [
        h.fixture.tenantC.tenantId,
      ]);
      const inactive = await inject(
        h,
        detailUrl(partyId, { tenantId: h.fixture.tenantC.tenantId, type: 'authority' }),
        { token },
      );
      expect(inactive.statusCode).toBe(404);
      expect((inactive.json() as ErrorBody).message).toBe('公司不存在或已停用');

      const after = await readSnapshot(h.appDb, tenantId, partyId);
      expect(after).toEqual(before);
      expect(h.logs.join('')).not.toContain(h.fixture.users.extAuthority.phone);
    });
  });

  it('权限矩阵：未登录 401，公司管理员/外部联系人 403，纯平台管理员成功且不读租户头', async () => {
    await withHarness(database, 'permission', async (h) => {
      const { tenantId } = h.fixture.tenantA;
      const partyId = await partyIdOf(h.appDb, tenantId, 'authority', '测试-主管部门（演示）');
      const anonymous = await inject(h, detailUrl(partyId, { tenantId, type: 'authority' }));
      expect(anonymous.statusCode).toBe(401);

      const companyAdmin = await loginToken(h.app, h.fixture.tenantA.ownerPhone);
      const forbiddenCompany = await inject(h, detailUrl(partyId, { tenantId, type: 'authority' }), {
        token: companyAdmin,
        tenantHeader: tenantId,
      });
      expect(forbiddenCompany.statusCode).toBe(403);

      const external = await loginToken(h.app, h.fixture.users.extAuthority.phone);
      const forbiddenExternal = await inject(h, detailUrl(partyId, { tenantId, type: 'authority' }), {
        token: external,
        tenantHeader: tenantId,
      });
      expect(forbiddenExternal.statusCode).toBe(403);

      const platform = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
      // 故意带他公司租户头：平台入口只看查询串显式 tenantId，不读 X-Tenant-Id。
      const success = await inject(h, detailUrl(partyId, { tenantId, type: 'authority' }), {
        token: platform,
        tenantHeader: h.fixture.tenantB.tenantId,
      });
      expect(success.statusCode).toBe(200);
      expect((success.json() as PartyDetailBody).party.id).toBe(partyId);
    });
  });

  it('目标公司零项目时项目候选为空但 total=0，不泄露他公司项目', async () => {
    await withHarness(database, 'empty', async (h) => {
      const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
      const response = await inject(h, projectOptionsUrl({ tenantId: h.fixture.tenantC.tenantId }), {
        token,
      });
      expect(response.statusCode).toBe(200);
      const body = response.json() as ProjectOptionsBody;
      expect(body.total).toBe(0);
      expect(body.items).toEqual([]);
      const bodyText = response.body;
      expect(bodyText).not.toContain('测试-PRJ-A');
      expect(bodyText).not.toContain('测试-PRJ-B');
    });
  });
});