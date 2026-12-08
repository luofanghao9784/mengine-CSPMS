/**
 * F-90-1 平台跨租户参建单位只读名册集成用例。
 *
 * 覆盖：跨两家公司按 type 成行、tenantName、施工人数真实计数、项目数、
 * 开户状态、软删排除、total 与筛选同范围、翻页不重不漏、tenantId 筛选、
 * 名称字面模糊、主管部门 level 1/2/3 过滤、非主管部门传 level 400、
 * 双向权限（平台管理员可读；公司管理员带 X-Tenant-Id 仍 403；未登录 401）、
 * 请求租户头不影响平台范围、字段白名单（无口令/哈希/明文手机号）。
 *
 * 本机没有测试库时由 `registerDatabaseSuite` 明确跳过，不在用例里写 skip。
 */

import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { describeRegionCodes } from '../data/authority-regions.ts';
import { createConstructionWorker } from '../data/construction-workers.ts';
import { createDb, type Db } from '../data/db.ts';
import { createParty, linkPartyToProject } from '../data/parties.ts';
import { addTenantMember } from '../data/tenant-members.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import { createUser, setUserActive } from '../data/users.ts';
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
  ACCESS_TEST_PASSWORD,
  loginToken,
  seedAccessFixture,
  type AccessFixture,
} from './access-test-seed.ts';
import { runWithTestCleanup } from './test-cleanup.test-support.ts';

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

const TAG = '（测试）F90-1';
const AUTHORITY_PROVINCE_CODES = ['11'];
const AUTHORITY_CITY_CODES = ['11', '1101'];
const AUTHORITY_DISTRICT_CODES = ['11', '1101', '110101'];

type PartyTypeLiteral = 'authority' | 'owner' | 'contractor';
type LevelLiteral = 1 | 2 | 3;

interface ItemBody {
  readonly id: string;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly type: PartyTypeLiteral;
  readonly name: string;
  readonly isActive: boolean;
  readonly accountStatus: 'opened' | 'unopened';
  readonly workerCount: number;
  readonly regionCodes: readonly string[] | null;
  readonly regionPath: readonly { readonly code: string; readonly name: string }[] | null;
  readonly level: LevelLiteral | null;
  readonly projectCount: number;
  readonly createdAt: string;
}

