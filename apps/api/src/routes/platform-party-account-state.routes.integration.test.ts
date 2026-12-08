/**
 * F-90-3 平台越租户启停与软删参建单位及其联系人 API 集成用例。
 *
 * 覆盖：平台管理员（无任何公司成员关系）在显式 `tenantId` 下——联系人停用/启用
 * （旧令牌立即 401、再登录被现有门闸拒绝、`token_version` 只对真实转换 +1、重复操作不递增、
 * 启用不复活旧令牌、同单位其他联系人零影响）；联系人软删（`deleted_at`、404、会话吊销、
 * 名册 `accountStatus` 与 F-97-7 同口径、重复删除 404）；单位停用/启用（级联停用联系人及
 * 项目成员、启用只恢复单位本身）与单位软删（三类 409 文案 + 204 + 名册不再返回）；
 * `tenantId` 缺失/非 UUID 400；带他公司 `X-Tenant-Id` 也只作用于 `tenantId` 指定公司；
 * 错租户/错单位/错类型 404 且失败前后单位、成员、项目关系、会话、工人零变化；
 * 停用目标公司 404；body 多余字段 400；权限矩阵（未登录 401、公司管理员/外部联系人/
 * 普通员工 403、纯平台管理员成功）；响应与日志不含明文手机号、口令或口令摘要。
 *
 * 初始化（建 schema、迁移、`app.ready()`）由测试清理助手包裹，失败也清理 schema
 * （issue#371 第 7 条）；失败路径比较失败前后完整快照（issue#371 第 6 条）。
 * 本机没有测试库时由 `registerDatabaseSuite` 明确跳过，不在用例里写 skip。
 */

import { randomUUID } from 'node:crypto';

import { redactPhone } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import type { AppHandle } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { createConstructionWorker } from '../data/construction-workers.ts';
import type { Db } from '../data/db.ts';
import { addProjectMember } from '../data/project-members.ts';
import { createParty, linkPartyToProject } from '../data/parties.ts';
import { addTenantMember } from '../data/tenant-members.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import type { PartyType } from '../data/types.ts';
import { createUser } from '../data/users.ts';
import { type DatabaseSuite, registerDatabaseSuite } from '../db/test-support.ts';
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
import {
  expectRouteError,
  partyAccountWriteSnapshot,
  withPartyAccountApp,
} from './platform-party-account-edit.test-support.ts';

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

const VALID_CREDIT_CODE = '91350100MA0000000X';
const TAG = '（测试）F90-3';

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
  await withPartyAccountApp(database, suffix, BASE_ENV, async ({ app, db, logs }) => {
    const fixture = await seedAccessFixture(db);
    await run({ app, appDb: db, fixture, logs });
  });
}

function authHeaders(token?: string, tenantId?: string): Record<string, string> {
  const headers: Record<string, string> = {};
  if (token !== undefined) {
    headers.authorization = `Bearer ${token}`;
  }
  if (tenantId !== undefined) {
    headers['x-tenant-id'] = tenantId;
  }
  return headers;
}

interface RequestOptions {
  readonly token?: string;
  readonly tenantHeader?: string;
  readonly extraHeaders?: Record<string, string>;
  readonly payload?: Record<string, unknown>;
}

async function inject(
  h: Harness,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  options: RequestOptions = {},
) {
  const headers = {
    ...authHeaders(options.token, options.tenantHeader),
    ...options.extraHeaders,
  };
  return h.app.inject({
    method,
    url,
    ...(Object.keys(headers).length === 0 ? {} : { headers }),
    ...(options.payload === undefined ? {} : { payload: options.payload }),
  });
}

interface TargetQuery {
  readonly type?: string;
  readonly tenantId?: string;
}

function queryString(query: TargetQuery): string {
  const params = new URLSearchParams();
  if (query.type !== undefined) {
    params.set('type', query.type);
  }
  if (query.tenantId !== undefined) {
    params.set('tenantId', query.tenantId);
  }
  return params.toString();
}

function partyStatusUrl(partyId: string, query: TargetQuery = {}): string {
  return `/platform/parties/${partyId}/status?${queryString(query)}`;
}

function partyUrl(partyId: string, query: TargetQuery = {}): string {
  return `/platform/parties/${partyId}?${queryString(query)}`;
}

function contactStatusUrl(partyId: string, memberId: string, query: TargetQuery = {}): string {
  return `/platform/parties/${partyId}/contacts/${memberId}/status?${queryString(query)}`;
}

function contactUrl(partyId: string, memberId: string, query: TargetQuery = {}): string {
  return `/platform/parties/${partyId}/contacts/${memberId}?${queryString(query)}`;
}

function rosterUrl(query: TargetQuery & { readonly name?: string } = {}): string {
  const params = new URLSearchParams(queryString(query));
  if (query.name !== undefined) {
    params.set('name', query.name);
  }
  return `/platform/party-accounts?${params.toString()}`;
}

interface ErrorBody {
  readonly code: string;
  readonly message: string;
}

interface AccountBody {
  readonly memberId: string;
  readonly name: string;
  readonly phoneMasked: string | null;
  readonly isActive: boolean;
  readonly partyAccess: number | null;
  readonly projectIds: readonly string[];
  readonly accountStatus: 'opened';
}

interface PartyBody {
  readonly id: string;
  readonly tenantId: string;
  readonly type: string;
  readonly name: string;
  readonly isActive: boolean;
  readonly contactPhone: string | null;
  readonly projectIds: readonly string[];
  readonly accountStatus: 'opened' | 'unopened';
}

interface RosterBody {
  readonly items: ReadonlyArray<{
    readonly id: string;
    readonly tenantId: string;
    readonly name: string;
    readonly isActive: boolean;
    readonly accountStatus: 'opened' | 'unopened';
  }>;
  readonly total: number;
}

interface ContactFixture {
  readonly userId: string;
  readonly phone: string;
  readonly memberId: string;
}

async function createExternalContact(
  db: Db,
  tenantId: string,
  partyId: string,
  displayName: string,
  options?: { readonly isActive?: boolean },
): Promise<ContactFixture> {
  const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
  const user = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName,
    passwordHash,
  });
  const member = await addTenantMember(db, tScope(tenantId), {
    userId: user.id,
    kind: 'external',
    partyId,
    isActive: options?.isActive,
  });
  return { userId: user.id, phone: user.phone, memberId: member.id };
}

async function createPartyRecord(
  db: Db,
  tenantId: string,
  type: PartyType,
  name: string,
  contactPhone: string | null = null,
): Promise<{ id: string }> {
  const party = await createParty(db, tScope(tenantId), {
    type,
    name,
    creditCode: type === 'owner' ? VALID_CREDIT_CODE : null,
    contactPhone,
  });
  return { id: party.id };
}

async function seedHistoricalDeletedParty(h: Harness) {
  const { tenantId, projectAId } = h.fixture.tenantA;
  const party = await createPartyRecord(h.appDb, tenantId, 'contractor', `${TAG}-历史软删单位`);
  const contact = await createExternalContact(h.appDb, tenantId, party.id, `${TAG}-历史联系人`);
  const projectScope = pScope(tenantId, projectAId);
  await linkPartyToProject(h.appDb, projectScope, party.id);
  const projectMember = await addProjectMember(h.appDb, projectScope, {
    tenantMemberId: contact.memberId, position: 'external',
  });
  const contactToken = await loginToken(h.app, contact.phone);
  // 直接造历史数据，现行单位软删入口会拒绝仍有未软删联系人的单位。
  await h.appDb.query(
    'UPDATE parties SET is_active = FALSE, deleted_at = NOW() WHERE tenant_id = $1 AND id = $2',
    [tenantId, party.id],
  );
  return { party, contact, projectMember, contactToken };
}

async function count(
  db: Db,
  sql: string,
  params: readonly unknown[] = [],
): Promise<number> {
  const result = await db.query<{ count: number }>(sql, params);
  return result.rows[0]?.count ?? -1;
}

interface SessionState {
  readonly tokenVersion: number;
  readonly revoked: readonly boolean[];
}

async function sessionState(db: Db, userId: string): Promise<SessionState> {
  const user = await db.query<{ token_version: number }>(
    `SELECT token_version FROM users WHERE id = $1`,
    [userId],
  );
  const sessions = await db.query<{ revoked_at: Date | null }>(
    `SELECT revoked_at FROM auth_sessions WHERE user_id = $1 ORDER BY created_at, id`,
    [userId],
  );
  return {
    tokenVersion: user.rows[0]?.token_version ?? -1,
    revoked: sessions.rows.map((row) => row.revoked_at !== null),
  };
}

interface PartyStateSnapshot {
  readonly party: { readonly is_active: boolean; readonly deleted_at: Date | null };
  readonly members: ReadonlyArray<{
    readonly id: string;
    readonly user_id: string;
    readonly is_active: boolean;
    readonly deleted_at: Date | null;
  }>;
  readonly projectMembers: ReadonlyArray<{
    readonly id: string;
    readonly tenant_member_id: string;
    readonly project_id: string;
    readonly position: string;
    readonly role_id: string;
    readonly is_active: boolean;
  }>;
  readonly projectLinks: readonly string[];
  readonly workers: number;
  readonly sessions: ReadonlyArray<{ readonly userId: string; readonly state: SessionState }>;
}

