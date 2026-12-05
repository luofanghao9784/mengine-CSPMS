/**
 * F-97-7 参建单位与联系人状态服务（真实数据库集成用例）。
 *
 * 覆盖：联系人停用/启用/软删的全会话吊销与版本只递增一次；同单位两人互不影响；
 * 单位停用/启用；单位删除五种情况与预检失败零写入；已软删单位的日常查询、工人归属、
 * 项目外部成员、候选单位与同名唯一键；路由层 PATCH/DELETE 与旧令牌 401；历史多归属。
 *
 * 本机没有测试库时由 `registerDatabaseSuite` 条件注册并明确说明跳过原因，不在用例里写 skip。
 */

import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { createTokenServiceFromEnv } from '../routes/auth.ts';
import { hashPassword } from '../auth/password.ts';
import { createDb, type Db } from './db.ts';
import { createConstructionWorker } from './construction-workers.ts';
import { listProjectContractorNames } from './daily-record-hazard.ts';
import { DATA_ERROR_CODES } from './errors.ts';
import { listProjectUnitNames } from './notice-contact-forms.ts';
import { addProjectMember } from './project-members.ts';
import { revokePartyAccountSessions } from './party-account-sessions.ts';
import {
  activateParty,
  activatePartyContact,
  canDeleteParty,
  deactivateParty,
  deactivatePartyContact,
  deletePartyContact,
  softDeleteParty,
  type PartyDeleteResult,
  type PartyTransitionResult,
} from './party-state.ts';
import {
  createParty,
  findPartyById,
  findPartyWithProjects,
  linkPartyToProject,
  listParties,
  syncPartyProjects,
} from './parties.ts';
import { createProject } from './projects.ts';
import { listActiveTenantMembershipsForUser } from './tenant-access.ts';
import { addTenantMember } from './tenant-members.ts';
import { nextUniqueTestPhone } from './test-phone.ts';
import { pScope, tScope } from './test-scope.ts';
import { createUser } from './users.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import { type DatabaseSuite, registerDatabaseSuite, runCli } from '../db/test-support.ts';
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
} from '../routes/access-test-seed.ts';
import type { PartyType } from './types.ts';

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

interface StateContext {
  readonly db: Db;
  readonly handle: AppHandle;
  readonly fixture: AccessFixture;
  readonly adminToken: string;
}

function headers(token: string, tenantId: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId };
}

async function withStateApp(
  database: DatabaseSuite,
  suffix: string,
  fn: (context: StateContext) => Promise<void>,
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);

  const db = createDb(url);
  const handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
  await handle.app.ready();
  try {
    const fixture = await seedAccessFixture(db);
    const adminToken = await loginToken(handle.app, fixture.tenantA.ownerPhone);
    await fn({ db, handle, fixture, adminToken });
  } finally {
    await handle.app.close();
    await handle.database.close();
    await db.close();
    await dropSchema(database.config.migrationUrl, schema);
  }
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
): Promise<{ id: string }> {
  const party = await createParty(db, tScope(tenantId), {
    type,
    name,
    creditCode: type === 'owner' ? VALID_CREDIT_CODE : null,
  });
  return { id: party.id };
}

async function loginTwice(handle: AppHandle, phone: string): Promise<readonly string[]> {
  return [await loginToken(handle.app, phone), await loginToken(handle.app, phone)];
}

/**
 * 直接为一个用户造一条可用会话，不经过 `/auth/login` 门闸。
 * 已停用联系人现在会被登录门闸拒绝，但删除单位预检用例仍需要一个既有会话来断言
 * 「预检失败零吊销、零写入」，因此按会话表与令牌服务的最小结构直接落一条。
 */
