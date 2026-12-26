/**
 * F-36 公司侧参建单位接口集成用例（真实数据库）。
 */

import { describe, expect, it } from 'vitest';
import { redactPhone, TENANT_PERMISSION_CODES } from '@mengine/shared';

import { buildApp, type AppHandle } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { createDb, type Db } from '../data/db.ts';
import { DATA_ERROR_CODES } from '../data/errors.ts';
import { createParty, linkPartyToProject, listPartyProjectIds, syncPartyProjects } from '../data/parties.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import { createProject } from '../data/projects.ts';
import { findRoleIdByCode } from '../data/tenant-members.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { createUser } from '../data/users.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  connectPg,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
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

const VALID_CREDIT_CODE = '91350100MA0000000X';

interface PartyBody {
  id: string;
  type: string;
  name: string;
  creditCode: string | null;
  region: string | null;
  regionCodes: string[] | null;
  regionPath: { code: string; name: string }[] | null;
  level: 1 | 2 | 3 | null;
  contactName: string | null;
  contactPhone: string | null;
  remark: string | null;
  isActive: boolean;
  projectIds: string[];
  projectCount: number;
  workerCount: number;
  accountStatus: 'opened' | 'unopened';
}

interface PartyListBody {
  items: PartyBody[];
  total: number;
  page: number;
  pageSize: number;
}

interface PartyDetailAccountBody {
  memberId: string;
  name: string;
  phoneMasked: string | null;
  isActive: boolean;
  partyAccess: number | null;
  projectIds: string[];
  accountStatus: 'opened';
}

interface PartyDetailProjectBody {
  id: string;
  name: string;
}

interface PartyDetailBody {
  party: PartyBody;
  legacyContact: { name: string | null; phoneMasked: string | null } | null;
  accounts: PartyDetailAccountBody[];
  projects: PartyDetailProjectBody[];
}

interface RegionChildrenBody {
  meta: { version: string; source: string };
  items: { code: string; name: string; hasChildren: boolean }[];
}

const PARTY_TYPES = ['authority', 'owner', 'contractor'] as const;
type PartyTypeLiteral = (typeof PARTY_TYPES)[number];

interface PartyTestContext {
  readonly db: Db;
  readonly handle: AppHandle;
  readonly fixture: AccessFixture;
  readonly tokens: {
    readonly admin: string;
    readonly user: string;
    readonly adminB: string;
  };
}

function headers(token: string, tenantId: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId };
}

async function withPartiesApp(
  database: DatabaseSuite,
  suffix: string,
  fn: (context: PartyTestContext) => Promise<void>,
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);

  const db = createDb(url);
  const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
  await handle.app.ready();
  try {
    const fixture = await seedAccessFixture(db);
    const tokens = {
      admin: await loginToken(handle.app, fixture.tenantA.ownerPhone),
      user: await loginToken(handle.app, fixture.users.plainUser.phone),
      adminB: await loginToken(handle.app, fixture.users.otherTenantAdmin.phone),
    };
    await fn({ db, handle, fixture, tokens });
  } finally {
    await handle.app.close();
    await handle.database.close();
    await db.close();
    await dropSchema(database.config.migrationUrl, schema);
  }
}

async function createViaApi(
  handle: AppHandle,
  token: string,
  tenantId: string,
  payload: Record<string, unknown>,
): Promise<PartyBody> {
  const response = await handle.app.inject({
    method: 'POST',
    url: '/company/parties',
    headers: headers(token, tenantId),
    payload,
  });
  expect(response.statusCode).toBe(201);
  return response.json<PartyBody>();
}

async function listViaApi(
  handle: AppHandle,
  token: string,
  tenantId: string,
  query: string,
): Promise<PartyListBody> {
  const response = await handle.app.inject({
    method: 'GET',
    url: `/company/parties?${query}`,
    headers: headers(token, tenantId),
  });
  expect(response.statusCode).toBe(200);
  return response.json<PartyListBody>();
}

/**
 * 施工人员接口要求手机号为 11 位；公共假号码助手当前产出 10 位，
 * 这里在其唯一值前补一位，既保持每个工人号码唯一又满足接口校验。
 */
function nextWorkerTel(): string {
  return nextUniqueTestPhone().padStart(11, '1');
}

/** 通过现有施工人员接口造花名册数据；手机号用公共假号码助手，避免撞固定值。 */
async function createWorkerViaApi(
  handle: AppHandle,
  token: string,
  tenantId: string,
  payload: Record<string, unknown>,
): Promise<{ id: string }> {
  const response = await handle.app.inject({
    method: 'POST',
    url: '/company/workers',
    headers: headers(token, tenantId),
    payload: { tel: nextWorkerTel(), ...payload },
  });
  expect(response.statusCode).toBe(201);
  return response.json<{ id: string }>();
}

