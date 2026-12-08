/**
 * F-90-4 平台侧主管部门地区级联选项集成用例。
 *
 * 覆盖：平台管理员（无公司成员关系）带/不带任意 X-Tenant-Id 都能读数；
 * 无 parent 返回 31 个省级（不含港澳台，与公司侧同数同目录）；
 * 贵州 52→5201→520102、直辖市 11→1101→110101、省直辖县 46→4690 逐级返回；
 * meta 与公司侧完全一致；非法 parent（与公司侧同一批）400、格式合法但不存在 404；
 * 双向权限（未登录 401；公司管理员带本公司头 403；外部联系人 403）；
 * 与 F-90-1 列表联动：用本接口返回的代码建 1/2/3 级主管单位，level 各只命中对应层级。
 *
 * 本机没有测试库时由 `registerDatabaseSuite` 明确跳过，不在用例里写 skip。
 */

import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { createDb, type Db } from '../data/db.ts';
import { createParty } from '../data/parties.ts';
import { tScope } from '../data/test-scope.ts';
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
import {
  loginToken,
  seedAccessFixture,
  type AccessFixture,
} from './access-test-seed.ts';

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

const TAG = '（测试）F90-4';

type LevelLiteral = 1 | 2 | 3;

interface RegionOptionBody {
  readonly code: string;
  readonly name: string;
  readonly hasChildren: boolean;
}

interface RegionChildrenBody {
  readonly meta: { readonly version: string; readonly source: string };
  readonly items: readonly RegionOptionBody[];
}

interface ErrorBody {
  readonly code: string;
  readonly message: string;
}

interface ListItemBody {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  readonly regionCodes: readonly string[] | null;
  readonly level: LevelLiteral | null;
}

interface ListBody {
  readonly items: readonly ListItemBody[];
  readonly total: number;
}

interface Harness {
  readonly app: ReturnType<typeof buildApp>['app'];
  readonly appDb: Db;
  readonly fixture: AccessFixture;
  readonly logs: string[];
}