async function seedSessionToken(db: Db, userId: string): Promise<string> {
  const user = await db.query<{ token_version: number }>(
    `SELECT token_version FROM users WHERE id = $1`,
    [userId],
  );
  const tokenVersion = user.rows[0]?.token_version ?? 0;
  const tokenService = createTokenServiceFromEnv(BASE_ENV);
  const sessionId = randomUUID();
  const signed = await tokenService.sign(userId, {
    tokenVersion,
    sessionId,
    ttlSeconds: BASE_ENV.TOKEN_TTL_SECONDS,
  });
  await db.query(
    `INSERT INTO auth_sessions (id, user_id, expires_at) VALUES ($1, $2, $3)`,
    [sessionId, userId, new Date(signed.payload.exp * 1000)],
  );
  return signed.token;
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

interface PartySnapshot {
  readonly party: { readonly is_active: boolean; readonly deleted_at: Date | null };
  readonly members: ReadonlyArray<{
    readonly id: string;
    readonly is_active: boolean;
    readonly deleted_at: Date | null;
  }>;
  readonly projectMembers: ReadonlyArray<{ readonly id: string; readonly is_active: boolean }>;
}

async function partySnapshot(
  db: Db,
  tenantId: string,
  partyId: string,
): Promise<PartySnapshot> {
  const party = await db.query<{ is_active: boolean; deleted_at: Date | null }>(
    `SELECT is_active, deleted_at FROM parties WHERE tenant_id = $1 AND id = $2`,
    [tenantId, partyId],
  );
  const members = await db.query<{
    id: string;
    is_active: boolean;
    deleted_at: Date | null;
  }>(
    `SELECT id, is_active, deleted_at FROM tenant_members
     WHERE tenant_id = $1 AND party_id = $2 ORDER BY id`,
    [tenantId, partyId],
  );
  const projectMembers = await db.query<{ id: string; is_active: boolean }>(
    `SELECT id, is_active FROM project_members
     WHERE tenant_id = $1 AND party_id = $2 ORDER BY id`,
    [tenantId, partyId],
  );
  return {
    party: party.rows[0] ?? { is_active: true, deleted_at: null },
    members: members.rows,
    projectMembers: projectMembers.rows,
  };
}

async function expectUnauthenticated(
  handle: AppHandle,
  url: string,
  token: string,
): Promise<void> {
  const response = await handle.app.inject({
    method: 'GET',
    url,
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.statusCode).toBe(401);
}

function requireTransition(result: PartyTransitionResult): readonly string[] {
  if (result === 'not-found') {
    throw new Error('测试前提失败：单位不存在');
  }
  return result.affectedUserIds;
}

function requireDelete(result: PartyDeleteResult): void {
  if (result.outcome !== 'deleted') {
    throw new Error(`测试前提失败：单位未删除（${result.outcome}）`);
  }
}

describe('需要真实数据库：F-97-7 参建单位状态服务', () => {
  registerDatabaseSuite('参建单位与联系人状态', (database: DatabaseSuite) => {
    it('联系人停用/软删：两设备会话全吊销、版本只 +1，启用后旧会话仍 401', async () => {
      await withStateApp(database, 'contact_sessions', async ({ db, handle, fixture }) => {
        const { tenantId, projectAId } = fixture.tenantA;
        const party = await createPartyRecord(db, tenantId, 'contractor', '测试-联系人会话单位（测试）');
        await linkPartyToProject(db, pScope(tenantId, projectAId), party.id);

        const first = await createExternalContact(db, tenantId, party.id, '测试-联系人甲（测试）');
        await addProjectMember(db, pScope(tenantId, projectAId), {
          tenantMemberId: first.memberId,
          position: 'external',
        });
        const firstTokens = await loginTwice(handle, first.phone);
        const firstBefore = await sessionState(db, first.userId);
        expect(firstBefore.revoked).toEqual([false, false]);

        const deactivated = await db.transaction(async (tx) => {
          const transition = await deactivatePartyContact(tx, tScope(tenantId), first.memberId);
          await revokePartyAccountSessions(tx, requireTransition(transition));
          return transition;
        });
        requireTransition(deactivated);

        const firstAfter = await sessionState(db, first.userId);
        expect(firstAfter.tokenVersion).toBe(firstBefore.tokenVersion + 1);
        expect(firstAfter.revoked).toEqual([true, true]);
        expect(await listActiveTenantMembershipsForUser(db, first.userId)).toEqual([]);
        for (const token of firstTokens) {
          await expectUnauthenticated(handle, '/auth/me', token);
          await expectUnauthenticated(handle, `/projects/${projectAId}/access`, token);
        }

        const memberAfterDeactivate = await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
          [tenantId, first.memberId],
        );
        expect(memberAfterDeactivate.rows[0]?.is_active).toBe(false);
        const projectAfterDeactivate = await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM project_members
           WHERE tenant_id = $1 AND tenant_member_id = $2`,
          [tenantId, first.memberId],
        );
        expect(projectAfterDeactivate.rows[0]?.is_active).toBe(false);

        // 启用联系人只恢复关系，不恢复已撤项目岗位；旧会话仍然 401。
        const enabled = await db.transaction(async (tx) => {
          const transition = await activatePartyContact(tx, tScope(tenantId), first.memberId);
          await revokePartyAccountSessions(tx, requireTransition(transition));
          return transition;
        });
        requireTransition(enabled);
        const memberAfterEnable = await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
          [tenantId, first.memberId],
        );
        expect(memberAfterEnable.rows[0]?.is_active).toBe(true);
        const projectAfterEnable = await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM project_members
           WHERE tenant_id = $1 AND tenant_member_id = $2`,
          [tenantId, first.memberId],
        );
        expect(projectAfterEnable.rows[0]?.is_active).toBe(false);
        for (const token of firstTokens) {
          await expectUnauthenticated(handle, '/auth/me', token);
        }

        // 同单位另一人的会话与版本不受影响。
        const firstTokensAfterEnable = await loginTwice(handle, first.phone);
        const firstBeforeSecondDelete = await sessionState(db, first.userId);

        // 软删联系人：同样只 +1 版本、吊销两条会话，并留软删标记。
        const second = await createExternalContact(db, tenantId, party.id, '测试-联系人乙（测试）');
        await addProjectMember(db, pScope(tenantId, projectAId), {
          tenantMemberId: second.memberId,
          position: 'external',
        });
        const secondTokens = await loginTwice(handle, second.phone);
        const secondBefore = await sessionState(db, second.userId);
        const deleted = await db.transaction(async (tx) => {
          const transition = await deletePartyContact(tx, tScope(tenantId), second.memberId);
          await revokePartyAccountSessions(tx, requireTransition(transition));
          return transition;
        });
        requireTransition(deleted);
        const secondAfter = await sessionState(db, second.userId);
        expect(secondAfter.tokenVersion).toBe(secondBefore.tokenVersion + 1);
        expect(secondAfter.revoked).toEqual([true, true]);
        const deletedRow = await db.query<{ is_active: boolean; deleted_at: Date | null }>(
          `SELECT is_active, deleted_at FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
          [tenantId, second.memberId],
        );
        expect(deletedRow.rows[0]?.is_active).toBe(false);
        expect(deletedRow.rows[0]?.deleted_at).not.toBeNull();
        for (const token of secondTokens) {
          await expectUnauthenticated(handle, '/auth/me', token);
        }
        expect(await sessionState(db, first.userId)).toEqual(firstBeforeSecondDelete);
        for (const token of firstTokensAfterEnable) {
          const me = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(me.statusCode).toBe(200);
        }

        // 已软删再操作视为不存在，且不再递增版本。
        const versionBeforeRepeat = (await sessionState(db, second.userId)).tokenVersion;
        await expect(
          db.transaction(async (tx) => deletePartyContact(tx, tScope(tenantId), second.memberId)),
        ).rejects.toMatchObject({ code: DATA_ERROR_CODES.memberNotFound });
        expect((await sessionState(db, second.userId)).tokenVersion).toBe(versionBeforeRepeat);
      });
    });

    it('同单位两人：停一人不影响另一人；停单位吊销两人；启用单位不恢复人与岗位', async () => {
      await withStateApp(database, 'two_contacts', async ({ db, handle, fixture }) => {
        const { tenantId, projectAId } = fixture.tenantA;
        const party = await createPartyRecord(db, tenantId, 'owner', '测试-同单位两人（测试）');
        await linkPartyToProject(db, pScope(tenantId, projectAId), party.id);

        const first = await createExternalContact(db, tenantId, party.id, '测试-甲联系人（测试）');
        const second = await createExternalContact(db, tenantId, party.id, '测试-乙联系人（测试）');
        for (const contact of [first, second]) {
          await addProjectMember(db, pScope(tenantId, projectAId), {
            tenantMemberId: contact.memberId,
            position: 'external',
          });
        }
        const firstTokens = await loginTwice(handle, first.phone);
        const secondTokens = await loginTwice(handle, second.phone);
        const firstBefore = await sessionState(db, first.userId);
        const secondBefore = await sessionState(db, second.userId);

        await db.transaction(async (tx) => {
          const transition = await deactivatePartyContact(tx, tScope(tenantId), first.memberId);
          await revokePartyAccountSessions(tx, requireTransition(transition));
        });

        const firstAfter = await sessionState(db, first.userId);
        const secondAfter = await sessionState(db, second.userId);
        expect(firstAfter.tokenVersion).toBe(firstBefore.tokenVersion + 1);
        expect(firstAfter.revoked).toEqual([true, true]);
        // 乙完全不受影响：版本不变、会话仍有效、项目岗位仍在。
        expect(secondAfter).toEqual(secondBefore);
        for (const token of secondTokens) {
          const me = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${token}` },
          });
          expect(me.statusCode).toBe(200);
        }
        const secondProject = await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM project_members
           WHERE tenant_id = $1 AND tenant_member_id = $2`,
          [tenantId, second.memberId],
        );
        expect(secondProject.rows[0]?.is_active).toBe(true);

        // 重复停用同一人不算真实转换：不吊销、不递增。
        const versionBeforeRepeat = (await sessionState(db, first.userId)).tokenVersion;
        const repeated = await db.transaction(async (tx) =>
          deactivatePartyContact(tx, tScope(tenantId), first.memberId),
        );
        expect(requireTransition(repeated)).toEqual([]);
        expect((await sessionState(db, first.userId)).tokenVersion).toBe(versionBeforeRepeat);

        // 先启用甲联系人并重新登录，确保停用单位时甲乙两人都有有效会话。
        const firstEnabled = await db.transaction(async (tx) => {
          const transition = await activatePartyContact(tx, tScope(tenantId), first.memberId);
          const affected = requireTransition(transition);
          await revokePartyAccountSessions(tx, affected);
          return affected;
        });
        expect(firstEnabled).toEqual([first.userId]);
        const firstTokensAfterEnable = await loginTwice(handle, first.phone);
        const firstBeforeUnit = await sessionState(db, first.userId);

        // 停用单位：两人会话均吊销、各自版本只 +1。
        const unit = await db.transaction(async (tx) => {
          const transition = await deactivateParty(tx, tScope(tenantId), party.id, 'owner');
          const affected = requireTransition(transition);
          await revokePartyAccountSessions(tx, affected);
          return affected;
        });
        expect([...unit].sort()).toEqual([first.userId, second.userId].sort());
        const firstAfterUnit = await sessionState(db, first.userId);
        const secondAfterUnit = await sessionState(db, second.userId);
        expect(firstAfterUnit.tokenVersion).toBe(firstBeforeUnit.tokenVersion + 1);
        // 甲先后登录两轮：初次两条（第 386 行），停用后重新启用又登录两条（第 433 行），
        // 共 4 条会话；单位停用把它们全部吊销，不能依赖「恰好两条」的偶然条数。
        expect(firstAfterUnit.revoked).toHaveLength(4);
        expect(firstAfterUnit.revoked.every(Boolean)).toBe(true);
        // 乙只在第 387 行登录过两条，未再登录，恰好就是两条，保留精确断言。
        expect(secondAfterUnit.tokenVersion).toBe(secondBefore.tokenVersion + 1);
        expect(secondAfterUnit.revoked).toEqual([true, true]);
        for (const token of [...secondTokens, ...firstTokensAfterEnable]) {
          await expectUnauthenticated(handle, '/auth/me', token);
        }
        const partyAfterUnit = await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantId, party.id],
        );
        expect(partyAfterUnit.rows[0]?.is_active).toBe(false);
        const membersAfterUnit = await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM tenant_members
           WHERE tenant_id = $1 AND party_id = $2 ORDER BY id`,
          [tenantId, party.id],
        );
        expect(membersAfterUnit.rows.map((row) => row.is_active)).toEqual([false, false]);
        const projectAfterUnit = await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM project_members
           WHERE tenant_id = $1 AND party_id = $2 ORDER BY id`,
          [tenantId, party.id],
        );
        expect(projectAfterUnit.rows.map((row) => row.is_active)).toEqual([false, false]);

        // 单位停用期间不能启用联系人：返回明确的数据层错误，且不写到关系或版本。
        const versionBeforeFailedEnable = (await sessionState(db, second.userId)).tokenVersion;
        await expect(
          db.transaction(async (tx) =>
            activatePartyContact(tx, tScope(tenantId), second.memberId),
          ),
        ).rejects.toMatchObject({ code: DATA_ERROR_CODES.memberInactive });
        expect((await sessionState(db, second.userId)).tokenVersion).toBe(
          versionBeforeFailedEnable,
        );

        // 启用单位只恢复单位本身：两人仍停用、项目岗位仍停用，也不额外递增版本。
        const firstVersionBeforeEnable = (await sessionState(db, first.userId)).tokenVersion;
        const secondVersionBeforeEnable = (await sessionState(db, second.userId)).tokenVersion;
        const enableResult = await db.transaction(async (tx) =>
          activateParty(tx, tScope(tenantId), party.id, 'owner'),
        );
        expect(requireTransition(enableResult)).toEqual([]);
        const partyAfterEnable = await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantId, party.id],
        );
        expect(partyAfterEnable.rows[0]?.is_active).toBe(true);
        const membersAfterEnable = await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM tenant_members
           WHERE tenant_id = $1 AND party_id = $2 ORDER BY id`,
          [tenantId, party.id],
        );
        expect(membersAfterEnable.rows.map((row) => row.is_active)).toEqual([false, false]);
        const projectAfterEnable = await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM project_members
           WHERE tenant_id = $1 AND party_id = $2 ORDER BY id`,
          [tenantId, party.id],
        );
        expect(projectAfterEnable.rows.map((row) => row.is_active)).toEqual([false, false]);
        expect((await sessionState(db, first.userId)).tokenVersion).toBe(firstVersionBeforeEnable);
        expect((await sessionState(db, second.userId)).tokenVersion).toBe(secondVersionBeforeEnable);
        for (const token of firstTokens) {
          await expectUnauthenticated(handle, '/auth/me', token);
        }
      });
    });

    it('删除单位五种情况、被历史成员引用的关联保留、预检失败零部分写入', async () => {
      await withStateApp(database, 'delete_cases', async ({ db, handle, fixture }) => {
        const { tenantId, projectAId } = fixture.tenantA;
        const project = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM projects WHERE tenant_id = $1 AND id = $2`,
          [tenantId, projectAId],
        );
        expect(project.rows[0]?.count).toBe('1');

        // 1) 仅有 project_parties：可删，项目保留，无引用关联清理。
        const onlyLink = await createPartyRecord(db, tenantId, 'owner', '测试-仅项目关联单位（测试）');
        await linkPartyToProject(db, pScope(tenantId, projectAId), onlyLink.id);
        const onlyLinkResult = await db.transaction(async (tx) =>
          softDeleteParty(tx, tScope(tenantId), onlyLink.id, 'owner'),
        );
        expect(onlyLinkResult).toEqual({ outcome: 'deleted', affectedUserIds: [] });
        const onlyLinkRow = await db.query<{ is_active: boolean; deleted_at: Date | null }>(
          `SELECT is_active, deleted_at FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantId, onlyLink.id],
        );
        expect(onlyLinkRow.rows[0]?.is_active).toBe(false);
        expect(onlyLinkRow.rows[0]?.deleted_at).not.toBeNull();
        const onlyLinkLinks = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM project_parties
           WHERE tenant_id = $1 AND party_id = $2`,
          [tenantId, onlyLink.id],
        );
        expect(onlyLinkLinks.rows[0]?.count).toBe('0');
        const projectStill = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM projects WHERE tenant_id = $1 AND id = $2`,
          [tenantId, projectAId],
        );
        expect(projectStill.rows[0]?.count).toBe('1');
        // 重复删除已软删单位：视为不存在，不再次写状态。
        const repeated = await db.transaction(async (tx) =>
          softDeleteParty(tx, tScope(tenantId), onlyLink.id, 'owner'),
        );
        expect(repeated).toEqual({ outcome: 'not-found' });

        // 2) 未软删联系人（含已停用）：不可删，前后快照相等、会话与版本不变。
        const contactParty = await createPartyRecord(
          db,
          tenantId,
          'contractor',
          '测试-仍有联系人单位（测试）',
        );
        await linkPartyToProject(db, pScope(tenantId, projectAId), contactParty.id);
        const inactiveContact = await createExternalContact(
          db,
          tenantId,
          contactParty.id,
          '测试-已停用联系人（测试）',
          { isActive: false },
        );
        // 新登录门闸会拒绝已停用联系人，这里直接造会话；本用例只验证预检失败零吊销。
        const inactiveToken = await seedSessionToken(db, inactiveContact.userId);
        const contactSnapshot = await partySnapshot(db, tenantId, contactParty.id);
        const contactSession = await sessionState(db, inactiveContact.userId);
        const contactCheck = await db.transaction(async (tx) =>
          canDeleteParty(tx, tScope(tenantId), contactParty.id, 'contractor'),
        );
        expect(contactCheck).toEqual({ canDelete: false, reason: 'contacts' });
        const contactResult = await db.transaction(async (tx) =>
          softDeleteParty(tx, tScope(tenantId), contactParty.id, 'contractor'),
        );
        expect(contactResult).toEqual({ outcome: 'in-use', reason: 'contacts' });
        expect(await partySnapshot(db, tenantId, contactParty.id)).toEqual(contactSnapshot);
        expect(await sessionState(db, inactiveContact.userId)).toEqual(contactSession);
        const inactiveMe = await handle.app.inject({
          method: 'GET',
          url: '/auth/me',
          headers: { authorization: `Bearer ${inactiveToken}` },
        });
        expect(inactiveMe.statusCode).toBe(200);

        // 3) 存在启用的项目成员：不可删（联系人先软删，历史成员仍被保留）。
        const activeMemberParty = await createPartyRecord(
          db,
          tenantId,
          'contractor',
          '测试-活跃项目成员单位（测试）',
        );
        await linkPartyToProject(db, pScope(tenantId, projectAId), activeMemberParty.id);
        const activeMemberContact = await createExternalContact(
          db,
          tenantId,
          activeMemberParty.id,
          '测试-活跃项目成员联系人（测试）',
        );
        await addProjectMember(db, pScope(tenantId, projectAId), {
          tenantMemberId: activeMemberContact.memberId,
          position: 'external',
        });
        // 模拟历史数据：联系人已软删，但项目成员行仍处于启用。
        // 不走 deletePartyContact（它会一并停用项目成员行）；直接写成员行不会触发
        // project_members 的 validate_project_member 校验，因此能保留启用的项目成员行。
        await db.query(
          `UPDATE tenant_members
           SET is_active = FALSE, deleted_at = NOW()
           WHERE tenant_id = $1 AND id = $2 AND kind = 'external' AND deleted_at IS NULL`,
          [tenantId, activeMemberContact.memberId],
        );
        const activeMemberSnapshot = await partySnapshot(db, tenantId, activeMemberParty.id);
        const activeMemberCheck = await db.transaction(async (tx) =>
          canDeleteParty(tx, tScope(tenantId), activeMemberParty.id, 'contractor'),
        );
        expect(activeMemberCheck).toEqual({ canDelete: false, reason: 'project-members' });
        const activeMemberResult = await db.transaction(async (tx) =>
          softDeleteParty(tx, tScope(tenantId), activeMemberParty.id, 'contractor'),
        );
        expect(activeMemberResult).toEqual({ outcome: 'in-use', reason: 'project-members' });
        expect(await partySnapshot(db, tenantId, activeMemberParty.id)).toEqual(
          activeMemberSnapshot,
        );

        // 4) 仅历史成员：可删，被引用的 project_parties 与历史成员行保留。
        const historyParty = await createPartyRecord(
          db,
          tenantId,
          'contractor',
          '测试-仅历史成员单位（测试）',
        );
        await linkPartyToProject(db, pScope(tenantId, projectAId), historyParty.id);
        const historyContact = await createExternalContact(
          db,
          tenantId,
          historyParty.id,
          '测试-历史成员联系人（测试）',
        );
        await addProjectMember(db, pScope(tenantId, projectAId), {
          tenantMemberId: historyContact.memberId,
          position: 'external',
        });
        await db.transaction(async (tx) => {
          const transition = await deletePartyContact(tx, tScope(tenantId), historyContact.memberId);
          await revokePartyAccountSessions(tx, requireTransition(transition));
        });
        const historyResult = await db.transaction(async (tx) =>
          softDeleteParty(tx, tScope(tenantId), historyParty.id, 'contractor'),
        );
        expect(historyResult).toEqual({ outcome: 'deleted', affectedUserIds: [] });
        const historyLinks = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM project_parties
           WHERE tenant_id = $1 AND party_id = $2 AND project_id = $3`,
          [tenantId, historyParty.id, projectAId],
        );
        expect(historyLinks.rows[0]?.count).toBe('1');
        const historyMembers = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM project_members
           WHERE tenant_id = $1 AND tenant_member_id = $2`,
          [tenantId, historyContact.memberId],
        );
        expect(historyMembers.rows[0]?.count).toBe('1');
        const historyProject = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM projects WHERE tenant_id = $1 AND id = $2`,
          [tenantId, projectAId],
        );
        expect(historyProject.rows[0]?.count).toBe('1');

        // 5) 花名册引用：不可删，工人行保持。
        const workerParty = await createPartyRecord(
          db,
          tenantId,
          'contractor',
          '测试-花名册引用单位（测试）',
        );
        const worker = await createConstructionWorker(db, tScope(tenantId), {
          name: '测试-花名册工人（测试）',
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
        const workerSnapshot = await partySnapshot(db, tenantId, workerParty.id);
        const workerResult = await db.transaction(async (tx) =>
          softDeleteParty(tx, tScope(tenantId), workerParty.id, 'contractor'),
        );
        expect(workerResult).toEqual({ outcome: 'in-use', reason: 'workers' });
        expect(await partySnapshot(db, tenantId, workerParty.id)).toEqual(workerSnapshot);
        const workerStill = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM construction_workers
           WHERE tenant_id = $1 AND id = $2`,
          [tenantId, worker.id],
        );
        expect(workerStill.rows[0]?.count).toBe('1');

        // 五种情况都没有删除项目。
        const projectAtEnd = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM projects WHERE tenant_id = $1 AND id = $2`,
          [tenantId, projectAId],
        );
        expect(projectAtEnd.rows[0]?.count).toBe('1');
      });
    });

    it('已软删单位：列表/详情/工人归属/项目外部成员/候选单位/同名唯一键', async () => {
      await withStateApp(database, 'deleted_party_queries', async ({ db, handle, fixture, adminToken }) => {
        const { tenantId, projectAId } = fixture.tenantA;
        const name = '测试-软删候选单位（测试）';

        const party = await createPartyRecord(db, tenantId, 'contractor', name);
        await linkPartyToProject(db, pScope(tenantId, projectAId), party.id);
        const contact = await createExternalContact(db, tenantId, party.id, '测试-软删单位联系人（测试）');
        await addProjectMember(db, pScope(tenantId, projectAId), {
          tenantMemberId: contact.memberId,
          position: 'external',
        });
        await db.transaction(async (tx) => {
          const transition = await deletePartyContact(tx, tScope(tenantId), contact.memberId);
          await revokePartyAccountSessions(tx, requireTransition(transition));
        });
        const deleted = await db.transaction(async (tx) =>
          softDeleteParty(tx, tScope(tenantId), party.id, 'contractor'),
        );
        requireDelete(deleted);

        expect(await findPartyById(db, tScope(tenantId), party.id)).toBeNull();
        expect(await findPartyWithProjects(db, tScope(tenantId), party.id, 'contractor')).toBeNull();

        const list = await listParties(db, tScope(tenantId), {
          type: 'contractor',
          search: '软删候选单位',
          page: 1,
          pageSize: 10,
        });
        expect(list.total).toBe(0);
        expect(list.items).toEqual([]);
        const listResponse = await handle.app.inject({
          method: 'GET',
          url: `/company/parties?type=contractor&search=${encodeURIComponent('软删候选单位')}`,
          headers: headers(adminToken, tenantId),
        });
        expect(listResponse.statusCode).toBe(200);
        expect(listResponse.json<{ total: number; items: unknown[] }>()).toMatchObject({
          total: 0,
          items: [],
        });
        const detailResponse = await handle.app.inject({
          method: 'GET',
          url: `/company/parties/${party.id}?type=contractor`,
          headers: headers(adminToken, tenantId),
        });
        expect(detailResponse.statusCode).toBe(404);

        // 已软删单位不得新增项目关联（直接关联与整体同步都不写）。
        const anotherProject = await createProject(db, tScope(tenantId), {
          code: '测试-PRJ-SOFT-DEL',
          name: '测试-软删关联项目（测试）',
          startDate: '2026-01-01',
        });
        await linkPartyToProject(db, pScope(tenantId, anotherProject.id), party.id);
        await syncPartyProjects(db, tScope(tenantId), party.id, [anotherProject.id]);
        const newLinks = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM project_parties
           WHERE tenant_id = $1 AND party_id = $2 AND project_id = $3`,
          [tenantId, party.id, anotherProject.id],
        );
        expect(newLinks.rows[0]?.count).toBe('0');

        // 不可作为新工人归属，也不可把既有工人改挂到该单位。
        const otherParty = await createPartyRecord(db, tenantId, 'contractor', '测试-其他施工单位（测试）');
        const existingWorker = await createConstructionWorker(db, tScope(tenantId), {
          name: '测试-待改归属工人（测试）',
          gender: null,
          idCardLast6: null,
          hometown: null,
          entryTime: null,
          screenTime: null,
          tel: null,
          partyId: otherParty.id,
          projectId: null,
          position: null,
          isMigrantWorker: false,
          isUnpaidWages: false,
          isSignAContract: false,
        });
        const createWorker = await handle.app.inject({
          method: 'POST',
          url: '/company/workers',
          headers: headers(adminToken, tenantId),
          payload: { name: '测试-新工人（测试）', partyId: party.id },
        });
        expect(createWorker.statusCode).toBe(400);
        expect(createWorker.json<{ code: string }>().code).toBe('WORKER_PARTY_INVALID');
        const moveWorker = await handle.app.inject({
          method: 'PATCH',
          url: `/company/workers/${existingWorker.id}`,
          headers: headers(adminToken, tenantId),
          payload: { partyId: party.id },
        });
        expect(moveWorker.statusCode).toBe(400);
        expect(moveWorker.json<{ code: string }>().code).toBe('WORKER_PARTY_INVALID');

        // 不可新增为项目外部成员的单位：把历史联系人临时恢复为启用后仍应被单位删除状态挡住。
        await db.query(
          `UPDATE tenant_members SET is_active = TRUE, deleted_at = NULL
           WHERE tenant_id = $1 AND id = $2`,
          [tenantId, contact.memberId],
        );
        await expect(
          addProjectMember(db, pScope(tenantId, projectAId), {
            tenantMemberId: contact.memberId,
            position: 'external',
          }),
        ).rejects.toMatchObject({ code: DATA_ERROR_CODES.memberInactive });

        // 日常记录与通知联系单位候选都不再出现软删单位（历史关联仍保留）。
        const contractorNames = await listProjectContractorNames(db, pScope(tenantId, projectAId));
        expect(contractorNames).not.toContain(name);
        const unitNames = await listProjectUnitNames(db, pScope(tenantId, projectAId));
        expect(unitNames).not.toContain(name);

        // 同类型同名不释放：唯一键仍占用，重复新建 409。
        const duplicate = await handle.app.inject({
          method: 'POST',
          url: '/company/parties',
          headers: headers(adminToken, tenantId),
          payload: { type: 'contractor', name },
        });
        expect(duplicate.statusCode).toBe(409);
        expect(duplicate.json<{ code: string }>().code).toBe('PARTY_NAME_EXISTS');
      });
    });

    it('路由层：PATCH isActive 停用即时 401；同值不吊销；DELETE 软删、重复删除 404、他公司 404', async () => {
      await withStateApp(database, 'route_state', async ({ db, handle, fixture, adminToken }) => {
        const { tenantId, projectAId } = fixture.tenantA;
        const party = await createPartyRecord(db, tenantId, 'owner', '测试-路由停用单位（测试）');
        await linkPartyToProject(db, pScope(tenantId, projectAId), party.id);
        const contact = await createExternalContact(db, tenantId, party.id, '测试-路由停用联系人（测试）');
        await addProjectMember(db, pScope(tenantId, projectAId), {
          tenantMemberId: contact.memberId,
          position: 'external',
        });
        const tokens = await loginTwice(handle, contact.phone);
        const before = await sessionState(db, contact.userId);

        // 与当前值相同的 isActive 不算状态转换：不写、不吊销、不递增版本。
        const sameValue = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${party.id}?type=owner`,
          headers: headers(adminToken, tenantId),
          payload: { isActive: true },
        });
        expect(sameValue.statusCode).toBe(200);
        expect(sameValue.json<{ isActive: boolean }>().isActive).toBe(true);
        expect(await sessionState(db, contact.userId)).toEqual(before);

        // 资料更新与停用同一事务：改名 + isActive=false，旧令牌立即 401。
        const deactivated = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${party.id}?type=owner`,
          headers: headers(adminToken, tenantId),
          payload: { name: '测试-路由停用改名（测试）', isActive: false },
        });
        expect(deactivated.statusCode).toBe(200);
        expect(deactivated.json<{ name: string; isActive: boolean }>()).toMatchObject({
          name: '测试-路由停用改名（测试）',
          isActive: false,
        });
        const afterDeactivate = await sessionState(db, contact.userId);
        expect(afterDeactivate.tokenVersion).toBe(before.tokenVersion + 1);
        expect(afterDeactivate.revoked).toEqual([true, true]);
        for (const token of tokens) {
          await expectUnauthenticated(handle, '/auth/me', token);
          await expectUnauthenticated(handle, `/projects/${projectAId}/access`, token);
        }
        const memberAfter = await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
          [tenantId, contact.memberId],
        );
        expect(memberAfter.rows[0]?.is_active).toBe(false);
        const projectAfter = await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM project_members
           WHERE tenant_id = $1 AND tenant_member_id = $2`,
          [tenantId, contact.memberId],
        );
        expect(projectAfter.rows[0]?.is_active).toBe(false);

        // 启用单位不恢复联系人与项目岗位，也不额外递增版本。
        const versionBeforeEnable = (await sessionState(db, contact.userId)).tokenVersion;
        const enabled = await handle.app.inject({
          method: 'PATCH',
          url: `/company/parties/${party.id}?type=owner`,
          headers: headers(adminToken, tenantId),
          payload: { isActive: true },
        });
        expect(enabled.statusCode).toBe(200);
        expect(enabled.json<{ isActive: boolean }>().isActive).toBe(true);
        const memberAfterEnable = await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
          [tenantId, contact.memberId],
        );
        expect(memberAfterEnable.rows[0]?.is_active).toBe(false);
        const projectAfterEnable = await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM project_members
           WHERE tenant_id = $1 AND tenant_member_id = $2`,
          [tenantId, contact.memberId],
        );
        expect(projectAfterEnable.rows[0]?.is_active).toBe(false);
        expect((await sessionState(db, contact.userId)).tokenVersion).toBe(versionBeforeEnable);

        // DELETE：软删 204，重复删除 404，他公司 ID 404。
        const removable = await createPartyRecord(db, tenantId, 'authority', '测试-路由可删单位（测试）');
        const deleted = await handle.app.inject({
          method: 'DELETE',
          url: `/company/parties/${removable.id}?type=authority`,
          headers: headers(adminToken, tenantId),
        });
        expect(deleted.statusCode).toBe(204);
        const deletedRow = await db.query<{ is_active: boolean; deleted_at: Date | null }>(
          `SELECT is_active, deleted_at FROM parties WHERE tenant_id = $1 AND id = $2`,
          [tenantId, removable.id],
        );
        expect(deletedRow.rows[0]?.is_active).toBe(false);
        expect(deletedRow.rows[0]?.deleted_at).not.toBeNull();
        const deleteAgain = await handle.app.inject({
          method: 'DELETE',
          url: `/company/parties/${removable.id}?type=authority`,
          headers: headers(adminToken, tenantId),
        });
        expect(deleteAgain.statusCode).toBe(404);

        const otherTenantParty = await createPartyRecord(
          db,
          fixture.tenantB.tenantId,
          'authority',
          '测试-他公司单位（测试）',
        );
        const crossTenantDelete = await handle.app.inject({
          method: 'DELETE',
          url: `/company/parties/${otherTenantParty.id}?type=authority`,
          headers: headers(adminToken, tenantId),
        });
        expect(crossTenantDelete.statusCode).toBe(404);
      });
    });

    it('历史多归属：停用一处后重新登录只能进入仍有效归属，不能再进被停关系', async () => {
      await withStateApp(database, 'multi_membership', async ({ db, handle, fixture }) => {
        const { tenantId, projectAId } = fixture.tenantA;
        const tenantCId = fixture.tenantC.tenantId;
        const partyA = await createPartyRecord(db, tenantId, 'owner', '测试-多归属甲单位（测试）');
        const partyC = await createPartyRecord(db, tenantCId, 'owner', '测试-多归属丙单位（测试）');
        await linkPartyToProject(db, pScope(tenantId, projectAId), partyA.id);

        const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
        const user = await createUser(db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-多归属外部用户（测试）',
          passwordHash,
        });
        const memberA = await addTenantMember(db, tScope(tenantId), {
          userId: user.id,
          kind: 'external',
          partyId: partyA.id,
        });
        await addTenantMember(db, tScope(tenantCId), {
          userId: user.id,
          kind: 'external',
          partyId: partyC.id,
        });
        await addProjectMember(db, pScope(tenantId, projectAId), {
          tenantMemberId: memberA.id,
          position: 'external',
        });

        const oldToken = await loginToken(handle.app, user.phone);
        await db.transaction(async (tx) => {
          const transition = await deactivateParty(tx, tScope(tenantId), partyA.id, 'owner');
          await revokePartyAccountSessions(tx, requireTransition(transition));
        });
        await expectUnauthenticated(handle, '/auth/me', oldToken);
        await expectUnauthenticated(handle, `/projects/${projectAId}/access`, oldToken);

        const newToken = await loginToken(handle.app, user.phone);
        const me = await handle.app.inject({
          method: 'GET',
          url: '/auth/me',
          headers: { authorization: `Bearer ${newToken}` },
        });
        expect(me.statusCode).toBe(200);
        const body = me.json<{ tenants: Array<{ tenantId: string }> }>();
        expect(body.tenants.map((tenant) => tenant.tenantId)).toEqual([tenantCId]);
        const stoppedProject = await handle.app.inject({
          method: 'GET',
          url: `/projects/${projectAId}/access`,
          headers: { authorization: `Bearer ${newToken}` },
        });
        expect([403, 404]).toContain(stoppedProject.statusCode);
      });
    });
  });
});