describe('F-36 参建单位接口', () => {
  registerDatabaseSuite('公司侧参建单位接口', (database: DatabaseSuite) => {
    it('验收 1：三种 type 各自过滤，分页、名称筛选正确，电话脱敏', async () => {
      await withPartiesApp(database, 'list', async ({ handle, fixture, tokens }) => {
        const { tenantA } = fixture;

        await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'authority',
          name: '测试-主管部门甲（演示）',
          region: '演示省/演示市/演示区',
          contactName: '测试-联系人甲（演示）',
          contactPhone: '19900001234',
        });
        await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'authority',
          name: '测试-区级主管乙（演示）',
          region: '演示省/演示市/演示二区',
          contactName: '测试-联系人乙（演示）',
          contactPhone: '19900005678',
        });
        await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'owner',
          name: '测试-建设单位甲（演示）',
          creditCode: VALID_CREDIT_CODE,
          contactPhone: '19900002222',
          projectIds: [tenantA.projectAId],
        });
        await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'contractor',
          name: '测试-施工单位甲（演示）',
          projectIds: [tenantA.projectAId, tenantA.projectBId],
        });

        const authority = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          'type=authority&page=1&pageSize=10',
        );
        // 演示种子本身已有一家主管部门，这里再新建两家。
        expect(authority.total).toBe(3);
        expect(authority.items).toHaveLength(3);
        expect(authority.items.every((item) => item.type === 'authority')).toBe(true);
        const first = authority.items.find((item) => item.name === '测试-主管部门甲（演示）');
        expect(first?.contactPhone).toBe('199****1234');
        expect(first?.contactName).toBe('测试-联系人甲（演示）');
        expect(first?.region).toBe('演示省/演示市/演示区');

        const filtered = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          'type=authority&search=%E5%8C%BA%E7%BA%A7',
        );
        expect(filtered.total).toBe(1);
        expect(filtered.items.map((item) => item.name)).toEqual(['测试-区级主管乙（演示）']);

        const pageOne = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          'type=authority&page=1&pageSize=1',
        );
        const pageTwo = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          'type=authority&page=2&pageSize=1',
        );
        expect(pageOne.total).toBe(3);
        expect(pageOne.items).toHaveLength(1);
        expect(pageTwo.items).toHaveLength(1);
        expect(pageOne.items[0]?.name).not.toBe(pageTwo.items[0]?.name);

        const owner = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          'type=owner&search=%E5%BB%BA%E8%AE%BE%E5%8D%95%E4%BD%8D%E7%94%B2',
        );
        expect(owner.items).toHaveLength(1);
        expect(owner.items[0]?.name).toBe('测试-建设单位甲（演示）');
        expect(owner.items[0]?.creditCode).toBe(VALID_CREDIT_CODE);
        expect(owner.items[0]?.projectCount).toBe(1);
        expect(owner.items[0]?.contactPhone).toBe('199****2222');

        const contractor = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          'type=contractor&search=%E6%96%BD%E5%B7%A5%E5%8D%95%E4%BD%8D%E7%94%B2',
        );
        expect(contractor.items).toHaveLength(1);
        expect(contractor.items[0]?.name).toBe('测试-施工单位甲（演示）');
        expect([...(contractor.items[0]?.projectIds ?? [])].sort()).toEqual(
          [tenantA.projectAId, tenantA.projectBId].sort(),
        );
        expect(contractor.items[0]?.projectCount).toBe(2);
        expect(contractor.items[0]?.contactPhone).toBeNull();
      });
    });

    it('F-97-3：施工人数按本租户花名册行数统计，不与项目关联相乘', async () => {
      await withPartiesApp(database, 'worker_count', async ({ handle, fixture, tokens }) => {
        const { tenantA, tenantB } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);
        const search = encodeURIComponent('施工人数单位');

        // 甲单位关联两个项目、乙单位零人：用于验证人数不被项目关联放大。
        const contractor = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'contractor',
          name: '测试-施工人数单位甲（测试）',
          projectIds: [tenantA.projectAId, tenantA.projectBId],
        });
        const zeroContractor = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'contractor',
          name: '测试-施工人数单位乙（测试）',
        });
        expect(contractor.projectCount).toBe(2);
        expect(contractor.workerCount).toBe(0);

        // 3 名工人分属甲单位的两个项目；项目关联为 2，人数应为 3 而不是 6。
        const workerA = await createWorkerViaApi(handle, tokens.admin, tenantA.tenantId, {
          name: '测试-施工人数工人甲（测试）',
          partyId: contractor.id,
          projectId: tenantA.projectAId,
        });
        const workerB = await createWorkerViaApi(handle, tokens.admin, tenantA.tenantId, {
          name: '测试-施工人数工人乙（测试）',
          partyId: contractor.id,
          projectId: tenantA.projectAId,
        });
        await createWorkerViaApi(handle, tokens.admin, tenantA.tenantId, {
          name: '测试-施工人数工人丙（测试）',
          partyId: contractor.id,
          projectId: tenantA.projectBId,
        });

        const initial = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          `type=contractor&search=${search}`,
        );
        const initialA = initial.items.find((item) => item.id === contractor.id);
        const initialZero = initial.items.find((item) => item.id === zeroContractor.id);
        expect(initialA?.workerCount).toBe(3);
        expect(initialA?.projectCount).toBe(2);
        expect(initialZero?.workerCount).toBe(0);
        expect(typeof initialZero?.workerCount).toBe('number');

        // 把 1 名工人改到乙单位：甲 3→2，乙 0→1。
        const moved = await handle.app.inject({
          method: 'PATCH',
          url: `/company/workers/${workerA.id}`,
          headers: adminHeaders,
          payload: { partyId: zeroContractor.id },
        });
        expect(moved.statusCode).toBe(200);
        expect(moved.json<{ partyId: string }>().partyId).toBe(zeroContractor.id);

        const afterMove = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          `type=contractor&search=${search}`,
        );
        expect(afterMove.items.find((item) => item.id === contractor.id)?.workerCount).toBe(2);
        expect(afterMove.items.find((item) => item.id === zeroContractor.id)?.workerCount).toBe(1);

        // 删除 1 名工人后甲单位人数减少。
        const deleted = await handle.app.inject({
          method: 'POST',
          url: '/company/workers/delete',
          headers: adminHeaders,
          payload: { ids: [workerB.id] },
        });
        expect(deleted.statusCode).toBe(200);

        const afterDelete = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          `type=contractor&search=${search}`,
        );
        const afterDeleteA = afterDelete.items.find((item) => item.id === contractor.id);
        expect(afterDeleteA?.workerCount).toBe(1);
        // 分页总数与关联项目数不受人数统计影响。
        expect(afterDelete.total).toBe(2);
        expect(afterDeleteA?.projectCount).toBe(2);

        const paged = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          `type=contractor&search=${search}&page=1&pageSize=1`,
        );
        expect(paged.total).toBe(2);
        expect(paged.items).toHaveLength(1);
        expect(paged.page).toBe(1);
        expect(paged.pageSize).toBe(1);
        expect(typeof paged.items[0]?.workerCount).toBe('number');

        // 他租户的同名施工单位有 2 名工人，但甲公司的计数不应包含它们。
        const tenantBContractor = await createViaApi(handle, tokens.adminB, tenantB.tenantId, {
          type: 'contractor',
          name: '测试-施工人数单位甲（测试）',
          projectIds: [tenantB.projectId],
        });
        await createWorkerViaApi(handle, tokens.adminB, tenantB.tenantId, {
          name: '测试-乙公司工人甲（测试）',
          partyId: tenantBContractor.id,
          projectId: tenantB.projectId,
        });
        await createWorkerViaApi(handle, tokens.adminB, tenantB.tenantId, {
          name: '测试-乙公司工人乙（测试）',
          partyId: tenantBContractor.id,
          projectId: tenantB.projectId,
        });

        const tenantBList = await listViaApi(
          handle,
          tokens.adminB,
          tenantB.tenantId,
          `type=contractor&search=${search}`,
        );
        expect(tenantBList.items.find((item) => item.id === tenantBContractor.id)?.workerCount).toBe(
          2,
        );

        const tenantAAfter = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          `type=contractor&search=${search}`,
        );
        expect(tenantAAfter.items.find((item) => item.id === contractor.id)?.workerCount).toBe(1);
      });
    });

    it('验收 6：列表按公司隔离，甲看不到乙的同类型单位（双向）', async () => {
      await withPartiesApp(database, 'list_isolation', async ({ handle, fixture, tokens }) => {
        const { tenantA, tenantB } = fixture;
        const sharedName = '测试-列表隔离单位（演示）';

        const partyA = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'owner',
          name: sharedName,
          creditCode: VALID_CREDIT_CODE,
        });
        const partyB = await createViaApi(handle, tokens.adminB, tenantB.tenantId, {
          type: 'owner',
          name: sharedName,
          creditCode: VALID_CREDIT_CODE,
        });

        const search = encodeURIComponent('列表隔离');
        const listA = await listViaApi(handle, tokens.admin, tenantA.tenantId, `type=owner&search=${search}`);
        expect(listA.total).toBe(1);
        expect(listA.items.map((item) => item.id)).toEqual([partyA.id]);
        expect(listA.items.some((item) => item.id === partyB.id)).toBe(false);

        const listB = await listViaApi(
          handle,
          tokens.adminB,
          tenantB.tenantId,
          `type=owner&search=${search}`,
        );
        expect(listB.total).toBe(1);
        expect(listB.items.map((item) => item.id)).toEqual([partyB.id]);
        expect(listB.items.some((item) => item.id === partyA.id)).toBe(false);
      });
    });

    it('验收 1：名称筛选把 % 与 _ 按字面处理', async () => {
      await withPartiesApp(database, 'like_escape', async ({ handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'authority',
          name: '测试-折扣100%单位（演示）',
        });
        await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'authority',
          name: '测试-折扣100元单位（演示）',
        });

        const percent = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          `type=authority&search=${encodeURIComponent('100%')}`,
        );
        expect(percent.total).toBe(1);
        expect(percent.items.map((item) => item.name)).toEqual(['测试-折扣100%单位（演示）']);

        const underscore = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          `type=authority&search=${encodeURIComponent('_')}`,
        );
        expect(underscore.total).toBe(0);
      });
    });

    it('验收 2、7：双向权限与未登录 401', async () => {
      await withPartiesApp(database, 'permission', async ({ handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);
        const userHeaders = headers(tokens.user, tenantA.tenantId);

        const adminList = await handle.app.inject({
          method: 'GET',
          url: '/company/parties?type=authority',
          headers: adminHeaders,
        });
        expect(adminList.statusCode).toBe(200);

        const userList = await handle.app.inject({
          method: 'GET',
          url: '/company/parties?type=authority',
          headers: userHeaders,
        });
        expect(userList.statusCode).toBe(403);
        expect(userList.json<{ code: string }>().code).toBe('FORBIDDEN');

        const userCreate = await handle.app.inject({
          method: 'POST',
          url: '/company/parties',
          headers: userHeaders,
          payload: { type: 'authority', name: '测试-无权限新建（演示）' },
        });
        expect(userCreate.statusCode).toBe(403);

        const created = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'authority',
          name: '测试-管理员新建（演示）',
        });

        const userPatch = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${created.id}?type=authority`,
          headers: userHeaders,
          payload: { name: '测试-无权限改名（演示）' },
        });
        expect(userPatch.statusCode).toBe(403);

        const adminPatch = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${created.id}?type=authority`,
          headers: adminHeaders,
          payload: { name: '测试-管理员改名（演示）' },
        });
        expect(adminPatch.statusCode).toBe(200);
        expect(adminPatch.json<PartyBody>().name).toBe('测试-管理员改名（演示）');

        const userDelete = await handle.app.inject({
          method: 'DELETE',
          url: `/company/parties/${created.id}?type=authority`,
          headers: userHeaders,
        });
        expect(userDelete.statusCode).toBe(403);

        const anonymous = await handle.app.inject({
          method: 'GET',
          url: '/company/parties?type=authority',
          headers: { 'x-tenant-id': tenantA.tenantId },
        });
        expect(anonymous.statusCode).toBe(401);
        expect(anonymous.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

        const adminDelete = await handle.app.inject({
          method: 'DELETE',
          url: `/company/parties/${created.id}?type=authority`,
          headers: adminHeaders,
        });
        expect(adminDelete.statusCode).toBe(204);
      });
    });

    it('验收 3：建设单位信用代码格式、跨公司项目拒绝、成功后写入关联', async () => {
      await withPartiesApp(database, 'create_owner', async ({ db, handle, fixture, tokens }) => {
        const { tenantA, tenantB } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);

        const badCredit = await handle.app.inject({
          method: 'POST',
          url: '/company/parties',
          headers: adminHeaders,
          payload: { type: 'owner', name: '测试-信用代码错误（演示）', creditCode: '123' },
        });
        expect(badCredit.statusCode).toBe(400);
        expect(badCredit.json<{ code: string }>().code).toBe('INVALID_REQUEST');

        const blankName = await handle.app.inject({
          method: 'POST',
          url: '/company/parties',
          headers: adminHeaders,
          payload: { type: 'owner', name: '   ' },
        });
        expect(blankName.statusCode).toBe(400);
        expect(blankName.json<{ code: string; message: string }>()).toMatchObject({
          code: 'INVALID_REQUEST',
          message: '有字段未填写或格式错误！',
        });

        const crossProject = await handle.app.inject({
          method: 'POST',
          url: '/company/parties',
          headers: adminHeaders,
          payload: {
            type: 'owner',
            name: '测试-跨公司项目（演示）',
            creditCode: VALID_CREDIT_CODE,
            projectIds: [tenantB.projectId],
          },
        });
        // 跨公司 partyId / projectId 统一按 404 处理，不泄露别家资源是否存在。
        expect(crossProject.statusCode).toBe(404);
        expect(crossProject.json<{ code: string }>().code).toBe('PARTY_PROJECT_INVALID');

        const rolledBack = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          'type=owner&search=%E8%B7%A8%E5%85%AC%E5%8F%B8',
        );
        expect(rolledBack.total).toBe(0);

        const authorityWithProject = await handle.app.inject({
          method: 'POST',
          url: '/company/parties',
          headers: adminHeaders,
          payload: {
            type: 'authority',
            name: '测试-主管部门带项目（演示）',
            projectIds: [tenantA.projectAId],
          },
        });
        expect(authorityWithProject.statusCode).toBe(400);

        const created = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'owner',
          name: '测试-建设单位成功（演示）',
          creditCode: VALID_CREDIT_CODE,
          projectIds: [tenantA.projectAId],
        });
        expect(created.projectIds).toEqual([tenantA.projectAId]);

        const link = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM project_parties
           WHERE tenant_id = $1 AND party_id = $2 AND project_id = $3`,
          [tenantA.tenantId, created.id, tenantA.projectAId],
        );
        expect(link.rows[0]?.count).toBe('1');
      });
    });

    it('验收 3：同类型同名返回 409，不同类型同名允许', async () => {
      await withPartiesApp(database, 'duplicate_name', async ({ handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        const name = '测试-重名单位（演示）';
        const created = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'authority',
          name,
        });

        const duplicate = await handle.app.inject({
          method: 'POST',
          url: '/company/parties',
          headers: headers(tokens.admin, tenantA.tenantId),
          payload: { type: 'authority', name },
        });
        expect(duplicate.statusCode).toBe(409);
        expect(duplicate.json<{ code: string }>().code).toBe('PARTY_NAME_EXISTS');

        const otherType = await handle.app.inject({
          method: 'POST',
          url: '/company/parties',
          headers: headers(tokens.admin, tenantA.tenantId),
          payload: { type: 'contractor', name },
        });
        expect(otherType.statusCode).toBe(201);
        expect(otherType.json<PartyBody>().id).not.toBe(created.id);
        expect(otherType.json<PartyBody>().type).toBe('contractor');
      });
    });

    it('验收 4：改资料、停用/启用、增删关联，改 type 被拒', async () => {
      await withPartiesApp(database, 'patch', async ({ db, handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);

        const created = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'contractor',
          name: '测试-施工原名（演示）',
          contactName: '测试-原联系人（演示）',
          contactPhone: '19900002222',
          projectIds: [tenantA.projectAId],
        });

        const patched = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${created.id}?type=contractor`,
          headers: adminHeaders,
          payload: {
            name: '测试-施工改名（演示）',
            region: '演示省/演示市/演示三区',
            contactName: '测试-新联系人（演示）',
            contactPhone: '19900003333',
            remark: '测试-备注（演示）',
            isActive: false,
            projectIds: [tenantA.projectBId],
          },
        });
        expect(patched.statusCode).toBe(200);
        const body = patched.json<PartyBody>();
        expect(body.name).toBe('测试-施工改名（演示）');
        expect(body.region).toBe('演示省/演示市/演示三区');
        expect(body.contactName).toBe('测试-新联系人（演示）');
        expect(body.contactPhone).toBe('199****3333');
        expect(body.remark).toBe('测试-备注（演示）');
        expect(body.isActive).toBe(false);
        expect(body.projectIds).toEqual([tenantA.projectBId]);
        expect(body.projectCount).toBe(1);

        const links = await db.query<{ project_id: string }>(
          `SELECT project_id FROM project_parties
           WHERE tenant_id = $1 AND party_id = $2 ORDER BY project_id`,
          [tenantA.tenantId, created.id],
        );
        expect(links.rows.map((row) => row.project_id)).toEqual([tenantA.projectBId]);

        const cleared = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${created.id}?type=contractor`,
          headers: adminHeaders,
          payload: { projectIds: [] },
        });
        expect(cleared.statusCode).toBe(200);
        expect(cleared.json<PartyBody>().projectIds).toEqual([]);
        expect(cleared.json<PartyBody>().projectCount).toBe(0);
        expect(await listPartyProjectIds(db, tScope(tenantA.tenantId), created.id)).toEqual(new Set());

        const enabled = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${created.id}?type=contractor`,
          headers: adminHeaders,
          payload: { isActive: true },
        });
        expect(enabled.statusCode).toBe(200);
        expect(enabled.json<PartyBody>().isActive).toBe(true);

        const keepPhone = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${created.id}?type=contractor`,
          headers: adminHeaders,
          payload: { contactName: '测试-只改联系人（演示）' },
        });
        expect(keepPhone.statusCode).toBe(200);
        expect(keepPhone.json<PartyBody>().contactPhone).toBe('199****3333');
        const keepPhoneRow = await db.query<{ contact_phone: string | null }>(
          `SELECT contact_phone FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, created.id],
        );
        expect(keepPhoneRow.rows[0]?.contact_phone).toBe('19900003333');

        const clearPhone = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${created.id}?type=contractor`,
          headers: adminHeaders,
          payload: { contactPhone: null },
        });
        expect(clearPhone.statusCode).toBe(200);
        expect(clearPhone.json<PartyBody>().contactPhone).toBeNull();
        const clearPhoneRow = await db.query<{ contact_phone: string | null }>(
          `SELECT contact_phone FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, created.id],
        );
        expect(clearPhoneRow.rows[0]?.contact_phone).toBeNull();

        const typeChange = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${created.id}?type=contractor`,
          headers: adminHeaders,
          payload: { type: 'owner' },
        });
        expect(typeChange.statusCode).toBe(400);
        expect(typeChange.json<{ code: string }>().code).toBe('INVALID_REQUEST');

        const stillContractor = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          'type=contractor&search=%E6%94%B9%E5%90%8D',
        );
        expect(stillContractor.items).toHaveLength(1);
        expect(stillContractor.items[0]?.type).toBe('contractor');
      });
    });

    it('CSP-375：PATCH 建设单位 remark: null 清空备注并保留其他资料与项目关联', async () => {
      await withPartiesApp(database, 'owner_remark_null', async ({ db, handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        const originalFields = {
          name: '（测试）备注清空建设单位',
          creditCode: VALID_CREDIT_CODE,
          isActive: false,
        };
        const remark = '（测试）待清空备注';
        const projectIds = [tenantA.projectAId];
        const created = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'owner', ...originalFields, remark, projectIds,
        });
        expect(created).toMatchObject({ ...originalFields, remark, projectIds });

        const response = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${created.id}?type=owner`,
          headers: headers(tokens.admin, tenantA.tenantId),
          payload: { remark: null },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json<PartyBody>()).toMatchObject({ ...originalFields, remark: null, projectIds });

        const party = await db.query<Pick<PartyBody, 'name' | 'creditCode' | 'isActive' | 'remark'>>(
          `SELECT name, credit_code AS "creditCode", is_active AS "isActive", remark
           FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, created.id],
        );
        expect(party.rows).toStrictEqual([{ ...originalFields, remark: null }]);
        expect(await listPartyProjectIds(db, tScope(tenantA.tenantId), created.id)).toEqual(new Set(projectIds));
      });
    });

    it('CSP-375：PATCH 建设单位 creditCode: null 返回 400 并保留原资料', async () => {
      await withPartiesApp(database, 'owner_credit_null', async ({ db, handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        const originalFields = {
          name: '（测试）信用代码必填建设单位',
          creditCode: VALID_CREDIT_CODE,
          remark: '（测试）保留的备注',
          isActive: true,
        };
        const created = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'owner', ...originalFields,
        });
        expect(created).toMatchObject(originalFields);

        const response = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${created.id}?type=owner`,
          headers: headers(tokens.admin, tenantA.tenantId),
          payload: { creditCode: null },
        });
        expect(response.statusCode).toBe(400);
        const body = response.json<{ code: string; message: string }>();
        expect(body.code).toBe('INVALID_REQUEST');
        expect(body.message).toBe('建设单位必须填写统一社会信用代码');

        const party = await db.query<Pick<PartyBody, 'name' | 'creditCode' | 'remark' | 'isActive'>>(
          `SELECT name, credit_code AS "creditCode", remark, is_active AS "isActive"
           FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, created.id],
        );
        expect(party.rows).toStrictEqual([originalFields]);
      });
    });

    it('CSP-375：PATCH 施工单位 creditCode: null 清空已有信用代码', async () => {
      await withPartiesApp(database, 'contractor_credit_null', async ({ db, handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        const originalFields = {
          name: '（测试）信用代码可空施工单位',
          remark: '（测试）施工单位原备注',
        };
        const created = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'contractor', ...originalFields, creditCode: VALID_CREDIT_CODE,
        });
        expect(created.creditCode).toBe(VALID_CREDIT_CODE);

        const response = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${created.id}?type=contractor`,
          headers: headers(tokens.admin, tenantA.tenantId),
          payload: { creditCode: null },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json<PartyBody>()).toMatchObject({ ...originalFields, creditCode: null });

        const party = await db.query<Pick<PartyBody, 'name' | 'remark' | 'creditCode'>>(
          `SELECT name, remark, credit_code AS "creditCode"
           FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, created.id],
        );
        expect(party.rows).toStrictEqual([{ ...originalFields, creditCode: null }]);
      });
    });

    it('CSP-344：公司管理员只改名称时保留他处新增的关联与原资料', async () => {
      await withPartiesApp(database, 'patch_changed_fields', async ({ db, handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);
        const originalFields = {
          remark: '（测试）原备注',
          region: '（测试）原地区',
          creditCode: VALID_CREDIT_CODE,
        };
        const created = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'owner',
          name: '（测试）并发编辑建设单位',
          ...originalFields,
          projectIds: [tenantA.projectAId],
        });
        expect(created.projectIds).toEqual([tenantA.projectAId]);

        const url = `/company/parties/${created.id}?type=owner`;
        const projectIds = [tenantA.projectAId, tenantA.projectBId].sort();
        const linked = await handle.app.inject({
          method: 'PATCH', url, headers: adminHeaders, payload: { projectIds },
        });
        expect(linked.statusCode).toBe(200);
        expect([...linked.json<PartyBody>().projectIds].sort()).toEqual(projectIds);

        const name = '（测试）并发编辑后新名称';
        const renamed = await handle.app.inject({
          method: 'PATCH', url, headers: adminHeaders, payload: { name },
        });
        expect(renamed.statusCode).toBe(200);
        const body = renamed.json<PartyBody>();
        expect(body).toMatchObject({ name, ...originalFields });
        expect([...body.projectIds].sort()).toEqual(projectIds);

        const party = await db.query<Pick<PartyBody, 'name' | 'remark' | 'region' | 'creditCode'>>(
          `SELECT name, remark, region, credit_code AS "creditCode"
           FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, created.id],
        );
        expect(party.rows).toEqual([{ name, ...originalFields }]);
        const links = await db.query<{ project_id: string }>(
          `SELECT project_id FROM project_parties
           WHERE tenant_id = $1 AND party_id = $2 ORDER BY project_id`,
          [tenantA.tenantId, created.id],
        );
        expect(links.rows.map((row) => row.project_id)).toEqual(projectIds);
      });
    });

    it('公司侧仅改 projectIds 时先锁单位行', async () => {
      const suffix = 'patch_project_lock';
      await withPartiesApp(database, suffix, async ({ db, handle, fixture, tokens }) => {
        const { tenantId, projectAId, projectBId } = fixture.tenantA;
        const created = await createViaApi(handle, tokens.admin, tenantId, {
          type: 'contractor',
          name: '测试-项目关联加锁单位（演示）',
          projectIds: [projectAId],
        });
        expect(created.projectIds).toEqual([projectAId]);

        const locker = await connectPg(
          withSchema(database.config.migrationUrl, `${database.schema}_${suffix}`),
        );
        try {
          await locker.query('BEGIN');
          // 让外键检查的 FOR KEY SHARE 通过，只拦住编辑显式获取的 FOR UPDATE。
          const locked = await locker.query<{ id: string; pid: number }>(
            `SELECT id, pg_backend_pid() AS pid FROM parties
             WHERE tenant_id = $1 AND id = $2 FOR NO KEY UPDATE`,
            [tenantId, created.id],
          );
          expect(locked.rows.map((row) => row.id)).toEqual([created.id]);

          let patchCompleted = false;
          const patch = handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${created.id}?type=contractor`,
            headers: headers(tokens.admin, tenantId),
            payload: { projectIds: [projectBId] },
          }).finally(() => { patchCompleted = true; });

          let response;
          try {
            let waiting = false;
            const completed = patch.then(() => false);
            while (!patchCompleted && !waiting) {
              const observation = db.query<{ waiting: boolean }>(
                `SELECT EXISTS (
                   SELECT 1 FROM pg_stat_activity AS activity
                   WHERE activity.datname = current_database()
                     AND activity.wait_event_type = 'Lock'
                     AND activity.query LIKE '%FROM parties%FOR UPDATE%'
                     AND $1::int = ANY(pg_blocking_pids(activity.pid))
                 ) AS waiting`,
                [locked.rows[0]?.pid],
              );
              waiting = await Promise.race([
                completed,
                observation.then(({ rows }) => rows[0]?.waiting === true),
              ]);
            }
            expect(patchCompleted, 'PATCH 在单位行锁释放前已完成').toBe(false);
            expect(waiting, '未观察到 PATCH 等待单位行锁').toBe(true);
          } finally {
            await locker.query('COMMIT');
            response = await patch;
          }

          expect(response.statusCode).toBe(200);
          expect(response.json<PartyBody>().projectIds).toEqual([projectBId]);
          const links = await db.query<{ project_id: string }>(
            'SELECT project_id FROM project_parties WHERE tenant_id = $1 AND party_id = $2',
            [tenantId, created.id],
          );
          expect(links.rows).toEqual([{ project_id: projectBId }]);
        } finally {
          await locker.end();
        }
      });
    });

    it('CSP-376（测试）：同步新增项目后，另一事务仍可立即锁定保留项目行', async () => {
      await withPartiesApp(database, 'sync_retained_project', async ({ db, fixture }) => {
        const { tenantId, projectAId, projectBId } = fixture.tenantA;
        const scope = tScope(tenantId);
        const party = await createParty(db, scope, { type: 'contractor', name: '保留项目关联单位（测试）' });
        await linkPartyToProject(db, pScope(tenantId, projectAId), party.id);

        await db.transaction(async (tx) => {
          await syncPartyProjects(tx, scope, party.id, [projectAId, projectBId]);
          const retained = await db.query<{ id: string }>(
            'SELECT id FROM projects WHERE tenant_id = $1 AND id = $2 FOR UPDATE NOWAIT',
            [tenantId, projectAId],
          );
          expect(retained.rows).toEqual([{ id: projectAId }]);
        });
        expect(await listPartyProjectIds(db, scope, party.id)).toEqual(new Set([projectAId, projectBId]));
      });
    });

    it('并发硬删待同步项目时返回项目不存在并保留原关联', async () => {
      const suffix = 'sync_project_delete';
      await withPartiesApp(database, suffix, async ({ db, fixture }) => {
        const { tenantId, projectAId } = fixture.tenantA;
        const scope = tScope(tenantId);
        const party = await createParty(db, scope, { type: 'contractor', name: '测试-并发同步单位' });
        await linkPartyToProject(db, pScope(tenantId, projectAId), party.id);
        const readLinks = async () => (await db.query<{ project_id: string; created_at: Date }>(
          `SELECT project_id, created_at FROM project_parties
           WHERE tenant_id = $1 AND party_id = $2 ORDER BY project_id`,
          [tenantId, party.id],
        )).rows;
        const before = await readLinks();
        expect(before.map((row) => row.project_id)).toEqual([projectAId]);

        const project = await createProject(db, scope, {
          code: '测试-同步期间硬删', name: '测试-同步期间硬删项目', startDate: '2026-01-01',
        });
        const transitions = [
          ['in_progress', 'closing'],
          ['closing', 'closed'],
        ] as const;
        const owner = await db.query<{ id: string }>(
          'SELECT id FROM tenant_members WHERE tenant_id=$1 AND is_owner AND is_active',
          [tenantId],
        );
        for (const [expectedFromStatus, toStatus] of transitions) {
          await transitionProjectStatus(db, scope, {
            actorMemberId: owner.rows[0]!.id,
            actorPermissions: TENANT_PERMISSION_CODES,
            projectId: project.id, expectedFromStatus, toStatus,
          });
        }

        const locker = await connectPg(
          withSchema(database.config.migrationUrl, `${database.schema}_${suffix}`),
        );
        let committed = false;
        let pending: Promise<PromiseSettledResult<void>[]> | undefined;
        try {
          await locker.query('BEGIN');
          const deleted = await locker.query<{ id: string; pid: number }>(
            `DELETE FROM projects WHERE tenant_id = $1 AND id = $2 AND status = 'closed'
             RETURNING id, pg_backend_pid() AS pid`,
            [tenantId, project.id],
          );
          expect(deleted.rows.map((row) => row.id)).toEqual([project.id]);

          let finished = false;
          let waitingPid: number | undefined;
          pending = Promise.allSettled([
            db.transaction(async (tx) => {
              const backend = await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
              waitingPid = backend.rows[0]?.pid;
              await syncPartyProjects(tx, scope, party.id, [project.id]);
            }),
          ]).finally(() => { finished = true; });
          const deadline = performance.now() + 10_000;
          let waitingQuery: string | undefined;
          while (!finished && waitingQuery === undefined && performance.now() < deadline) {
            const activity = await db.query<{ query: string }>(
              `SELECT query FROM pg_stat_activity
               WHERE datname = current_database() AND wait_event_type = 'Lock'
                 AND pid = $1::int AND $2::int = ANY(pg_blocking_pids(pid))`,
              [waitingPid, deleted.rows[0]?.pid],
            );
            waitingQuery = activity.rows[0]?.query;
          }
          expect(waitingQuery, '未观察到同步事务等待硬删事务').toBeDefined();
          await locker.query('COMMIT');
          committed = true;

          const [result] = await pending;
          expect(await readLinks()).toEqual(before);
          expect(result).toMatchObject({
            status: 'rejected',
            reason: {
              name: 'DataError',
              code: DATA_ERROR_CODES.projectNotFound,
              message: '关联项目不存在或不属于当前公司',
            },
          });
          expect(waitingQuery).toContain('FOR KEY SHARE');
        } finally {
          try {
            if (!committed) await locker.query('ROLLBACK');
          } finally {
            await locker.end();
            await pending;
          }
        }
      });
    });

    it('验收 5：无挂靠可删并清理关联，有挂靠成员 409', async () => {
      await withPartiesApp(database, 'delete', async ({ db, handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);

        const removable = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'owner',
          name: '测试-可删除单位（演示）',
          creditCode: VALID_CREDIT_CODE,
          projectIds: [tenantA.projectAId],
        });

        const deleted = await handle.app.inject({
          method: 'DELETE',
          url: `/company/parties/${removable.id}?type=owner`,
          headers: adminHeaders,
        });
        expect(deleted.statusCode).toBe(204);

        const softDeleted = await db.query<{ is_active: boolean; deleted_at: Date | null }>(
          `SELECT is_active, deleted_at FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, removable.id],
        );
        // 契约变化：删除改为软删，物理行保留，但正常查询不再出现。
        expect(softDeleted.rows).toHaveLength(1);
        expect(softDeleted.rows[0]?.is_active).toBe(false);
        expect(softDeleted.rows[0]?.deleted_at).not.toBeNull();
        const linkCount = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM project_parties
           WHERE tenant_id = $1 AND party_id = $2`,
          [tenantA.tenantId, removable.id],
        );
        // 没有任何项目成员行引用这条关联，软删时清理关联。
        expect(linkCount.rows[0]?.count).toBe('0');
        const projectKept = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM projects WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, tenantA.projectAId],
        );
        expect(projectKept.rows[0]?.count).toBe('1');
        const listAfterDelete = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          `type=owner&search=${encodeURIComponent('可删除单位')}`,
        );
        expect(listAfterDelete.total).toBe(0);
        expect(listAfterDelete.items).toEqual([]);
        const detailAfterDelete = await handle.app.inject({
          method: 'GET',
          url: `/company/parties/${removable.id}?type=owner`,
          headers: adminHeaders,
        });
        expect(detailAfterDelete.statusCode).toBe(404);

        const partyOwner = await createParty(db, tScope(tenantA.tenantId), {
          type: 'owner',
          name: '测试-已挂靠单位（演示）',
          creditCode: VALID_CREDIT_CODE,
        });
        await linkPartyToProject(db, pScope(tenantA.tenantId, tenantA.projectAId), partyOwner.id);
        const user = await db.query<{ id: string }>(
          `INSERT INTO users (phone, display_name, password_hash)
           VALUES ('19900009999', '测试-挂靠人（演示）', 'test-hash') RETURNING id`,
        );
        const member = await db.query<{ id: string }>(
          `INSERT INTO tenant_members (tenant_id, user_id, kind, party_id)
           VALUES ($1, $2, 'external', $3) RETURNING id`,
          [tenantA.tenantId, user.rows[0]?.id, partyOwner.id],
        );
        await db.query(
          `INSERT INTO project_members
             (tenant_id, project_id, tenant_member_id, position, role_id, party_id)
           SELECT $1, $2, $3, 'external', id, $4
           FROM roles WHERE code = 'ext_owner'`,
          [tenantA.tenantId, tenantA.projectAId, member.rows[0]?.id, partyOwner.id],
        );

        const inUse = await handle.app.inject({
          method: 'DELETE',
          url: `/company/parties/${partyOwner.id}?type=owner`,
          headers: adminHeaders,
        });
        expect(inUse.statusCode).toBe(409);
        expect(inUse.json<{ code: string; message: string }>()).toMatchObject({
          code: 'PARTY_IN_USE',
          message: '该单位仍有外部联系人账号，不能删除',
        });

        const stillThere = await db.query<{
          is_active: boolean;
          deleted_at: Date | null;
        }>(
          `SELECT is_active, deleted_at FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, partyOwner.id],
        );
        // 预检失败零写入：单位行与软删标记保持原样。
        expect(stillThere.rows).toHaveLength(1);
        expect(stillThere.rows[0]?.is_active).toBe(true);
        expect(stillThere.rows[0]?.deleted_at).toBeNull();
      });
    });

    it('验收 5：仅外部联系人挂靠返回 409 PARTY_IN_USE 且行仍在，无挂靠返回 204', async () => {
      await withPartiesApp(database, 'delete_refs', async ({ db, handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);

        const onlyContact = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'authority',
          name: '测试-仅联系人挂靠（演示）',
        });
        const user = await db.query<{ id: string }>(
          `INSERT INTO users (phone, display_name, password_hash)
           VALUES ('19900008888', '测试-外部联系人（演示）', 'test-hash') RETURNING id`,
        );
        await db.query(
          `INSERT INTO tenant_members (tenant_id, user_id, kind, party_id)
           VALUES ($1, $2, 'external', $3)`,
          [tenantA.tenantId, user.rows[0]?.id, onlyContact.id],
        );

        const inUse = await handle.app.inject({
          method: 'DELETE',
          url: `/company/parties/${onlyContact.id}?type=authority`,
          headers: adminHeaders,
        });
        expect(inUse.statusCode).toBe(409);
        expect(inUse.json<{ code: string; message: string }>()).toMatchObject({
          code: 'PARTY_IN_USE',
          message: '该单位仍有外部联系人账号，不能删除',
        });

        const stillThere = await db.query<{ is_active: boolean; deleted_at: Date | null }>(
          `SELECT is_active, deleted_at FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, onlyContact.id],
        );
        expect(stillThere.rows).toHaveLength(1);
        expect(stillThere.rows[0]?.is_active).toBe(true);
        expect(stillThere.rows[0]?.deleted_at).toBeNull();

        const noRefs = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'authority',
          name: '测试-无挂靠可删（演示）',
        });
        const deleted = await handle.app.inject({
          method: 'DELETE',
          url: `/company/parties/${noRefs.id}?type=authority`,
          headers: adminHeaders,
        });
        expect(deleted.statusCode).toBe(204);
        const gone = await db.query<{ is_active: boolean; deleted_at: Date | null }>(
          `SELECT is_active, deleted_at FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, noRefs.id],
        );
        // 契约变化：不再物理删除，改为软删留行。
        expect(gone.rows).toHaveLength(1);
        expect(gone.rows[0]?.is_active).toBe(false);
        expect(gone.rows[0]?.deleted_at).not.toBeNull();
        const noRefsList = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          `type=authority&search=${encodeURIComponent('无挂靠可删')}`,
        );
        expect(noRefsList.total).toBe(0);
        expect(noRefsList.items).toEqual([]);
      });
    });

    it('验收 6：跨公司编辑/删除被拒且乙数据未变；乙管理员可操作', async () => {
      await withPartiesApp(database, 'cross_tenant', async ({ db, handle, fixture, tokens }) => {
        const { tenantA, tenantB } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);
        const adminBHeaders = headers(tokens.adminB, tenantB.tenantId);

        const partyB = await createViaApi(handle, tokens.adminB, tenantB.tenantId, {
          type: 'owner',
          name: '测试-乙公司单位（演示）',
          creditCode: VALID_CREDIT_CODE,
          projectIds: [tenantB.projectId],
        });

        const crossPatch = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${partyB.id}?type=owner`,
          headers: adminHeaders,
          payload: { name: '测试-甲公司越权改名（演示）' },
        });
        expect(crossPatch.statusCode).toBe(404);
        expect(crossPatch.json<{ code: string }>().code).toBe('NOT_FOUND');
        expect(crossPatch.json<{ message: string }>().message).toBe('该单位不存在');

        const crossDelete = await handle.app.inject({
          method: 'DELETE',
          url: `/company/parties/${partyB.id}?type=owner`,
          headers: adminHeaders,
        });
        expect(crossDelete.statusCode).toBe(404);
        expect(crossDelete.json<{ message: string }>().message).toBe('该单位不存在');

        const crossGet = await handle.app.inject({
          method: 'GET',
          url: `/company/parties/${partyB.id}?type=owner`,
          headers: adminHeaders,
        });
        expect(crossGet.statusCode).toBe(404);
        expect(crossGet.json<{ code: string; message: string }>()).toMatchObject({
          code: 'NOT_FOUND',
          message: '该单位不存在',
        });

        const unchanged = await db.query<{ name: string; is_active: boolean }>(
          `SELECT name, is_active FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantB.tenantId, partyB.id],
        );
        expect(unchanged.rows[0]?.name).toBe('测试-乙公司单位（演示）');
        expect(unchanged.rows[0]?.is_active).toBe(true);

        const ownPatch = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${partyB.id}?type=owner`,
          headers: adminBHeaders,
          payload: { name: '测试-乙公司单位改名（演示）' },
        });
        expect(ownPatch.statusCode).toBe(200);
        expect(ownPatch.json<PartyBody>().name).toBe('测试-乙公司单位改名（演示）');
      });
    });

    it('F-97-6：三种 type 两两错配时详情/编辑/删除全部 404，数据行未变', async () => {
      await withPartiesApp(database, 'strict_type', async ({ db, handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);

        const created: Record<PartyTypeLiteral, PartyBody> = {
          authority: await createViaApi(handle, tokens.admin, tenantA.tenantId, {
            type: 'authority',
            name: '测试-严格类型主管部门（测试）',
          }),
          owner: await createViaApi(handle, tokens.admin, tenantA.tenantId, {
            type: 'owner',
            name: '测试-严格类型建设单位（测试）',
            creditCode: VALID_CREDIT_CODE,
          }),
          contractor: await createViaApi(handle, tokens.admin, tenantA.tenantId, {
            type: 'contractor',
            name: '测试-严格类型施工单位（测试）',
          }),
        };

        for (const actual of PARTY_TYPES) {
          const party = created[actual];
          for (const expected of PARTY_TYPES.filter((type) => type !== actual)) {
            const get = await handle.app.inject({
              method: 'GET',
              url: `/company/parties/${party.id}?type=${expected}`,
              headers: adminHeaders,
            });
            expect(get.statusCode).toBe(404);
            expect(get.json<{ code: string; message: string }>()).toMatchObject({
              code: 'NOT_FOUND',
              message: '该单位不存在',
            });

            const patch = await handle.app.inject({
              method: 'PATCH',
              url: `/company/parties/${party.id}?type=${expected}`,
              headers: adminHeaders,
              payload: { name: '测试-错类型改名（测试）' },
            });
            expect(patch.statusCode).toBe(404);
            expect(patch.json<{ code: string; message: string }>()).toMatchObject({
              code: 'NOT_FOUND',
              message: '该单位不存在',
            });

            const remove = await handle.app.inject({
              method: 'DELETE',
              url: `/company/parties/${party.id}?type=${expected}`,
              headers: adminHeaders,
            });
            expect(remove.statusCode).toBe(404);
            expect(remove.json<{ code: string; message: string }>()).toMatchObject({
              code: 'NOT_FOUND',
              message: '该单位不存在',
            });

            const row = await db.query<{ type: string; name: string; is_active: boolean }>(
              `SELECT type, name, is_active FROM parties WHERE tenant_id = $1 AND id = $2`,
              [tenantA.tenantId, party.id],
            );
            expect(row.rows).toHaveLength(1);
            expect(row.rows[0]).toEqual({
              type: actual,
              name: party.name,
              is_active: true,
            });
          }

          const ownDetail = await handle.app.inject({
            method: 'GET',
            url: `/company/parties/${party.id}?type=${actual}`,
            headers: adminHeaders,
          });
          expect(ownDetail.statusCode).toBe(200);
          expect(ownDetail.json<PartyDetailBody>().party.type).toBe(actual);
        }
      });
    });

    it('F-97-6：已软删单位（deleted_at 非空）详情/编辑/删除一律 404 且行保留', async () => {
      await withPartiesApp(database, 'soft_deleted', async ({ db, handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);
        const party = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'authority',
          name: '测试-已软删单位（测试）',
        });
        await db.query(
          `UPDATE parties SET deleted_at = now(), is_active = FALSE
           WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, party.id],
        );

        for (const method of ['GET', 'PATCH', 'DELETE'] as const) {
          const response = await handle.app.inject({
            method,
            url: `/company/parties/${party.id}?type=authority`,
            headers: adminHeaders,
            ...(method === 'PATCH' ? { payload: { name: '测试-软删后改名（测试）' } } : {}),
          });
          expect(response.statusCode).toBe(404);
          expect(response.json<{ code: string; message: string }>()).toMatchObject({
            code: 'NOT_FOUND',
            message: '该单位不存在',
          });
        }

        const row = await db.query<{ name: string; deleted_at: Date | null }>(
          `SELECT name, deleted_at FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, party.id],
        );
        expect(row.rows).toHaveLength(1);
        expect(row.rows[0]?.name).toBe('测试-已软删单位（测试）');
        expect(row.rows[0]?.deleted_at).not.toBeNull();
      });
    });

    it('F-97-6：缺 type、非法 type、非 UUID 路径参数在查库前返回 400', async () => {
      await withPartiesApp(database, 'type_required', async ({ db, handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);
        const party = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'authority',
          name: '测试-类型必填单位（测试）',
        });

        const invalidQueries = ['', '?type=staff', '?type=owner&type=authority'];
        for (const method of ['GET', 'PATCH', 'DELETE'] as const) {
          for (const query of invalidQueries) {
            const response = await handle.app.inject({
              method,
              url: `/company/parties/${party.id}${query}`,
              headers: adminHeaders,
              ...(method === 'PATCH' ? { payload: {} } : {}),
            });
            expect(response.statusCode).toBe(400);
            expect(response.json<{ code: string; message: string }>()).toMatchObject({
              code: 'INVALID_REQUEST',
              message: '有字段未填写或格式错误！',
            });
          }
        }

        for (const method of ['GET', 'PATCH', 'DELETE'] as const) {
          const response = await handle.app.inject({
            method,
            url: '/company/parties/not-a-uuid?type=authority',
            headers: adminHeaders,
            ...(method === 'PATCH' ? { payload: {} } : {}),
          });
          expect(response.statusCode).toBe(400);
          expect(response.json<{ code: string }>().code).toBe('INVALID_REQUEST');
        }

        const row = await db.query<{ name: string }>(
          `SELECT name FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, party.id],
        );
        expect(row.rows[0]?.name).toBe('测试-类型必填单位（测试）');
      });
    });

    it('F-97-6：详情白名单、电话脱敏，区分历史联系人文字与已开账号', async () => {
      await withPartiesApp(database, 'detail', async ({ db, handle, fixture, tokens }) => {
        const { tenantA, tenantB } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);

        const legacyPhone = nextUniqueTestPhone();
        const legacyOnly = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'authority',
          name: '测试-仅旧文字联系人单位（测试）',
          contactName: '测试-历史联系人（测试）',
          contactPhone: legacyPhone,
        });
        const legacyDetail = await handle.app.inject({
          method: 'GET',
          url: `/company/parties/${legacyOnly.id}?type=authority`,
          headers: adminHeaders,
        });
        expect(legacyDetail.statusCode).toBe(200);
        const legacyBody = legacyDetail.json<PartyDetailBody>();
        expect(legacyBody.accounts).toEqual([]);
        expect(legacyBody.projects).toEqual([]);
        expect(legacyBody.legacyContact).not.toBeNull();
        expect(Object.keys(legacyBody.legacyContact ?? {}).sort()).toEqual(
          ['name', 'phoneMasked'].sort(),
        );
        expect(legacyBody.legacyContact?.name).toBe('测试-历史联系人（测试）');
        expect(legacyBody.legacyContact?.phoneMasked).toBe(redactPhone(legacyPhone));
        expect(legacyBody.party.contactPhone).toBe(redactPhone(legacyPhone));
        expect(legacyBody.party.contactPhone).not.toBe(legacyPhone);
        expect(JSON.stringify(legacyBody)).not.toContain(legacyPhone);

        const projectSecond = await createProject(db, tScope(tenantA.tenantId), {
          code: '测试-PRJ-SORT-B',
          name: '测试-B排序项目（测试）',
          startDate: '2026-05-01',
        });
        const projectFirst = await createProject(db, tScope(tenantA.tenantId), {
          code: '测试-PRJ-SORT-A',
          name: '测试-A排序项目（测试）',
          startDate: '2026-05-01',
        });
        const accounted = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'owner',
          name: '测试-已开账号单位（测试）',
          creditCode: VALID_CREDIT_CODE,
        });
        // 先挂 B 后挂 A，详情应按名称稳定排序为 A、B。
        await linkPartyToProject(db, pScope(tenantA.tenantId, projectSecond.id), accounted.id);
        await linkPartyToProject(db, pScope(tenantA.tenantId, projectFirst.id), accounted.id);

        const earlyPhone = nextUniqueTestPhone();
        const latePhone = nextUniqueTestPhone();
        const earlyUser = await createUser(db, {
          phone: earlyPhone,
          displayName: '测试-早期账号（测试）',
          passwordHash: 'test-hash',
        });
        const lateUser = await createUser(db, {
          phone: latePhone,
          displayName: '测试-后期账号（测试）',
          passwordHash: 'test-hash',
        });
        // 故意先插创建时间晚的账号，验证按 tenant_members.created_at 稳定排序。
        const lateMember = await db.query<{ id: string }>(
          `INSERT INTO tenant_members
             (tenant_id, user_id, kind, party_id, is_active, party_access, created_at)
           VALUES ($1, $2, 'external', $3, TRUE, 5, '2026-01-02T00:00:00Z')
           RETURNING id`,
          [tenantA.tenantId, lateUser.id, accounted.id],
        );
        const earlyMember = await db.query<{ id: string }>(
          `INSERT INTO tenant_members
             (tenant_id, user_id, kind, party_id, is_active, party_access, created_at)
           VALUES ($1, $2, 'external', $3, TRUE, NULL, '2026-01-01T00:00:00Z')
           RETURNING id`,
          [tenantA.tenantId, earlyUser.id, accounted.id],
        );

        const softDeletedUser = await createUser(db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-已软删账号（测试）',
          passwordHash: 'test-hash',
        });
        await db.query(
          `INSERT INTO tenant_members
             (tenant_id, user_id, kind, party_id, is_active, party_access, deleted_at)
           VALUES ($1, $2, 'external', $3, FALSE, 2, now())`,
          [tenantA.tenantId, softDeletedUser.id, accounted.id],
        );

        const otherTenantParty = await createViaApi(handle, tokens.adminB, tenantB.tenantId, {
          type: 'owner',
          name: '测试-乙公司同类型单位（测试）',
          creditCode: VALID_CREDIT_CODE,
        });
        const otherTenantUser = await createUser(db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-乙公司账号（测试）',
          passwordHash: 'test-hash',
        });
        await db.query(
          `INSERT INTO tenant_members (tenant_id, user_id, kind, party_id)
           VALUES ($1, $2, 'external', $3)`,
          [tenantB.tenantId, otherTenantUser.id, otherTenantParty.id],
        );

        const detail = await handle.app.inject({
          method: 'GET',
          url: `/company/parties/${accounted.id}?type=owner`,
          headers: adminHeaders,
        });
        expect(detail.statusCode).toBe(200);
        const body = detail.json<PartyDetailBody>();

        expect(Object.keys(body).sort()).toEqual(
          ['accounts', 'legacyContact', 'party', 'projects'].sort(),
        );
        expect(Object.keys(body.party).sort()).toEqual(
          [
            'id',
            'type',
            'name',
            'creditCode',
            'region',
            'regionCodes',
            'regionPath',
            'level',
            'contactName',
            'contactPhone',
            'remark',
            'isActive',
            'projectIds',
            'projectCount',
            'workerCount',
            'accountStatus',
          ].sort(),
        );
        expect(Object.keys(body.accounts[0] ?? {}).sort()).toEqual(
          ['memberId', 'name', 'phoneMasked', 'isActive', 'partyAccess', 'projectIds', 'accountStatus'].sort(),
        );
        expect(Object.keys(body.projects[0] ?? {}).sort()).toEqual(['id', 'name'].sort());

        expect(body.party.id).toBe(accounted.id);
        expect(body.party.type).toBe('owner');
        expect(body.party.name).toBe('测试-已开账号单位（测试）');
        expect(body.party.creditCode).toBe(VALID_CREDIT_CODE);
        expect(body.party.region).toBeNull();
        expect(body.party.regionCodes).toBeNull();
        expect(body.party.regionPath).toBeNull();
        expect(body.party.level).toBeNull();
        expect(body.party.contactPhone).toBeNull();
        expect(body.party.isActive).toBe(true);
        expect([...body.party.projectIds].sort()).toEqual([projectFirst.id, projectSecond.id].sort());
        expect(body.party.projectCount).toBe(2);
        expect(body.party.workerCount).toBe(0);
        expect(body.legacyContact).toBeNull();

        expect(body.accounts).toHaveLength(2);
        expect(body.accounts.map((account) => account.memberId)).toEqual([
          earlyMember.rows[0]?.id,
          lateMember.rows[0]?.id,
        ]);
        expect(body.accounts[0]).toEqual({
          memberId: earlyMember.rows[0]?.id,
          name: '测试-早期账号（测试）',
          phoneMasked: redactPhone(earlyPhone),
          isActive: true,
          partyAccess: null,
          projectIds: [],
          accountStatus: 'opened',
        });
        expect(body.accounts[1]).toEqual({
          memberId: lateMember.rows[0]?.id,
          name: '测试-后期账号（测试）',
          phoneMasked: redactPhone(latePhone),
          isActive: true,
          partyAccess: 5,
          projectIds: [],
          accountStatus: 'opened',
        });

        expect(body.projects).toEqual([
          { id: projectFirst.id, name: '测试-A排序项目（测试）' },
          { id: projectSecond.id, name: '测试-B排序项目（测试）' },
        ]);

        const serialized = JSON.stringify(body);
        for (const rawPhone of [earlyPhone, latePhone, legacyPhone]) {
          expect(serialized).not.toContain(rawPhone);
        }
        for (const forbidden of [
          'password',
          'password_hash',
          'passwordHash',
          'token_version',
          'tokenVersion',
          'deleted_at',
          'deletedAt',
          'userId',
          'user_id',
          'secret',
        ]) {
          expect(serialized).not.toContain(forbidden);
        }
        expect(serialized).not.toContain('测试-已软删账号（测试）');
        expect(serialized).not.toContain('测试-乙公司账号（测试）');
        expect(serialized).not.toContain(otherTenantParty.name);
      });
    });

    it('F-97-6：详情/编辑/删除双向权限（主与非主管理员可用，其他角色与未登录拒绝）', async () => {
      await withPartiesApp(database, 'detail_permission', async ({ db, handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);

        const party = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'authority',
          name: '测试-权限矩阵单位（测试）',
        });

        const mainGet = await handle.app.inject({
          method: 'GET',
          url: `/company/parties/${party.id}?type=authority`,
          headers: adminHeaders,
        });
        expect(mainGet.statusCode).toBe(200);

        // 非主管理员：公司管理员角色、is_owner=false，权限与主管理员一致。
        const secondAdmin = await createUser(db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-非主管理员（测试）',
          passwordHash: await hashPassword('测试-口令-仅用例'),
        });
        const adminRoleId = await findRoleIdByCode(db, 'company_admin');
        await db.query(
          `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id, is_owner)
           VALUES ($1, $2, 'staff', $3, FALSE)`,
          [tenantA.tenantId, secondAdmin.id, adminRoleId],
        );
        const secondAdminToken = await loginToken(handle.app, secondAdmin.phone);
        const secondAdminHeaders = headers(secondAdminToken, tenantA.tenantId);

        const secondGet = await handle.app.inject({
          method: 'GET',
          url: `/company/parties/${party.id}?type=authority`,
          headers: secondAdminHeaders,
        });
        expect(secondGet.statusCode).toBe(200);
        const secondPatch = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${party.id}?type=authority`,
          headers: secondAdminHeaders,
          payload: { name: '测试-非主管理员改名（测试）' },
        });
        expect(secondPatch.statusCode).toBe(200);
        expect(secondPatch.json<PartyBody>().name).toBe('测试-非主管理员改名（测试）');

        const removable = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'authority',
          name: '测试-非主管理员可删单位（测试）',
        });
        const secondDelete = await handle.app.inject({
          method: 'DELETE',
          url: `/company/parties/${removable.id}?type=authority`,
          headers: secondAdminHeaders,
        });
        expect(secondDelete.statusCode).toBe(204);

        const forbiddenTokens = {
          special: await loginToken(handle.app, fixture.users.specialUser.phone),
          plain: await loginToken(handle.app, fixture.users.plainUser.phone),
          readonly: await loginToken(handle.app, fixture.users.readonlyInspector.phone),
          external: await loginToken(handle.app, fixture.users.extOwner.phone),
        };
        for (const token of Object.values(forbiddenTokens)) {
          const forbiddenHeaders = headers(token, tenantA.tenantId);
          const get = await handle.app.inject({
            method: 'GET',
            url: `/company/parties/${party.id}?type=authority`,
            headers: forbiddenHeaders,
          });
          expect(get.statusCode).toBe(403);
          expect(get.json<{ code: string }>().code).toBe('FORBIDDEN');

          const patch = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${party.id}?type=authority`,
            headers: forbiddenHeaders,
            payload: { name: '测试-无权改名（测试）' },
          });
          expect(patch.statusCode).toBe(403);
          expect(patch.json<{ code: string }>().code).toBe('FORBIDDEN');

          const remove = await handle.app.inject({
            method: 'DELETE',
            url: `/company/parties/${party.id}?type=authority`,
            headers: forbiddenHeaders,
          });
          expect(remove.statusCode).toBe(403);
          expect(remove.json<{ code: string }>().code).toBe('FORBIDDEN');
        }

        const afterForbidden = await db.query<{ name: string }>(
          `SELECT name FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, party.id],
        );
        expect(afterForbidden.rows[0]?.name).toBe('测试-非主管理员改名（测试）');

        const anonymousHeaders = { 'x-tenant-id': tenantA.tenantId };
        for (const method of ['GET', 'PATCH', 'DELETE'] as const) {
          const anonymous = await handle.app.inject({
            method,
            url: `/company/parties/${party.id}?type=authority`,
            headers: anonymousHeaders,
            ...(method === 'PATCH' ? { payload: { name: '测试-未登录改名（测试）' } } : {}),
          });
          expect(anonymous.statusCode).toBe(401);
          expect(anonymous.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
        }
      });
    });

    it('F-97-10：地区选项接口逐级返回目录，格式非法 400，目录不存在 404', async () => {
      await withPartiesApp(database, 'regions', async ({ handle, fixture, tokens }) => {
        const adminHeaders = headers(tokens.admin, fixture.tenantA.tenantId);

        const provinces = await handle.app.inject({
          method: 'GET',
          url: '/company/party-regions',
          headers: adminHeaders,
        });
        expect(provinces.statusCode).toBe(200);
        const provinceBody = provinces.json<RegionChildrenBody>();
        expect(provinceBody.meta.version).toContain('2023');
        expect(provinceBody.meta.source.length).toBeGreaterThan(0);
        expect(provinceBody.items).toHaveLength(31);
        expect(Object.keys(provinceBody.items[0] ?? {}).sort()).toEqual(
          ['code', 'hasChildren', 'name'].sort(),
        );
        expect(provinceBody.items.find((item) => item.code === '11')).toMatchObject({
          name: '北京市',
          hasChildren: true,
        });

        const cities = await handle.app.inject({
          method: 'GET',
          url: '/company/party-regions?parent=11',
          headers: adminHeaders,
        });
        expect(cities.statusCode).toBe(200);
        expect(cities.json<RegionChildrenBody>().items.find((item) => item.code === '1101')).toEqual({
          code: '1101',
          name: '市辖区',
          hasChildren: true,
        });

        const districts = await handle.app.inject({
          method: 'GET',
          url: '/company/party-regions?parent=1101',
          headers: adminHeaders,
        });
        expect(districts.statusCode).toBe(200);
        expect(districts.json<RegionChildrenBody>().items.find((item) => item.code === '110101')).toEqual({
          code: '110101',
          name: '东城区',
          hasChildren: false,
        });

        // 区级叶子没有下级：6 位 parent 按格式非法 400。
        for (const parent of ['110101', '1', 'abc', '110', '11a1']) {
          const invalid = await handle.app.inject({
            method: 'GET',
            url: `/company/party-regions?parent=${encodeURIComponent(parent)}`,
            headers: adminHeaders,
          });
          expect(invalid.statusCode).toBe(400);
          const body = invalid.json<{ code: string; message: string }>();
          expect(body.code).toBe('INVALID_REQUEST');
          expect(body.message, `parent=${parent}`).toBe('地区代码格式不正确');
        }

        const missing = await handle.app.inject({
          method: 'GET',
          url: '/company/party-regions?parent=99',
          headers: adminHeaders,
        });
        expect(missing.statusCode).toBe(404);
        expect(missing.json<{ code: string }>().code).toBe('NOT_FOUND');
      });
    });

    it('F-97-10：创建/编辑地区路径 1/2/3 级、level 导出、旧文本保留与目录缺码回退', async () => {
      await withPartiesApp(database, 'region_write', async ({ db, handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);
        const legacyText = '演示省/演示市/演示区（测试旧文本）';

        const threeLevel = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'authority',
          name: '测试-主管地区三级（测试）',
          region: legacyText,
          regionCodes: ['11', '1101', '110101'],
        });
        expect(threeLevel.region).toBe(legacyText);
        expect(threeLevel.regionCodes).toEqual(['11', '1101', '110101']);
        expect(threeLevel.regionPath).toEqual([
          { code: '11', name: '北京市' },
          { code: '1101', name: '市辖区' },
          { code: '110101', name: '东城区' },
        ]);
        expect(threeLevel.level).toBe(3);

        const twoLevel = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'authority',
          name: '测试-主管地区两级（测试）',
          regionCodes: ['52', '5201'],
        });
        expect(twoLevel.regionCodes).toEqual(['52', '5201']);
        expect(twoLevel.regionPath).toEqual([
          { code: '52', name: '贵州省' },
          { code: '5201', name: '贵阳市' },
        ]);
        expect(twoLevel.level).toBe(2);

        const oneLevel = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'authority',
          name: '测试-主管地区一级（测试）',
          regionCodes: ['46'],
        });
        expect(oneLevel.regionPath).toEqual([{ code: '46', name: '海南省' }]);
        expect(oneLevel.level).toBe(1);

        const detail = await handle.app.inject({
          method: 'GET',
          url: `/company/parties/${threeLevel.id}?type=authority`,
          headers: adminHeaders,
        });
        expect(detail.statusCode).toBe(200);
        const detailBody = detail.json<PartyDetailBody>();
        expect(detailBody.party.regionCodes).toEqual(['11', '1101', '110101']);
        expect(detailBody.party.regionPath?.[2]).toEqual({ code: '110101', name: '东城区' });
        expect(detailBody.party.level).toBe(3);
        expect(detailBody.party.region).toBe(legacyText);

        const list = await listViaApi(
          handle,
          tokens.admin,
          tenantA.tenantId,
          `type=authority&search=${encodeURIComponent('主管地区三级')}`,
        );
        expect(list.items).toHaveLength(1);
        expect(list.items[0]?.regionCodes).toEqual(['11', '1101', '110101']);
        expect(list.items[0]?.level).toBe(3);
        expect(list.items[0]?.region).toBe(legacyText);

        const downgraded = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${threeLevel.id}?type=authority`,
          headers: adminHeaders,
          payload: { regionCodes: ['52', '5201'] },
        });
        expect(downgraded.statusCode).toBe(200);
        expect(downgraded.json<PartyBody>().regionCodes).toEqual(['52', '5201']);
        expect(downgraded.json<PartyBody>().level).toBe(2);
        expect(downgraded.json<PartyBody>().region).toBe(legacyText);

        const otherFieldOnly = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${threeLevel.id}?type=authority`,
          headers: adminHeaders,
          payload: { name: '测试-主管地区改名（测试）', remark: '测试-只改备注（测试）' },
        });
        expect(otherFieldOnly.statusCode).toBe(200);
        const kept = otherFieldOnly.json<PartyBody>();
        expect(kept.regionCodes).toEqual(['52', '5201']);
        expect(kept.level).toBe(2);
        expect(kept.region).toBe(legacyText);

        const cleared = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${threeLevel.id}?type=authority`,
          headers: adminHeaders,
          payload: { regionCodes: null },
        });
        expect(cleared.statusCode).toBe(200);
        const clearedBody = cleared.json<PartyBody>();
        expect(clearedBody.regionCodes).toBeNull();
        expect(clearedBody.regionPath).toBeNull();
        expect(clearedBody.level).toBeNull();
        expect(clearedBody.region).toBe(legacyText);

        const stored = await db.query<{ region: string | null; region_codes: string[] | null }>(
          `SELECT region, region_codes FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, threeLevel.id],
        );
        expect(stored.rows[0]?.region).toBe(legacyText);
        expect(stored.rows[0]?.region_codes).toBeNull();

        // 目录里查不到的已落库代码：名称退回代码本身，不报错。
        await db.query(
          `UPDATE parties SET region_codes = ARRAY['99','9999'] WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, threeLevel.id],
        );
        const fallback = await handle.app.inject({
          method: 'GET',
          url: `/company/parties/${threeLevel.id}?type=authority`,
          headers: adminHeaders,
        });
        expect(fallback.statusCode).toBe(200);
        const fallbackBody = fallback.json<PartyDetailBody>();
        expect(fallbackBody.party.regionPath).toEqual([
          { code: '99', name: '99' },
          { code: '9999', name: '9999' },
        ]);
        expect(fallbackBody.party.level).toBe(2);
      });
    });

    it('F-97-10：非法路径、伪造 level、非主管类型带 regionCodes 一律 400 且零写入', async () => {
      await withPartiesApp(database, 'region_invalid', async ({ db, handle, fixture, tokens }) => {
        const { tenantA } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);

        const invalidPaths: unknown[] = [
          ['11', '110101'],
          ['1101'],
          ['11', '1102'],
          ['11', '1101', '520102'],
          ['11', '1101', '110101', '110101'],
          ['11', '1101', '1101'],
          ['11', '11'],
          [],
          ['99'],
          ['11', '1101', 110101],
        ];
        for (const [index, regionCodes] of invalidPaths.entries()) {
          const response = await handle.app.inject({
            method: 'POST',
            url: '/company/parties',
            headers: adminHeaders,
            payload: {
              type: 'authority',
              name: `测试-非法地区路径${index}（测试）`,
              regionCodes,
            },
          });
          expect(response.statusCode).toBe(400);
          expect(response.json<{ code: string }>().code).toBe('INVALID_REQUEST');
        }

        const forgedCreate = await handle.app.inject({
          method: 'POST',
          url: '/company/parties',
          headers: adminHeaders,
          payload: {
            type: 'authority',
            name: '测试-创建伪造级别（测试）',
            regionCodes: ['11'],
            level: 1,
          },
        });
        expect(forgedCreate.statusCode).toBe(400);
        expect(forgedCreate.json<{ code: string }>().code).toBe('INVALID_REQUEST');

        const nonAuthorityCreate = await handle.app.inject({
          method: 'POST',
          url: '/company/parties',
          headers: adminHeaders,
          payload: { type: 'contractor', name: '测试-施工带地区（测试）', regionCodes: ['11'] },
        });
        expect(nonAuthorityCreate.statusCode).toBe(400);
        expect(nonAuthorityCreate.json<{ code: string }>().code).toBe('INVALID_REQUEST');

        const nonAuthorityNull = await handle.app.inject({
          method: 'POST',
          url: '/company/parties',
          headers: adminHeaders,
          payload: { type: 'owner', name: '测试-建设带空地区（测试）', creditCode: VALID_CREDIT_CODE, regionCodes: null },
        });
        expect(nonAuthorityNull.statusCode).toBe(400);

        const authority = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'authority',
          name: '测试-非法写入基线（测试）',
          regionCodes: ['11', '1101'],
        });
        const contractor = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'contractor',
          name: '测试-施工单位基线（测试）',
        });

        for (const payload of [
          { level: 3 },
          { regionLevel: 3 },
          { regionPath: [{ code: '11', name: '北京市' }] },
          { regionNames: ['北京市'] },
        ]) {
          const response = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${authority.id}?type=authority`,
            headers: adminHeaders,
            payload,
          });
          expect(response.statusCode).toBe(400);
          expect(response.json<{ code: string }>().code).toBe('INVALID_REQUEST');
        }

        const invalidPatch = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${authority.id}?type=authority`,
          headers: adminHeaders,
          payload: { regionCodes: ['11', '110101'] },
        });
        expect(invalidPatch.statusCode).toBe(400);
        expect(invalidPatch.json<{ code: string }>().code).toBe('INVALID_REQUEST');

        for (const regionCodes of [['11'], null]) {
          const response = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${contractor.id}?type=contractor`,
            headers: adminHeaders,
            payload: { regionCodes },
          });
          expect(response.statusCode).toBe(400);
          expect(response.json<{ code: string }>().code).toBe('INVALID_REQUEST');
        }

        const baseline = await db.query<{ region_codes: string[] | null }>(
          `SELECT region_codes FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, authority.id],
        );
        expect(baseline.rows[0]?.region_codes).toEqual(['11', '1101']);
        const contractorRow = await db.query<{ region_codes: string[] | null }>(
          `SELECT region_codes FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA.tenantId, contractor.id],
        );
        expect(contractorRow.rows[0]?.region_codes).toBeNull();
        const invalidNames = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM parties
           WHERE tenant_id = $1 AND name LIKE '测试-非法地区路径%'`,
          [tenantA.tenantId],
        );
        expect(invalidNames.rows[0]?.count).toBe('0');
      });
    });

    it('F-97-10：选项与地区写入双向权限矩阵（选项/POST/PATCH）', async () => {
      await withPartiesApp(database, 'region_permission', async ({ db, handle, fixture, tokens }) => {
        const { tenantA, tenantB } = fixture;
        const adminHeaders = headers(tokens.admin, tenantA.tenantId);

        const secondAdmin = await createUser(db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-地区非主管理员（测试）',
          passwordHash: await hashPassword('测试-口令-仅用例'),
        });
        const adminRoleId = await findRoleIdByCode(db, 'company_admin');
        await db.query(
          `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id, is_owner)
           VALUES ($1, $2, 'staff', $3, FALSE)`,
          [tenantA.tenantId, secondAdmin.id, adminRoleId],
        );
        const secondAdminToken = await loginToken(handle.app, secondAdmin.phone);
        const secondAdminHeaders = headers(secondAdminToken, tenantA.tenantId);

        const allowedTokens = [tokens.admin, secondAdminToken];
        for (const token of allowedTokens) {
          const requestHeaders = headers(token, tenantA.tenantId);
          const options = await handle.app.inject({
            method: 'GET',
            url: '/company/party-regions?parent=11',
            headers: requestHeaders,
          });
          expect(options.statusCode).toBe(200);
        }

        const deniedTokens = {
          special: await loginToken(handle.app, fixture.users.specialUser.phone),
          plain: await loginToken(handle.app, fixture.users.plainUser.phone),
          readonly: await loginToken(handle.app, fixture.users.readonlyInspector.phone),
          external: await loginToken(handle.app, fixture.users.extOwner.phone),
        };
        for (const token of Object.values(deniedTokens)) {
          const requestHeaders = headers(token, tenantA.tenantId);
          const options = await handle.app.inject({
            method: 'GET',
            url: '/company/party-regions',
            headers: requestHeaders,
          });
          expect(options.statusCode).toBe(403);
          expect(options.json<{ code: string }>().code).toBe('FORBIDDEN');

          const create = await handle.app.inject({
            method: 'POST',
            url: '/company/parties',
            headers: requestHeaders,
            payload: { type: 'authority', name: '测试-无权建地区单位（测试）', regionCodes: ['11'] },
          });
          expect(create.statusCode).toBe(403);
          expect(create.json<{ code: string }>().code).toBe('FORBIDDEN');
        }

        const createdByAdmin = await createViaApi(handle, tokens.admin, tenantA.tenantId, {
          type: 'authority',
          name: '测试-地区权限基线（测试）',
        });
        const createdBySecond = await createViaApi(handle, secondAdminToken, tenantA.tenantId, {
          type: 'authority',
          name: '测试-非主管理员建地区（测试）',
          regionCodes: ['11', '1101'],
        });
        expect(createdBySecond.level).toBe(2);

        for (const token of Object.values(deniedTokens)) {
          const requestHeaders = headers(token, tenantA.tenantId);
          const patch = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${createdByAdmin.id}?type=authority`,
            headers: requestHeaders,
            payload: { regionCodes: ['11'] },
          });
          expect(patch.statusCode).toBe(403);
          expect(patch.json<{ code: string }>().code).toBe('FORBIDDEN');
        }

        const adminPatch = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${createdByAdmin.id}?type=authority`,
          headers: adminHeaders,
          payload: { regionCodes: ['52'] },
        });
        expect(adminPatch.statusCode).toBe(200);
        expect(adminPatch.json<PartyBody>().level).toBe(1);

        const secondPatch = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${createdByAdmin.id}?type=authority`,
          headers: secondAdminHeaders,
          payload: { regionCodes: ['52', '5201', '520102'] },
        });
        expect(secondPatch.statusCode).toBe(200);
        expect(secondPatch.json<PartyBody>().level).toBe(3);

        for (const method of ['GET', 'POST', 'PATCH'] as const) {
          const anonymous = await handle.app.inject({
            method,
            url:
              method === 'GET'
                ? '/company/party-regions'
                : method === 'POST'
                  ? '/company/parties'
                  : `/company/parties/${createdByAdmin.id}?type=authority`,
            headers: { 'x-tenant-id': tenantA.tenantId },
            ...(method === 'POST'
              ? { payload: { type: 'authority', name: '测试-未登录建地区（测试）', regionCodes: ['11'] } }
              : method === 'PATCH'
                ? { payload: { regionCodes: ['11'] } }
                : {}),
          });
          expect(anonymous.statusCode).toBe(401);
          expect(anonymous.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
        }

        // 他公司管理员不能借甲公司的租户头选项/建/改；在自家公司内可正常使用目录。
        const otherHeadersForA = headers(tokens.adminB, tenantA.tenantId);
        const otherOptionsForA = await handle.app.inject({
          method: 'GET',
          url: '/company/party-regions',
          headers: otherHeadersForA,
        });
        expect(otherOptionsForA.statusCode).toBe(403);
        const otherCreateForA = await handle.app.inject({
          method: 'POST',
          url: '/company/parties',
          headers: otherHeadersForA,
          payload: { type: 'authority', name: '测试-他公司建甲（测试）', regionCodes: ['11'] },
        });
        expect(otherCreateForA.statusCode).toBe(403);
        const otherPatchForA = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${createdByAdmin.id}?type=authority`,
          headers: otherHeadersForA,
          payload: { regionCodes: ['11'] },
        });
        expect(otherPatchForA.statusCode).toBe(403);

        const otherHeadersForB = headers(tokens.adminB, tenantB.tenantId);
        const otherOptionsForB = await handle.app.inject({
          method: 'GET',
          url: '/company/party-regions?parent=11',
          headers: otherHeadersForB,
        });
        expect(otherOptionsForB.statusCode).toBe(200);
        const otherCreateForB = await createViaApi(handle, tokens.adminB, tenantB.tenantId, {
          type: 'authority',
          name: '测试-他公司建乙（测试）',
          regionCodes: ['11', '1101', '110101'],
        });
        expect(otherCreateForB.level).toBe(3);
        const crossPatch = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${createdByAdmin.id}?type=authority`,
          headers: otherHeadersForB,
          payload: { regionCodes: ['11'] },
        });
        expect(crossPatch.statusCode).toBe(404);
        expect(crossPatch.json<{ code: string }>().code).toBe('NOT_FOUND');

        // 停用用户：已签发令牌立即 401。
        const disabledToken = await loginToken(handle.app, secondAdmin.phone);
        await db.query(`UPDATE users SET is_active = FALSE WHERE id = $1`, [secondAdmin.id]);
        const disabledOptions = await handle.app.inject({
          method: 'GET',
          url: '/company/party-regions',
          headers: headers(disabledToken, tenantA.tenantId),
        });
        expect(disabledOptions.statusCode).toBe(401);
        expect(disabledOptions.json<{ code: string }>().code).toBe('UNAUTHENTICATED');
      });
    });
  });
});
