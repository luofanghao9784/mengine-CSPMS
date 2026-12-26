/**
 * F-97-9 联系人开户、资料编辑与一次性凭据接口集成用例（真实数据库）。
 *
 * 覆盖：新单位+首联系人单事务开户、撞号（员工/平台/他单位/停用/软删）与并发唯一性、
 * 一次性口令只展示一次、首登强制改密与改密后项目落点、编辑白名单与回填语义、
 * 重置口令事务内资格复核与旧会话 401、双向权限矩阵、日志/响应不含手机号与口令。
 */

import { describe, expect, it } from 'vitest';
import { redactPhone } from '@mengine/shared';

import { passwordHashPolicyFrom } from '../auth/config.ts';
import { buildApp, type AppHandle } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { createDb, type Db } from '../data/db.ts';
import { openPartyAccount } from '../data/party-accounts.ts';
import { deletePartyContact } from '../data/party-state.ts';
import { createParty, linkPartyToProject } from '../data/parties.ts';
import { setCompanyMemberRole } from '../data/company-members.ts';
import { findRoleIdByCode, addTenantMember } from '../data/tenant-members.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import { createUser } from '../data/users.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  type DatabaseSuite,
  DATABASE_INTEGRATION_TIMEOUT_MS,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import {
  DEFAULT_FILE_BATCH_MAX_BYTES,
  DEFAULT_FILE_MAX_BYTES,
  DEFAULT_FILE_STORAGE_DIR,
  type ApiEnv,
} from '../env.ts';
import { findSensitiveLogLeak } from './platform-user-reset-log-guard.ts';
import {
  ACCESS_TEST_PASSWORD,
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
  LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES: 100,
  LOGIN_RATE_LIMIT_PHONE_WINDOW_SECONDS: 900,
  LOGIN_RATE_LIMIT_PHONE_LOCK_SECONDS: 900,
  LOGIN_RATE_LIMIT_IP_MAX_FAILURES: 200,
  LOGIN_RATE_LIMIT_IP_WINDOW_SECONDS: 900,
  LOGIN_RATE_LIMIT_IP_LOCK_SECONDS: 900,
  TRUST_PROXY: '127.0.0.1',
  FILE_STORAGE_DIR: DEFAULT_FILE_STORAGE_DIR,
  FILE_MAX_BYTES: DEFAULT_FILE_MAX_BYTES,
  FILE_BATCH_MAX_BYTES: DEFAULT_FILE_BATCH_MAX_BYTES,
};

const VALID_CREDIT_CODE = '91350100MA0000000X';
const NEW_PASSWORD = '（测试）NewPass-123456';

interface AccountBody {
  memberId: string;
  name: string;
  phoneMasked: string | null;
  isActive: boolean;
  partyAccess: number | null;
  projectIds: string[];
  accountStatus: 'opened';
}

interface PartyBody {
  id: string;
  type: string;
  name: string;
  accountStatus: 'opened' | 'unopened';
  projectIds: string[];
}

interface AccountTestContext {
  readonly db: Db;
  readonly handle: AppHandle;
  readonly fixture: AccessFixture;
  readonly logs: string[];
}

function headers(token: string, tenantId?: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    ...(tenantId === undefined ? {} : { 'x-tenant-id': tenantId }),
  };
}

async function withAccountsApp(
  database: DatabaseSuite,
  suffix: string,
  fn: (context: AccountTestContext) => Promise<void>,
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  const logs: string[] = [];
  let db: Db | null = null;
  let handle: AppHandle | null = null;
  try {
    expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
    db = createDb(url);
    handle = buildApp({
      env: BASE_ENV,
      db,
      sink: { write: (chunk) => logs.push(chunk) },
    });
    await handle.app.ready();
    const fixture = await seedAccessFixture(db);
    await fn({ db, handle, fixture, logs });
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

interface CreatedPartyWithAccount extends PartyBody {
  account: AccountBody;
  temporaryPassword: string;
}

async function createPartyWithFirstContact(
  handle: AppHandle,
  token: string,
  tenantId: string,
  payload: Record<string, unknown>,
): Promise<CreatedPartyWithAccount> {
  const response = await handle.app.inject({
    method: 'POST',
    url: '/company/parties',
    headers: headers(token, tenantId),
    payload,
  });
  expect(response.statusCode).toBe(201);
  expect(response.headers['cache-control']).toBe('no-store');
  return response.json();
}

async function openContact(
  handle: AppHandle,
  token: string,
  tenantId: string,
  partyId: string,
  type: string,
  payload: Record<string, unknown>,
): Promise<{ account: AccountBody; temporaryPassword: string }> {
  const response = await handle.app.inject({
    method: 'POST',
    url: `/company/parties/${partyId}/contacts?type=${type}`,
    headers: headers(token, tenantId),
    payload,
  });
  expect(response.statusCode).toBe(201);
  expect(response.headers['cache-control']).toBe('no-store');
  return response.json();
}

async function requestStatus(
  handle: AppHandle,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  token?: string,
  tenantId?: string,
  payload?: Record<string, unknown>,
): Promise<number> {
  const response = await handle.app.inject({
    method,
    url,
    ...(token === undefined ? {} : { headers: headers(token, tenantId) }),
    ...(payload === undefined ? {} : { payload }),
  });
  return response.statusCode;
}

async function loginWithPassword(
  handle: AppHandle,
  phone: string,
  password: string,
): Promise<{ token: string; mustChangePassword: boolean }> {
  const response = await handle.app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { phone, password },
  });
  expect(response.statusCode).toBe(200);
  return response.json();
}

async function changeForcedPassword(
  handle: AppHandle,
  token: string,
  oldPassword: string,
): Promise<string> {
  const response = await handle.app.inject({
    method: 'POST',
    url: '/auth/change_password',
    headers: headers(token),
    payload: { oldPassword, newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD },
  });
  expect(response.statusCode).toBe(200);
  return response.json<{ token: string }>().token;
}

async function countRows(
  db: Db,
  sql: string,
  params: readonly unknown[],
): Promise<number> {
  const result = await db.query<{ count: number }>(sql, params);
  return result.rows[0]?.count ?? -1;
}