interface ListBody {
  readonly items: readonly ItemBody[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

interface ErrorBody {
  readonly code: string;
  readonly message: string;
}

const LIST_ITEM_KEYS = [
  'id',
  'tenantId',
  'tenantName',
  'type',
  'name',
  'isActive',
  'accountStatus',
  'workerCount',
  'regionCodes',
  'regionPath',
  'level',
  'projectCount',
  'createdAt',
] as const;

interface Harness {
  readonly app: ReturnType<typeof buildApp>['app'];
  readonly appDb: Db;
  readonly fixture: AccessFixture;
  readonly logs: string[];
}

interface SeededParty {
  readonly id: string;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly type: PartyTypeLiteral;
  readonly name: string;
  readonly level: LevelLiteral | null;
  readonly regionCodes: readonly string[] | null;
  readonly workerCount: number;
  readonly projectCount: number;
  readonly accountStatus: 'opened' | 'unopened';
}

interface SeedResult {
  readonly byId: Readonly<Record<string, SeededParty>>;
  readonly deletedIds: readonly string[];
  readonly externalPhones: readonly string[];
}

/** 施工人员接口/表要求 11 位号码；公共假号码助手当前产出 10 位，补一位高位。 */
function nextWorkerTel(): string {
  return nextUniqueTestPhone().padStart(11, '1');
}

async function addWorker(
  db: Db,
  tenantId: string,
  partyId: string,
  projectId: string,
  label: string,
): Promise<void> {
  await createConstructionWorker(db, tScope(tenantId), {
    name: `${TAG}-工人${label}`,
    gender: null,
    idCardLast6: null,
    hometown: null,
    entryTime: null,
    screenTime: null,
    tel: nextWorkerTel(),
    partyId,
    projectId,
    position: null,
    isMigrantWorker: false,
    isUnpaidWages: false,
    isSignAContract: false,
  });
}

/** 额外种子：两家公司各建三类单位，并覆盖开户/未开户、施工人数、项目数、软删。 */
async function seedParties(db: Db, fixture: AccessFixture): Promise<SeedResult> {
  const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
  const tenantAId = fixture.tenantA.tenantId;
  const tenantBId = fixture.tenantB.tenantId;

  const extOwnerUserA = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: `${TAG}-外部联系人甲`,
    passwordHash,
  });
  const extContractorUserB = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: `${TAG}-外部联系人乙`,
    passwordHash,
  });
  const deletedContactUser = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: `${TAG}-已删外部联系人`,
    passwordHash,
  });

  const authorityAProvince = await createParty(db, tScope(tenantAId), {
    type: 'authority',
    name: `${TAG}-主管省甲`,
    regionCodes: AUTHORITY_PROVINCE_CODES,
  });
  const authorityACity = await createParty(db, tScope(tenantAId), {
    type: 'authority',
    name: `${TAG}-主管市甲`,
    regionCodes: AUTHORITY_CITY_CODES,
  });
  const authorityADistrict = await createParty(db, tScope(tenantAId), {
    type: 'authority',
    name: `${TAG}-主管区甲`,
    regionCodes: AUTHORITY_DISTRICT_CODES,
  });
  const authorityB = await createParty(db, tScope(tenantBId), {
    type: 'authority',
    name: `${TAG}-主管乙`,
  });

  const ownerA = await createParty(db, tScope(tenantAId), {
    type: 'owner',
    name: `${TAG}-建设甲`,
  });
  const percentOwnerA = await createParty(db, tScope(tenantAId), {
    type: 'owner',
    name: `${TAG}-百分号%`,
  });
  const percentDistractorA = await createParty(db, tScope(tenantAId), {
    type: 'owner',
    name: `${TAG}-百分号干扰项`,
  });
  const underscoreOwnerA = await createParty(db, tScope(tenantAId), {
    type: 'owner',
    name: `${TAG}-下划线_`,
  });
  const underscoreDistractorA = await createParty(db, tScope(tenantAId), {
    type: 'owner',
    name: `${TAG}-下划线干扰项`,
  });
  const ownerB = await createParty(db, tScope(tenantBId), {
    type: 'owner',
    name: `${TAG}-建设乙`,
  });
  const ownerWithDeletedContact = await createParty(db, tScope(tenantAId), {
    type: 'owner',
    name: `${TAG}-建设单位唯一联系人已删`,
  });

  const contractorA = await createParty(db, tScope(tenantAId), {
    type: 'contractor',
    name: `${TAG}-施工甲`,
  });
  const contractorB = await createParty(db, tScope(tenantBId), {
    type: 'contractor',
    name: `${TAG}-施工乙`,
  });
  const contractorWithoutWorkers = await createParty(db, tScope(tenantAId), {
    type: 'contractor',
    name: `${TAG}-施工单位零工人`,
  });

  const deletedA = await createParty(db, tScope(tenantAId), {
    type: 'owner',
    name: `${TAG}-已删建设甲`,
  });
  const deletedB = await createParty(db, tScope(tenantBId), {
    type: 'contractor',
    name: `${TAG}-已删施工乙`,
  });

  await linkPartyToProject(db, pScope(tenantAId, fixture.tenantA.projectAId), ownerA.id);
  await linkPartyToProject(db, pScope(tenantAId, fixture.tenantA.projectAId), contractorA.id);
  await linkPartyToProject(db, pScope(tenantAId, fixture.tenantA.projectBId), contractorA.id);
  await linkPartyToProject(
    db, pScope(tenantAId, fixture.tenantA.projectAId), contractorWithoutWorkers.id,
  );
  await linkPartyToProject(db, pScope(tenantBId, fixture.tenantB.projectId), ownerB.id);
  await linkPartyToProject(db, pScope(tenantBId, fixture.tenantB.projectId), contractorB.id);

  await addWorker(db, tenantAId, contractorA.id, fixture.tenantA.projectAId, '甲一');
  await addWorker(db, tenantAId, contractorA.id, fixture.tenantA.projectBId, '甲二');
  await addWorker(db, tenantAId, contractorA.id, fixture.tenantA.projectBId, '甲三');
  await addWorker(db, tenantBId, contractorB.id, fixture.tenantB.projectId, '乙一');
  await addWorker(db, tenantBId, contractorB.id, fixture.tenantB.projectId, '乙二');

  await addTenantMember(db, tScope(tenantAId), {
    userId: extOwnerUserA.id,
    kind: 'external',
    partyId: ownerA.id,
  });
  await addTenantMember(db, tScope(tenantBId), {
    userId: extContractorUserB.id,
    kind: 'external',
    partyId: contractorB.id,
  });
  const deletedContact = await addTenantMember(db, tScope(tenantAId), {
    userId: deletedContactUser.id,
    kind: 'external',
    partyId: ownerWithDeletedContact.id,
  });
  await db.query(
    `UPDATE tenant_members SET is_active = FALSE, deleted_at = NOW() WHERE id = $1`,
    [deletedContact.id],
  );

  await db.query(
    `UPDATE parties SET deleted_at = NOW(), is_active = FALSE WHERE id = ANY($1::uuid[])`,
    [[deletedA.id, deletedB.id]],
  );

  const toSeeded = (
    party: { readonly id: string; readonly tenantId: string; readonly type: PartyTypeLiteral; readonly name: string },
    tenantName: string,
    level: LevelLiteral | null,
    regionCodes: readonly string[] | null,
    workerCount: number,
    projectCount: number,
    accountStatus: 'opened' | 'unopened',
  ): SeededParty => ({
    id: party.id,
    tenantId: party.tenantId,
    tenantName,
    type: party.type,
    name: party.name,
    level,
    regionCodes,
    workerCount,
    projectCount,
    accountStatus,
  });

  const tenantAName = fixture.tenantA.tenantName;
  // fixture 未导出乙公司名称，直接从库读，避免猜生成规则。
  const tenantBRow = await db.query<{ name: string }>(`SELECT name FROM tenants WHERE id = $1`, [
    tenantBId,
  ]);
  const actualTenantBName = tenantBRow.rows[0]?.name;
  if (actualTenantBName === undefined) {
    throw new Error('测试种子缺少乙公司名称');
  }

  const entries: Array<[string, SeededParty]> = [
    [
      'authorityAProvince',
      toSeeded(authorityAProvince, tenantAName, 1, AUTHORITY_PROVINCE_CODES, 0, 0, 'unopened'),
    ],
    [
      'authorityACity',
      toSeeded(authorityACity, tenantAName, 2, AUTHORITY_CITY_CODES, 0, 0, 'unopened'),
    ],
    [
      'authorityADistrict',
      toSeeded(authorityADistrict, tenantAName, 3, AUTHORITY_DISTRICT_CODES, 0, 0, 'unopened'),
    ],
    ['authorityB', toSeeded(authorityB, actualTenantBName, null, null, 0, 0, 'unopened')],
    ['ownerA', toSeeded(ownerA, tenantAName, null, null, 0, 1, 'opened')],
    ['percentOwnerA', toSeeded(percentOwnerA, tenantAName, null, null, 0, 0, 'unopened')],
    ['percentDistractorA', toSeeded(percentDistractorA, tenantAName, null, null, 0, 0, 'unopened')],
    ['underscoreOwnerA', toSeeded(underscoreOwnerA, tenantAName, null, null, 0, 0, 'unopened')],
    ['underscoreDistractorA', toSeeded(underscoreDistractorA, tenantAName, null, null, 0, 0, 'unopened')],
    ['ownerB', toSeeded(ownerB, actualTenantBName, null, null, 0, 1, 'unopened')],
    [
      'ownerWithDeletedContact',
      toSeeded(ownerWithDeletedContact, tenantAName, null, null, 0, 0, 'unopened'),
    ],
    ['contractorA', toSeeded(contractorA, tenantAName, null, null, 3, 2, 'unopened')],
    ['contractorB', toSeeded(contractorB, actualTenantBName, null, null, 2, 1, 'opened')],
    [
      'contractorWithoutWorkers',
      toSeeded(contractorWithoutWorkers, tenantAName, null, null, 0, 1, 'unopened'),
    ],
  ];

  return {
    byId: Object.fromEntries(entries),
    deletedIds: [deletedA.id, deletedB.id],
    externalPhones: [extOwnerUserA.phone, extContractorUserB.phone, deletedContactUser.phone],
  };
}