async function partyProjectIds(db: Db, tenantId: string, partyId: string): Promise<string[]> {
  const result = await db.query<{ project_id: string }>(
    `SELECT project_id FROM project_parties WHERE tenant_id = $1 AND party_id = $2 ORDER BY project_id`,
    [tenantId, partyId],
  );
  return result.rows.map((row) => row.project_id);
}

/** 失败路径的完整快照：单位、成员、成员用户与会话、项目关系、工人引用一起比较。 */
async function partyStateSnapshot(
  db: Db,
  tenantId: string,
  partyId: string,
): Promise<PartyStateSnapshot> {
  const party = await db.query<{ is_active: boolean; deleted_at: Date | null }>(
    `SELECT is_active, deleted_at FROM parties WHERE tenant_id = $1 AND id = $2`,
    [tenantId, partyId],
  );
  expect(party.rows).toHaveLength(1);
  const members = await db.query<{
    id: string;
    user_id: string;
    is_active: boolean;
    deleted_at: Date | null;
  }>(
    `SELECT id, user_id, is_active, deleted_at FROM tenant_members
     WHERE tenant_id = $1 AND party_id = $2 ORDER BY id`,
    [tenantId, partyId],
  );
  const projectMembers = await db.query<PartyStateSnapshot['projectMembers'][number]>(
    `SELECT id, tenant_member_id, project_id, position, role_id, is_active FROM project_members
     WHERE tenant_id = $1 AND party_id = $2 ORDER BY id`,
    [tenantId, partyId],
  );
  const sessions: Array<{ userId: string; state: SessionState }> = [];
  for (const member of members.rows) {
    sessions.push({ userId: member.user_id, state: await sessionState(db, member.user_id) });
  }
  return {
    party: party.rows[0]!,
    members: members.rows,
    projectMembers: projectMembers.rows,
    projectLinks: await partyProjectIds(db, tenantId, partyId),
    workers: await count(
      db,
      `SELECT count(*)::int AS count FROM construction_workers WHERE tenant_id = $1 AND party_id = $2`,
      [tenantId, partyId],
    ),
    sessions,
  };
}

async function passwordHashLeak(text: string): Promise<boolean> {
  return /\$argon2|\$2[abxy]\$|password_hash|passwordHash/iu.test(text);
}

async function loginAttempt(h: Harness, phone: string) {
  return h.app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { phone, password: ACCESS_TEST_PASSWORD },
  });
}

async function loginTwice(h: Harness, phone: string): Promise<readonly string[]> {
  return [await loginToken(h.app, phone), await loginToken(h.app, phone)];
}

async function expectUnauthenticated(h: Harness, token: string): Promise<void> {
  const response = await h.app.inject({
    method: 'GET',
    url: '/auth/me',
    headers: authHeaders(token),
  });
  expect(response.statusCode).toBe(401);
}

async function expectAuthenticated(h: Harness, token: string): Promise<void> {
  const response = await h.app.inject({
    method: 'GET',
    url: '/auth/me',
    headers: authHeaders(token),
  });
  expect(response.statusCode).toBe(200);
}