describe('需要真实数据库：F-97-9 联系人开户与资料编辑', () => {
  registerDatabaseSuite('联系人开户与资料编辑', (database: DatabaseSuite) => {
    it(
      '三类单位首联系人可指定初始密码，不回显且首次登录仍需改密',
      async () => {
        await withAccountsApp(database, 'custom_first', async ({ handle, fixture, logs }) => {
          const { tenantA } = fixture;
          const token = await loginToken(handle.app, tenantA.ownerPhone);
          for (const type of ['owner', 'contractor', 'authority']) {
            const phone = nextUniqueTestPhone();
            const initialPassword = `测试-${crypto.randomUUID()}`;
            const created = await createPartyWithFirstContact(handle, token, tenantA.tenantId, {
              type,
              name: `（测试）开户-${type}`,
              ...(type === 'owner' ? { creditCode: VALID_CREDIT_CODE } : {}),
              ...(type === 'authority' ? {} : { projectIds: [tenantA.projectAId] }),
              firstContact: {
                name: '（测试）首联系人',
                phone,
                initialPassword,
                projectIds: [tenantA.projectAId],
                ...(type === 'contractor' ? {} : { partyAccess: 1 }),
              },
            });
            expect(created).not.toHaveProperty('temporaryPassword');
            expect(JSON.stringify(created)).not.toContain(initialPassword);
            expect((await loginWithPassword(handle, phone, initialPassword)).mustChangePassword).toBe(true);
            expect(logs.join('')).not.toContain(initialPassword);
          }
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '新单位+首联系人一次开户；口令只展示一次；首登强制改密后只见所选项目',
      async () => {
        await withAccountsApp(database, 'open', async ({ db, handle, fixture, logs }) => {
          const { tenantA } = fixture;
          const phone = nextUniqueTestPhone();
          const created = await createPartyWithFirstContact(handle, await loginToken(handle.app, tenantA.ownerPhone), tenantA.tenantId, {
            type: 'owner',
            name: '（测试）开户建设单位',
            creditCode: VALID_CREDIT_CODE,
            projectIds: [tenantA.projectAId],
            firstContact: {
              name: '（测试）首联系人',
              phone,
              projectIds: [tenantA.projectAId],
              partyAccess: 3,
            },
          });

          expect(created.accountStatus).toBe('opened');
          expect(created.account.accountStatus).toBe('opened');
          expect(created.account.projectIds).toEqual([tenantA.projectAId]);
          expect(created.account.partyAccess).toBe(3);
          expect(created.temporaryPassword.length).toBeGreaterThanOrEqual(12);

          const serializedCreated = JSON.stringify(created);
          expect(serializedCreated).not.toContain(phone);
          expect(serializedCreated.match(/temporaryPassword/gu)).toHaveLength(1);

          // 详情与列表不可重取口令，电话一律脱敏。
          const adminToken = await loginToken(handle.app, tenantA.ownerPhone);
          const detail = await handle.app.inject({
            method: 'GET',
            url: `/company/parties/${created.id}?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
          });
          expect(detail.statusCode).toBe(200);
          const detailBody = detail.json<{
            party: PartyBody;
            accounts: AccountBody[];
          }>();
          expect(detailBody.party.accountStatus).toBe('opened');
          expect(detailBody.accounts).toHaveLength(1);
          expect(detailBody.accounts[0]?.projectIds).toEqual([tenantA.projectAId]);
          expect(detailBody.accounts[0]?.phoneMasked).toBe(redactPhone(phone));
          expect(JSON.stringify(detailBody)).not.toContain(phone);
          expect(JSON.stringify(detailBody)).not.toContain('temporaryPassword');

          const list = await handle.app.inject({
            method: 'GET',
            url: '/company/parties?type=owner&search=%EF%BC%88%E6%B5%8B%E8%AF%95%EF%BC%89%E5%BC%80%E6%88%B7',
            headers: headers(adminToken, tenantA.tenantId),
          });
          expect(list.statusCode).toBe(200);
          const listBody = list.json<{ items: PartyBody[] }>();
          expect(listBody.items).toHaveLength(1);
          expect(listBody.items[0]?.accountStatus).toBe('opened');
          expect(JSON.stringify(listBody)).not.toContain(phone);

          // 首登强制改密：仅 me/改密/登出可用；改密后按所选项目落点。
          const login = await loginWithPassword(handle, phone, created.temporaryPassword);
          expect(login.mustChangePassword).toBe(true);
          expect(await requestStatus(handle, 'GET', '/auth/me', login.token)).toBe(200);
          const homeWhileForced = await handle.app.inject({
            method: 'GET',
            url: `/projects/${tenantA.projectAId}/home`,
            headers: headers(login.token),
          });
          expect(homeWhileForced.statusCode).toBe(403);
          expect(homeWhileForced.json<{ code: string }>().code).toBe('PASSWORD_CHANGE_REQUIRED');

          const changedToken = await changeForcedPassword(handle, login.token, created.temporaryPassword);
          expect(await requestStatus(handle, 'GET', '/auth/me', login.token)).toBe(401);
          expect(await requestStatus(handle, 'GET', `/projects/${tenantA.projectAId}/home`, changedToken)).toBe(
            200,
          );
          expect(
            await requestStatus(handle, 'GET', `/projects/${tenantA.projectBId}/home`, changedToken),
          ).toBe(403);
          const me = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: headers(changedToken),
          });
          expect(me.json<{ projects: { projectId: string }[] }>().projects.map((item) => item.projectId)).toEqual([
            tenantA.projectAId,
          ]);

          const logText = logs.join('');
          expect(logText).not.toContain(phone);
          expect(logText).not.toContain(created.temporaryPassword);
          expect(findSensitiveLogLeak(logText)).toBeNull();
          expect(
            await countRows(
              db,
              `SELECT count(*)::int AS count FROM users WHERE phone = $1`,
              [phone],
            ),
          ).toBe(1);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '撞号统一 409 且不留占用者信息；格式/掩码 400；并发只成功一次不留孤立数据',
      async () => {
        await withAccountsApp(database, 'conflict', async ({ db, handle, fixture }) => {
          const { tenantA, tenantB } = fixture;
          const adminToken = await loginToken(handle.app, tenantA.ownerPhone);
          const authorityParty = await createParty(db, tScope(tenantA.tenantId), {
            type: 'authority',
            name: '（测试）撞号主管部门',
          });

          const owners: readonly { readonly label: string; readonly phone: string }[] = [
            { label: '员工', phone: fixture.users.plainUser.phone },
            { label: '平台管理员', phone: fixture.users.platformAdmin.phone },
            { label: '其他单位外部账号', phone: fixture.users.extOwner.phone },
            { label: '他公司管理员', phone: fixture.users.otherTenantAdmin.phone },
          ];
          for (const owner of owners) {
            const response = await handle.app.inject({
              method: 'POST',
              url: `/company/parties/${authorityParty.id}/contacts?type=authority`,
              headers: headers(adminToken, tenantA.tenantId),
              payload: { name: `（测试）撞号-${owner.label}`, phone: owner.phone },
            });
            expect(response.statusCode).toBe(409);
            expect(response.json<{ code: string; message: string }>()).toMatchObject({
              code: 'MEMBER_PHONE_EXISTS',
              message: '联系电话已存在',
            });
            expect(response.body).not.toContain(owner.phone);
          }

          // 停用用户与已软删联系人账号（用户行仍占用手机号）同样是 409。
          await db.query(`UPDATE users SET is_active = FALSE WHERE id = $1`, [
            fixture.users.readonlyInspector.id,
          ]);
          const inactivePhone = fixture.users.readonlyInspector.phone;
          const inactiveResponse = await handle.app.inject({
            method: 'POST',
            url: `/company/parties/${authorityParty.id}/contacts?type=authority`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { name: '（测试）撞号-停用', phone: inactivePhone },
          });
          expect(inactiveResponse.statusCode).toBe(409);
          expect(inactiveResponse.body).not.toContain(inactivePhone);

          const softDeletedPhone = nextUniqueTestPhone();
          const softDeletedUser = await createUser(db, {
            phone: softDeletedPhone,
            displayName: '（测试）软删联系人账号',
            passwordHash: await hashPassword(ACCESS_TEST_PASSWORD),
          });
          const ownerParty = await createParty(db, tScope(tenantA.tenantId), {
            type: 'owner',
            name: '（测试）软删账号单位',
          });
          await linkPartyToProject(db, pScope(tenantA.tenantId, tenantA.projectAId), ownerParty.id);
          const softDeletedMember = await addTenantMember(db, tScope(tenantA.tenantId), {
            userId: softDeletedUser.id,
            kind: 'external',
            partyId: ownerParty.id,
          });
          await db.transaction(async (tx) =>
            deletePartyContact(tx, tScope(tenantA.tenantId), softDeletedMember.id),
          );
          const deletedResponse = await handle.app.inject({
            method: 'POST',
            url: `/company/parties/${authorityParty.id}/contacts?type=authority`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { name: '（测试）撞号-软删', phone: softDeletedPhone },
          });
          expect(deletedResponse.statusCode).toBe(409);
          expect(deletedResponse.body).not.toContain(softDeletedPhone);

          // 掩码 / 内部空白 / 非法字符：400，不落库。
          for (const badPhone of ['138****0000', '138 0000 0000', 'abc123']) {
            const response = await handle.app.inject({
              method: 'POST',
              url: `/company/parties/${authorityParty.id}/contacts?type=authority`,
              headers: headers(adminToken, tenantA.tenantId),
              payload: { name: '（测试）格式错误', phone: badPhone },
            });
            expect(response.statusCode).toBe(400);
            expect(response.json<{ code: string }>().code).toBe('INVALID_REQUEST');
          }

          // 单位重名仍是原错误，且首联系人电话不被占用、用户不落库。
          const duplicatePhone = nextUniqueTestPhone();
          const duplicateResponse = await handle.app.inject({
            method: 'POST',
            url: '/company/parties',
            headers: headers(adminToken, tenantA.tenantId),
            payload: {
              type: 'owner',
              name: '（测试）软删账号单位',
              creditCode: VALID_CREDIT_CODE,
              firstContact: { name: '（测试）不应创建用户', phone: duplicatePhone },
            },
          });
          expect(duplicateResponse.statusCode).toBe(409);
          expect(duplicateResponse.json<{ code: string }>().code).toBe('PARTY_NAME_EXISTS');
          expect(
            await countRows(db, `SELECT count(*)::int AS count FROM users WHERE phone = $1`, [
              duplicatePhone,
            ]),
          ).toBe(0);

          // 并发同一手机号到两个单位：唯一约束保证只有一个事务成功。
          const concurrentPhone = nextUniqueTestPhone();
          const [first, second] = await Promise.all([
            handle.app.inject({
              method: 'POST',
              url: `/company/parties/${authorityParty.id}/contacts?type=authority`,
              headers: headers(adminToken, tenantA.tenantId),
              payload: {
                name: '（测试）并发联系人甲',
                phone: concurrentPhone,
                projectIds: [tenantA.projectAId],
                partyAccess: 1,
              },
            }),
            handle.app.inject({
              method: 'POST',
              url: `/company/parties/${ownerParty.id}/contacts?type=owner`,
              headers: headers(adminToken, tenantA.tenantId),
              payload: {
                name: '（测试）并发联系人乙',
                phone: concurrentPhone,
                projectIds: [tenantA.projectAId],
                partyAccess: 2,
              },
            }),
          ]);
          expect([first.statusCode, second.statusCode].sort()).toEqual([201, 409]);
          expect(
            await countRows(db, `SELECT count(*)::int AS count FROM users WHERE phone = $1`, [
              concurrentPhone,
            ]),
          ).toBe(1);
          expect(
            await countRows(
              db,
              `SELECT count(*)::int AS count FROM tenant_members
               WHERE tenant_id = $1 AND user_id = (SELECT id FROM users WHERE phone = $2)`,
              [tenantA.tenantId, concurrentPhone],
            ),
          ).toBe(1);
          expect(
            await countRows(
              db,
              `SELECT count(*)::int AS count FROM project_members
               WHERE tenant_id = $1 AND tenant_member_id IN (
                 SELECT id FROM tenant_members WHERE user_id = (SELECT id FROM users WHERE phone = $2)
               )`,
              [tenantA.tenantId, concurrentPhone],
            ),
          ).toBe(1);
          // 他租户没有因并发留下用户或成员。
          expect(
            await countRows(
              db,
              `SELECT count(*)::int AS count FROM tenant_members WHERE tenant_id = $1 AND user_id = (SELECT id FROM users WHERE phone = $2)`,
              [tenantB.tenantId, concurrentPhone],
            ),
          ).toBe(0);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '编辑白名单：姓名/电话（吊销旧会话）/项目缺省不动与显式清空/访问位缺省不变',
      async () => {
        await withAccountsApp(database, 'edit', async ({ db, handle, fixture }) => {
          const { tenantA } = fixture;
          const adminToken = await loginToken(handle.app, tenantA.ownerPhone);
          const authorityParty = await createParty(db, tScope(tenantA.tenantId), {
            type: 'authority',
            name: '（测试）编辑主管部门',
          });
          const phone = nextUniqueTestPhone();
          const opened = await openContact(handle, adminToken, tenantA.tenantId, authorityParty.id, 'authority', {
            name: '（测试）编辑联系人',
            phone,
            projectIds: [tenantA.projectAId, tenantA.projectBId],
            partyAccess: 1,
          });

          const login = await loginWithPassword(handle, phone, opened.temporaryPassword);
          const changedToken = await changeForcedPassword(handle, login.token, opened.temporaryPassword);
          expect(await requestStatus(handle, 'GET', `/projects/${tenantA.projectBId}/events`, changedToken)).toBe(
            403,
          );

          // 只改访问位：projectIds 缺省不得动个人项目。
          const accessOnly = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${authorityParty.id}/contacts/${opened.account.memberId}?type=authority`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { partyAccess: 7 },
          });
          expect(accessOnly.statusCode).toBe(200);
          const accessOnlyBody = accessOnly.json<{ account: AccountBody }>().account;
          expect(accessOnlyBody.partyAccess).toBe(7);
          expect([...accessOnlyBody.projectIds].sort()).toEqual(
            [tenantA.projectAId, tenantA.projectBId].sort(),
          );
          // 同一有效会话下一次请求按现算权限立即生效，不吊销会话。
          expect(await requestStatus(handle, 'GET', `/projects/${tenantA.projectBId}/events`, changedToken)).toBe(
            200,
          );

          // 只改姓名：项目与访问位保持。
          const renamed = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${authorityParty.id}/contacts/${opened.account.memberId}?type=authority`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { name: '（测试）编辑联系人改名' },
          });
          expect(renamed.statusCode).toBe(200);
          expect(renamed.json<{ account: AccountBody }>().account).toMatchObject({
            name: '（测试）编辑联系人改名',
            partyAccess: 7,
          });

          // 显式 [] 清空个人项目，访问位不变。
          const cleared = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${authorityParty.id}/contacts/${opened.account.memberId}?type=authority`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { projectIds: [] },
          });
          expect(cleared.statusCode).toBe(200);
          expect(cleared.json<{ account: AccountBody }>().account).toMatchObject({
            partyAccess: 7,
            projectIds: [],
          });
          expect(await requestStatus(handle, 'GET', `/projects/${tenantA.projectAId}/home`, changedToken)).toBe(
            403,
          );

          // 改电话撞其他用户（员工/平台/他单位统一 409），且不吊销会话。
          const collided = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${authorityParty.id}/contacts/${opened.account.memberId}?type=authority`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { phone: fixture.users.plainUser.phone },
          });
          expect(collided.statusCode).toBe(409);
          expect(collided.json<{ code: string; message: string }>()).toMatchObject({
            code: 'MEMBER_PHONE_EXISTS',
            message: '联系电话已存在',
          });
          expect(collided.body).not.toContain(fixture.users.plainUser.phone);
          expect(await requestStatus(handle, 'GET', '/auth/me', changedToken)).toBe(200);

          // 改电话：只有这一个有效归属，允许；同事务吊销旧会话并递增 token_version。
          const newPhone = nextUniqueTestPhone();
          const userRow = await db.query<{ user_id: string }>(
            `SELECT user_id FROM tenant_members WHERE id = $1`,
            [opened.account.memberId],
          );
          const userId = userRow.rows[0]?.user_id ?? '';
          const phoneBefore = await db.query<{ token_version: number }>(
            `SELECT token_version FROM users WHERE id = $1`,
            [userId],
          );
          const phoneChanged = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${authorityParty.id}/contacts/${opened.account.memberId}?type=authority`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { phone: newPhone },
          });
          expect(phoneChanged.statusCode).toBe(200);
          expect(phoneChanged.json<{ account: AccountBody }>().account.phoneMasked).toBe(redactPhone(newPhone));
          expect(await requestStatus(handle, 'GET', '/auth/me', changedToken)).toBe(401);
          const phoneAfter = await db.query<{ token_version: number }>(
            `SELECT token_version FROM users WHERE id = $1`,
            [userId],
          );
          expect(phoneAfter.rows[0]?.token_version).toBe((phoneBefore.rows[0]?.token_version ?? -1) + 1);

          // 编辑不接受 mode / password 等客户端字段。
          const rejectedMode = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${authorityParty.id}/contacts/${opened.account.memberId}?type=authority`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { name: '（测试）客户端指定口令', mode: 'create', password: '（测试）x' },
          });
          expect(rejectedMode.statusCode).toBe(400);

          // 开户也不接受表单指定口令。
          const rejectedOpenPassword = await handle.app.inject({
            method: 'POST',
            url: `/company/parties/${authorityParty.id}/contacts?type=authority`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { name: '（测试）表单指定口令', phone: nextUniqueTestPhone(), password: '（测试）x' },
          });
          expect(rejectedOpenPassword.statusCode).toBe(400);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '多归属或受保护身份不能改电话/重置；重置事务内复核、写审计、旧会话 401',
      async () => {
        await withAccountsApp(database, 'protected', async ({ db, handle, fixture, logs }) => {
          const { tenantA, tenantB } = fixture;
          const adminToken = await loginToken(handle.app, tenantA.ownerPhone);
          const ownerParty = await createParty(db, tScope(tenantA.tenantId), {
            type: 'owner',
            name: '（测试）受保护账号单位',
          });
          await linkPartyToProject(db, pScope(tenantA.tenantId, tenantA.projectAId), ownerParty.id);

          // 多归属：同一用户在本单位是外部联系人，在另一租户还有有效员工归属。
          const multiPhone = nextUniqueTestPhone();
          const opened = await openContact(handle, adminToken, tenantA.tenantId, ownerParty.id, 'owner', {
            name: '（测试）多归属联系人',
            phone: multiPhone,
            projectIds: [tenantA.projectAId],
            partyAccess: 1,
          });
          const member = await db.query<{ user_id: string }>(
            `SELECT user_id FROM tenant_members WHERE id = $1`,
            [opened.account.memberId],
          );
          const userId = member.rows[0]?.user_id ?? '';
          await addTenantMember(db, tScope(tenantB.tenantId), {
            userId,
            kind: 'staff',
            roleId: await findRoleIdByCode(db, 'company_user'),
          });

          const login = await loginWithPassword(handle, multiPhone, opened.temporaryPassword);
          const sessionToken = await changeForcedPassword(handle, login.token, opened.temporaryPassword);

          const multiPhoneEdit = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${ownerParty.id}/contacts/${opened.account.memberId}?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { phone: nextUniqueTestPhone() },
          });
          expect(multiPhoneEdit.statusCode).toBe(409);
          expect(multiPhoneEdit.json<{ code: string }>().code).toBe('PARTY_ACCOUNT_PROTECTED');

          const multiReset = await handle.app.inject({
            method: 'POST',
            url: `/company/parties/${ownerParty.id}/contacts/${opened.account.memberId}/reset-password?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
          });
          expect(multiReset.statusCode).toBe(409);
          expect(multiReset.json<{ code: string }>().code).toBe('PARTY_ACCOUNT_PROTECTED');
          expect(await requestStatus(handle, 'GET', '/auth/me', sessionToken)).toBe(200);

          // 平台管理员挂成联系人：改电话/重置都拒绝。
          const platformMember = await addTenantMember(db, tScope(tenantA.tenantId), {
            userId: fixture.users.platformAdmin.id,
            kind: 'external',
            partyId: ownerParty.id,
          });
          const platformPhoneEdit = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${ownerParty.id}/contacts/${platformMember.id}?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { phone: nextUniqueTestPhone() },
          });
          expect(platformPhoneEdit.statusCode).toBe(409);
          expect(platformPhoneEdit.json<{ code: string }>().code).toBe('PARTY_ACCOUNT_PROTECTED');
          const platformReset = await handle.app.inject({
            method: 'POST',
            url: `/company/parties/${ownerParty.id}/contacts/${platformMember.id}/reset-password?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
          });
          expect(platformReset.statusCode).toBe(409);

          // 正常重置：成功响应只给一次口令；旧会话 401；审计不含口令/手机号。
          const resetPhone = nextUniqueTestPhone();
          const targetParty = await createParty(db, tScope(tenantA.tenantId), {
            type: 'owner',
            name: '（测试）可重置账号单位',
          });
          await linkPartyToProject(db, pScope(tenantA.tenantId, tenantA.projectAId), targetParty.id);
          const target = await openContact(handle, adminToken, tenantA.tenantId, targetParty.id, 'owner', {
            name: '（测试）可重置联系人',
            phone: resetPhone,
            projectIds: [tenantA.projectAId],
            partyAccess: 1,
          });
          const targetLogin = await loginWithPassword(handle, resetPhone, target.temporaryPassword);
          const targetToken = await changeForcedPassword(
            handle,
            targetLogin.token,
            target.temporaryPassword,
          );
          expect(await requestStatus(handle, 'GET', '/auth/me', targetToken)).toBe(200);

          const reset = await handle.app.inject({
            method: 'POST',
            url: `/company/parties/${targetParty.id}/contacts/${target.account.memberId}/reset-password?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
          });
          expect(reset.statusCode).toBe(200);
          expect(reset.headers['cache-control']).toBe('no-store');
          const resetBody = reset.json<{ temporaryPassword: string }>();
          expect(resetBody.temporaryPassword.length).toBeGreaterThanOrEqual(12);
          expect(JSON.stringify(resetBody)).not.toContain(resetPhone);
          expect(await requestStatus(handle, 'GET', '/auth/me', targetToken)).toBe(401);

          const targetUser = await db.query<{ id: string }>(
            `SELECT user_id AS id FROM tenant_members WHERE id = $1`,
            [target.account.memberId],
          );
          const audit = await db.query<{
            event_type: string;
            actor_user_id: string;
            target_user_id: string;
            ip_address: string | null;
          }>(
            `SELECT event_type, actor_user_id, target_user_id, ip_address
             FROM auth_events WHERE target_user_id = $1 AND event_type = 'password_reset'`,
            [targetUser.rows[0]?.id],
          );
          expect(audit.rows).toHaveLength(1);
          expect(audit.rows[0]?.actor_user_id).toBe(fixture.tenantA.ownerUserId);
          expect(JSON.stringify(audit.rows)).not.toContain(resetPhone);
          expect(JSON.stringify(audit.rows)).not.toContain(resetBody.temporaryPassword);

          // 新临时口令可登录且仍强制改密。
          const relogin = await loginWithPassword(handle, resetPhone, resetBody.temporaryPassword);
          expect(relogin.mustChangePassword).toBe(true);
          const logText = logs.join('');
          expect(logText).not.toContain(resetPhone);
          expect(logText).not.toContain(resetBody.temporaryPassword);
          expect(findSensitiveLogLeak(logText)).toBeNull();

          // 挂错单位 / 跨公司：404 口径。
          const wrongParty = await handle.app.inject({
            method: 'POST',
            url: `/company/parties/${ownerParty.id}/contacts/${target.account.memberId}/reset-password?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
          });
          expect(wrongParty.statusCode).toBe(404);
          const tenantBToken = await loginToken(handle.app, fixture.users.otherTenantAdmin.phone);
          const crossTenant = await handle.app.inject({
            method: 'POST',
            url: `/company/parties/${targetParty.id}/contacts/${target.account.memberId}/reset-password?type=owner`,
            headers: headers(tenantBToken, tenantB.tenantId),
          });
          expect(crossTenant.statusCode).toBe(404);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '旧文字联系人不自动开户：列表/详情标未开户，管理员显式提交后开户且旧文字原样保留',
      async () => {
        await withAccountsApp(database, 'legacy', async ({ db, handle, fixture }) => {
          const { tenantA } = fixture;
          const adminToken = await loginToken(handle.app, tenantA.ownerPhone);
          const legacyPhone = '19900009999';
          const party = await createParty(db, tScope(tenantA.tenantId), {
            type: 'owner',
            name: '（测试）旧文字联系人单位',
            creditCode: VALID_CREDIT_CODE,
            contactName: '（测试）旧文字姓名',
            contactPhone: legacyPhone,
          });

          const beforeDetail = await handle.app.inject({
            method: 'GET',
            url: `/company/parties/${party.id}?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
          });
          expect(beforeDetail.statusCode).toBe(200);
          const beforeBody = beforeDetail.json<{
            party: PartyBody;
            legacyContact: { name: string | null; phoneMasked: string | null } | null;
            accounts: AccountBody[];
          }>();
          expect(beforeBody.party.accountStatus).toBe('unopened');
          expect(beforeBody.accounts).toEqual([]);
          expect(beforeBody.legacyContact).toEqual({
            name: '（测试）旧文字姓名',
            phoneMasked: redactPhone(legacyPhone),
          });
          expect(JSON.stringify(beforeBody)).not.toContain(legacyPhone);

          const beforeList = await handle.app.inject({
            method: 'GET',
            url: `/company/parties?type=owner&search=${encodeURIComponent('（测试）旧文字')}`,
            headers: headers(adminToken, tenantA.tenantId),
          });
          expect(beforeList.statusCode).toBe(200);
          expect(beforeList.json<{ items: PartyBody[] }>().items[0]?.accountStatus).toBe('unopened');

          // 显式提交新的姓名与手机号才开户；不按旧文字同名/同号自动认领。
          const explicitPhone = nextUniqueTestPhone();
          const opened = await openContact(handle, adminToken, tenantA.tenantId, party.id, 'owner', {
            name: '（测试）显式开户联系人',
            phone: explicitPhone,
          });
          expect(opened.account.name).toBe('（测试）显式开户联系人');

          const afterDetail = await handle.app.inject({
            method: 'GET',
            url: `/company/parties/${party.id}?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
          });
          const afterBody = afterDetail.json<{
            party: PartyBody;
            legacyContact: { name: string | null; phoneMasked: string | null } | null;
            accounts: AccountBody[];
          }>();
          expect(afterBody.party.accountStatus).toBe('opened');
          expect(afterBody.accounts).toHaveLength(1);
          expect(afterBody.accounts[0]?.phoneMasked).toBe(redactPhone(explicitPhone));
          // 旧文字联系人原样保留，不作为账号出现。
          expect(afterBody.legacyContact?.name).toBe('（测试）旧文字姓名');
          expect(afterBody.legacyContact?.phoneMasked).toBe(redactPhone(legacyPhone));
          expect(
            await countRows(
              db,
              `SELECT count(*)::int AS count FROM users WHERE phone = $1`,
              [legacyPhone],
            ),
          ).toBe(0);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '开户组合服务在同一事务内回滚：不留孤立用户/成员/项目授权或单位关联',
      async () => {
        await withAccountsApp(database, 'rollback', async ({ db, fixture }) => {
          const { tenantA } = fixture;
          const party = await createParty(db, tScope(tenantA.tenantId), {
            type: 'authority',
            name: '（测试）开户回滚单位',
          });
          const phone = nextUniqueTestPhone();
          await expect(
            db.transaction(async (tx) => {
              await openPartyAccount(
                tx,
                tScope(tenantA.tenantId),
                {
                  partyId: party.id,
                  type: 'authority',
                  name: '（测试）开户回滚联系人',
                  phone,
                  projectIds: [tenantA.projectBId],
                  partyAccess: 5,
                },
                passwordHashPolicyFrom(BASE_ENV),
              );
              throw new Error('（测试）开户后主动回滚');
            }),
          ).rejects.toThrow('（测试）开户后主动回滚');

          expect(
            await countRows(db, `SELECT count(*)::int AS count FROM users WHERE phone = $1`, [phone]),
          ).toBe(0);
          expect(
            await countRows(
              db,
              `SELECT count(*)::int AS count FROM tenant_members WHERE tenant_id = $1 AND party_id = $2`,
              [tenantA.tenantId, party.id],
            ),
          ).toBe(0);
          expect(
            await countRows(
              db,
              `SELECT count(*)::int AS count FROM project_members
               WHERE tenant_id = $1 AND party_id = $2`,
              [tenantA.tenantId, party.id],
            ),
          ).toBe(0);
          expect(
            await countRows(
              db,
              `SELECT count(*)::int AS count FROM project_parties
               WHERE tenant_id = $1 AND party_id = $2 AND project_id = $3`,
              [tenantA.tenantId, party.id, tenantA.projectBId],
            ),
          ).toBe(0);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '停用联系人/单位不能编辑或重置；双向权限矩阵与未登录/停用用户拒绝',
      async () => {
        await withAccountsApp(database, 'permissions', async ({ db, handle, fixture }) => {
          const { tenantA } = fixture;
          const adminToken = await loginToken(handle.app, tenantA.ownerPhone);
          const party = await createParty(db, tScope(tenantA.tenantId), {
            type: 'owner',
            name: '（测试）权限矩阵单位',
          });
          const phone = nextUniqueTestPhone();
          const opened = await openContact(handle, adminToken, tenantA.tenantId, party.id, 'owner', {
            name: '（测试）权限矩阵联系人',
            phone,
          });

          // 非主公司管理员有 manage 权限，允许开户；其余公司角色/外部/未登录/他公司管理员拒绝。
          const nonOwnerPhone = nextUniqueTestPhone();
          const nonOwner = await createUser(db, {
            phone: nonOwnerPhone,
            displayName: '（测试）非主公司管理员',
            passwordHash: await hashPassword(ACCESS_TEST_PASSWORD),
          });
          const nonOwnerMember = await addTenantMember(db, tScope(tenantA.tenantId), {
            userId: nonOwner.id,
            kind: 'staff',
            roleId: await findRoleIdByCode(db, 'company_user'),
          });
          await setCompanyMemberRole(db, tScope(tenantA.tenantId), nonOwnerMember.id, 'company_admin');
          const nonOwnerToken = await loginToken(handle.app, nonOwnerPhone);
          const allowed = await handle.app.inject({
            method: 'POST',
            url: `/company/parties/${party.id}/contacts?type=owner`,
            headers: headers(nonOwnerToken, tenantA.tenantId),
            payload: { name: '（测试）非主管理员开户', phone: nextUniqueTestPhone() },
          });
          expect(allowed.statusCode).toBe(201);

          const deniedCases: readonly { readonly label: string; readonly token?: string; readonly tenantId?: string }[] = [
            { label: '特殊', token: await loginToken(handle.app, fixture.users.specialUser.phone), tenantId: tenantA.tenantId },
            { label: '普通', token: await loginToken(handle.app, fixture.users.plainUser.phone), tenantId: tenantA.tenantId },
            {
              label: '只读',
              token: await loginToken(handle.app, fixture.users.readonlyInspector.phone),
              tenantId: tenantA.tenantId,
            },
            { label: '外部单位账号', token: await loginToken(handle.app, fixture.users.extOwner.phone), tenantId: tenantA.tenantId },
            { label: '他公司管理员', token: await loginToken(handle.app, fixture.users.otherTenantAdmin.phone), tenantId: tenantA.tenantId },
            { label: '未登录' },
          ];
          for (const denied of deniedCases) {
            expect(
              await requestStatus(handle, 'POST', `/company/parties/${party.id}/contacts?type=owner`, denied.token, denied.tenantId, {
                name: `（测试）拒绝-${denied.label}`,
                phone: nextUniqueTestPhone(),
              }),
            ).toBe(denied.token === undefined ? 401 : 403);
            expect(
              await requestStatus(
                handle,
                'PATCH',
                `/company/parties/${party.id}/contacts/${opened.account.memberId}?type=owner`,
                denied.token,
                denied.tenantId,
                { name: '（测试）拒绝改名' },
              ),
            ).toBe(denied.token === undefined ? 401 : 403);
            expect(
              await requestStatus(
                handle,
                'POST',
                `/company/parties/${party.id}/contacts/${opened.account.memberId}/reset-password?type=owner`,
                denied.token,
                denied.tenantId,
              ),
            ).toBe(denied.token === undefined ? 401 : 403);
          }

          // 停用成员关系（权限消失）仍 403；停用用户账号后令牌立即 401。
          const inactiveToken = await loginToken(handle.app, fixture.users.safetySupervisor.phone);
          const safetyStaff = await db.query<{ id: string }>(
            `SELECT id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
            [tenantA.tenantId, fixture.users.safetySupervisor.id],
          );
          await db.query(`UPDATE tenant_members SET is_active = FALSE WHERE id = $1`, [
            safetyStaff.rows[0]?.id,
          ]);
          expect(
            await requestStatus(handle, 'POST', `/company/parties/${party.id}/contacts?type=owner`, inactiveToken, tenantA.tenantId, {
              name: '（测试）停用用户开户',
              phone: nextUniqueTestPhone(),
            }),
          ).toBe(403);
          await db.query(`UPDATE users SET is_active = FALSE WHERE id = $1`, [
            fixture.users.safetySupervisor.id,
          ]);
          expect(
            await requestStatus(handle, 'POST', `/company/parties/${party.id}/contacts?type=owner`, inactiveToken, tenantA.tenantId, {
              name: '（测试）停用账号开户',
              phone: nextUniqueTestPhone(),
            }),
          ).toBe(401);

          // 停用联系人后编辑/重置 409，且不写任何凭据。
          await db.query(`UPDATE tenant_members SET is_active = FALSE WHERE id = $1`, [
            opened.account.memberId,
          ]);
          const inactiveEdit = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${party.id}/contacts/${opened.account.memberId}?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { name: '（测试）停用后改名' },
          });
          expect(inactiveEdit.statusCode).toBe(409);
          const inactiveReset = await handle.app.inject({
            method: 'POST',
            url: `/company/parties/${party.id}/contacts/${opened.account.memberId}/reset-password?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
          });
          expect(inactiveReset.statusCode).toBe(409);

          // 停用单位：联系人本身仍启用，也不能编辑或重置。
          const disabledParty = await createParty(db, tScope(tenantA.tenantId), {
            type: 'owner',
            name: '（测试）停用单位',
          });
          const disabledAccount = await openContact(
            handle,
            adminToken,
            tenantA.tenantId,
            disabledParty.id,
            'owner',
            { name: '（测试）停用单位联系人', phone: nextUniqueTestPhone() },
          );
          await db.query(`UPDATE parties SET is_active = FALSE WHERE id = $1`, [disabledParty.id]);
          const partyDisabledEdit = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${disabledParty.id}/contacts/${disabledAccount.account.memberId}?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { name: '（测试）停用单位改名' },
          });
          expect(partyDisabledEdit.statusCode).toBe(409);
          const partyDisabledReset = await handle.app.inject({
            method: 'POST',
            url: `/company/parties/${disabledParty.id}/contacts/${disabledAccount.account.memberId}/reset-password?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
          });
          expect(partyDisabledReset.statusCode).toBe(409);
          const partyDisabledOpen = await handle.app.inject({
            method: 'POST',
            url: `/company/parties/${disabledParty.id}/contacts?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { name: '（测试）停用单位新开户', phone: nextUniqueTestPhone() },
          });
          expect(partyDisabledOpen.statusCode).toBe(409);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it('全局账号停用但联系人关系启用时，改名返回 ACCOUNT_DISABLED', async () => {
      await withAccountsApp(database, 'global_account_disabled', async ({ db, handle, fixture }) => {
        const { tenantId, ownerPhone } = fixture.tenantA;
        const token = await loginToken(handle.app, ownerPhone);
        const party = await createParty(db, tScope(tenantId), {
          type: 'owner',
          name: '（测试）全局账号停用单位',
        });
        const name = '（测试）全局账号停用联系人';
        const phone = nextUniqueTestPhone();
        const { account } = await openContact(handle, token, tenantId, party.id, 'owner', { name, phone });
        await db.query('UPDATE users SET is_active = FALSE WHERE phone = $1', [phone]);

        const response = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${party.id}/contacts/${account.memberId}?type=owner`,
          headers: headers(token, tenantId),
          payload: { name: '（测试）全局账号停用后改名' },
        });
        expect(response.statusCode).toBe(409);
        const body = response.json<{ code: string; message: string }>();
        expect(body.code).toBe('ACCOUNT_DISABLED');
        expect(body.message).toBe('该联系人当前不可用');

        const { rows } = await db.query<{
          display_name: string;
          user_active: boolean;
          member_active: boolean;
        }>(
          `SELECT u.display_name, u.is_active AS user_active, m.is_active AS member_active
           FROM tenant_members m JOIN users u ON u.id = m.user_id
           WHERE m.tenant_id = $1 AND m.id = $2`,
          [tenantId, account.memberId],
        );
        expect(rows).toEqual([{ display_name: name, user_active: false, member_active: true }]);
      });
    });

  it(
      '联系电话 5–20 位且至少含 1 位数字：开户/改号/首联系人三处边界一致（#339）',
      async () => {
        await withAccountsApp(database, 'phone', async ({ db, handle, fixture }) => {
          const { tenantA } = fixture;
          const adminToken = await loginToken(handle.app, tenantA.ownerPhone);
          const authorityParty = await createParty(db, tScope(tenantA.tenantId), {
            type: 'authority',
            name: '（测试）电话边界主管部门',
          });

          const twenty = (): string => {
            const base = nextUniqueTestPhone();
            const extra = String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0');
            return `${base}${extra}`.padEnd(20, '0').slice(0, 20);
          };

          const badPhones = ['1'.repeat(21), '1234', '+-()()', '199 0000', '199****0000', 'abc123'];
          for (const badPhone of badPhones) {
            const opened = await handle.app.inject({
              method: 'POST',
              url: `/company/parties/${authorityParty.id}/contacts?type=authority`,
              headers: headers(adminToken, tenantA.tenantId),
              payload: { name: '（测试）电话边界', phone: badPhone },
            });
            expect(opened.statusCode).toBe(400);
            expect(opened.json<{ code: string }>().code).toBe('INVALID_REQUEST');

            const firstContact = await handle.app.inject({
              method: 'POST',
              url: '/company/parties',
              headers: headers(adminToken, tenantA.tenantId),
              payload: {
                type: 'authority',
                name: '（测试）电话边界首联系人',
                firstContact: { name: '（测试）电话边界', phone: badPhone },
              },
            });
            expect(firstContact.statusCode).toBe(400);
          }

          // 20 位有效：开户 → 改号。
          const twentyPhone = twenty();
          expect(twentyPhone).toHaveLength(20);
          const opened = await openContact(
            handle,
            adminToken,
            tenantA.tenantId,
            authorityParty.id,
            'authority',
            { name: '（测试）电话边界联系人', phone: twentyPhone },
          );
          expect(opened.account.phoneMasked).toBe(redactPhone(twentyPhone));

          for (const badPhone of badPhones) {
            const patched = await handle.app.inject({
              method: 'PATCH',
              url: `/company/parties/${authorityParty.id}/contacts/${opened.account.memberId}?type=authority`,
              headers: headers(adminToken, tenantA.tenantId),
              payload: { phone: badPhone },
            });
            expect(patched.statusCode).toBe(400);
          }

          const nextTwenty = twenty();
          const patched = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${authorityParty.id}/contacts/${opened.account.memberId}?type=authority`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { phone: nextTwenty },
          });
          expect(patched.statusCode).toBe(200);
          expect(patched.json<{ account: AccountBody }>().account.phoneMasked).toBe(
            redactPhone(nextTwenty),
          );

          // 首联系人 20 位有效：单位与账号同一事务创建。
          const firstPhone = twenty();
          const created = await createPartyWithFirstContact(
            handle,
            adminToken,
            tenantA.tenantId,
            {
              type: 'owner',
              name: '（测试）电话边界建设单位',
              creditCode: VALID_CREDIT_CODE,
              firstContact: { name: '（测试）电话边界首联系人', phone: firstPhone },
            },
          );
          expect(created.account.phoneMasked).toBe(redactPhone(firstPhone));
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '联系人启停/软删：归属核对、幂等、会话吊销、单位停用与双向权限',
      async () => {
        await withAccountsApp(database, 'state', async ({ db, handle, fixture }) => {
          const { tenantA, tenantB } = fixture;
          const adminToken = await loginToken(handle.app, tenantA.ownerPhone);
          const otherTenantToken = await loginToken(handle.app, fixture.users.otherTenantAdmin.phone);
          const plainUserToken = await loginToken(handle.app, fixture.users.plainUser.phone);

          const party = await createParty(db, tScope(tenantA.tenantId), {
            type: 'owner',
            name: '（测试）联系人状态单位',
          });
          await linkPartyToProject(db, pScope(tenantA.tenantId, tenantA.projectAId), party.id);
          const otherParty = await createParty(db, tScope(tenantA.tenantId), {
            type: 'owner',
            name: '（测试）联系人状态他单位',
          });
          const phone = nextUniqueTestPhone();
          const opened = await openContact(handle, adminToken, tenantA.tenantId, party.id, 'owner', {
            name: '（测试）状态联系人',
            phone,
            projectIds: [tenantA.projectAId],
            partyAccess: 1,
          });
          const memberId = opened.account.memberId;
          const login = await loginWithPassword(handle, phone, opened.temporaryPassword);
          const sessionToken = await changeForcedPassword(
            handle,
            login.token,
            opened.temporaryPassword,
          );
          expect(await requestStatus(handle, 'GET', '/auth/me', sessionToken)).toBe(200);

          const userRow = await db.query<{ user_id: string; token_version: number }>(
            `SELECT m.user_id, u.token_version
             FROM tenant_members m INNER JOIN users u ON u.id = m.user_id
             WHERE m.id = $1`,
            [memberId],
          );
          const userId = userRow.rows[0]?.user_id ?? '';
          const tokenVersionBefore = userRow.rows[0]?.token_version ?? -1;

          // 参数校验：缺/非法/重复 type 与多余字段均 400，先于查库。
          for (const url of [
            `/company/parties/${party.id}/contacts/${memberId}/status`,
            `/company/parties/${party.id}/contacts/${memberId}/status?type=boss`,
            `/company/parties/${party.id}/contacts/${memberId}/status?type=owner&type=owner`,
          ]) {
            const response = await handle.app.inject({
              method: 'PATCH',
              url,
              headers: headers(adminToken, tenantA.tenantId),
              payload: { isActive: false },
            });
            expect(response.statusCode).toBe(400);
          }
          const extraField = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${party.id}/contacts/${memberId}/status?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { isActive: false, memberId: '（测试）多余字段' },
          });
          expect(extraField.statusCode).toBe(400);

          // 停用：真实状态转换，旧会话立即 401，版本只加一次。
          const off = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${party.id}/contacts/${memberId}/status?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { isActive: false },
          });
          expect(off.statusCode).toBe(200);
          const offBody = off.json<{ account: AccountBody }>();
          expect(offBody.account.isActive).toBe(false);
          expect(offBody.account.phoneMasked).toBe(redactPhone(phone));
          expect(JSON.stringify(offBody)).not.toContain(phone);
          expect(JSON.stringify(offBody)).not.toContain('temporaryPassword');
          expect(await requestStatus(handle, 'GET', '/auth/me', sessionToken)).toBe(401);

          const afterOff = await db.query<{ token_version: number }>(
            `SELECT token_version FROM users WHERE id = $1`,
            [userId],
          );
          expect(afterOff.rows[0]?.token_version).toBe(tokenVersionBefore + 1);

          // 重复停用幂等 200 且不再吊销/递增。
          const offAgain = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${party.id}/contacts/${memberId}/status?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { isActive: false },
          });
          expect(offAgain.statusCode).toBe(200);
          expect(offAgain.json<{ account: AccountBody }>().account.isActive).toBe(false);
          const afterOffAgain = await db.query<{ token_version: number }>(
            `SELECT token_version FROM users WHERE id = $1`,
            [userId],
          );
          expect(afterOffAgain.rows[0]?.token_version).toBe(tokenVersionBefore + 1);

          // 启用：真实转换再 +1；会话可重新登录。
          const on = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${party.id}/contacts/${memberId}/status?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { isActive: true },
          });
          expect(on.statusCode).toBe(200);
          expect(on.json<{ account: AccountBody }>().account.isActive).toBe(true);
          const afterOn = await db.query<{ token_version: number }>(
            `SELECT token_version FROM users WHERE id = $1`,
            [userId],
          );
          expect(afterOn.rows[0]?.token_version).toBe(tokenVersionBefore + 2);
          const relogin = await loginWithPassword(handle, phone, NEW_PASSWORD);
          expect(relogin.mustChangePassword).toBe(false);

          const onAgain = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${party.id}/contacts/${memberId}/status?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { isActive: true },
          });
          expect(onAgain.statusCode).toBe(200);
          const afterOnAgain = await db.query<{ token_version: number }>(
            `SELECT token_version FROM users WHERE id = $1`,
            [userId],
          );
          expect(afterOnAgain.rows[0]?.token_version).toBe(tokenVersionBefore + 2);

          // 归属核对：错单位 / 错类型 / 他公司 / 员工 / 未登录。
          const wrongParty = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${otherParty.id}/contacts/${memberId}/status?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { isActive: false },
          });
          expect(wrongParty.statusCode).toBe(404);
          expect(wrongParty.json<{ message: string }>().message).toBe('联系人不存在');

          const wrongType = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${party.id}/contacts/${memberId}/status?type=authority`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { isActive: false },
          });
          expect(wrongType.statusCode).toBe(404);

          const crossTenant = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${party.id}/contacts/${memberId}/status?type=owner`,
            headers: headers(otherTenantToken, tenantB.tenantId),
            payload: { isActive: false },
          });
          expect(crossTenant.statusCode).toBe(404);

          expect(
            await requestStatus(
              handle,
              'PATCH',
              `/company/parties/${party.id}/contacts/${memberId}/status?type=owner`,
              plainUserToken,
              tenantA.tenantId,
              { isActive: false },
            ),
          ).toBe(403);
          expect(
            await requestStatus(
              handle,
              'PATCH',
              `/company/parties/${party.id}/contacts/${memberId}/status?type=owner`,
              undefined,
              undefined,
              { isActive: false },
            ),
          ).toBe(401);
          expect(
            await requestStatus(
              handle,
              'DELETE',
              `/company/parties/${party.id}/contacts/${memberId}?type=owner`,
              plainUserToken,
              tenantA.tenantId,
            ),
          ).toBe(403);
          expect(
            await requestStatus(
              handle,
              'DELETE',
              `/company/parties/${party.id}/contacts/${memberId}?type=owner`,
              undefined,
              undefined,
            ),
          ).toBe(401);

          // 单位已停用时启用联系人 → 409「该联系人当前不可用」。
          const disabledParty = await createParty(db, tScope(tenantA.tenantId), {
            type: 'owner',
            name: '（测试）联系人状态停用单位',
          });
          const disabled = await openContact(
            handle,
            adminToken,
            tenantA.tenantId,
            disabledParty.id,
            'owner',
            { name: '（测试）停用单位联系人', phone: nextUniqueTestPhone() },
          );
          await db.query(
            `UPDATE tenant_members SET is_active = FALSE WHERE id = $1`,
            [disabled.account.memberId],
          );
          await db.query(`UPDATE parties SET is_active = FALSE WHERE id = $1`, [
            disabledParty.id,
          ]);
          const enableInactiveParty = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${disabledParty.id}/contacts/${disabled.account.memberId}/status?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { isActive: true },
          });
          expect(enableInactiveParty.statusCode).toBe(409);
          expect(enableInactiveParty.json<{ code: string; message: string }>()).toMatchObject({
            code: 'ACCOUNT_DISABLED',
            message: '该联系人当前不可用',
          });

          // 软删：204、旧会话 401、重复删除 404、已软删启停 404。
          const deleteLogin = await loginWithPassword(handle, phone, NEW_PASSWORD);
          const deleteToken = deleteLogin.token;
          expect(await requestStatus(handle, 'GET', '/auth/me', deleteToken)).toBe(200);
          const deleted = await handle.app.inject({
            method: 'DELETE',
            url: `/company/parties/${party.id}/contacts/${memberId}?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
          });
          expect(deleted.statusCode).toBe(204);
          expect(deleted.body).toBe('');
          expect(await requestStatus(handle, 'GET', '/auth/me', deleteToken)).toBe(401);
          const deletedRow = await db.query<{ deleted_at: Date | null; is_active: boolean }>(
            `SELECT deleted_at, is_active FROM tenant_members WHERE id = $1`,
            [memberId],
          );
          expect(deletedRow.rows[0]?.deleted_at).not.toBeNull();
          expect(deletedRow.rows[0]?.is_active).toBe(false);

          const deleteAgain = await handle.app.inject({
            method: 'DELETE',
            url: `/company/parties/${party.id}/contacts/${memberId}?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
          });
          expect(deleteAgain.statusCode).toBe(404);
          const statusDeleted = await handle.app.inject({
            method: 'PATCH',
            url: `/company/parties/${party.id}/contacts/${memberId}/status?type=owner`,
            headers: headers(adminToken, tenantA.tenantId),
            payload: { isActive: true },
          });
          expect(statusDeleted.statusCode).toBe(404);

          // 删除接口的 type 校验同样先于查库。
          for (const url of [
            `/company/parties/${party.id}/contacts/${memberId}`,
            `/company/parties/${party.id}/contacts/${memberId}?type=boss`,
            `/company/parties/${party.id}/contacts/${memberId}?type=owner&type=owner`,
          ]) {
            const response = await handle.app.inject({
              method: 'DELETE',
              url,
              headers: headers(adminToken, tenantA.tenantId),
            });
            expect(response.statusCode).toBe(400);
          }
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});