describe('F-90-1 平台跨租户参建单位只读名册', () => {
  registerDatabaseSuite('平台跨租户参建单位名册', (database: DatabaseSuite) => {
    const { config } = database;

    async function withHarness(
      tag: string,
      run: (harness: Harness) => Promise<void>,
    ): Promise<void> {
      const schema = `${config.schema}_${tag}`;
      const url = withSchema(config.migrationUrl, schema);
      await runWithTestCleanup(async (deferCleanup) => {
        deferCleanup(() => dropSchema(config.migrationUrl, schema));
        await createSchema(config.migrationUrl, schema);
        expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
        const db = createDb(url);
        deferCleanup(() => db.close());
        const logs: string[] = [];
        const handle = buildApp({ env: BASE_ENV, db, sink: { write: (chunk) => logs.push(chunk) } });
        deferCleanup(() => handle.database.close());
        deferCleanup(() => handle.app.close());
        await handle.app.ready();
        const fixture = await seedAccessFixture(db);
        await run({ app: handle.app, appDb: db, fixture, logs });
      });
    }

    async function listPage(
      h: Harness,
      token: string,
      query: {
        readonly type?: string;
        readonly tenantId?: string;
        readonly name?: string;
        readonly level?: number | string;
        readonly page?: number;
        readonly pageSize?: number;
      } = {},
      extraHeaders: Record<string, string> = {},
    ) {
      const params = new URLSearchParams();
      if (query.type !== undefined) params.set('type', query.type);
      if (query.tenantId !== undefined) params.set('tenantId', query.tenantId);
      if (query.name !== undefined) params.set('name', query.name);
      if (query.level !== undefined) params.set('level', String(query.level));
      if (query.page !== undefined) params.set('page', String(query.page));
      if (query.pageSize !== undefined) params.set('pageSize', String(query.pageSize));
      const suffix = params.size === 0 ? '' : `?${params.toString()}`;
      return h.app.inject({
        method: 'GET',
        url: `/platform/party-accounts${suffix}`,
        headers: { authorization: `Bearer ${token}`, ...extraHeaders },
      });
    }

    function expectedOfType(seed: SeedResult, type: PartyTypeLiteral): readonly SeededParty[] {
      return Object.values(seed.byId).filter((party) => party.type === type);
    }

    it('跨公司成行：tenantName、施工人数、项目数、开户状态、软删排除、total 同范围、翻页不重不漏', async () => {
      await withHarness('platform_party_accounts_list', async (h) => {
        const seed = await seedParties(h.appDb, h.fixture);
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);

        for (const type of ['authority', 'owner', 'contractor'] as const) {
          const response = await listPage(h, token, { type, name: TAG, pageSize: 100 });
          expect(response.statusCode, type).toBe(200);
          const body = response.json<ListBody>();
          const expected = expectedOfType(seed, type);

          expect(body.total, type).toBe(expected.length);
          expect(body.items, type).toHaveLength(expected.length);
          expect(body.page, type).toBe(1);
          expect(body.pageSize, type).toBe(100);

          const dbCount = await h.appDb.query<{ total: number }>(
            `SELECT count(*)::int AS total
             FROM parties p
             WHERE p.type = $1 AND p.name ILIKE $2 ESCAPE '\\' AND p.deleted_at IS NULL`,
            [type, `%${TAG}%`],
          );
          expect(body.total, `${type} 与数据库同 WHERE 计数一致`).toBe(dbCount.rows[0]?.total);

          const responseIds = new Set(body.items.map((item) => item.id));
          for (const id of seed.deletedIds) {
            expect(responseIds.has(id), `${type} 不返回软删单位 ${id}`).toBe(false);
          }
          expect(body.items.map((item) => item.id).sort(), type).toStrictEqual(
            expected.map((party) => party.id).sort(),
          );

          for (const item of body.items) {
            const expectedItem = expected.find((candidate) => candidate.id === item.id);
            expect(expectedItem, `${type} 返回了未预期单位 ${item.id}`).toBeDefined();
            if (expectedItem === undefined) continue;
            expect(item.tenantId).toBe(expectedItem.tenantId);
            expect(item.tenantName).toBe(expectedItem.tenantName);
            expect(item.type).toBe(type);
            expect(item.name).toBe(expectedItem.name);
            expect(item.isActive).toBe(true);
            const partyLabel = `${expectedItem.name} (${item.id})`;
            expect(item.accountStatus, partyLabel).toBe(expectedItem.accountStatus);
            expect(item.workerCount, partyLabel).toBe(expectedItem.workerCount);
            expect(item.projectCount, partyLabel).toBe(expectedItem.projectCount);
            expect(item.level).toBe(expectedItem.level);
            expect(item.regionCodes).toStrictEqual(
              expectedItem.regionCodes === null ? null : [...expectedItem.regionCodes],
            );
            expect(item.regionPath).toStrictEqual(
              expectedItem.regionCodes === null
                ? null
                : describeRegionCodes(expectedItem.regionCodes),
            );
            expect(new Date(item.createdAt).toISOString()).toBe(item.createdAt);
          }
        }

        // 翻页不重不漏：跨两家公司按 1 条/页取回全部施工单位。
        const expectedContractorIds = expectedOfType(seed, 'contractor').map((party) => party.id);
        const seen: string[] = [];
        let page = 1;
        let total = -1;
        for (;;) {
          const response = await listPage(h, token, {
            type: 'contractor',
            name: TAG,
            page,
            pageSize: 1,
          });
          expect(response.statusCode, `第 ${page} 页`).toBe(200);
          const body = response.json<ListBody>();
          if (total === -1) {
            total = body.total;
          } else {
            expect(body.total, `第 ${page} 页 total 一致`).toBe(total);
          }
          if (total !== expectedContractorIds.length) {
            throw new Error('施工单位总数与种子不一致');
          }
          expect(body.items.length).toBeLessThanOrEqual(1);
          seen.push(...body.items.map((item) => item.id));
          if (seen.length >= total) break;
          if (body.items.length === 0) throw new Error('分页提前返回空页');
          page += 1;
          if (page > 10) throw new Error('分页循环超过 10 页');
        }
        expect(seen).toHaveLength(total);
        expect(new Set(seen).size).toBe(total);
        expect([...seen].sort()).toStrictEqual([...expectedContractorIds].sort());
      });
    });

    it('名册开户状态：唯一联系人停用仍为 opened，软删则为 unopened', async () => {
      await withHarness('roster_inactive_contact', async (h) => {
        const seed = await seedParties(h.appDb, h.fixture);
        const { tenantId } = h.fixture.tenantA;
        const scope = tScope(tenantId);
        const party = await createParty(h.appDb, scope, {
          type: 'owner',
          name: `${TAG}-建设单位唯一联系人已停用`,
        });
        const user = await createUser(h.appDb, {
          phone: nextUniqueTestPhone(),
          displayName: `${TAG}-已停用未软删联系人`,
          passwordHash: await hashPassword(ACCESS_TEST_PASSWORD),
        });
        await addTenantMember(h.appDb, scope, {
          userId: user.id,
          kind: 'external',
          partyId: party.id,
          isActive: false,
        });

        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const response = await listPage(h, token, {
          type: 'owner', tenantId, name: `${TAG}-建设单位唯一联系人`,
        });
        expect(response.statusCode).toBe(200);
        const { items, total } = response.json<ListBody>();
        expect(total).toBe(2);
        expect(items.find((item) => item.id === party.id)?.accountStatus).toBe('opened');
        const ownerWithDeletedContact = items.find((item) => item.id === seed.byId.ownerWithDeletedContact?.id);
        expect(ownerWithDeletedContact?.accountStatus).toBe('unopened');
      });
    });

    it('越界页通过同一条名册 SQL 返回空列表和真实总数', async () => {
      await withHarness('roster_overflow', async (h) => {
        const seed = await seedParties(h.appDb, h.fixture);
        const total = expectedOfType(seed, 'contractor').length;
        expect(total).toBeGreaterThan(0);
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const page = total + 2;
        const query = vi.spyOn(h.appDb, 'query');
        try {
          const response = await listPage(h, token, {
            type: 'contractor', name: TAG, page, pageSize: 1,
          });
          expect(response.statusCode).toBe(200);
          expect(response.json<ListBody>()).toEqual({ items: [], total, page, pageSize: 1 });
          expect(query.mock.calls.filter(([sql]) => sql.includes('FROM parties p'))).toHaveLength(1);
        } finally {
          query.mockRestore();
        }
      });
    });

    it('筛选：tenantId 只返回该公司、name 字面模糊、authority+level=1/2/3、非 authority 传 level 400', async () => {
      await withHarness('platform_party_accounts_filter', async (h) => {
        const seed = await seedParties(h.appDb, h.fixture);
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const tenantAId = h.fixture.tenantA.tenantId;

        const tenantAAuthorities = await listPage(h, token, {
          type: 'authority',
          tenantId: tenantAId,
          name: TAG,
          pageSize: 100,
        });
        expect(tenantAAuthorities.statusCode).toBe(200);
        const tenantABody = tenantAAuthorities.json<ListBody>();
        expect(tenantABody.total).toBe(3);
        expect(tenantABody.items.every((item) => item.tenantId === tenantAId)).toBe(true);
        expect(
          new Set(tenantABody.items.map((item) => item.id)),
        ).toStrictEqual(
          new Set([
            seed.byId.authorityAProvince?.id,
            seed.byId.authorityACity?.id,
            seed.byId.authorityADistrict?.id,
          ]),
        );

        const tenantBContractors = await listPage(h, token, {
          type: 'contractor',
          tenantId: h.fixture.tenantB.tenantId,
          name: TAG,
        });
        expect(tenantBContractors.statusCode).toBe(200);
        const tenantBBody = tenantBContractors.json<ListBody>();
        expect(tenantBBody.total).toBe(1);
        expect(tenantBBody.items[0]?.id).toBe(seed.byId.contractorB?.id);
        expect(tenantBBody.items[0]?.tenantId).toBe(h.fixture.tenantB.tenantId);

        const fuzzy = await listPage(h, token, { type: 'authority', name: '主管市甲', pageSize: 100 });
        expect(fuzzy.statusCode).toBe(200);
        expect(fuzzy.json<ListBody>().total).toBe(1);
        expect(fuzzy.json<ListBody>().items[0]?.id).toBe(seed.byId.authorityACity?.id);

        for (const literal of [
          {
            suffix: '百分号%',
            id: seed.byId.percentOwnerA?.id,
            distractorId: seed.byId.percentDistractorA?.id,
          },
          {
            suffix: '下划线_',
            id: seed.byId.underscoreOwnerA?.id,
            distractorId: seed.byId.underscoreDistractorA?.id,
          },
        ]) {
          const response = await listPage(h, token, {
            type: 'owner',
            name: `${TAG}-${literal.suffix}`,
            pageSize: 100,
          });
          expect(response.statusCode, literal.suffix).toBe(200);
          const body = response.json<ListBody>();
          expect(body.items.map((item) => item.id), literal.suffix).not.toContain(literal.distractorId);
          expect(body.total, literal.suffix).toBe(1);
          expect(body.items[0]?.id, literal.suffix).toBe(literal.id);
        }

        const levelCases = [
          { level: 1, id: seed.byId.authorityAProvince?.id, codes: AUTHORITY_PROVINCE_CODES },
          { level: 2, id: seed.byId.authorityACity?.id, codes: AUTHORITY_CITY_CODES },
          { level: 3, id: seed.byId.authorityADistrict?.id, codes: AUTHORITY_DISTRICT_CODES },
        ] as const;
        for (const levelCase of levelCases) {
          const response = await listPage(h, token, {
            type: 'authority',
            level: levelCase.level,
            name: TAG,
            pageSize: 100,
          });
          expect(response.statusCode, `level=${levelCase.level}`).toBe(200);
          const body = response.json<ListBody>();
          expect(body.total, `level=${levelCase.level}`).toBe(1);
          expect(body.items[0]?.id, `level=${levelCase.level}`).toBe(levelCase.id);
          expect(body.items[0]?.level, `level=${levelCase.level}`).toBe(levelCase.level);
          expect(body.items[0]?.regionCodes).toStrictEqual([...levelCase.codes]);
        }

        // 乙公司主管部门没有地区路径，按任何 level 都不出现。
        const noRegionLevel = await listPage(h, token, {
          type: 'authority',
          tenantId: h.fixture.tenantB.tenantId,
          level: 1,
          name: TAG,
        });
        expect(noRegionLevel.statusCode).toBe(200);
        expect(noRegionLevel.json<ListBody>().total).toBe(0);

        // 非主管部门传 level：不静默忽略，一律 400。
        const ownerWithLevel = await listPage(h, token, {
          type: 'owner',
          level: 1,
          name: TAG,
        });
        expect(ownerWithLevel.statusCode).toBe(400);
        expect(ownerWithLevel.json<ErrorBody>().code).toBe('INVALID_REQUEST');

        const invalidQueries = [
          { label: '缺 type', query: { name: TAG } },
          { label: '非法 type', query: { type: 'staff', name: TAG } },
          { label: 'page=0', query: { type: 'owner', page: 0 } },
          { label: 'pageSize=101', query: { type: 'owner', pageSize: 101 } },
          { label: 'level=0', query: { type: 'authority', level: 0 } },
          { label: 'level=4', query: { type: 'authority', level: 4 } },
          { label: 'level 非数字', query: { type: 'authority', level: 'x' } },
          { label: 'tenantId 非 UUID', query: { type: 'owner', tenantId: 'not-a-uuid' } },
          { label: 'name 超长', query: { type: 'owner', name: 'a'.repeat(101) } },
        ] as const;
        for (const item of invalidQueries) {
          const response = await listPage(h, token, item.query);
          expect(response.statusCode, item.label).toBe(400);
          expect(response.json<ErrorBody>().code, item.label).toBe('INVALID_REQUEST');
        }
      });
    });

    it('双向权限：平台管理员可跨公司读；公司管理员带 X-Tenant-Id 仍 403；未登录 401', async () => {
      await withHarness('platform_party_accounts_auth', async (h) => {
        const seed = await seedParties(h.appDb, h.fixture);
        const tenantHeaders = { 'x-tenant-id': h.fixture.tenantA.tenantId };

        const anonymous = await h.app.inject({
          method: 'GET',
          url: `/platform/party-accounts?type=contractor&name=${encodeURIComponent(TAG)}`,
        });
        expect(anonymous.statusCode).toBe(401);

        const platformMembership = await h.appDb.query<{ total: number }>(
          `SELECT COUNT(*)::int AS total FROM tenant_members WHERE user_id = $1`,
          [h.fixture.users.platformAdmin.id],
        );
        expect(platformMembership.rows[0]?.total).toBe(0);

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
          const denied = await listPage(h, deniedToken, { type: 'contractor', name: TAG }, {
            'x-tenant-id': tenantId,
          });
          expect(denied.statusCode, label).toBe(403);
          expect(denied.json<ErrorBody>().code, label).toBe('FORBIDDEN');
        }

        const platformToken = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const withTenantHeader = await listPage(
          h,
          platformToken,
          { type: 'contractor', name: TAG, pageSize: 100 },
          tenantHeaders,
        );
        expect(withTenantHeader.statusCode).toBe(200);
        const body = withTenantHeader.json<ListBody>();
        expect(body.total).toBe(3);
        expect(new Set(body.items.map((item) => item.tenantId))).toStrictEqual(
          new Set([h.fixture.tenantA.tenantId, h.fixture.tenantB.tenantId]),
        );
        expect(new Set(body.items.map((item) => item.id))).toStrictEqual(
          new Set([
            seed.byId.contractorA?.id,
            seed.byId.contractorB?.id,
            seed.byId.contractorWithoutWorkers?.id,
          ]),
        );
      });
    });

    it('同一会话撤销平台标记后名册返回 403', async () => {
      await withHarness('roster_revoke_admin', async (h) => {
        const admin = h.fixture.users.platformAdmin;
        const token = await loginToken(h.app, admin.phone);
        const query = { type: 'contractor' };
        expect((await listPage(h, token, query)).statusCode).toBe(200);

        await h.appDb.query(`UPDATE users SET is_platform_admin = FALSE WHERE id = $1`, [admin.id]);

        const denied = await listPage(h, token, query);
        expect(denied.statusCode).toBe(403);
        expect(denied.json<ErrorBody>().code).toBe('FORBIDDEN');
      });
    });

    it('同一会话停用平台管理员后名册返回 401', async () => {
      await withHarness('roster_disable_admin', async (h) => {
        const admin = h.fixture.users.platformAdmin;
        const token = await loginToken(h.app, admin.phone);
        const query = { type: 'contractor' };
        expect((await listPage(h, token, query)).statusCode).toBe(200);

        await setUserActive(h.appDb, admin.id, false);

        const denied = await listPage(h, token, query);
        expect(denied.statusCode).toBe(401);
        expect(denied.json<ErrorBody>().code).toBe('UNAUTHENTICATED');
      });
    });

    it('字段白名单：响应与日志不含口令/哈希/平台标记/明文手机号', async () => {
      await withHarness('platform_party_accounts_fields', async (h) => {
        const seed = await seedParties(h.appDb, h.fixture);
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);

        const response = await listPage(h, token, { type: 'owner', name: TAG, pageSize: 100 });
        expect(response.statusCode).toBe(200);
        const body = response.json<ListBody>();
        expect(body.items.length).toBeGreaterThan(0);

        for (const item of body.items) {
          expect(Object.keys(item).sort()).toStrictEqual([...LIST_ITEM_KEYS].sort());
          expect(item).not.toHaveProperty('phone');
          expect(item).not.toHaveProperty('contactPhone');
          expect(item).not.toHaveProperty('password');
          expect(item).not.toHaveProperty('passwordHash');
        }

        const responseText = JSON.stringify(body);
        expect(responseText).not.toMatch(/password|password_hash|passwordHash|token_version|tokenVersion/iu);
        expect(responseText).not.toMatch(/is_platform_admin|isPlatformAdmin|must_change_password/iu);
        for (const phone of [
          ...seed.externalPhones,
          h.fixture.tenantA.ownerPhone,
          h.fixture.users.otherTenantAdmin.phone,
        ]) {
          expect(responseText, `响应不得含明文手机号 ${phone}`).not.toContain(phone);
        }

        const logsText = h.logs.join('');
        expect(logsText).not.toContain(ACCESS_TEST_PASSWORD);
        expect(logsText).not.toMatch(/password_hash|token_version|must_change_password/iu);
        for (const phone of seed.externalPhones) {
          expect(logsText, `日志不得含明文手机号 ${phone}`).not.toContain(phone);
        }
      });
    });
  });
});