describe('F-90-3 平台越租户启停、软删参建单位与联系人', () => {
  registerDatabaseSuite('平台参建单位与联系人状态接口', (database: DatabaseSuite) => {
    it('联系人停用/启用：旧令牌 401、再登录失败、版本只对真实转换 +1、同单位他人零影响', async () => {
      await withHarness(database, 'contact_state', async (h) => {
        const { tenantId, projectAId } = h.fixture.tenantA;
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const party = await createPartyRecord(
          h.appDb,
          tenantId,
          'contractor',
          `${TAG}-联系人状态单位`,
        );
        await linkPartyToProject(h.appDb, pScope(tenantId, projectAId), party.id);

        const first = await createExternalContact(
          h.appDb,
          tenantId,
          party.id,
          `${TAG}-联系人甲`,
        );
        const second = await createExternalContact(
          h.appDb,
          tenantId,
          party.id,
          `${TAG}-联系人乙`,
        );
        for (const contact of [first, second]) {
          await addProjectMember(h.appDb, pScope(tenantId, projectAId), {
            tenantMemberId: contact.memberId,
            position: 'external',
          });
        }
        const firstTokens = await loginTwice(h, first.phone);
        const secondTokens = await loginTwice(h, second.phone);
        const firstBefore = await sessionState(h.appDb, first.userId);
        const secondBefore = await sessionState(h.appDb, second.userId);
        expect(firstBefore.revoked).toEqual([false, false]);

        // 停用：响应用 presentAccount（电话脱敏），旧令牌立即 401，再登录被现有门闸拒绝。
        const off = await inject(h, 'PATCH', contactStatusUrl(party.id, first.memberId, {
          type: 'contractor',
          tenantId,
        }), { token, payload: { isActive: false } });
        expect(off.statusCode).toBe(200);
        const offBody = off.json<{ account: AccountBody }>();
        expect(offBody.account.memberId).toBe(first.memberId);
        expect(offBody.account.isActive).toBe(false);
        expect(offBody.account.phoneMasked).toBe(redactPhone(first.phone));
        expect(off.body).not.toContain(first.phone);
        expect(off.body).not.toContain('temporaryPassword');
        expect(await passwordHashLeak(off.body)).toBe(false);
        for (const issued of firstTokens) {
          await expectUnauthenticated(h, issued);
        }
        const blocked = await loginAttempt(h, first.phone);
        expect(blocked.statusCode).toBe(403);
        expect(blocked.json<ErrorBody>().code).toBe('NO_WORKSPACE');

        const firstAfterOff = await sessionState(h.appDb, first.userId);
        expect(firstAfterOff.tokenVersion).toBe(firstBefore.tokenVersion + 1);
        expect(firstAfterOff.revoked).toEqual([true, true]);
        const firstMemberOff = await h.appDb.query<{ is_active: boolean }>(
          `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
          [tenantId, first.memberId],
        );
        expect(firstMemberOff.rows[0]?.is_active).toBe(false);
        const firstProjectOff = await h.appDb.query<{ is_active: boolean }>(
          `SELECT is_active FROM project_members
           WHERE tenant_id = $1 AND tenant_member_id = $2`,
          [tenantId, first.memberId],
        );
        expect(firstProjectOff.rows[0]?.is_active).toBe(false);

        // 同一单位的另一个人完全不受影响：版本、会话、成员与项目岗位都保持。
        expect(await sessionState(h.appDb, second.userId)).toEqual(secondBefore);
        for (const issued of secondTokens) {
          await expectAuthenticated(h, issued);
        }
        const secondMemberOff = await h.appDb.query<{ is_active: boolean }>(
          `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
          [tenantId, second.memberId],
        );
        expect(secondMemberOff.rows[0]?.is_active).toBe(true);
        const secondProjectOff = await h.appDb.query<{ is_active: boolean }>(
          `SELECT is_active FROM project_members
           WHERE tenant_id = $1 AND tenant_member_id = $2`,
          [tenantId, second.memberId],
        );
        expect(secondProjectOff.rows[0]?.is_active).toBe(true);

        // 重复停用不是真实转换：仍 200，但不吊销、不递增版本。
        const offAgain = await inject(h, 'PATCH', contactStatusUrl(party.id, first.memberId, {
          type: 'contractor',
          tenantId,
        }), { token, payload: { isActive: false } });
        expect(offAgain.statusCode).toBe(200);
        expect(offAgain.json<{ account: AccountBody }>().account.isActive).toBe(false);
        expect((await sessionState(h.appDb, first.userId)).tokenVersion).toBe(
          firstBefore.tokenVersion + 1,
        );

        // 启用：只恢复关系本身（不恢复已撤项目岗位），旧令牌仍 401，重新登录可成功。
        const on = await inject(h, 'PATCH', contactStatusUrl(party.id, first.memberId, {
          type: 'contractor',
          tenantId,
        }), { token, payload: { isActive: true } });
        expect(on.statusCode).toBe(200);
        expect(on.json<{ account: AccountBody }>().account.isActive).toBe(true);
        expect((await sessionState(h.appDb, first.userId)).tokenVersion).toBe(
          firstBefore.tokenVersion + 2,
        );
        for (const issued of firstTokens) {
          await expectUnauthenticated(h, issued);
        }
        const firstProjectAfterEnable = await h.appDb.query<{ is_active: boolean }>(
          `SELECT is_active FROM project_members
           WHERE tenant_id = $1 AND tenant_member_id = $2`,
          [tenantId, first.memberId],
        );
        expect(firstProjectAfterEnable.rows[0]?.is_active).toBe(false);
        const relogin = await loginAttempt(h, first.phone);
        expect(relogin.statusCode).toBe(200);
        const reloginToken = relogin.json<{ token: string }>().token;
        await expectAuthenticated(h, reloginToken);
        expect(await sessionState(h.appDb, second.userId)).toEqual(secondBefore);

        // 重复启用同样不递增版本。
        const beforeOnAgain = await partyStateSnapshot(h.appDb, tenantId, party.id);
        const onAgain = await inject(h, 'PATCH', contactStatusUrl(party.id, first.memberId, {
          type: 'contractor',
          tenantId,
        }), { token, payload: { isActive: true } });
        expect(onAgain.statusCode).toBe(200);
        expect(onAgain.json<{ account: AccountBody }>().account.isActive).toBe(true);
        expect(await partyStateSnapshot(h.appDb, tenantId, party.id)).toEqual(beforeOnAgain);
        expect((await sessionState(h.appDb, first.userId)).tokenVersion).toBe(
          firstBefore.tokenVersion + 2,
        );
        const freshToken = await loginToken(h.app, first.phone);
        expect(freshToken).not.toBe(reloginToken);
        const freshMe = await h.app.inject({
          method: 'GET', url: '/auth/me', headers: authHeaders(freshToken),
        });
        expect(freshMe.statusCode).toBe(200);
        const workspace = freshMe.json<{ tenants: { tenantId: string }[]; projects: unknown[] }>();
        expect(workspace.tenants.map((tenant) => tenant.tenantId)).toEqual([tenantId]);
        expect(workspace.projects).toEqual([]);
        expect(await sessionState(h.appDb, first.userId)).toEqual({
          tokenVersion: firstBefore.tokenVersion + 2,
          revoked: [true, true, false, false],
        });

        // 归属核对：错单位 / 错类型 / 他公司单位一律 404，且零变更。
        const otherParty = await createPartyRecord(
          h.appDb,
          tenantId,
          'contractor',
          `${TAG}-联系人状态他单位`,
        );
        const crossSnapshot = await partyStateSnapshot(h.appDb, tenantId, otherParty.id);
        const contactsSnapshot = await partyStateSnapshot(h.appDb, tenantId, party.id);
        const wrongParty = await inject(h, 'PATCH', contactStatusUrl(
          otherParty.id,
          first.memberId,
          { type: 'contractor', tenantId },
        ), { token, payload: { isActive: false } });
        expect(wrongParty.statusCode).toBe(404);
        expect(wrongParty.json<ErrorBody>().message).toBe('联系人不存在');
        expect(await partyStateSnapshot(h.appDb, tenantId, otherParty.id)).toEqual(crossSnapshot);
        expect(await partyStateSnapshot(h.appDb, tenantId, party.id)).toEqual(contactsSnapshot);
        const wrongType = await inject(h, 'PATCH', contactStatusUrl(
          party.id,
          first.memberId,
          { type: 'owner', tenantId },
        ), { token, payload: { isActive: false } });
        expect(wrongType.statusCode).toBe(404);
        expect(await partyStateSnapshot(h.appDb, tenantId, otherParty.id)).toEqual(crossSnapshot);
        expect(await partyStateSnapshot(h.appDb, tenantId, party.id)).toEqual(contactsSnapshot);
        const firstStillActive = await h.appDb.query<{ is_active: boolean }>(
          `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
          [tenantId, first.memberId],
        );
        expect(firstStillActive.rows[0]?.is_active).toBe(true);

        const crossPartyB = await createPartyRecord(
          h.appDb,
          h.fixture.tenantB.tenantId,
          'contractor',
          `${TAG}-他公司状态单位`,
        );
        const partyBSnapshot = await partyStateSnapshot(
          h.appDb,
          h.fixture.tenantB.tenantId,
          crossPartyB.id,
        );
        const crossTenant = await inject(h, 'PATCH', partyStatusUrl(crossPartyB.id, {
          type: 'contractor',
          tenantId,
        }), { token, payload: { isActive: false } });
        expect(crossTenant.statusCode).toBe(404);
        expect(
          await partyStateSnapshot(h.appDb, h.fixture.tenantB.tenantId, crossPartyB.id),
        ).toEqual(partyBSnapshot);

        // 响应与日志不含明文手机号、口令或口令摘要。
        const logText = h.logs.join('');
        expect(logText).not.toContain(first.phone);
        expect(logText).not.toContain(second.phone);
        expect(logText).not.toContain(ACCESS_TEST_PASSWORD);
        expect(await passwordHashLeak(logText)).toBe(false);
      });
    });

    it('联系人软删：deleted_at、404、会话吊销、名册规则与 F-97-7 一致、重复删除 404', async () => {
      await withHarness(database, 'contact_delete', async (h) => {
        const { tenantId, projectAId } = h.fixture.tenantA;
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const partyName = `${TAG}-联系人软删单位`;
        const party = await createPartyRecord(h.appDb, tenantId, 'owner', partyName);
        await linkPartyToProject(h.appDb, pScope(tenantId, projectAId), party.id);
        const first = await createExternalContact(h.appDb, tenantId, party.id, `${TAG}-软删甲`);
        const second = await createExternalContact(h.appDb, tenantId, party.id, `${TAG}-软删乙`);
        for (const contact of [first, second]) {
          await addProjectMember(h.appDb, pScope(tenantId, projectAId), {
            tenantMemberId: contact.memberId,
            position: 'external',
          });
        }
        const firstTokens = await loginTwice(h, first.phone);
        const secondTokens = await loginTwice(h, second.phone);
        const firstBefore = await sessionState(h.appDb, first.userId);
        const secondBefore = await sessionState(h.appDb, second.userId);
        const secondSnapshot = await partyStateSnapshot(h.appDb, tenantId, party.id);

        // 名册删除前：有未软删联系人。
        const rosterBefore = await inject(h, 'GET', rosterUrl({
          type: 'owner',
          tenantId,
          name: partyName,
        }), { token });
        expect(rosterBefore.statusCode).toBe(200);
        const rosterBeforeBody = rosterBefore.json<RosterBody>();
        expect(rosterBeforeBody.total).toBe(1);
        expect(rosterBeforeBody.items[0]?.accountStatus).toBe('opened');
        expect(rosterBeforeBody.items[0]?.id).toBe(party.id);
        expect(rosterBefore.body).not.toContain(first.phone);

        const deleted = await inject(h, 'DELETE', contactUrl(party.id, first.memberId, {
          type: 'owner',
          tenantId,
        }), { token });
        expect(deleted.statusCode).toBe(204);
        expect(deleted.body).toBe('');

        const deletedRow = await h.appDb.query<{
          is_active: boolean;
          deleted_at: Date | null;
        }>(
          `SELECT is_active, deleted_at FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
          [tenantId, first.memberId],
        );
        expect(deletedRow.rows).toHaveLength(1);
        expect(deletedRow.rows[0]?.is_active).toBe(false);
        expect(deletedRow.rows[0]?.deleted_at).not.toBeNull();
        const deletedProject = await h.appDb.query<{ is_active: boolean }>(
          `SELECT is_active FROM project_members
           WHERE tenant_id = $1 AND tenant_member_id = $2`,
          [tenantId, first.memberId],
        );
        expect(deletedProject.rows[0]?.is_active).toBe(false);

        const firstAfter = await sessionState(h.appDb, first.userId);
        expect(firstAfter.tokenVersion).toBe(firstBefore.tokenVersion + 1);
        expect(firstAfter.revoked).toEqual([true, true]);
        for (const issued of firstTokens) {
          await expectUnauthenticated(h, issued);
        }
        const blocked = await loginAttempt(h, first.phone);
        expect(blocked.statusCode).toBe(403);
        expect(blocked.json<ErrorBody>().code).toBe('NO_WORKSPACE');

        // 另一人零影响。
        expect(await sessionState(h.appDb, second.userId)).toEqual(secondBefore);
        for (const issued of secondTokens) {
          await expectAuthenticated(h, issued);
        }
        const secondMemberRow = await h.appDb.query<{ is_active: boolean; deleted_at: Date | null }>(
          `SELECT is_active, deleted_at FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
          [tenantId, second.memberId],
        );
        expect(secondMemberRow.rows).toHaveLength(1);
        expect(secondMemberRow.rows[0]?.is_active).toBe(true);
        expect(secondMemberRow.rows[0]?.deleted_at).toBeNull();
        expect(secondSnapshot.members).toHaveLength(2);
        const afterDelete = await partyStateSnapshot(h.appDb, tenantId, party.id);
        expect(afterDelete.party).toEqual(secondSnapshot.party);
        expect(afterDelete.projectLinks).toEqual(secondSnapshot.projectLinks);
        expect(afterDelete.members.filter((row) => row.id === second.memberId)).toEqual(
          secondSnapshot.members.filter((row) => row.id === second.memberId),
        );
        const secondPositions = secondSnapshot.projectMembers.filter((row) => row.tenant_member_id === second.memberId);
        expect(secondPositions).toHaveLength(1);
        expect(afterDelete.projectMembers.filter((row) => row.tenant_member_id === second.memberId)).toEqual(
          secondPositions,
        );

        // 名册：仍有未软删联系人 → opened（与 F-97-7 同口径）。
        const rosterOpened = await inject(h, 'GET', rosterUrl({
          type: 'owner',
          tenantId,
          name: partyName,
        }), { token });
        expect(rosterOpened.statusCode).toBe(200);
        expect(rosterOpened.json<RosterBody>().items[0]?.accountStatus).toBe('opened');

        // 已软删联系人：不可再查/不可再操作，重复删除 404，版本不再变化。
        const versionAfterDelete = (await sessionState(h.appDb, first.userId)).tokenVersion;
        const deleteAgain = await inject(h, 'DELETE', contactUrl(party.id, first.memberId, {
          type: 'owner',
          tenantId,
        }), { token });
        expect(deleteAgain.statusCode).toBe(404);
        expect(deleteAgain.json<ErrorBody>().code).toBe('NOT_FOUND');
        expect(await partyStateSnapshot(h.appDb, tenantId, party.id)).toEqual(afterDelete);
        const statusDeleted = await inject(h, 'PATCH', contactStatusUrl(
          party.id,
          first.memberId,
          { type: 'owner', tenantId },
        ), { token, payload: { isActive: true } });
        expect(statusDeleted.statusCode).toBe(404);
        expect(await partyStateSnapshot(h.appDb, tenantId, party.id)).toEqual(afterDelete);
        expect((await sessionState(h.appDb, first.userId)).tokenVersion).toBe(versionAfterDelete);

        // 删掉第二个联系人后名册变 unopened，单位本身仍在名册里。
        const secondDeleted = await inject(h, 'DELETE', contactUrl(party.id, second.memberId, {
          type: 'owner',
          tenantId,
        }), { token });
        expect(secondDeleted.statusCode).toBe(204);
        const rosterUnopened = await inject(h, 'GET', rosterUrl({
          type: 'owner',
          tenantId,
          name: partyName,
        }), { token });
        expect(rosterUnopened.statusCode).toBe(200);
        const rosterUnopenedBody = rosterUnopened.json<RosterBody>();
        expect(rosterUnopenedBody.total).toBe(1);
        expect(rosterUnopenedBody.items[0]?.accountStatus).toBe('unopened');
        expect(rosterUnopenedBody.items[0]?.isActive).toBe(true);

        // 名册响应不含任何明文手机号与口令摘要。
        expect(rosterUnopened.body).not.toContain(first.phone);
        expect(rosterUnopened.body).not.toContain(second.phone);
        expect(await passwordHashLeak(rosterUnopened.body)).toBe(false);
      });
    });

    it('历史软删单位下的未软删联系人：启用冲突，仍可软删', async () => {
      await withHarness(database, 'historical_deleted_party', async (h) => {
        const { tenantId, projectAId } = h.fixture.tenantA;
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const { party, contact, projectMember } = await seedHistoricalDeletedParty(h);

        const before = await partyStateSnapshot(h.appDb, tenantId, party.id);
        const sessionBefore = await sessionState(h.appDb, contact.userId);
        expect(before.party).toEqual({ is_active: false, deleted_at: expect.any(Date) });
        expect(before.members).toEqual([{
          id: contact.memberId, user_id: contact.userId, is_active: true, deleted_at: null,
        }]);
        const position = {
          id: projectMember.id, tenant_member_id: contact.memberId, project_id: projectAId,
          position: 'external', role_id: projectMember.roleId, is_active: true,
        };
        expect(before.projectMembers).toEqual([position]);
        expect(sessionBefore.revoked).toEqual([false]);

        const target = { type: 'contractor', tenantId };
        const enabled = await inject(h, 'PATCH', contactStatusUrl(party.id, contact.memberId, target), {
          token, payload: { isActive: true },
        });
        expect(enabled.statusCode).toBe(409);
        expect(enabled.json<ErrorBody>()).toMatchObject({
          code: 'ACCOUNT_DISABLED', message: '该联系人当前不可用',
        });
        expect(await partyStateSnapshot(h.appDb, tenantId, party.id)).toEqual(before);

        const deleted = await inject(h, 'DELETE', contactUrl(party.id, contact.memberId, target), { token });
        expect(deleted.statusCode).toBe(204);
        expect(deleted.body).toBe('');
        const afterDelete = await partyStateSnapshot(h.appDb, tenantId, party.id);
        expect(afterDelete).toEqual({
          ...before,
          members: [{
            id: contact.memberId, user_id: contact.userId, is_active: false, deleted_at: expect.any(Date),
          }],
          projectMembers: [{ ...position, is_active: false }],
          sessions: [{
            userId: contact.userId,
            state: { tokenVersion: sessionBefore.tokenVersion + 1, revoked: [true] },
          }],
        });
      });
    });

    it('历史软删单位下的联系人可停用，停用项目岗位并吊销会话', async () => {
      await withHarness(database, 'historical_deleted_contact_off', async (h) => {
        const { tenantId } = h.fixture.tenantA;
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const { party, contact, projectMember, contactToken } = await seedHistoricalDeletedParty(h);
        const before = await partyStateSnapshot(h.appDb, tenantId, party.id);
        const sessionBefore = await sessionState(h.appDb, contact.userId);
        expect(before.party).toEqual({ is_active: false, deleted_at: expect.any(Date) });
        expect(before.members).toEqual([{
          id: contact.memberId, user_id: contact.userId, is_active: true, deleted_at: null,
        }]);
        expect(before.projectMembers).toMatchObject([{ id: projectMember.id, is_active: true }]);
        expect(sessionBefore.revoked).toEqual([false]);

        const response = await inject(h, 'PATCH', contactStatusUrl(party.id, contact.memberId, {
          type: 'contractor', tenantId,
        }), { token, payload: { isActive: false } });
        expect(response.statusCode).toBe(200);
        expect(response.json<{ account: AccountBody }>().account).toMatchObject({
          memberId: contact.memberId, isActive: false,
        });
        expect(await partyStateSnapshot(h.appDb, tenantId, party.id)).toEqual({
          ...before,
          members: [{ id: contact.memberId, user_id: contact.userId, is_active: false, deleted_at: null }],
          projectMembers: before.projectMembers.map((position) => ({ ...position, is_active: false })),
          sessions: [{
            userId: contact.userId,
            state: { tokenVersion: sessionBefore.tokenVersion + 1, revoked: [true] },
          }],
        });
        await expectUnauthenticated(h, contactToken);
      });
    });

    it('单位停用/启用/软删：级联与吊销、启用只恢复单位、三类 409、成功 204、名册不再返回', async () => {
      await withHarness(database, 'party_state', async (h) => {
        const { tenantId, projectAId, projectBId } = h.fixture.tenantA;
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const legacyPhone = '13900000000';
        const partyName = `${TAG}-单位状态单位`;
        const party = await createPartyRecord(h.appDb, tenantId, 'owner', partyName, legacyPhone);
        await linkPartyToProject(h.appDb, pScope(tenantId, projectAId), party.id);
        const first = await createExternalContact(h.appDb, tenantId, party.id, `${TAG}-单位甲`);
        const second = await createExternalContact(h.appDb, tenantId, party.id, `${TAG}-单位乙`);
        for (const contact of [first, second]) {
          await addProjectMember(h.appDb, pScope(tenantId, projectAId), {
            tenantMemberId: contact.memberId,
            position: 'external',
          });
        }
        const firstTokens = await loginTwice(h, first.phone);
        const secondTokens = await loginTwice(h, second.phone);
        const firstBefore = await sessionState(h.appDb, first.userId);
        const secondBefore = await sessionState(h.appDb, second.userId);

        // 另一个单位及其联系人作为「不误伤」对照。
        const bystander = await createPartyRecord(
          h.appDb,
          tenantId,
          'authority',
          `${TAG}-不误伤单位`,
        );
        const bystanderContact = await createExternalContact(
          h.appDb,
          tenantId,
          bystander.id,
          `${TAG}-不误伤联系人`,
        );
        await linkPartyToProject(h.appDb, pScope(tenantId, projectAId), bystander.id);
        await addProjectMember(h.appDb, pScope(tenantId, projectAId), {
          tenantMemberId: bystanderContact.memberId, position: 'external',
        });
        const bystanderTokens = await loginTwice(h, bystanderContact.phone);
        const bystanderSnapshot = await partyStateSnapshot(h.appDb, tenantId, bystander.id);

        // 停用单位：单位、两个联系人、两个项目岗位一起停用；两人会话各吊销一次、版本各 +1。
        const off = await inject(h, 'PATCH', partyStatusUrl(party.id, {
          type: 'owner',
          tenantId,
        }), { token, payload: { isActive: false } });
        expect(off.statusCode).toBe(200);
        const offBody = off.json<PartyBody>();
        expect(offBody.id).toBe(party.id);
        expect(offBody.name).toBe(partyName);
        expect(offBody.isActive).toBe(false);
        expect(offBody.contactPhone).toBe(redactPhone(legacyPhone));
        expect(off.body).not.toContain(legacyPhone);
        expect(await passwordHashLeak(off.body)).toBe(false);
        const partyAfterOff = await h.appDb.query<{ is_active: boolean }>(
          `SELECT is_active FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantId, party.id],
        );
        expect(partyAfterOff.rows[0]?.is_active).toBe(false);
        const membersAfterOff = await h.appDb.query<{ is_active: boolean }>(
          `SELECT is_active FROM tenant_members
           WHERE tenant_id = $1 AND party_id = $2 ORDER BY id`,
          [tenantId, party.id],
        );
        expect(membersAfterOff.rows.map((row) => row.is_active)).toEqual([false, false]);
        const projectAfterOff = await h.appDb.query<{ is_active: boolean }>(
          `SELECT is_active FROM project_members
           WHERE tenant_id = $1 AND party_id = $2 ORDER BY id`,
          [tenantId, party.id],
        );
        expect(projectAfterOff.rows.map((row) => row.is_active)).toEqual([false, false]);
        const firstAfterOff = await sessionState(h.appDb, first.userId);
        const secondAfterOff = await sessionState(h.appDb, second.userId);
        expect(firstAfterOff.tokenVersion).toBe(firstBefore.tokenVersion + 1);
        expect(secondAfterOff.tokenVersion).toBe(secondBefore.tokenVersion + 1);
        expect(firstAfterOff.revoked).toEqual([true, true]);
        expect(secondAfterOff.revoked).toEqual([true, true]);
        for (const issued of [...firstTokens, ...secondTokens]) {
          await expectUnauthenticated(h, issued);
        }
        const blocked = await loginAttempt(h, first.phone);
        expect(blocked.statusCode).toBe(403);

        // 单位已停用：平台入口启用联系人必须 409（与公司侧同一文案），且不写关系、不递增版本。
        const beforeRefusedEnable = await partyStateSnapshot(h.appDb, tenantId, party.id);
        const versionBeforeRefusedEnable = (await sessionState(h.appDb, first.userId)).tokenVersion;
        const refusedEnable = await inject(h, 'PATCH', contactStatusUrl(
          party.id,
          first.memberId,
          { type: 'owner', tenantId },
        ), { token, payload: { isActive: true } });
        expect(refusedEnable.statusCode).toBe(409);
        expect(refusedEnable.json<ErrorBody>()).toMatchObject({
          code: 'ACCOUNT_DISABLED',
          message: '该联系人当前不可用',
        });
        expect(await partyStateSnapshot(h.appDb, tenantId, party.id)).toEqual(beforeRefusedEnable);
        expect((await sessionState(h.appDb, first.userId)).tokenVersion).toBe(
          versionBeforeRefusedEnable,
        );
        const stillInactiveMember = await h.appDb.query<{ is_active: boolean }>(
          `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
          [tenantId, first.memberId],
        );
        expect(stillInactiveMember.rows[0]?.is_active).toBe(false);

        // 对照组（另一个单位及其联系人）零变化。
        expect(await partyStateSnapshot(h.appDb, tenantId, bystander.id)).toEqual(bystanderSnapshot);
        for (const issued of bystanderTokens) {
          await expectAuthenticated(h, issued);
        }

        // 启用单位只恢复单位本身：两人仍停用、项目岗位仍停用、版本不变、旧令牌仍 401。
        const on = await inject(h, 'PATCH', partyStatusUrl(party.id, {
          type: 'owner',
          tenantId,
        }), { token, payload: { isActive: true } });
        expect(on.statusCode).toBe(200);
        expect(on.json<PartyBody>().isActive).toBe(true);
        const partyAfterOn = await h.appDb.query<{ is_active: boolean }>(
          `SELECT is_active FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantId, party.id],
        );
        expect(partyAfterOn.rows[0]?.is_active).toBe(true);
        const membersAfterOn = await h.appDb.query<{ is_active: boolean }>(
          `SELECT is_active FROM tenant_members
           WHERE tenant_id = $1 AND party_id = $2 ORDER BY id`,
          [tenantId, party.id],
        );
        expect(membersAfterOn.rows.map((row) => row.is_active)).toEqual([false, false]);
        const projectAfterOn = await h.appDb.query<{ is_active: boolean }>(
          `SELECT is_active FROM project_members
           WHERE tenant_id = $1 AND party_id = $2 ORDER BY id`,
          [tenantId, party.id],
        );
        expect(projectAfterOn.rows.map((row) => row.is_active)).toEqual([false, false]);
        expect((await sessionState(h.appDb, first.userId)).tokenVersion).toBe(
          firstBefore.tokenVersion + 1,
        );
        expect((await sessionState(h.appDb, second.userId)).tokenVersion).toBe(
          secondBefore.tokenVersion + 1,
        );
        for (const issued of [...firstTokens, ...secondTokens]) {
          await expectUnauthenticated(h, issued);
        }

        // 仍有未软删联系人（含已停用）→ 409「该单位仍有外部联系人账号，不能删除」，零部分写入。
        const beforeInUse = await partyStateSnapshot(h.appDb, tenantId, party.id);
        const inUse = await inject(h, 'DELETE', partyUrl(party.id, {
          type: 'owner',
          tenantId,
        }), { token });
        expect(inUse.statusCode).toBe(409);
        expect(inUse.json<ErrorBody>()).toMatchObject({
          code: 'PARTY_IN_USE',
          message: '该单位仍有外部联系人账号，不能删除',
        });
        expect(await partyStateSnapshot(h.appDb, tenantId, party.id)).toEqual(beforeInUse);

        // 两名联系人经平台入口软删后，单位可软删。
        for (const contact of [first, second]) {
          const response = await inject(h, 'DELETE', contactUrl(party.id, contact.memberId, {
            type: 'owner',
            tenantId,
          }), { token });
          expect(response.statusCode).toBe(204);
        }
        // 甲项目有停用的历史岗位，乙项目只关联单位。
        await linkPartyToProject(h.appDb, pScope(tenantId, projectBId), party.id);
        expect(await partyProjectIds(h.appDb, tenantId, party.id)).toEqual([projectAId, projectBId].sort());
        const deleted = await inject(h, 'DELETE', partyUrl(party.id, {
          type: 'owner',
          tenantId,
        }), { token });
        expect(deleted.statusCode).toBe(204);
        expect(deleted.body).toBe('');
        const deletedParty = await h.appDb.query<{
          is_active: boolean;
          deleted_at: Date | null;
        }>(
          `SELECT is_active, deleted_at FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantId, party.id],
        );
        expect(deletedParty.rows).toHaveLength(1);
        expect(deletedParty.rows[0]?.is_active).toBe(false);
        expect(deletedParty.rows[0]?.deleted_at).not.toBeNull();
        expect(await partyProjectIds(h.appDb, tenantId, party.id)).toEqual([projectAId]);
        const deletedProject = await h.appDb.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM projects WHERE tenant_id = $1 AND id = $2`,
          [tenantId, projectAId],
        );
        expect(deletedProject.rows[0]?.count).toBe(1);

        // 名册不再返回已软删单位；重复删除 404。
        const rosterDeleted = await inject(h, 'GET', rosterUrl({
          type: 'owner',
          tenantId,
          name: partyName,
        }), { token });
        expect(rosterDeleted.statusCode).toBe(200);
        const rosterDeletedBody = rosterDeleted.json<RosterBody>();
        expect(rosterDeletedBody.total).toBe(0);
        expect(rosterDeletedBody.items).toEqual([]);
        const deleteAgain = await inject(h, 'DELETE', partyUrl(party.id, {
          type: 'owner',
          tenantId,
        }), { token });
        expect(deleteAgain.statusCode).toBe(404);
        expect(deleteAgain.json<ErrorBody>().message).toBe('该单位不存在');
        expect(await partyStateSnapshot(h.appDb, tenantId, bystander.id)).toEqual(bystanderSnapshot);

        // 仍有启用的项目成员 → 409；历史成员行保留，单位与项目关系零变化。
        const activeMemberParty = await createPartyRecord(
          h.appDb,
          tenantId,
          'contractor',
          `${TAG}-活跃项目成员单位`,
        );
        await linkPartyToProject(h.appDb, pScope(tenantId, projectAId), activeMemberParty.id);
        const activeMemberContact = await createExternalContact(
          h.appDb,
          tenantId,
          activeMemberParty.id,
          `${TAG}-活跃项目成员联系人`,
        );
        await addProjectMember(h.appDb, pScope(tenantId, projectAId), {
          tenantMemberId: activeMemberContact.memberId,
          position: 'external',
        });
        // 历史数据：联系人已软删，但项目成员行仍启用（不走状态服务，保留活跃项目成员）。
        await h.appDb.query(
          `UPDATE tenant_members
           SET is_active = FALSE, deleted_at = NOW()
           WHERE tenant_id = $1 AND id = $2 AND kind = 'external' AND deleted_at IS NULL`,
          [tenantId, activeMemberContact.memberId],
        );
        const activeMemberSnapshot = await partyStateSnapshot(
          h.appDb,
          tenantId,
          activeMemberParty.id,
        );
        const projectMemberInUse = await inject(h, 'DELETE', partyUrl(activeMemberParty.id, {
          type: 'contractor',
          tenantId,
        }), { token });
        expect(projectMemberInUse.statusCode).toBe(409);
        expect(projectMemberInUse.json<ErrorBody>()).toMatchObject({
          code: 'PARTY_IN_USE',
          message: '该单位仍有启用的项目成员，不能删除',
        });
        expect(
          await partyStateSnapshot(h.appDb, tenantId, activeMemberParty.id),
        ).toEqual(activeMemberSnapshot);

        // 仍有施工人员花名册引用 → 409，工人行保持。
        const workerParty = await createPartyRecord(
          h.appDb,
          tenantId,
          'contractor',
          `${TAG}-花名册引用单位`,
        );
        await createConstructionWorker(h.appDb, tScope(tenantId), {
          name: `${TAG}-花名册工人`,
          gender: null,
          idCardLast6: null,
          hometown: null,
          entryTime: null,
          screenTime: null,
          tel: null,
          partyId: workerParty.id,
          projectId: null,
          position: null,
          isMigrantWorker: false,
          isUnpaidWages: false,
          isSignAContract: false,
        });
        const workerSnapshot = await partyStateSnapshot(h.appDb, tenantId, workerParty.id);
        expect(workerSnapshot.workers).toBe(1);
        const workersInUse = await inject(h, 'DELETE', partyUrl(workerParty.id, {
          type: 'contractor',
          tenantId,
        }), { token });
        expect(workersInUse.statusCode).toBe(409);
        expect(workersInUse.json<ErrorBody>()).toMatchObject({
          code: 'PARTY_IN_USE',
          message: '该单位仍有施工人员引用，不能删除',
        });
        expect(await partyStateSnapshot(h.appDb, tenantId, workerParty.id)).toEqual(
          workerSnapshot,
        );
        const workerStill = await h.appDb.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM construction_workers
           WHERE tenant_id = $1 AND party_id = $2`,
          [tenantId, workerParty.id],
        );
        expect(workerStill.rows[0]?.count).toBe(1);
      });
    });

    it('启停混合的联系人阻止单位软删，停用单位只级联仍启用的联系人', async () => {
      await withHarness(database, 'mixed_contact_state', async (h) => {
        const { tenantId, projectAId } = h.fixture.tenantA;
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const party = await createPartyRecord(h.appDb, tenantId, 'owner', `${TAG}-混合状态单位`);
        const active = await createExternalContact(h.appDb, tenantId, party.id, `${TAG}-仍启用联系人`);
        const inactive = await createExternalContact(h.appDb, tenantId, party.id, `${TAG}-已停用联系人`);
        const project = pScope(tenantId, projectAId);
        await linkPartyToProject(h.appDb, project, party.id);
        for (const contact of [active, inactive]) {
          await addProjectMember(h.appDb, project, { tenantMemberId: contact.memberId, position: 'external' });
          await loginToken(h.app, contact.phone);
        }
        const target = { type: 'owner', tenantId };
        const contactOff = await inject(h, 'PATCH', contactStatusUrl(party.id, inactive.memberId, target), {
          token, payload: { isActive: false },
        });
        expect(contactOff.statusCode).toBe(200);
        const before = await partyStateSnapshot(h.appDb, tenantId, party.id);
        expect(before.members.map(({ id, is_active }) => [id, is_active])).toEqual([
          [active.memberId, true], [inactive.memberId, false],
        ].sort());
        expect(before.projectMembers.map(({ tenant_member_id, is_active }) => [tenant_member_id, is_active]).sort()).toEqual([
          [active.memberId, true], [inactive.memberId, false],
        ].sort());
        const activeSession = await sessionState(h.appDb, active.userId);
        const inactiveSession = await sessionState(h.appDb, inactive.userId);
        expect(activeSession.revoked).toEqual([false]);
        expect(inactiveSession.revoked).toEqual([true]);

        const rejected = await inject(h, 'DELETE', partyUrl(party.id, target), { token });
        expectRouteError(rejected, 409, 'PARTY_IN_USE', '该单位仍有外部联系人账号，不能删除');
        expect(await partyStateSnapshot(h.appDb, tenantId, party.id)).toEqual(before);

        const partyOff = await inject(h, 'PATCH', partyStatusUrl(party.id, target), {
          token, payload: { isActive: false },
        });
        expect(partyOff.statusCode).toBe(200);
        expect(await partyStateSnapshot(h.appDb, tenantId, party.id)).toEqual({
          ...before,
          party: { is_active: false, deleted_at: null },
          members: before.members.map((member) => ({ ...member, is_active: false })),
          projectMembers: before.projectMembers.map((position) => ({ ...position, is_active: false })),
          sessions: before.sessions.map((entry) => entry.userId === active.userId ? {
            userId: active.userId,
            state: { tokenVersion: activeSession.tokenVersion + 1, revoked: [true] },
          } : entry),
        });
      });
    });

    it('不存在的合法 tenantId 在四个状态入口均返回 404 且零写入', async () => {
      await withHarness(database, 'missing_target_tenant', async (h) => {
        const { tenantId, projectAId } = h.fixture.tenantA;
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const party = await createPartyRecord(h.appDb, tenantId, 'owner', `${TAG}-查无公司单位`);
        const contact = await createExternalContact(h.appDb, tenantId, party.id, `${TAG}-查无公司联系人`);
        await linkPartyToProject(h.appDb, pScope(tenantId, projectAId), party.id);
        await addProjectMember(h.appDb, pScope(tenantId, projectAId), {
          tenantMemberId: contact.memberId, position: 'external',
        });
        await loginToken(h.app, contact.phone);
        const target = { type: 'owner', tenantId: randomUUID() };
        const before = await partyAccountWriteSnapshot(h.appDb);
        const options = { token, tenantHeader: tenantId };
        const statusOptions = { ...options, payload: { isActive: false } };
        const requests = [
          () => inject(h, 'PATCH', partyStatusUrl(party.id, target), statusOptions),
          () => inject(h, 'DELETE', partyUrl(party.id, target), options),
          () => inject(h, 'PATCH', contactStatusUrl(party.id, contact.memberId, target), statusOptions),
          () => inject(h, 'DELETE', contactUrl(party.id, contact.memberId, target), options),
        ];
        for (const request of requests) {
          expectRouteError(await request(), 404, 'TENANT_NOT_FOUND', '公司不存在或已停用');
          expect(await partyAccountWriteSnapshot(h.appDb)).toEqual(before);
        }
      });
    });

    it('tenantId 与归属矩阵：缺失/非法 400、租户头不生效、错租户 404 且零变更、停用公司 404、多余字段 400', async () => {
      await withHarness(database, 'target_matrix', async (h) => {
        const { tenantId: tenantA } = h.fixture.tenantA;
        const { tenantId: tenantB } = h.fixture.tenantB;
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const partyAName = `${TAG}-矩阵甲单位`;
        const partyA = await createPartyRecord(h.appDb, tenantA, 'owner', partyAName);
        const contactA = await createExternalContact(h.appDb, tenantA, partyA.id, `${TAG}-矩阵甲联系人`);
        const projectA = pScope(tenantA, h.fixture.tenantA.projectAId);
        await linkPartyToProject(h.appDb, projectA, partyA.id);
        await addProjectMember(h.appDb, projectA, { tenantMemberId: contactA.memberId, position: 'external' });
        const contactATokens = await loginTwice(h, contactA.phone);
        const partyA2 = await createPartyRecord(h.appDb, tenantA, 'owner', `${TAG}-矩阵甲二单位`);
        const partyB = await createPartyRecord(h.appDb, tenantB, 'owner', `${TAG}-矩阵乙单位`);
        const projectB = pScope(tenantB, h.fixture.tenantB.projectId);
        await linkPartyToProject(h.appDb, projectB, partyB.id);
        const contactB = await createExternalContact(h.appDb, tenantB, partyB.id, `${TAG}-矩阵乙联系人`);
        await addProjectMember(h.appDb, projectB, { tenantMemberId: contactB.memberId, position: 'external' });
        const contactBTokens = await loginTwice(h, contactB.phone);
        const partyASnapshot = await partyStateSnapshot(h.appDb, tenantA, partyA.id);
        const partyA2Snapshot = await partyStateSnapshot(h.appDb, tenantA, partyA2.id);
        const partyBSnapshot = await partyStateSnapshot(h.appDb, tenantB, partyB.id);

        // tenantId 缺失或非 UUID：四个入口一律 400，先于查库（即使带合法租户头）。
        const missingCases: ReadonlyArray<{
          readonly method: 'PATCH' | 'DELETE';
          readonly url: string;
          readonly payload?: Record<string, unknown>;
        }> = [
          {
            method: 'PATCH',
            url: partyStatusUrl(partyA.id, { type: 'owner' }),
            payload: { isActive: false },
          },
          { method: 'DELETE', url: partyUrl(partyA.id, { type: 'owner' }) },
          {
            method: 'PATCH',
            url: contactStatusUrl(partyA.id, contactA.memberId, { type: 'owner' }),
            payload: { isActive: false },
          },
          {
            method: 'DELETE',
            url: contactUrl(partyA.id, contactA.memberId, { type: 'owner' }),
          },
        ];
        for (const entry of missingCases) {
          const missing = await inject(h, entry.method, entry.url, {
            token,
            tenantHeader: tenantA,
            payload: entry.payload,
          });
          expect(missing.statusCode).toBe(400);
          expect(missing.json<ErrorBody>().code).toBe('INVALID_REQUEST');
          expect(await partyStateSnapshot(h.appDb, tenantA, partyA.id)).toEqual(partyASnapshot);
        }
        for (const entry of missingCases) {
          const invalidUrl = entry.url.replace('?', '?tenantId=not-a-uuid&');
          const invalid = await inject(h, entry.method, invalidUrl, {
            token,
            payload: entry.payload,
          });
          expect(invalid.statusCode).toBe(400);
          expect(await partyStateSnapshot(h.appDb, tenantA, partyA.id)).toEqual(partyASnapshot);
        }
        expect(await partyStateSnapshot(h.appDb, tenantA, partyA.id)).toMatchObject({
          party: { is_active: true, deleted_at: null },
        });

        // 带乙公司 X-Tenant-Id 头也只作用于 tenantId 指定的甲公司：四个入口各用一个独立目标，
        // 逐个验证真的落在甲公司，且乙公司单位、联系人、会话全程零变化。
        const headerPartyStatus = await createPartyRecord(
          h.appDb,
          tenantA,
          'owner',
          `${TAG}-头注入状态单位`,
        );
        const headerPartyDelete = await createPartyRecord(
          h.appDb,
          tenantA,
          'owner',
          `${TAG}-头注入删除单位`,
        );
        const headerContactStatusParty = await createPartyRecord(
          h.appDb,
          tenantA,
          'owner',
          `${TAG}-头注入联系人状态单位`,
        );
        const headerContactStatus = await createExternalContact(
          h.appDb,
          tenantA,
          headerContactStatusParty.id,
          `${TAG}-头注入联系人甲`,
        );
        const headerContactDeleteParty = await createPartyRecord(
          h.appDb,
          tenantA,
          'owner',
          `${TAG}-头注入联系人删除单位`,
        );
        const headerContactDelete = await createExternalContact(
          h.appDb,
          tenantA,
          headerContactDeleteParty.id,
          `${TAG}-头注入联系人乙`,
        );
        const headerEntries: ReadonlyArray<{
          readonly method: 'PATCH' | 'DELETE';
          readonly url: string;
          readonly payload?: Record<string, unknown>;
        }> = [
          {
            method: 'PATCH',
            url: partyStatusUrl(headerPartyStatus.id, { type: 'owner', tenantId: tenantA }),
            payload: { isActive: false },
          },
          {
            method: 'DELETE',
            url: partyUrl(headerPartyDelete.id, { type: 'owner', tenantId: tenantA }),
          },
          {
            method: 'PATCH',
            url: contactStatusUrl(headerContactStatusParty.id, headerContactStatus.memberId, {
              type: 'owner',
              tenantId: tenantA,
            }),
            payload: { isActive: false },
          },
          {
            method: 'DELETE',
            url: contactUrl(headerContactDeleteParty.id, headerContactDelete.memberId, {
              type: 'owner',
              tenantId: tenantA,
            }),
          },
        ];
        for (const entry of headerEntries) {
          const response = await inject(h, entry.method, entry.url, {
            token,
            extraHeaders: { 'x-tenant-id': tenantB },
            payload: entry.payload,
          });
          expect(response.statusCode).toBe(entry.method === 'PATCH' ? 200 : 204);
        }
        const headerPartyStatusRow = await h.appDb.query<{ is_active: boolean }>(
          `SELECT is_active FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA, headerPartyStatus.id],
        );
        expect(headerPartyStatusRow.rows[0]?.is_active).toBe(false);
        const headerPartyDeleteRow = await h.appDb.query<{ deleted_at: Date | null }>(
          `SELECT deleted_at FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantA, headerPartyDelete.id],
        );
        expect(headerPartyDeleteRow.rows).toHaveLength(1);
        expect(headerPartyDeleteRow.rows[0]?.deleted_at).not.toBeNull();
        const headerContactStatusRow = await h.appDb.query<{ is_active: boolean }>(
          `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
          [tenantA, headerContactStatus.memberId],
        );
        expect(headerContactStatusRow.rows[0]?.is_active).toBe(false);
        const headerContactDeleteRow = await h.appDb.query<{ deleted_at: Date | null }>(
          `SELECT deleted_at FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
          [tenantA, headerContactDelete.memberId],
        );
        expect(headerContactDeleteRow.rows).toHaveLength(1);
        expect(headerContactDeleteRow.rows[0]?.deleted_at).not.toBeNull();
        expect(await partyStateSnapshot(h.appDb, tenantB, partyB.id)).toEqual(partyBSnapshot);
        for (const issued of contactBTokens) {
          await expectAuthenticated(h, issued);
        }
        expect(
          await count(
            h.appDb,
            `SELECT count(*)::int AS count FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
            [tenantB, headerContactStatus.memberId],
          ),
        ).toBe(0);

        // 单位属乙但 tenantId=甲：四个入口 404，乙公司单位、联系人、会话零变更。
        const crossCases: ReadonlyArray<{
          readonly method: 'PATCH' | 'DELETE';
          readonly url: string;
          readonly payload?: Record<string, unknown>;
        }> = [
          {
            method: 'PATCH',
            url: partyStatusUrl(partyB.id, { type: 'owner', tenantId: tenantA }),
            payload: { isActive: false },
          },
          { method: 'DELETE', url: partyUrl(partyB.id, { type: 'owner', tenantId: tenantA }) },
          {
            method: 'PATCH',
            url: contactStatusUrl(partyB.id, contactB.memberId, {
              type: 'owner',
              tenantId: tenantA,
            }),
            payload: { isActive: false },
          },
          {
            method: 'DELETE',
            url: contactUrl(partyB.id, contactB.memberId, {
              type: 'owner',
              tenantId: tenantA,
            }),
          },
        ];
        for (const entry of crossCases) {
          const response = await inject(h, entry.method, entry.url, {
            token,
            payload: entry.payload,
          });
          expect(response.statusCode).toBe(404);
          expect(response.json<ErrorBody>().code).toBe('NOT_FOUND');
          expect(await partyStateSnapshot(h.appDb, tenantA, partyA.id)).toEqual(partyASnapshot);
          expect(await partyStateSnapshot(h.appDb, tenantB, partyB.id)).toEqual(partyBSnapshot);
        }
        for (const issued of contactBTokens) {
          await expectAuthenticated(h, issued);
        }

        // 联系人不属于该单位、type 与单位类型不符：404 且联系人不变。
        const contactBefore = await sessionState(h.appDb, contactA.userId);
        const wrongParty = await inject(h, 'PATCH', contactStatusUrl(
          partyA2.id,
          contactA.memberId,
          { type: 'owner', tenantId: tenantA },
        ), { token, payload: { isActive: false } });
        expect(wrongParty.statusCode).toBe(404);
        expect(await partyStateSnapshot(h.appDb, tenantA, partyA.id)).toEqual(partyASnapshot);
        expect(await partyStateSnapshot(h.appDb, tenantA, partyA2.id)).toEqual(partyA2Snapshot);
        const wrongType = await inject(h, 'DELETE', contactUrl(partyA.id, contactA.memberId, {
          type: 'authority',
          tenantId: tenantA,
        }), { token });
        expect(wrongType.statusCode).toBe(404);
        expect(await partyStateSnapshot(h.appDb, tenantA, partyA.id)).toEqual(partyASnapshot);
        const wrongPartyType = await inject(h, 'DELETE', partyUrl(partyA2.id, {
          type: 'contractor',
          tenantId: tenantA,
        }), { token });
        expect(wrongPartyType.statusCode).toBe(404);
        expect(await partyStateSnapshot(h.appDb, tenantA, partyA2.id)).toEqual(partyA2Snapshot);
        expect(await sessionState(h.appDb, contactA.userId)).toEqual(contactBefore);
        for (const issued of contactATokens) {
          await expectAuthenticated(h, issued);
        }

        // body 严格：多余字段、缺 isActive、非布尔一律 400；单位启停不接受资料字段。
        const strictCases: ReadonlyArray<{
          readonly url: string;
          readonly payload: Record<string, unknown>;
        }> = [
          {
            url: partyStatusUrl(partyA.id, { type: 'owner', tenantId: tenantA }),
            payload: { isActive: false, name: `${TAG}-不应改名` },
          },
          {
            url: partyStatusUrl(partyA.id, { type: 'owner', tenantId: tenantA }),
            payload: { name: `${TAG}-不应改名` },
          },
          {
            url: partyStatusUrl(partyA.id, { type: 'owner', tenantId: tenantA }),
            payload: { isActive: 'false' },
          },
          {
            url: contactStatusUrl(partyA.id, contactA.memberId, {
              type: 'owner',
              tenantId: tenantA,
            }),
            payload: { isActive: false, projectIds: [] },
          },
          {
            url: contactStatusUrl(partyA.id, contactA.memberId, {
              type: 'owner',
              tenantId: tenantA,
            }),
            payload: { isActive: false, password: '测试-不应接受' },
          },
        ];
        for (const entry of strictCases) {
          const response = await inject(h, 'PATCH', entry.url, { token, payload: entry.payload });
          expect(response.statusCode).toBe(400);
          expect(response.json<ErrorBody>().code).toBe('INVALID_REQUEST');
          expect(await partyStateSnapshot(h.appDb, tenantA, partyA.id)).toEqual(partyASnapshot);
          expect(await partyStateSnapshot(h.appDb, tenantB, partyB.id)).toEqual(partyBSnapshot);
          if ('name' in entry.payload) {
            const { rows } = await h.appDb.query<{ name: string }>(
              'SELECT name FROM parties WHERE tenant_id = $1 AND id = $2',
              [tenantA, partyA.id],
            );
            expect(rows).toEqual([{ name: partyAName }]);
          }
        }
        const partyStillOk = await inject(h, 'PATCH', partyStatusUrl(partyA.id, {
          type: 'owner',
          tenantId: tenantA,
        }), { token, payload: { isActive: true } });
        expect(partyStillOk.statusCode).toBe(200);

        // 目标公司已停用：四个入口一律 404 TENTANT_NOT_FOUND，且零变更。
        await h.appDb.query(`UPDATE tenants SET is_active = FALSE WHERE id = $1`, [tenantA]);
        const disabledSnapshot = await partyStateSnapshot(h.appDb, tenantA, partyA.id);
        const disabledCases: ReadonlyArray<{
          readonly method: 'PATCH' | 'DELETE';
          readonly url: string;
          readonly payload?: Record<string, unknown>;
        }> = [
          {
            method: 'PATCH',
            url: partyStatusUrl(partyA.id, { type: 'owner', tenantId: tenantA }),
            payload: { isActive: false },
          },
          { method: 'DELETE', url: partyUrl(partyA.id, { type: 'owner', tenantId: tenantA }) },
          {
            method: 'PATCH',
            url: contactStatusUrl(partyA.id, contactA.memberId, {
              type: 'owner',
              tenantId: tenantA,
            }),
            payload: { isActive: false },
          },
          {
            method: 'DELETE',
            url: contactUrl(partyA.id, contactA.memberId, {
              type: 'owner',
              tenantId: tenantA,
            }),
          },
        ];
        for (const entry of disabledCases) {
          const response = await inject(h, entry.method, entry.url, {
            token,
            payload: entry.payload,
          });
          expect(response.statusCode).toBe(404);
          expect(response.json<ErrorBody>()).toMatchObject({
            code: 'TENANT_NOT_FOUND',
            message: '公司不存在或已停用',
          });
          expect(await partyStateSnapshot(h.appDb, tenantA, partyA.id)).toEqual(disabledSnapshot);
        }
        const contactStillActive = await h.appDb.query<{ is_active: boolean }>(
          `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
          [tenantA, contactA.memberId],
        );
        expect(contactStillActive.rows[0]?.is_active).toBe(true);
      });
    });

    it('权限：未登录 401；公司管理员、外部联系人、普通员工 403；纯平台管理员成功', async () => {
      await withHarness(database, 'auth_matrix', async (h) => {
        const { tenantId } = h.fixture.tenantA;
        const platformToken = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const companyAdminToken = await loginToken(h.app, h.fixture.tenantA.ownerPhone);
        const externalToken = await loginToken(h.app, h.fixture.users.extOwner.phone);
        const plainToken = await loginToken(h.app, h.fixture.users.plainUser.phone);

        const party = await createPartyRecord(h.appDb, tenantId, 'owner', `${TAG}-权限单位`);
        await linkPartyToProject(h.appDb, pScope(tenantId, h.fixture.tenantA.projectAId), party.id);
        const contact = await createExternalContact(h.appDb, tenantId, party.id, `${TAG}-权限联系人`);
        await addProjectMember(h.appDb, pScope(tenantId, h.fixture.tenantA.projectAId), {
          tenantMemberId: contact.memberId,
          position: 'external',
        });
        await loginTwice(h, contact.phone);

        const entries: ReadonlyArray<{
          readonly method: 'PATCH' | 'DELETE';
          readonly url: string;
          readonly payload?: Record<string, unknown>;
        }> = [
          {
            method: 'PATCH',
            url: partyStatusUrl(party.id, { type: 'owner', tenantId }),
            payload: { isActive: false },
          },
          { method: 'DELETE', url: partyUrl(party.id, { type: 'owner', tenantId }) },
          {
            method: 'PATCH',
            url: contactStatusUrl(party.id, contact.memberId, { type: 'owner', tenantId }),
            payload: { isActive: false },
          },
          {
            method: 'DELETE',
            url: contactUrl(party.id, contact.memberId, { type: 'owner', tenantId }),
          },
        ];

        const snapshotBeforeDenials = await partyStateSnapshot(h.appDb, tenantId, party.id);
        for (const entry of entries) {
          const anonymous = await inject(h, entry.method, entry.url, {
            payload: entry.payload,
          });
          expect(anonymous.statusCode).toBe(401);
          expect(
            await partyStateSnapshot(h.appDb, tenantId, party.id),
            `${entry.method} ${entry.url}`,
          ).toEqual(snapshotBeforeDenials);
        }
        const denials: ReadonlyArray<{ readonly label: string; readonly token: string }> = [
          { label: '公司管理员', token: companyAdminToken },
          { label: '外部联系人', token: externalToken },
          { label: '普通员工', token: plainToken },
        ];
        for (const denial of denials) {
          for (const entry of entries) {
            const response = await inject(h, entry.method, entry.url, {
              token: denial.token,
              tenantHeader: tenantId,
              payload: entry.payload,
            });
            expect(response.statusCode).toBe(403);
            expect(
              await partyStateSnapshot(h.appDb, tenantId, party.id),
              `${denial.label} ${entry.method} ${entry.url}`,
            ).toEqual(snapshotBeforeDenials);
          }
        }

        // 纯平台管理员（无任何公司成员关系）四个入口全部成功。
        const off = await inject(h, 'PATCH', partyStatusUrl(party.id, {
          type: 'owner',
          tenantId,
        }), { token: platformToken, payload: { isActive: false } });
        expect(off.statusCode).toBe(200);
        const on = await inject(h, 'PATCH', partyStatusUrl(party.id, {
          type: 'owner',
          tenantId,
        }), { token: platformToken, payload: { isActive: true } });
        expect(on.statusCode).toBe(200);
        const contactOff = await inject(h, 'PATCH', contactStatusUrl(
          party.id,
          contact.memberId,
          { type: 'owner', tenantId },
        ), { token: platformToken, payload: { isActive: false } });
        expect(contactOff.statusCode).toBe(200);
        const contactOn = await inject(h, 'PATCH', contactStatusUrl(
          party.id,
          contact.memberId,
          { type: 'owner', tenantId },
        ), { token: platformToken, payload: { isActive: true } });
        expect(contactOn.statusCode).toBe(200);
        const contactDeleted = await inject(h, 'DELETE', contactUrl(
          party.id,
          contact.memberId,
          { type: 'owner', tenantId },
        ), { token: platformToken });
        expect(contactDeleted.statusCode).toBe(204);
        const partyDeleted = await inject(h, 'DELETE', partyUrl(party.id, {
          type: 'owner',
          tenantId,
        }), { token: platformToken });
        expect(partyDeleted.statusCode).toBe(204);
        const partyRow = await h.appDb.query<{ is_active: boolean; deleted_at: Date | null }>(
          `SELECT is_active, deleted_at FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantId, party.id],
        );
        expect(partyRow.rows).toHaveLength(1);
        expect(partyRow.rows[0]?.is_active).toBe(false);
        expect(partyRow.rows[0]?.deleted_at).not.toBeNull();
      });
    });

    it('随机 UUID 目标一律 404，不作任何写入（四个入口）', async () => {
      await withHarness(database, 'random_targets', async (h) => {
        const { tenantId } = h.fixture.tenantA;
        const token = await loginToken(h.app, h.fixture.users.platformAdmin.phone);
        const randomPartyId = randomUUID();
        const randomMemberId = randomUUID();
        const entries: ReadonlyArray<{
          readonly method: 'PATCH' | 'DELETE';
          readonly url: string;
          readonly payload?: Record<string, unknown>;
        }> = [
          {
            method: 'PATCH',
            url: partyStatusUrl(randomPartyId, { type: 'owner', tenantId }),
            payload: { isActive: false },
          },
          { method: 'DELETE', url: partyUrl(randomPartyId, { type: 'owner', tenantId }) },
          {
            method: 'PATCH',
            url: contactStatusUrl(randomPartyId, randomMemberId, {
              type: 'owner',
              tenantId,
            }),
            payload: { isActive: false },
          },
          {
            method: 'DELETE',
            url: contactUrl(randomPartyId, randomMemberId, { type: 'owner', tenantId }),
          },
        ];
        for (const entry of entries) {
          const response = await inject(h, entry.method, entry.url, {
            token,
            payload: entry.payload,
          });
          expect(response.statusCode).toBe(404);
          expect(response.json<ErrorBody>().code).toBe('NOT_FOUND');
        }
        expect(
          await count(
            h.appDb,
            `SELECT count(*)::int AS count FROM parties WHERE tenant_id = $1 AND id = $2`,
            [tenantId, randomPartyId],
          ),
        ).toBe(0);
        expect(
          await count(
            h.appDb,
            `SELECT count(*)::int AS count FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
            [tenantId, randomMemberId],
          ),
        ).toBe(0);
      });
    });
  });
});