describe('F-90-4 平台侧主管部门地区级联选项', () => {
  registerDatabaseSuite('平台侧地区级联选项', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(
      tag: string,
      run: (harness: Harness) => Promise<void>,
    ): Promise<void> {
      const schema = `${config.schema}_${tag}`;
      const url = withSchema(config.migrationUrl, schema);
      await createSchema(config.migrationUrl, schema);
      try {
        expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
        const db = createDb(url);
        try {
          const logs: string[] = [];
          const handle = buildApp({ env: BASE_ENV, db, sink: { write: (chunk) => logs.push(chunk) } });
          try {
            await handle.app.ready();
            const fixture = await seedAccessFixture(db);
            await run({ app: handle.app, appDb: db, fixture, logs });
          } finally {
            try {
              await handle.app.close();
            } finally {
              await handle.database.close();
            }
          }
        } finally {
          await db.close();
        }
      } finally {
        await dropSchema(config.migrationUrl, schema);
      }
    }

    async function getRegions(
      h: Harness,
      token: string,
      parent?: string,
      extraHeaders: Record<string, string> = {},
    ) {
      const suffix = parent === undefined ? '' : `?parent=${encodeURIComponent(parent)}`;
      return h.app.inject({
        method: 'GET',
        url: `/platform/party-regions${suffix}`,
        headers: { authorization: `Bearer ${token}`, ...extraHeaders },
      });
    }

    async function getCompanyRegions(
      h: Harness,
      token: string,
      tenantId: string,
      parent?: string,
    ) {
      const suffix = parent === undefined ? '' : `?parent=${encodeURIComponent(parent)}`;
      return h.app.inject({
        method: 'GET',
        url: `/company/party-regions${suffix}`,
        headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId },
      });
    }

    async function listAuthorities(
      h: Harness,
      token: string,
      level: LevelLiteral,
    ) {
      return h.app.inject({
        method: 'GET',
        url: `/platform/party-accounts?type=authority&level=${level}&name=${encodeURIComponent(TAG)}&pageSize=100`,
        headers: { authorization: `Bearer ${token}` },
      });
    }

    it('平台管理员无公司成员关系：31 省不含港澳台，贵州/直辖市/省直辖县逐级返回，meta 与公司侧一致', async () => {
      await withHarness('platform_party_regions_tree', async (h) => {
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);

        const membership = await h.appDb.query<{ total: number }>(
          `SELECT COUNT(*)::int AS total FROM tenant_members WHERE user_id = $1`,
          [h.fixture.users.platformAdmin.id],
        );
        expect(membership.rows[0]?.total).toBe(0);

        const provinces = await getRegions(h, token);
        expect(provinces.statusCode).toBe(200);
        const provinceBody = provinces.json<RegionChildrenBody>();
        expect(provinceBody.meta.version).toContain('2023');
        expect(provinceBody.meta.source.length).toBeGreaterThan(0);
        expect(provinceBody.items).toHaveLength(31);
        const provinceCodes = provinceBody.items.map((item) => item.code);
        expect(provinceCodes).not.toContain('71');
        expect(provinceCodes).not.toContain('81');
        expect(provinceCodes).not.toContain('82');
        expect(provinceBody.items.find((item) => item.code === '52')).toMatchObject({
          name: '贵州省',
          hasChildren: true,
        });
        expect(Object.keys(provinceBody.items[0] ?? {}).sort()).toStrictEqual(
          ['code', 'hasChildren', 'name'].sort(),
        );

        // 平台管理员带本公司（任意）租户头也不改变目录结果。
        const tenantCId = h.fixture.tenantC.tenantId;
        const outsiderTenantId = '00000000-0000-4000-8000-000000000000';
        for (const tenantHeader of [tenantCId, outsiderTenantId]) {
          const withHeader = await getRegions(h, token, undefined, { 'x-tenant-id': tenantHeader });
          expect(withHeader.statusCode, tenantHeader).toBe(200);
          expect(withHeader.json<RegionChildrenBody>().items, tenantHeader).toStrictEqual(
            provinceBody.items,
          );
        }

        const guizhouCities = await getRegions(h, token, '52');
        expect(guizhouCities.statusCode).toBe(200);
        expect(guizhouCities.json<RegionChildrenBody>().items.find((item) => item.code === '5201')).toMatchObject({
          name: '贵阳市',
          hasChildren: true,
        });

        const guiyangDistricts = await getRegions(h, token, '5201');
        expect(guiyangDistricts.statusCode).toBe(200);
        expect(
          guiyangDistricts.json<RegionChildrenBody>().items.find((item) => item.code === '520102'),
        ).toMatchObject({ name: '南明区', hasChildren: false });

        const directMunicipalityCities = await getRegions(h, token, '11');
        expect(directMunicipalityCities.statusCode).toBe(200);
        expect(
          directMunicipalityCities.json<RegionChildrenBody>().items.find((item) => item.code === '1101'),
        ).toMatchObject({ name: '市辖区', hasChildren: true });

        const directMunicipalityDistricts = await getRegions(h, token, '1101');
        expect(directMunicipalityDistricts.statusCode).toBe(200);
        expect(
          directMunicipalityDistricts.json<RegionChildrenBody>().items.find(
            (item) => item.code === '110101',
          ),
        ).toMatchObject({ name: '东城区', hasChildren: false });

        const hainanCities = await getRegions(h, token, '46');
        expect(hainanCities.statusCode).toBe(200);
        expect(hainanCities.json<RegionChildrenBody>().items).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ code: '4690', name: '省直辖县级行政区划', hasChildren: true }),
          ]),
        );

        // 目录与响应形状与公司侧完全一致（meta 和同 parent 的 items 逐项相同）。
        const companyToken = await loginToken(h.app, h.fixture.tenantA.ownerPhone);
        const companyProvinces = await getCompanyRegions(
          h,
          companyToken,
          h.fixture.tenantA.tenantId,
        );
        expect(companyProvinces.statusCode).toBe(200);
        const companyProvinceBody = companyProvinces.json<RegionChildrenBody>();
        expect(provinceBody.meta).toStrictEqual(companyProvinceBody.meta);
        expect(provinceBody.items).toStrictEqual(companyProvinceBody.items);

        const companyDistricts = await getCompanyRegions(
          h,
          companyToken,
          h.fixture.tenantA.tenantId,
          '1101',
        );
        expect(companyDistricts.statusCode).toBe(200);
        expect(directMunicipalityDistricts.json<RegionChildrenBody>().items).toStrictEqual(
          companyDistricts.json<RegionChildrenBody>().items,
        );
      });
    });

    it('非法 parent 400「地区代码格式不正确」，格式合法但不存在 404「该地区不存在」', async () => {
      await withHarness('platform_party_regions_invalid', async (h) => {
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);

        // 与公司侧既有用例同一批非法输入；6 位叶子、空串都按格式非法。
        for (const parent of ['abc', '1', '110', '110101', '11a1', '']) {
          const response = await getRegions(h, token, parent);
          expect(response.statusCode, `parent=${parent || '空串'}`).toBe(400);
          const body = response.json<ErrorBody>();
          expect(body.code, `parent=${parent || '空串'}`).toBe('INVALID_REQUEST');
          expect(body.message, `parent=${parent || '空串'}`).toBe('地区代码格式不正确');
        }

        for (const parent of ['99', '9999']) {
          const response = await getRegions(h, token, parent);
          expect(response.statusCode, `parent=${parent}`).toBe(404);
          const body = response.json<ErrorBody>();
          expect(body.code, `parent=${parent}`).toBe('NOT_FOUND');
          expect(body.message, `parent=${parent}`).toBe('该地区不存在');
        }
      });
    });

    it('重复 parent 的错误码和通用文案与公司侧一致', async () => {
      await withHarness('platform_party_regions_repeated', async (h) => {
        const { tenantA, users } = h.fixture;
        const token = await loginToken(h.app, users.platformAdmin.phone);
        const companyToken = await loginToken(h.app, tenantA.ownerPhone);
        const query = '?parent=11&parent=12';
        const company = await h.app.inject({
          method: 'GET',
          url: `/company/party-regions${query}`,
          headers: { authorization: `Bearer ${companyToken}`, 'x-tenant-id': tenantA.tenantId },
        });
        const platform = await h.app.inject({
          method: 'GET',
          url: `/platform/party-regions${query}`,
          headers: { authorization: `Bearer ${token}` },
        });
        const companyError = company.json<ErrorBody>();
        const platformError = platform.json<ErrorBody>();
        expect(company.statusCode).toBe(400);
        expect(companyError.code).toBe('INVALID_REQUEST');
        expect(companyError.message).toBe('有字段未填写或格式错误！');
        expect(platform.statusCode).toBe(company.statusCode);
        expect(platformError.code).toBe(companyError.code);
        expect(platformError.message).toBe(companyError.message);
      });
    });

    it('与列表联动：用选项接口返回的代码建 1/2/3 级主管单位，level 各只命中对应层级', async () => {
      await withHarness('platform_party_regions_level', async (h) => {
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const tenantId = h.fixture.tenantA.tenantId;

        // 路径代码全部来自本接口，而不是写死常量。
        const provinces = (await getRegions(h, token)).json<RegionChildrenBody>().items;
        const province = provinces.find((item) => item.code === '52');
        expect(province).toBeDefined();
        const cities = (await getRegions(h, token, province?.code)).json<RegionChildrenBody>().items;
        const city = cities.find((item) => item.code === '5201');
        expect(city).toBeDefined();
        const districts = (await getRegions(h, token, city?.code)).json<RegionChildrenBody>().items;
        const district = districts.find((item) => item.code === '520102');
        expect(district).toBeDefined();
        if (province === undefined || city === undefined || district === undefined) {
          throw new Error('选项接口未返回预期地区路径');
        }

        const levelCases = [
          { level: 1 as const, codes: [province.code], label: '省' },
          { level: 2 as const, codes: [province.code, city.code], label: '市' },
          { level: 3 as const, codes: [province.code, city.code, district.code], label: '区' },
        ];

        const seededAuthorities = [];
        for (const levelCase of levelCases) {
          const name = `${TAG}-主管${levelCase.label}级`;
          const party = await createParty(h.appDb, tScope(tenantId), {
            type: 'authority',
            name,
            regionCodes: levelCase.codes,
          });
          seededAuthorities.push({ ...levelCase, id: party.id, name });
        }

        for (const levelCase of seededAuthorities) {
          const response = await listAuthorities(h, token, levelCase.level);
          expect(response.statusCode, `level=${levelCase.level}`).toBe(200);
          const body = response.json<ListBody>();
          expect(body.total, `level=${levelCase.level}`).toBe(1);
          expect(body.items, `level=${levelCase.level}`).toHaveLength(1);
          const item = body.items[0];
          expect(item?.id, `level=${levelCase.level}`).toBe(levelCase.id);
          expect(item?.type, `level=${levelCase.level}`).toBe('authority');
          expect(item?.name, `level=${levelCase.level}`).toBe(levelCase.name);
          expect(item?.level, `level=${levelCase.level}`).toBe(levelCase.level);
          expect(item?.regionCodes, `level=${levelCase.level}`).toStrictEqual(levelCase.codes);
        }
      });
    });

    it('双向权限：未登录 401；公司管理员带本公司头 403；外部联系人 403；平台管理员可读', async () => {
      await withHarness('platform_party_regions_auth', async (h) => {
        const anonymous = await h.app.inject({
          method: 'GET',
          url: '/platform/party-regions',
        });
        expect(anonymous.statusCode).toBe(401);
        expect(anonymous.json<ErrorBody>().code).toBe('UNAUTHENTICATED');

        const { tenantA, tenantB, users } = h.fixture;
        const deniedCases = [
          ['甲公司管理员带本公司头', tenantA.ownerPhone, tenantA.tenantId],
          ['乙公司管理员带甲公司头', users.otherTenantAdmin.phone, tenantA.tenantId],
          ['乙公司管理员带本公司头', users.otherTenantAdmin.phone, tenantB.tenantId],
          ['施工外部联系人', users.extContractor.phone, tenantA.tenantId],
          ['普通成员', users.plainUser.phone, tenantA.tenantId],
          ['特殊角色成员', users.specialUser.phone, tenantA.tenantId],
          ['只读成员', users.readonlyInspector.phone, tenantA.tenantId],
        ] as const;
        for (const [label, phone, tenantId] of deniedCases) {
          const deniedToken = await loginToken(h.app, phone);
          for (const parent of [undefined, '52']) {
            const denied = await getRegions(h, deniedToken, parent, { 'x-tenant-id': tenantId });
            expect(denied.statusCode, `${label} parent=${parent ?? '无'}`).toBe(403);
            expect(denied.json<ErrorBody>().code, `${label} parent=${parent ?? '无'}`).toBe(
              'FORBIDDEN',
            );
          }
        }

        const platformToken = await loginToken(h.app, users.platformAdmin.phone);
        const allowed = await getRegions(h, platformToken, '52', { 'x-tenant-id': tenantA.tenantId });
        expect(allowed.statusCode).toBe(200);
        expect(allowed.json<RegionChildrenBody>().items).toEqual(
          expect.arrayContaining([expect.objectContaining({ code: '5201' })]),
        );
      });
    });
  });
});
