/**
 * F-97-8 联系人项目授权与访问位编辑服务（真实数据库集成用例）。
 *
 * 覆盖：同单位两人不同项目/访问位互不串权；撤销项目或收窄访问位后同一有效会话
 * 下一次请求立即 403 且不吊销会话；施工单位提交访问位被拒；主管部门显式分配不受
 * 单位项目关联上限限制；建设/施工单位只能选已关联项目；他租户项目按 404 口径拒绝；
 * 非活跃项目成员按唯一键复用；校验失败与调用方回滚均零部分写入。
 *
 * 本机没有测试库时由 `registerDatabaseSuite` 条件注册并明确说明跳过原因。
 */

import { describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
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
import { addProjectMember } from './project-members.ts';
import { createDb, type Db } from './db.ts';
import { DATA_ERROR_CODES } from './errors.ts';
import { deactivatePartyContact, deletePartyContact } from './party-state.ts';
import { savePartyAccountProjects } from './party-account-projects.ts';
import { createParty, linkPartyToProject } from './parties.ts';
import { nextUniqueTestPhone } from './test-phone.ts';
import { pScope, tScope } from './test-scope.ts';
import { addTenantMember } from './tenant-members.ts';
import { createUser } from './users.ts';
import {
  ACCESS_TEST_PASSWORD,
  loginToken,
  seedAccessFixture,
  type AccessFixture,
} from '../routes/access-test-seed.ts';

const BASE_ENV: ApiEnv = {
  APP_ENV: 'test',
  PORT: 3100,
  HOST: '127.0.0.1',
  LOG_LEVEL: 'trace',
  TOKEN_SECRET: '（测试）假签名密钥-0123456789abcdefghijklmnopqrstuvwxyz',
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

interface ProjectServiceContext {
  readonly db: Db;
  readonly handle: AppHandle;
  readonly fixture: AccessFixture;
}

interface ContactFixture {
  readonly userId: string;
  readonly phone: string;
  readonly memberId: string;
  readonly partyId: string;
}

async function withProjectService(
  database: DatabaseSuite,
  suffix: string,
  fn: (context: ProjectServiceContext) => Promise<void>,
): Promise<void> {
  const schema = `${database.schema}_${suffix}`;
  const url = withSchema(database.config.migrationUrl, schema);
  let db: Db | null = null;
  let handle: AppHandle | null = null;
  try {
    expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
    db = createDb(url);
    handle = buildApp({ env: BASE_ENV, db, sink: { write: () => {} } });
    await handle.app.ready();
    const fixture = await seedAccessFixture(db);
    await fn({ db, handle, fixture });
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

async function createContact(
  db: Db,
  tenantId: string,
  partyId: string,
  displayName: string,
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
  });
  return { userId: user.id, phone: user.phone, memberId: member.id, partyId };
}

async function createTestParty(
  db: Db,
  tenantId: string,
  type: 'authority' | 'owner' | 'contractor',
  name: string,
): Promise<string> {
  const party = await createParty(db, tScope(tenantId), { type, name });
  return party.id;
}

function authHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

async function getStatus(handle: AppHandle, url: string, token: string): Promise<number> {
  const response = await handle.app.inject({
    method: 'GET',
    url,
    headers: authHeaders(token),
  });
  return response.statusCode;
}

interface MembershipRow {
  readonly id: string;
  readonly project_id: string;
  readonly is_active: boolean;
  readonly role_code: string;
}

async function membershipRows(
  db: Db,
  tenantId: string,
  memberId: string,
): Promise<readonly MembershipRow[]> {
  const result = await db.query<MembershipRow>(
    `SELECT pm.id, pm.project_id, pm.is_active, r.code AS role_code
     FROM project_members pm
     INNER JOIN roles r ON r.id = pm.role_id
     WHERE pm.tenant_id = $1 AND pm.tenant_member_id = $2
     ORDER BY pm.project_id`,
    [tenantId, memberId],
  );
  return result.rows;
}

async function memberAccess(
  db: Db,
  tenantId: string,
  memberId: string,
): Promise<number | null> {
  const result = await db.query<{ party_access: number | null }>(
    `SELECT party_access FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
    [tenantId, memberId],
  );
  // issue#331：先断言联系人恰有一行，避免把「联系人不存在」与「访问位为 NULL」混为一谈。
  expect(result.rows).toHaveLength(1);
  return result.rows[0]?.party_access ?? null;
}

interface SessionFacts {
  readonly tokenVersion: number;
  readonly revoked: readonly boolean[];
}

async function sessionFacts(db: Db, userId: string): Promise<SessionFacts> {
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

async function projectIdsForMember(
  db: Db,
  tenantId: string,
  memberId: string,
): Promise<readonly string[]> {
  const rows = await membershipRows(db, tenantId, memberId);
  return rows.filter((row) => row.is_active).map((row) => row.project_id);
}

describe('需要真实数据库：F-97-8 联系人项目授权与访问位', () => {
  registerDatabaseSuite('联系人项目授权与访问位', (database: DatabaseSuite) => {
    it(
      '同单位两人不同项目/访问位互不串权；撤销或收窄后同一会话立即 403',
      async () => {
        await withProjectService(database, 'two_contacts', async ({ db, handle, fixture }) => {
          const { tenantId, projectAId, projectBId } = fixture.tenantA;
          const partyId = await createTestParty(
            db,
            tenantId,
            'authority',
            '（测试）授权主管部门（测试）',
          );
          const first = await createContact(db, tenantId, partyId, '（测试）授权联系人甲（测试）');
          const second = await createContact(db, tenantId, partyId, '（测试）授权联系人乙（测试）');

          const firstSaved = await db.transaction(async (tx) =>
            savePartyAccountProjects(tx, tScope(tenantId), {
              mode: 'create',
              partyId: first.partyId,
              tenantMemberId: first.memberId,
              projectIds: [projectAId],
              partyAccess: 1,
            }),
          );
          expect(firstSaved.partyId).toBe(partyId);
          expect(firstSaved.partyType).toBe('authority');
          expect(firstSaved.partyAccess).toBe(1);
          expect(firstSaved.projectIds).toEqual([projectAId]);

          const secondSaved = await db.transaction(async (tx) =>
            savePartyAccountProjects(tx, tScope(tenantId), {
              mode: 'create',
              partyId: second.partyId,
              tenantMemberId: second.memberId,
              projectIds: [projectBId],
              partyAccess: 4,
            }),
          );
          expect(secondSaved.partyAccess).toBe(4);
          expect(secondSaved.projectIds).toEqual([projectBId]);

          expect((await membershipRows(db, tenantId, first.memberId)).map((row) => row.role_code)).toEqual([
            'ext_authority',
          ]);
          expect((await membershipRows(db, tenantId, second.memberId)).map((row) => row.role_code)).toEqual([
            'ext_authority',
          ]);

          const firstToken = await loginToken(handle.app, first.phone);
          const secondToken = await loginToken(handle.app, second.phone);
          const firstBefore = await sessionFacts(db, first.userId);
          const secondBefore = await sessionFacts(db, second.userId);
          expect(firstBefore.revoked).toEqual([false]);
          expect(secondBefore.revoked).toEqual([false]);

          // 甲只有项目 A 首页；乙只有项目 B 事件提醒。
          expect(await getStatus(handle, `/projects/${projectAId}/home`, firstToken)).toBe(200);
          expect(await getStatus(handle, `/projects/${projectAId}/events`, firstToken)).toBe(403);
          expect(await getStatus(handle, `/projects/${projectBId}/home`, firstToken)).toBe(403);
          expect(await getStatus(handle, `/projects/${projectBId}/events`, secondToken)).toBe(200);
          expect(await getStatus(handle, `/projects/${projectBId}/home`, secondToken)).toBe(403);
          expect(await getStatus(handle, `/projects/${projectAId}/events`, secondToken)).toBe(403);

          const firstMe = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: authHeaders(firstToken),
          });
          expect(firstMe.statusCode).toBe(200);
          expect(
            firstMe
              .json<{ projects: { projectId: string }[] }>()
              .projects.map((project) => project.projectId),
          ).toEqual([projectAId]);

          // 撤销甲的项目 A：同一会话下一次请求立即 403，其余授权与会话不变。
          const revoked = await db.transaction(async (tx) =>
            savePartyAccountProjects(tx, tScope(tenantId), {
              mode: 'edit',
              partyId: first.partyId,
              tenantMemberId: first.memberId,
              projectIds: [],
            }),
          );
          expect(revoked.partyAccess).toBe(1);
          expect(revoked.projectIds).toEqual([]);
          expect((await membershipRows(db, tenantId, first.memberId)).map((row) => row.is_active)).toEqual([
            false,
          ]);

          expect(await getStatus(handle, `/projects/${projectAId}/home`, firstToken)).toBe(403);
          expect(await getStatus(handle, `/projects/${projectAId}/events`, firstToken)).toBe(403);
          const firstMeAfter = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: authHeaders(firstToken),
          });
          expect(firstMeAfter.statusCode).toBe(200);
          expect(firstMeAfter.json<{ projects: { projectId: string }[] }>().projects).toEqual([]);
          expect(await sessionFacts(db, first.userId)).toEqual(firstBefore);

          // 乙完全不受甲撤销影响。
          expect(await getStatus(handle, `/projects/${projectBId}/events`, secondToken)).toBe(200);
          expect(await getStatus(handle, `/projects/${projectBId}/home`, secondToken)).toBe(403);
          expect(await sessionFacts(db, second.userId)).toEqual(secondBefore);

          // 收窄乙的访问位到 0：同一会话立即失去项目 B，项目成员关系仍保留。
          const narrowed = await db.transaction(async (tx) =>
            savePartyAccountProjects(tx, tScope(tenantId), {
              mode: 'edit',
              partyId: second.partyId,
              tenantMemberId: second.memberId,
              projectIds: [projectBId],
              partyAccess: 0,
            }),
          );
          expect(narrowed.partyAccess).toBe(0);
          expect(narrowed.projectIds).toEqual([projectBId]);
          expect(await getStatus(handle, `/projects/${projectBId}/events`, secondToken)).toBe(403);
          expect(await getStatus(handle, `/projects/${projectBId}/home`, secondToken)).toBe(403);
          const secondMeAfter = await handle.app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: authHeaders(secondToken),
          });
          expect(secondMeAfter.statusCode).toBe(200);
          expect(secondMeAfter.json<{ projects: { projectId: string }[] }>().projects).toEqual([]);
          expect(await sessionFacts(db, second.userId)).toEqual(secondBefore);
          // 收窄访问位只影响权限计算结果，不撤销项目成员关系本身。
          expect((await membershipRows(db, tenantId, second.memberId)).map((row) => row.is_active)).toEqual([
            true,
          ]);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '施工单位提交访问位被拒；主管显式分配可取得未关联项目；建设/施工受关联上限约束',
      async () => {
        await withProjectService(database, 'selection', async ({ db, handle, fixture }) => {
          const { tenantId, projectAId, projectBId } = fixture.tenantA;

          const contractorPartyId = await createTestParty(
            db,
            tenantId,
            'contractor',
            '（测试）授权施工单位（测试）',
          );
          await linkPartyToProject(db, pScope(tenantId, projectAId), contractorPartyId);
          const contractorContact = await createContact(
            db,
            tenantId,
            contractorPartyId,
            '（测试）施工联系人（测试）',
          );

          // 施工单位提交任何访问位（含 0 与 7）都拒绝，且不落项目成员或访问位。
          for (const submitted of [0, 7]) {
            await expect(
              db.transaction(async (tx) =>
                savePartyAccountProjects(tx, tScope(tenantId), {
                  mode: 'create',
                  partyId: contractorContact.partyId,
                  tenantMemberId: contractorContact.memberId,
                  projectIds: [projectAId],
                  partyAccess: submitted,
                }),
              ),
            ).rejects.toMatchObject({ code: DATA_ERROR_CODES.invalidPartyAccess });
            expect(await membershipRows(db, tenantId, contractorContact.memberId)).toEqual([]);
            expect(await memberAccess(db, tenantId, contractorContact.memberId)).toBeNull();
          }

          // 施工单位不提交访问位时保持 NULL：沿用 ext_contractor 的首页只读上限。
          const contractorSaved = await db.transaction(async (tx) =>
            savePartyAccountProjects(tx, tScope(tenantId), {
              mode: 'create',
              partyId: contractorContact.partyId,
              tenantMemberId: contractorContact.memberId,
              projectIds: [projectAId],
            }),
          );
          expect(contractorSaved.partyAccess).toBeNull();
          expect(contractorSaved.projectIds).toEqual([projectAId]);
          expect((await membershipRows(db, tenantId, contractorContact.memberId)).map((row) => row.role_code)).toEqual([
            'ext_contractor',
          ]);

          const contractorToken = await loginToken(handle.app, contractorContact.phone);
          expect(await getStatus(handle, `/projects/${projectAId}/home`, contractorToken)).toBe(200);
          expect(await getStatus(handle, `/projects/${projectAId}/archive/folders`, contractorToken)).toBe(
            403,
          );
          // 关联上限：施工单位不能选择未与本单位建立关联的项目 B。
          await expect(
            db.transaction(async (tx) =>
              savePartyAccountProjects(tx, tScope(tenantId), {
                mode: 'edit',
                partyId: contractorContact.partyId,
                tenantMemberId: contractorContact.memberId,
                projectIds: [projectBId],
              }),
            ),
          ).rejects.toMatchObject({ code: DATA_ERROR_CODES.projectNotFound });
          expect(await projectIdsForMember(db, tenantId, contractorContact.memberId)).toEqual([
            projectAId,
          ]);

          // 建设单位同样只能选已关联项目；混合有效与无效项目时整体不写。
          const ownerPartyId = await createTestParty(db, tenantId, 'owner', '（测试）授权建设单位（测试）');
          await linkPartyToProject(db, pScope(tenantId, projectAId), ownerPartyId);
          const ownerContact = await createContact(db, tenantId, ownerPartyId, '（测试）建设联系人（测试）');
          await expect(
            db.transaction(async (tx) =>
              savePartyAccountProjects(tx, tScope(tenantId), {
                mode: 'create',
                partyId: ownerContact.partyId,
                tenantMemberId: ownerContact.memberId,
                projectIds: [projectAId, projectBId],
              }),
            ),
          ).rejects.toMatchObject({ code: DATA_ERROR_CODES.projectNotFound });
          expect(await membershipRows(db, tenantId, ownerContact.memberId)).toEqual([]);
          expect(await memberAccess(db, tenantId, ownerContact.memberId)).toBeNull();

          // 建设单位未提交访问位时落库 0（空 ≠ 全选）。
          const ownerSaved = await db.transaction(async (tx) =>
            savePartyAccountProjects(tx, tScope(tenantId), {
              mode: 'create',
              partyId: ownerContact.partyId,
              tenantMemberId: ownerContact.memberId,
              projectIds: [projectAId],
            }),
          );
          expect(ownerSaved.partyAccess).toBe(0);
          expect(ownerSaved.projectIds).toEqual([projectAId]);

          // 主管部门由管理员显式分配：项目 B 原先未与单位关联，服务在同一事务内补建关联。
          // 项目 ID 用大写形式提交，服务规范化后再校验/写入（issue#330）。
          const authorityPartyId = await createTestParty(
            db,
            tenantId,
            'authority',
            '（测试）授权主管显式分配（测试）',
          );
          const authorityContact = await createContact(
            db,
            tenantId,
            authorityPartyId,
            '（测试）主管显式分配联系人（测试）',
          );
          // 预期单位与联系人实际单位不一致时按「联系人不存在」处理（issue#332）。
          await expect(
            db.transaction(async (tx) =>
              savePartyAccountProjects(tx, tScope(tenantId), {
                mode: 'create',
                partyId: ownerPartyId,
                tenantMemberId: authorityContact.memberId,
                projectIds: [projectBId],
              }),
            ),
          ).rejects.toMatchObject({ code: DATA_ERROR_CODES.memberNotFound });
          expect(await membershipRows(db, tenantId, authorityContact.memberId)).toEqual([]);

          const beforeLink = await db.query<{ count: string }>(
            `SELECT count(*)::text AS count FROM project_parties
             WHERE tenant_id = $1 AND party_id = $2 AND project_id = $3`,
            [tenantId, authorityPartyId, projectBId],
          );
          expect(beforeLink.rows[0]?.count).toBe('0');

          const authoritySaved = await db.transaction(async (tx) =>
            savePartyAccountProjects(tx, tScope(tenantId), {
              mode: 'create',
              partyId: authorityContact.partyId,
              tenantMemberId: authorityContact.memberId,
              projectIds: [projectBId.toUpperCase()],
            }),
          );
          expect(authoritySaved.partyAccess).toBe(0);
          expect(authoritySaved.projectIds).toEqual([projectBId]);
          const afterLink = await db.query<{ count: string }>(
            `SELECT count(*)::text AS count FROM project_parties
             WHERE tenant_id = $1 AND party_id = $2 AND project_id = $3`,
            [tenantId, authorityPartyId, projectBId],
          );
          expect(afterLink.rows[0]?.count).toBe('1');
          expect((await membershipRows(db, tenantId, authorityContact.memberId)).map((row) => row.role_code)).toEqual([
            'ext_authority',
          ]);

          const authorityToken = await loginToken(handle.app, authorityContact.phone);
          // 新建主管未提交访问位按 0 写入，项目首页/归档/事件均为 403（空 ≠ 全选）。
          for (const path of ['home', 'archive/folders', 'events']) {
            expect(await getStatus(handle, `/projects/${projectBId}/${path}`, authorityToken)).toBe(403);
          }

          const granted = await db.transaction(async (tx) =>
            savePartyAccountProjects(tx, tScope(tenantId), {
              mode: 'edit',
              partyId: authorityContact.partyId,
              tenantMemberId: authorityContact.memberId,
              projectIds: [projectBId],
              partyAccess: 7,
            }),
          );
          expect(granted.partyAccess).toBe(7);
          for (const path of ['home', 'archive/folders', 'events']) {
            expect(await getStatus(handle, `/projects/${projectBId}/${path}`, authorityToken)).toBe(200);
          }

          // 非法访问位 8 / -1 / 1.5 一律拒绝，且不改变原访问位与项目集合。
          for (const invalidAccess of [8, -1, 1.5]) {
            await expect(
              db.transaction(async (tx) =>
                savePartyAccountProjects(tx, tScope(tenantId), {
                  mode: 'edit',
                  partyId: authorityContact.partyId,
                  tenantMemberId: authorityContact.memberId,
                  projectIds: [projectBId],
                  partyAccess: invalidAccess,
                }),
              ),
            ).rejects.toMatchObject({ code: DATA_ERROR_CODES.invalidPartyAccess });
            expect(await memberAccess(db, tenantId, authorityContact.memberId)).toBe(7);
          }

          // 非零掩码收窄（7 → 5，去掉归档位）：同一会话保留资源 200、撤销资源 403。
          const narrowed = await db.transaction(async (tx) =>
            savePartyAccountProjects(tx, tScope(tenantId), {
              mode: 'edit',
              partyId: authorityContact.partyId,
              tenantMemberId: authorityContact.memberId,
              projectIds: [projectBId],
              partyAccess: 5,
            }),
          );
          expect(narrowed.partyAccess).toBe(5);
          expect(narrowed.projectIds).toEqual([projectBId]);
          expect(await getStatus(handle, `/projects/${projectBId}/home`, authorityToken)).toBe(200);
          expect(await getStatus(handle, `/projects/${projectBId}/events`, authorityToken)).toBe(200);
          expect(await getStatus(handle, `/projects/${projectBId}/archive/folders`, authorityToken)).toBe(403);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '已有非活跃项目成员按唯一键复用，集合外只撤本人历史行',
      async () => {
        await withProjectService(database, 'reuse', async ({ db, fixture }) => {
          const { tenantId, projectAId, projectBId } = fixture.tenantA;
          const partyId = await createTestParty(
            db,
            tenantId,
            'authority',
            '（测试）复用项目成员单位（测试）',
          );
          await linkPartyToProject(db, pScope(tenantId, projectAId), partyId);
          const first = await createContact(db, tenantId, partyId, '（测试）复用联系人甲（测试）');
          const second = await createContact(db, tenantId, partyId, '（测试）复用联系人乙（测试）');

          const created = await addProjectMember(db, pScope(tenantId, projectAId), {
            tenantMemberId: first.memberId,
            position: 'external',
          });
          await db.query(`UPDATE project_members SET is_active = FALSE WHERE id = $1`, [created.id]);

          const firstSaved = await db.transaction(async (tx) =>
            savePartyAccountProjects(tx, tScope(tenantId), {
              mode: 'edit',
              partyId: first.partyId,
              tenantMemberId: first.memberId,
              projectIds: [projectAId],
            }),
          );
          expect(firstSaved.projectIds).toEqual([projectAId]);
          const reused = await membershipRows(db, tenantId, first.memberId);
          expect(reused).toHaveLength(1);
          expect(reused[0]?.id).toBe(created.id);
          expect(reused[0]?.is_active).toBe(true);

          // 再次提交同一集合仍复用原行，不重复插入。
          await db.transaction(async (tx) =>
            savePartyAccountProjects(tx, tScope(tenantId), {
              mode: 'edit',
              partyId: first.partyId,
              tenantMemberId: first.memberId,
              projectIds: [projectAId],
            }),
          );
          const stillOne = await membershipRows(db, tenantId, first.memberId);
          expect(stillOne).toHaveLength(1);
          expect(stillOne[0]?.id).toBe(created.id);

          // 增加项目 B 后再撤销：B 的历史行保留但非活跃，其他联系人的授权不动。
          await db.transaction(async (tx) =>
            savePartyAccountProjects(tx, tScope(tenantId), {
              mode: 'edit',
              partyId: first.partyId,
              tenantMemberId: first.memberId,
              projectIds: [projectAId, projectBId],
            }),
          );
          await db.transaction(async (tx) =>
            savePartyAccountProjects(tx, tScope(tenantId), {
              mode: 'create',
              partyId: second.partyId,
              tenantMemberId: second.memberId,
              projectIds: [projectBId],
              partyAccess: 1,
            }),
          );
          const beforeRevoke = await membershipRows(db, tenantId, first.memberId);
          const projectBRow = beforeRevoke.find((row) => row.project_id === projectBId);
          expect(projectBRow?.is_active).toBe(true);

          await db.transaction(async (tx) =>
            savePartyAccountProjects(tx, tScope(tenantId), {
              mode: 'edit',
              partyId: first.partyId,
              tenantMemberId: first.memberId,
              projectIds: [projectAId],
            }),
          );
          const afterRevoke = await membershipRows(db, tenantId, first.memberId);
          expect(afterRevoke).toHaveLength(2);
          const projectBAfter = afterRevoke.find((row) => row.project_id === projectBId);
          expect(projectBAfter?.id).toBe(projectBRow?.id);
          expect(projectBAfter?.is_active).toBe(false);
          expect(afterRevoke.find((row) => row.project_id === projectAId)?.is_active).toBe(true);

          const secondRows = await membershipRows(db, tenantId, second.memberId);
          expect(secondRows).toHaveLength(1);
          expect(secondRows[0]?.project_id).toBe(projectBId);
          expect(secondRows[0]?.is_active).toBe(true);
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '联系人/单位停用或软删时拒绝授权，且不恢复已撤岗位',
      async () => {
        await withProjectService(database, 'inactive', async ({ db, fixture }) => {
          const { tenantId, projectAId } = fixture.tenantA;

          // 联系人停用：拒绝编辑，已撤项目成员保持非活跃。
          const contactPartyId = await createTestParty(
            db,
            tenantId,
            'owner',
            '（测试）停用联系人单位（测试）',
          );
          await linkPartyToProject(db, pScope(tenantId, projectAId), contactPartyId);
          const contact = await createContact(db, tenantId, contactPartyId, '（测试）停用联系人（测试）');
          await db.transaction(async (tx) =>
            savePartyAccountProjects(tx, tScope(tenantId), {
              mode: 'create',
              partyId: contact.partyId,
              tenantMemberId: contact.memberId,
              projectIds: [projectAId],
              partyAccess: 7,
            }),
          );
          await db.transaction(async (tx) =>
            deactivatePartyContact(tx, tScope(tenantId), contact.memberId),
          );
          await expect(
            db.transaction(async (tx) =>
              savePartyAccountProjects(tx, tScope(tenantId), {
                mode: 'edit',
                partyId: contact.partyId,
                tenantMemberId: contact.memberId,
                projectIds: [projectAId],
                partyAccess: 7,
              }),
            ),
          ).rejects.toMatchObject({ code: DATA_ERROR_CODES.memberInactive });
          expect(
            (await membershipRows(db, tenantId, contact.memberId)).map((row) => row.is_active),
          ).toEqual([false]);
          expect(await memberAccess(db, tenantId, contact.memberId)).toBe(7);

          // 联系人软删：按不存在处理，且不恢复项目成员。
          const deletedContactPartyId = await createTestParty(
            db,
            tenantId,
            'owner',
            '（测试）软删联系人单位（测试）',
          );
          await linkPartyToProject(db, pScope(tenantId, projectAId), deletedContactPartyId);
          const deletedContact = await createContact(
            db,
            tenantId,
            deletedContactPartyId,
            '（测试）软删联系人（测试）',
          );
          await db.transaction(async (tx) =>
            savePartyAccountProjects(tx, tScope(tenantId), {
              mode: 'create',
              partyId: deletedContact.partyId,
              tenantMemberId: deletedContact.memberId,
              projectIds: [projectAId],
            }),
          );
          await db.transaction(async (tx) =>
            deletePartyContact(tx, tScope(tenantId), deletedContact.memberId),
          );
          await expect(
            db.transaction(async (tx) =>
              savePartyAccountProjects(tx, tScope(tenantId), {
                mode: 'edit',
                partyId: deletedContact.partyId,
                tenantMemberId: deletedContact.memberId,
                projectIds: [projectAId],
              }),
            ),
          ).rejects.toMatchObject({ code: DATA_ERROR_CODES.memberNotFound });
          expect(
            (await membershipRows(db, tenantId, deletedContact.memberId)).map((row) => row.is_active),
          ).toEqual([false]);

          // 单位停用、单位软删：联系人仍为启用状态时也要拒绝（直接准备合法库状态）。
          for (const condition of ['inactive', 'deleted'] as const) {
            const partyId = await createTestParty(
              db,
              tenantId,
              'owner',
              `（测试）单位${condition === 'inactive' ? '停用' : '软删'}（测试）`,
            );
            await linkPartyToProject(db, pScope(tenantId, projectAId), partyId);
            const contactUnderParty = await createContact(
              db,
              tenantId,
              partyId,
              '（测试）单位状态联系人（测试）',
            );
            if (condition === 'inactive') {
              await db.query(`UPDATE parties SET is_active = FALSE WHERE tenant_id = $1 AND id = $2`, [
                tenantId,
                partyId,
              ]);
            } else {
              await db.query(
                `UPDATE parties SET is_active = FALSE, deleted_at = NOW()
                 WHERE tenant_id = $1 AND id = $2`,
                [tenantId, partyId],
              );
            }
            await expect(
              db.transaction(async (tx) =>
                savePartyAccountProjects(tx, tScope(tenantId), {
                  mode: 'create',
                  partyId: contactUnderParty.partyId,
                  tenantMemberId: contactUnderParty.memberId,
                  projectIds: [projectAId],
                  partyAccess: 0,
                }),
              ),
            ).rejects.toMatchObject({ code: DATA_ERROR_CODES.memberInactive });
            expect(await membershipRows(db, tenantId, contactUnderParty.memberId)).toEqual([]);
          }
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );

    it(
      '他租户项目与服务失败不留下部分写入；调用方回滚时整体不落库',
      async () => {
        await withProjectService(database, 'atomic', async ({ db, fixture }) => {
          const { tenantId, projectAId, projectBId } = fixture.tenantA;
          const { tenantId: otherTenantId, projectId: otherProjectId } = fixture.tenantB;

          const partyId = await createTestParty(
            db,
            tenantId,
            'authority',
            '（测试）零部分写入单位（测试）',
          );
          const contact = await createContact(db, tenantId, partyId, '（测试）零部分写入联系人（测试）');

          // 编辑时访问位合法、但项目集合含他租户项目：校验先失败，访问位与项目都不写。
          await db.transaction(async (tx) =>
            savePartyAccountProjects(tx, tScope(tenantId), {
              mode: 'create',
              partyId: contact.partyId,
              tenantMemberId: contact.memberId,
              projectIds: [projectAId],
              partyAccess: 1,
            }),
          );
          await expect(
            db.transaction(async (tx) =>
              savePartyAccountProjects(tx, tScope(tenantId), {
                mode: 'edit',
                partyId: contact.partyId,
                tenantMemberId: contact.memberId,
                projectIds: [projectAId, otherProjectId],
                partyAccess: 7,
              }),
            ),
          ).rejects.toMatchObject({ code: DATA_ERROR_CODES.projectNotFound });
          expect(await memberAccess(db, tenantId, contact.memberId)).toBe(1);
          expect(await projectIdsForMember(db, tenantId, contact.memberId)).toEqual([projectAId]);
          expect(await membershipRows(db, tenantId, contact.memberId)).toHaveLength(1);

          // 他租户项目没有在本公司产生项目关联或项目成员。
          const crossLink = await db.query<{ count: string }>(
            `SELECT count(*)::text AS count FROM project_parties
             WHERE tenant_id = $1 AND project_id = $2`,
            [tenantId, otherProjectId],
          );
          expect(crossLink.rows[0]?.count).toBe('0');
          const otherTenantProject = await db.query<{ tenant_id: string }>(
            `SELECT tenant_id FROM projects WHERE id = $1`,
            [otherProjectId],
          );
          expect(otherTenantProject.rows[0]?.tenant_id).toBe(otherTenantId);

          // 新建联系人的校验失败同样零部分写入。
          const fresh = await createContact(db, tenantId, partyId, '（测试）零部分新建联系人（测试）');
          await expect(
            db.transaction(async (tx) =>
              savePartyAccountProjects(tx, tScope(tenantId), {
                mode: 'create',
                partyId: fresh.partyId,
                tenantMemberId: fresh.memberId,
                projectIds: [projectAId, otherProjectId],
                partyAccess: 7,
              }),
            ),
          ).rejects.toMatchObject({ code: DATA_ERROR_CODES.projectNotFound });
          expect(await membershipRows(db, tenantId, fresh.memberId)).toEqual([]);
          expect(await memberAccess(db, tenantId, fresh.memberId)).toBeNull();

          // 调用方在服务成功后抛错：由调用方事务整体回滚，不留下项目或访问位。
          await expect(
            db.transaction(async (tx) => {
              await savePartyAccountProjects(tx, tScope(tenantId), {
                mode: 'edit',
                partyId: fresh.partyId,
                tenantMemberId: fresh.memberId,
                projectIds: [projectAId],
                partyAccess: 5,
              });
              throw new Error('（测试）调用方主动回滚（测试）');
            }),
          ).rejects.toThrow('（测试）调用方主动回滚（测试）');
          expect(await membershipRows(db, tenantId, fresh.memberId)).toEqual([]);
          expect(await memberAccess(db, tenantId, fresh.memberId)).toBeNull();

          // 原先未与单位关联的项目：服务在同一事务内补建 project_parties 后调用方抛错，
          // 单位关联、个人项目成员与访问位都必须随事务一起回滚（issue#331）。
          const unlinkedBefore = await db.query<{ count: string }>(
            `SELECT count(*)::text AS count FROM project_parties
             WHERE tenant_id = $1 AND party_id = $2 AND project_id = $3`,
            [tenantId, partyId, projectBId],
          );
          expect(unlinkedBefore.rows[0]?.count).toBe('0');
          await expect(
            db.transaction(async (tx) => {
              await savePartyAccountProjects(tx, tScope(tenantId), {
                mode: 'edit',
                partyId: fresh.partyId,
                tenantMemberId: fresh.memberId,
                projectIds: [projectBId],
                partyAccess: 6,
              });
              throw new Error('（测试）补建关联后回滚（测试）');
            }),
          ).rejects.toThrow('（测试）补建关联后回滚（测试）');
          const unlinkedAfter = await db.query<{ count: string }>(
            `SELECT count(*)::text AS count FROM project_parties
             WHERE tenant_id = $1 AND party_id = $2 AND project_id = $3`,
            [tenantId, partyId, projectBId],
          );
          expect(unlinkedAfter.rows[0]?.count).toBe('0');
          expect(await membershipRows(db, tenantId, fresh.memberId)).toEqual([]);
          expect(await memberAccess(db, tenantId, fresh.memberId)).toBeNull();
        });
      },
      DATABASE_INTEGRATION_TIMEOUT_MS,
    );
  });
});