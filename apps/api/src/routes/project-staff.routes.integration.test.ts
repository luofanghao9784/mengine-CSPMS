/**
 * F-96b 公司侧项目普通人员（专业监理工程师 / 安全监理工程师 / 监理员）接口集成用例。
 *
 * 覆盖：增删改查回读、岗位白名单与同岗位多人、成员资格、已结束项目、总监/外部行不可改、
 * 双向权限、响应脱敏与并发加入。
 */

import { randomUUID } from 'node:crypto';

import { TENANT_PERMISSION_CODES } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import type { Db } from '../data/db.ts';
import { createDb } from '../data/db.ts';
import { promoteMemberToCompanyAdmin } from '../data/member-rules.ts';
import { createParty, linkPartyToProject } from '../data/parties.ts';
import { addProjectMember } from '../data/project-members.ts';
import { transitionProjectStatus } from '../data/project-status.ts';
import { createProject } from '../data/projects.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import {
  addTenantMember,
  findRoleIdByCode,
  provisionTenantOwnerMember,
  setTenantMemberActive,
} from '../data/tenant-members.ts';
import { createTenant } from '../data/tenants.ts';
import { createUser, setUserActive } from '../data/users.ts';
import type { ProjectStatus } from '../data/types.ts';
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
import { ACCESS_TEST_PASSWORD, loginToken } from './access-test-seed.ts';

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

const ALL_TENANT_PERMISSIONS: readonly string[] = [...TENANT_PERMISSION_CODES];

interface Fixture {
  readonly tenantAId: string;
  readonly tenantBId: string;
  readonly ownerToken: string;
  readonly adminToken: string;
  readonly plainToken: string;
  readonly readonlyToken: string;
  readonly specialToken: string;
  readonly externalToken: string;
  readonly tenantBAdminToken: string;
  readonly inactiveUserToken: string;
  readonly ownerMemberId: string;
  readonly adminMemberId: string;
  readonly plainMemberId: string;
  readonly readonlyMemberId: string;
  readonly specialMemberId: string;
  readonly externalMemberId: string;
  readonly inactiveMemberId: string;
  readonly inactiveUserMemberId: string;
  readonly tenantBMemberId: string;
  readonly staffMemberIds: readonly string[];
  readonly staffPhones: readonly string[];
  readonly projectId: string;
  readonly projectClosedId: string;
  readonly tenantBProjectId: string;
  readonly chiefProjectMemberId: string;
  readonly externalProjectMemberId: string;
  readonly plainProjectMemberId: string;
  readonly closedProjectMemberId: string;
}

interface TestContext {
  readonly db: Db;
  readonly app: Awaited<ReturnType<typeof buildApp>>['app'];
  readonly fixture: Fixture;
  readonly logs: readonly string[];
  close(): Promise<void>;
}

interface StaffItem {
  id: string;
  tenantMemberId: string;
  name: string;
  position: string;
  createdAt: string;
}

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  return url;
}

async function advanceTo(
  db: Db,
  tenantId: string,
  projectId: string,
  actorMemberId: string,
  target: ProjectStatus,
): Promise<void> {
  const chain: ReadonlyArray<{ readonly from: ProjectStatus; readonly to: ProjectStatus }> = [
    { from: 'in_progress', to: 'closing' },
    { from: 'closing', to: 'closed' },
  ];
  for (const step of chain) {
    const current = await db.query<{ status: ProjectStatus }>(
      `SELECT status FROM projects WHERE tenant_id = $1 AND id = $2`,
      [tenantId, projectId],
    );
    const status = current.rows[0]?.status;
    if (status === undefined) throw new Error('项目不存在');
    if (status === target) return;
    if (status === step.from) {
      await transitionProjectStatus(db, tScope(tenantId), {
        projectId,
        toStatus: step.to,
        actorMemberId,
        actorPermissions: ALL_TENANT_PERMISSIONS,
        expectedFromStatus: step.from,
      });
    }
  }
  const final = await db.query<{ status: ProjectStatus }>(
    `SELECT status FROM projects WHERE tenant_id = $1 AND id = $2`,
    [tenantId, projectId],
  );
  if (final.rows[0]?.status !== target) {
    throw new Error(`无法推进到目标状态 ${target}，当前 ${final.rows[0]?.status ?? 'missing'}`);
  }
}

async function setup(config: DatabaseSuite['config'], suffix: string): Promise<TestContext> {
  const schema = `${config.schema}_${suffix}`;
  const url = await migrateFreshSchema(config.migrationUrl, schema);
  const db = createDb(url);
  const logs: string[] = [];
  const handle = buildApp({
    env: BASE_ENV,
    db,
    sink: { write: (chunk) => logs.push(chunk) },
  });
  await handle.app.ready();

  const passwordHash = await hashPassword(ACCESS_TEST_PASSWORD);
  const adminRoleId = await findRoleIdByCode(db, 'company_admin');
  const userRoleId = await findRoleIdByCode(db, 'company_user');
  const readonlyRoleId = await findRoleIdByCode(db, 'company_readonly');
  const specialRoleId = await findRoleIdByCode(db, 'company_special');

  const makeUser = async (displayName: string) =>
    createUser(db, { phone: nextUniqueTestPhone(), displayName, passwordHash });

  const addStaff = async (
    tenantId: string,
    userId: string,
    roleId: string,
  ) =>
    addTenantMember(db, tScope(tenantId), {
      userId,
      kind: 'staff',
      roleId,
    });

  const tenantA = await createTenant(db, `测试-租户甲F96b（演示）-${Date.now()}`);
  const tenantB = await createTenant(db, `测试-租户乙F96b（演示）-${Date.now() + 1}`);

  const ownerUser = await makeUser('测试-主管理员（演示）');
  const adminUser = await makeUser('测试-副管理员（演示）');
  const plainUser = await makeUser('测试-普通用户（演示）');
  const readonlyUser = await makeUser('测试-只读用户（演示）');
  const specialUser = await makeUser('测试-特殊用户（演示）');
  const externalUser = await makeUser('测试-外部联系人（演示）');
  const chiefUser = await makeUser('测试-总监（演示）');
  const inactiveMemberUser = await makeUser('测试-停用成员（演示）');
  const inactiveUserMemberUser = await makeUser('测试-停用账号（演示）');
  const closedMemberUser = await makeUser('测试-已结束项目成员（演示）');
  const tenantBAdminUser = await makeUser('测试-他公司管理员（演示）');

  const candidateUsers = [];
  for (let index = 0; index < 5; index += 1) {
    candidateUsers.push(await makeUser(`测试-普通人员候选${index + 1}（演示）`));
  }

  const ownerMember = await provisionTenantOwnerMember(db, {
    tenantId: tenantA.id,
    userId: ownerUser.id,
    adminRoleId,
  });
  const adminMember = await addStaff(tenantA.id, adminUser.id, userRoleId);
  await promoteMemberToCompanyAdmin(db, tScope(tenantA.id), ownerMember.id, adminMember.id);
  const plainMember = await addStaff(tenantA.id, plainUser.id, userRoleId);
  const readonlyMember = await addStaff(tenantA.id, readonlyUser.id, readonlyRoleId);
  const specialMember = await addStaff(tenantA.id, specialUser.id, specialRoleId);
  await addStaff(tenantA.id, chiefUser.id, userRoleId);
  const candidateMembers = [];
  for (const user of candidateUsers) {
    candidateMembers.push(await addStaff(tenantA.id, user.id, userRoleId));
  }
  const inactiveMember = await addStaff(tenantA.id, inactiveMemberUser.id, userRoleId);
  await setTenantMemberActive(db, tScope(tenantA.id), inactiveMember.id, false);
  const inactiveUserMember = await addStaff(tenantA.id, inactiveUserMemberUser.id, userRoleId);
  await addStaff(tenantA.id, closedMemberUser.id, userRoleId);

  const externalParty = await createParty(db, tScope(tenantA.id), {
    type: 'contractor',
    name: '测试-外部单位F96b（演示）',
  });
  const externalMember = await addTenantMember(db, tScope(tenantA.id), {
    userId: externalUser.id,
    kind: 'external',
    partyId: externalParty.id,
  });

  const project = await createProject(db, tScope(tenantA.id), {
    code: `测试-F96b-主-${suffix}`,
    name: '演示项目-F96b普通人员（测试）',
    startDate: '2026-01-01',
  });
  const projectClosed = await createProject(db, tScope(tenantA.id), {
    code: `测试-F96b-已结束-${suffix}`,
    name: '演示项目-F96b已结束（测试）',
    startDate: '2026-02-01',
  });
  const tenantBProject = await createProject(db, tScope(tenantB.id), {
    code: `测试-F96b-他公司-${suffix}`,
    name: '演示项目-F96b他公司（测试）',
    startDate: '2026-03-01',
  });

  await linkPartyToProject(db, pScope(tenantA.id, project.id), externalParty.id);

  const chiefProjectMember = await addProjectMember(db, pScope(tenantA.id, project.id), {
    tenantMemberId: (
      await db.query<{ id: string }>(
        `SELECT id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
        [tenantA.id, chiefUser.id],
      )
    ).rows[0]!.id,
    position: 'chief_supervisor',
  });
  const externalProjectMember = await addProjectMember(db, pScope(tenantA.id, project.id), {
    tenantMemberId: externalMember.id,
    position: 'external',
  });
  const plainProjectMember = await addProjectMember(db, pScope(tenantA.id, project.id), {
    tenantMemberId: plainMember.id,
    position: 'inspector',
  });
  const closedProjectMember = await addProjectMember(db, pScope(tenantA.id, projectClosed.id), {
    tenantMemberId: (
      await db.query<{ id: string }>(
        `SELECT id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
        [tenantA.id, closedMemberUser.id],
      )
    ).rows[0]!.id,
    position: 'inspector',
  });

  await advanceTo(db, tenantA.id, projectClosed.id, ownerMember.id, 'closed');

  const tenantBAdmin = await provisionTenantOwnerMember(db, {
    tenantId: tenantB.id,
    userId: tenantBAdminUser.id,
    adminRoleId,
  });

  const ownerToken = await loginToken(handle.app, ownerUser.phone);
  const adminToken = await loginToken(handle.app, adminUser.phone);
  const plainToken = await loginToken(handle.app, plainUser.phone);
  const readonlyToken = await loginToken(handle.app, readonlyUser.phone);
  const specialToken = await loginToken(handle.app, specialUser.phone);
  const externalToken = await loginToken(handle.app, externalUser.phone);
  const tenantBAdminToken = await loginToken(handle.app, tenantBAdminUser.phone);
  const inactiveUserToken = await loginToken(handle.app, inactiveUserMemberUser.phone);
  // 先拿到令牌再停用账号，验证「停用用户」拿旧令牌也进不来。
  await setUserActive(db, inactiveUserMemberUser.id, false);

  return {
    db,
    app: handle.app,
    logs,
    fixture: {
      tenantAId: tenantA.id,
      tenantBId: tenantB.id,
      ownerToken,
      adminToken,
      plainToken,
      readonlyToken,
      specialToken,
      externalToken,
      tenantBAdminToken,
      inactiveUserToken,
      ownerMemberId: ownerMember.id,
      adminMemberId: adminMember.id,
      plainMemberId: plainMember.id,
      readonlyMemberId: readonlyMember.id,
      specialMemberId: specialMember.id,
      externalMemberId: externalMember.id,
      inactiveMemberId: inactiveMember.id,
      inactiveUserMemberId: inactiveUserMember.id,
      tenantBMemberId: tenantBAdmin.id,
      staffMemberIds: candidateMembers.map((member) => member.id),
      staffPhones: candidateUsers.map((user) => user.phone),
      projectId: project.id,
      projectClosedId: projectClosed.id,
      tenantBProjectId: tenantBProject.id,
      chiefProjectMemberId: chiefProjectMember.id,
      externalProjectMemberId: externalProjectMember.id,
      plainProjectMemberId: plainProjectMember.id,
      closedProjectMemberId: closedProjectMember.id,
    },
    async close() {
      await handle.app.close();
      await handle.database.close();
      await db.close();
      await dropSchema(config.migrationUrl, schema);
    },
  };
}

function auth(token: string, tenantId: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId };
}

function staffPath(projectId: string): string {
  return `/company/projects/${projectId}/staff`;
}

function staffMemberPath(projectId: string, projectMemberId: string): string {
  return `/company/projects/${projectId}/staff/${projectMemberId}`;
}

async function getStaff(
  ctx: TestContext,
  token: string,
  projectId: string = ctx.fixture.projectId,
): Promise<StaffItem[]> {
  const response = await ctx.app.inject({
    method: 'GET',
    url: staffPath(projectId),
    headers: auth(token, ctx.fixture.tenantAId),
  });
  expect(response.statusCode).toBe(200);
  return response.json<{ staff: StaffItem[] }>().staff;
}

async function addStaffViaApi(
  ctx: TestContext,
  tenantMemberId: string,
  position: string,
  projectId: string = ctx.fixture.projectId,
): Promise<{ statusCode: number; body: Record<string, unknown> }> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: staffPath(projectId),
    headers: auth(ctx.fixture.ownerToken, ctx.fixture.tenantAId),
    payload: { tenantMemberId, position },
  });
  return { statusCode: response.statusCode, body: response.json<Record<string, unknown>>() };
}

describe('F-96b 项目普通人员接口', () => {
  registerDatabaseSuite('项目普通人员增删改查与回读', (database: DatabaseSuite) => {
    const { config } = database;

    it('验收1：增/改/移出后回读一致；移出后可重新启用并改岗位；总监/外部不在列表', async () => {
      const ctx = await setup(config, 'crud');
      try {
        const fixture = ctx.fixture;
        const initial = await getStaff(ctx, fixture.ownerToken);
        expect(initial).toHaveLength(1);
        expect(initial[0]).toMatchObject({
          id: fixture.plainProjectMemberId,
          tenantMemberId: fixture.plainMemberId,
          name: '测试-普通用户（演示）',
          position: 'inspector',
        });
        expect(Object.keys(initial[0]!).sort()).toEqual([
          'createdAt',
          'id',
          'name',
          'position',
          'tenantMemberId',
        ]);
        expect(initial.some((item) => item.id === fixture.chiefProjectMemberId)).toBe(false);
        expect(initial.some((item) => item.id === fixture.externalProjectMemberId)).toBe(false);

        const created = await addStaffViaApi(ctx, fixture.staffMemberIds[0]!, 'prof_supervisor');
        expect(created.statusCode).toBe(201);
        const createdMember = created.body as unknown as StaffItem;
        expect(createdMember).toMatchObject({
          tenantMemberId: fixture.staffMemberIds[0],
          position: 'prof_supervisor',
          name: '测试-普通人员候选1（演示）',
        });

        const afterCreate = await getStaff(ctx, fixture.ownerToken);
        expect(afterCreate).toHaveLength(2);
        expect(afterCreate.find((item) => item.id === createdMember.id)).toMatchObject({
          position: 'prof_supervisor',
        });

        const patched = await ctx.app.inject({
          method: 'PATCH',
          url: staffMemberPath(fixture.projectId, createdMember.id),
          headers: auth(fixture.ownerToken, fixture.tenantAId),
          payload: { position: 'safety_supervisor' },
        });
        expect(patched.statusCode).toBe(200);
        const patchedMember = patched.json<StaffItem>();
        expect(patchedMember).toMatchObject({
          id: createdMember.id,
          position: 'safety_supervisor',
        });
        expect(patchedMember.createdAt).toBe(createdMember.createdAt);

        const afterPatch = await getStaff(ctx, fixture.adminToken);
        expect(afterPatch.find((item) => item.id === createdMember.id)?.position).toBe(
          'safety_supervisor',
        );

        const removed = await ctx.app.inject({
          method: 'DELETE',
          url: staffMemberPath(fixture.projectId, createdMember.id),
          headers: auth(fixture.ownerToken, fixture.tenantAId),
        });
        expect(removed.statusCode).toBe(204);
        expect((await getStaff(ctx, fixture.ownerToken)).map((item) => item.id)).toEqual([
          fixture.plainProjectMemberId,
        ]);

        // 保留历史：行仍在，只是 is_active=false，不物理删除。
        const historical = await ctx.db.query<{ id: string; is_active: boolean; position: string }>(
          `SELECT id, is_active, position FROM project_members WHERE id = $1`,
          [createdMember.id],
        );
        expect(historical.rows[0]).toMatchObject({
          id: createdMember.id,
          is_active: false,
          position: 'safety_supervisor',
        });

        const reactivated = await addStaffViaApi(
          ctx,
          fixture.staffMemberIds[0]!,
          'inspector',
        );
        expect(reactivated.statusCode).toBe(201);
        expect(reactivated.body).toMatchObject({
          id: createdMember.id,
          tenantMemberId: fixture.staffMemberIds[0],
          position: 'inspector',
        });
        const reused = await ctx.db.query<{ count: number }>(
          `SELECT COUNT(*)::int AS count FROM project_members
           WHERE tenant_id = $1 AND project_id = $2 AND tenant_member_id = $3`,
          [fixture.tenantAId, fixture.projectId, fixture.staffMemberIds[0]],
        );
        expect(reused.rows[0]?.count).toBe(1);

        // 移出后该成员不再能访问该项目（沿用项目成员可见性）。
        const beforeRemoval = await ctx.app.inject({
          method: 'GET',
          url: `/company/projects/${fixture.projectId}`,
          headers: auth(fixture.plainToken, fixture.tenantAId),
        });
        expect(beforeRemoval.statusCode).toBe(200);
        const removePlain = await ctx.app.inject({
          method: 'DELETE',
          url: staffMemberPath(fixture.projectId, fixture.plainProjectMemberId),
          headers: auth(fixture.ownerToken, fixture.tenantAId),
        });
        expect(removePlain.statusCode).toBe(204);
        const afterRemoval = await ctx.app.inject({
          method: 'GET',
          url: `/company/projects/${fixture.projectId}`,
          headers: auth(fixture.plainToken, fixture.tenantAId),
        });
        expect(afterRemoval.statusCode).toBe(404);
        expect(afterRemoval.json<{ code: string }>().code).toBe('PROJECT_NOT_FOUND');
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('调动只变更指定员工，重复在册、跨公司、无权限和目标已结束时保留原岗位', async () => {
      const ctx = await setup(config, 'transfer');
      try {
        const { ownerToken, plainToken, tenantAId, projectId, projectClosedId, tenantBProjectId } = ctx.fixture;
        const target = await createProject(ctx.db, tScope(tenantAId), {
          code: '测试-调入', name: '测试-人员调入项目', startDate: '2026-01-01',
        });
        const [original] = await getStaff(ctx, ownerToken);
        const move = (destinationProjectId: string, token = ownerToken) => ctx.app.inject({
          method: 'PATCH', url: staffMemberPath(projectId, original!.id),
          headers: auth(token, tenantAId), payload: { position: 'safety_supervisor', destinationProjectId },
        });
        expect((await move(target.id, plainToken)).statusCode).toBe(403);
        expect((await move(tenantBProjectId)).statusCode).toBe(404);
        expect((await move(projectClosedId)).statusCode).toBe(409);
        expect(await getStaff(ctx, ownerToken)).toEqual([original]);
        expect((await move(target.id)).statusCode).toBe(200);
        expect(await getStaff(ctx, ownerToken)).toEqual([]);
        expect(await getStaff(ctx, ownerToken, target.id)).toMatchObject([
          { tenantMemberId: original!.tenantMemberId, position: 'safety_supervisor' },
        ]);
        expect((await addStaffViaApi(ctx, original!.tenantMemberId, 'inspector')).statusCode).toBe(201);
        expect((await move(target.id)).statusCode).toBe(409);
        expect(await getStaff(ctx, ownerToken)).toMatchObject([{ id: original!.id, position: 'inspector' }]);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收2：岗位只允许三种普通岗位，非法岗位与非法请求体 400', async () => {
      const ctx = await setup(config, 'invalid_position');
      try {
        for (const position of ['chief_supervisor', 'external', 'manager', '']) {
          const response = await addStaffViaApi(ctx, ctx.fixture.staffMemberIds[0]!, position);
          expect(response.statusCode).toBe(400);
          expect(response.body).toMatchObject({ code: 'INVALID_REQUEST' });
        }

        const extraField = await ctx.app.inject({
          method: 'POST',
          url: staffPath(ctx.fixture.projectId),
          headers: auth(ctx.fixture.ownerToken, ctx.fixture.tenantAId),
          payload: {
            tenantMemberId: ctx.fixture.staffMemberIds[0],
            position: 'prof_supervisor',
            remark: '演示-多余字段（测试）',
          },
        });
        expect(extraField.statusCode).toBe(400);

        const missing = await ctx.app.inject({
          method: 'POST',
          url: staffPath(ctx.fixture.projectId),
          headers: auth(ctx.fixture.ownerToken, ctx.fixture.tenantAId),
          payload: { position: 'prof_supervisor' },
        });
        expect(missing.statusCode).toBe(400);

        const badPatch = await ctx.app.inject({
          method: 'PATCH',
          url: staffMemberPath(ctx.fixture.projectId, ctx.fixture.plainProjectMemberId),
          headers: auth(ctx.fixture.ownerToken, ctx.fixture.tenantAId),
          payload: { position: 'chief_supervisor' },
        });
        expect(badPatch.statusCode).toBe(400);

        expect((await getStaff(ctx, ctx.fixture.ownerToken)).map((item) => item.id)).toEqual([
          ctx.fixture.plainProjectMemberId,
        ]);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收2b：同一岗位第 3 人可加入；已有 2 人的岗位仍可调入', async () => {
      const ctx = await setup(config, 'position_limit');
      try {
        const [first, second, third, fourth, fifth] = ctx.fixture.staffMemberIds;
        expect((await addStaffViaApi(ctx, first!, 'prof_supervisor')).statusCode).toBe(201);
        expect((await addStaffViaApi(ctx, second!, 'prof_supervisor')).statusCode).toBe(201);
        const thirdAdd = await addStaffViaApi(ctx, third!, 'prof_supervisor');
        expect(thirdAdd.statusCode).toBe(201);
        expect(thirdAdd.body).toMatchObject({
          tenantMemberId: third,
          position: 'prof_supervisor',
        });

        const prof = (await getStaff(ctx, ctx.fixture.ownerToken)).filter(
          (item) => item.position === 'prof_supervisor',
        );
        expect(prof).toHaveLength(3);
        expect(prof.map((item) => item.tenantMemberId).sort()).toEqual(
          [first!, second!, third!].sort(),
        );

        expect((await addStaffViaApi(ctx, fourth!, 'safety_supervisor')).statusCode).toBe(201);
        expect((await addStaffViaApi(ctx, fifth!, 'safety_supervisor')).statusCode).toBe(201);

        const firstRow = (await getStaff(ctx, ctx.fixture.ownerToken)).find(
          (item) => item.tenantMemberId === first,
        );
        const moved = await ctx.app.inject({
          method: 'PATCH',
          url: staffMemberPath(ctx.fixture.projectId, firstRow!.id),
          headers: auth(ctx.fixture.ownerToken, ctx.fixture.tenantAId),
          payload: { position: 'safety_supervisor' },
        });
        expect(moved.statusCode).toBe(200);
        expect(moved.json<StaffItem>()).toMatchObject({
          id: firstRow!.id,
          tenantMemberId: first,
          position: 'safety_supervisor',
        });

        const afterMove = await getStaff(ctx, ctx.fixture.ownerToken);
        const safety = afterMove.filter((item) => item.position === 'safety_supervisor');
        expect(safety).toHaveLength(3);
        expect(safety.map((item) => item.tenantMemberId).sort()).toEqual(
          [first!, fourth!, fifth!].sort(),
        );
        const profAfterMove = afterMove.filter((item) => item.position === 'prof_supervisor');
        expect(profAfterMove).toHaveLength(2);
        expect(profAfterMove.map((item) => item.tenantMemberId).sort()).toEqual(
          [second!, third!].sort(),
        );
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收2c：同一成员重复加入（含已任总监）409', async () => {
      const ctx = await setup(config, 'duplicate');
      try {
        expect(
          (await addStaffViaApi(ctx, ctx.fixture.staffMemberIds[0]!, 'prof_supervisor')).statusCode,
        ).toBe(201);

        const duplicateSame = await addStaffViaApi(
          ctx,
          ctx.fixture.staffMemberIds[0]!,
          'prof_supervisor',
        );
        expect(duplicateSame.statusCode).toBe(409);
        expect(duplicateSame.body).toMatchObject({ code: 'PROJECT_STAFF_ALREADY_EXISTS' });

        const duplicateOtherPosition = await addStaffViaApi(
          ctx,
          ctx.fixture.staffMemberIds[0]!,
          'inspector',
        );
        expect(duplicateOtherPosition.statusCode).toBe(409);
        expect(duplicateOtherPosition.body).toMatchObject({
          code: 'PROJECT_STAFF_ALREADY_EXISTS',
        });

        const chiefAsStaff = await addStaffViaApi(
          ctx,
          (
            await ctx.db.query<{ tenant_member_id: string }>(
              `SELECT tenant_member_id FROM project_members WHERE id = $1`,
              [ctx.fixture.chiefProjectMemberId],
            )
          ).rows[0]!.tenant_member_id,
          'prof_supervisor',
        );
        expect(chiefAsStaff.statusCode).toBe(409);
        expect(chiefAsStaff.body).toMatchObject({ code: 'PROJECT_STAFF_ALREADY_EXISTS' });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收3：外部联系人/停用成员/停用用户/他公司成员 4xx；他公司或不存在项目 404', async () => {
      const ctx = await setup(config, 'invalid_member');
      try {
        const cases: readonly { label: string; tenantMemberId: string }[] = [
          { label: '外部联系人', tenantMemberId: ctx.fixture.externalMemberId },
          { label: '停用成员', tenantMemberId: ctx.fixture.inactiveMemberId },
          { label: '停用用户', tenantMemberId: ctx.fixture.inactiveUserMemberId },
          { label: '他公司成员', tenantMemberId: ctx.fixture.tenantBMemberId },
          { label: '不存在的成员', tenantMemberId: randomUUID() },
        ];
        for (const item of cases) {
          const response = await addStaffViaApi(ctx, item.tenantMemberId, 'prof_supervisor');
          expect(response.statusCode, item.label).toBe(422);
          expect(response.body).toMatchObject({ code: 'PROJECT_STAFF_INVALID' });
        }

        const foreignProject = await addStaffViaApi(
          ctx,
          ctx.fixture.staffMemberIds[0]!,
          'prof_supervisor',
          ctx.fixture.tenantBProjectId,
        );
        expect(foreignProject.statusCode).toBe(404);
        expect(foreignProject.body).toMatchObject({ code: 'PROJECT_NOT_FOUND' });

        const missingProject = await addStaffViaApi(
          ctx,
          ctx.fixture.staffMemberIds[0]!,
          'prof_supervisor',
          randomUUID(),
        );
        expect(missingProject.statusCode).toBe(404);
        expect(missingProject.body).toMatchObject({ code: 'PROJECT_NOT_FOUND' });

        const listForeign = await ctx.app.inject({
          method: 'GET',
          url: staffPath(ctx.fixture.tenantBProjectId),
          headers: auth(ctx.fixture.ownerToken, ctx.fixture.tenantAId),
        });
        expect(listForeign.statusCode).toBe(404);
        expect(listForeign.json<{ code: string }>().code).toBe('PROJECT_NOT_FOUND');
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收4：已结束项目不可增/改/移出人员，统一 409 PROJECT_NOT_EDITABLE', async () => {
      const ctx = await setup(config, 'closed_project');
      try {
        const create = await addStaffViaApi(
          ctx,
          ctx.fixture.staffMemberIds[0]!,
          'prof_supervisor',
          ctx.fixture.projectClosedId,
        );
        expect(create.statusCode).toBe(409);
        expect(create.body).toMatchObject({ code: 'PROJECT_NOT_EDITABLE' });

        const patch = await ctx.app.inject({
          method: 'PATCH',
          url: staffMemberPath(ctx.fixture.projectClosedId, ctx.fixture.closedProjectMemberId),
          headers: auth(ctx.fixture.ownerToken, ctx.fixture.tenantAId),
          payload: { position: 'prof_supervisor' },
        });
        expect(patch.statusCode).toBe(409);
        expect(patch.json<{ code: string }>().code).toBe('PROJECT_NOT_EDITABLE');

        const remove = await ctx.app.inject({
          method: 'DELETE',
          url: staffMemberPath(ctx.fixture.projectClosedId, ctx.fixture.closedProjectMemberId),
          headers: auth(ctx.fixture.ownerToken, ctx.fixture.tenantAId),
        });
        expect(remove.statusCode).toBe(409);
        expect(remove.json<{ code: string }>().code).toBe('PROJECT_NOT_EDITABLE');

        const kept = await ctx.db.query<{ position: string; is_active: boolean }>(
          `SELECT position, is_active FROM project_members WHERE id = $1`,
          [ctx.fixture.closedProjectMemberId],
        );
        expect(kept.rows[0]).toMatchObject({ position: 'inspector', is_active: true });
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收5：总监行与外部单位行不能被改岗位或移出', async () => {
      const ctx = await setup(config, 'immutable_rows');
      try {
        for (const projectMemberId of [
          ctx.fixture.chiefProjectMemberId,
          ctx.fixture.externalProjectMemberId,
        ]) {
          const patch = await ctx.app.inject({
            method: 'PATCH',
            url: staffMemberPath(ctx.fixture.projectId, projectMemberId),
            headers: auth(ctx.fixture.ownerToken, ctx.fixture.tenantAId),
            payload: { position: 'prof_supervisor' },
          });
          expect(patch.statusCode).toBe(409);
          expect(patch.json<{ code: string }>().code).toBe('PROJECT_STAFF_TARGET_NOT_ALLOWED');

          const remove = await ctx.app.inject({
            method: 'DELETE',
            url: staffMemberPath(ctx.fixture.projectId, projectMemberId),
            headers: auth(ctx.fixture.ownerToken, ctx.fixture.tenantAId),
          });
          expect(remove.statusCode).toBe(409);
          expect(remove.json<{ code: string }>().code).toBe('PROJECT_STAFF_TARGET_NOT_ALLOWED');
        }

        const chief = await ctx.db.query<{ position: string; is_active: boolean }>(
          `SELECT position, is_active FROM project_members WHERE id = $1`,
          [ctx.fixture.chiefProjectMemberId],
        );
        expect(chief.rows[0]).toMatchObject({ position: 'chief_supervisor', is_active: true });
        const external = await ctx.db.query<{ position: string; is_active: boolean }>(
          `SELECT position, is_active FROM project_members WHERE id = $1`,
          [ctx.fixture.externalProjectMemberId],
        );
        expect(external.rows[0]).toMatchObject({ position: 'external', is_active: true });

        const missingRow = await ctx.app.inject({
          method: 'DELETE',
          url: staffMemberPath(ctx.fixture.projectId, randomUUID()),
          headers: auth(ctx.fixture.ownerToken, ctx.fixture.tenantAId),
        });
        expect(missingRow.statusCode).toBe(404);
        expect(missingRow.json<{ code: string }>().code).toBe('NOT_FOUND');
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收6：主/非主管理员可管；特殊/普通/只读/外部/未登录/停用用户/他公司管理员/项目成员非管理员被拒', async () => {
      const ctx = await setup(config, 'permissions');
      try {
        const fixture = ctx.fixture;
        const headersByRole: readonly { label: string; token: string }[] = [
          { label: '特殊用户', token: fixture.specialToken },
          { label: '普通用户（项目成员但非管理员）', token: fixture.plainToken },
          { label: '只读用户', token: fixture.readonlyToken },
          { label: '外部单位账号', token: fixture.externalToken },
        ];
        for (const role of headersByRole) {
          const headers = auth(role.token, fixture.tenantAId);
          const list = await ctx.app.inject({
            method: 'GET',
            url: staffPath(fixture.projectId),
            headers,
          });
          expect(list.statusCode, role.label).toBe(403);
          expect(list.json<{ code: string }>().code).toBe('FORBIDDEN');

          const create = await ctx.app.inject({
            method: 'POST',
            url: staffPath(fixture.projectId),
            headers,
            payload: {
              tenantMemberId: fixture.staffMemberIds[0],
              position: 'prof_supervisor',
            },
          });
          expect(create.statusCode, role.label).toBe(403);

          const patch = await ctx.app.inject({
            method: 'PATCH',
            url: staffMemberPath(fixture.projectId, fixture.plainProjectMemberId),
            headers,
            payload: { position: 'prof_supervisor' },
          });
          expect(patch.statusCode, role.label).toBe(403);

          const remove = await ctx.app.inject({
            method: 'DELETE',
            url: staffMemberPath(fixture.projectId, fixture.plainProjectMemberId),
            headers,
          });
          expect(remove.statusCode, role.label).toBe(403);
        }

        const unauthenticated = await ctx.app.inject({
          method: 'GET',
          url: staffPath(fixture.projectId),
          headers: { 'x-tenant-id': fixture.tenantAId },
        });
        expect(unauthenticated.statusCode).toBe(401);
        expect(unauthenticated.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

        const inactiveUser = await ctx.app.inject({
          method: 'GET',
          url: staffPath(fixture.projectId),
          headers: auth(fixture.inactiveUserToken, fixture.tenantAId),
        });
        expect(inactiveUser.statusCode).toBe(401);
        expect(inactiveUser.json<{ code: string }>().code).toBe('UNAUTHENTICATED');

        const otherTenantWithOwnHeader = await ctx.app.inject({
          method: 'POST',
          url: staffPath(fixture.projectId),
          headers: auth(fixture.tenantBAdminToken, fixture.tenantBId),
          payload: {
            tenantMemberId: fixture.tenantBMemberId,
            position: 'prof_supervisor',
          },
        });
        expect(otherTenantWithOwnHeader.statusCode).toBe(404);
        expect(otherTenantWithOwnHeader.json<{ code: string }>().code).toBe('PROJECT_NOT_FOUND');

        const otherTenantWithForeignHeader = await ctx.app.inject({
          method: 'GET',
          url: staffPath(fixture.projectId),
          headers: auth(fixture.tenantBAdminToken, fixture.tenantAId),
        });
        expect(otherTenantWithForeignHeader.statusCode).toBe(403);
        expect(otherTenantWithForeignHeader.json<{ code: string }>().code).toBe('FORBIDDEN');

        // 主管理员与非主管理员均可管理：GET 200、POST 201。
        expect((await getStaff(ctx, fixture.ownerToken)).length).toBeGreaterThanOrEqual(1);
        expect((await getStaff(ctx, fixture.adminToken)).length).toBeGreaterThanOrEqual(1);
        const ownerCreate = await addStaffViaApi(
          ctx,
          fixture.staffMemberIds[1]!,
          'prof_supervisor',
        );
        expect(ownerCreate.statusCode).toBe(201);
        const adminCreate = await ctx.app.inject({
          method: 'POST',
          url: staffPath(fixture.projectId),
          headers: auth(fixture.adminToken, fixture.tenantAId),
          payload: {
            tenantMemberId: fixture.staffMemberIds[2],
            position: 'safety_supervisor',
          },
        });
        expect(adminCreate.statusCode).toBe(201);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收7：响应与日志不含口令、摘要、手机号全号、SQL 或堆栈', async () => {
      const ctx = await setup(config, 'sanitize');
      try {
        const candidatePhone = ctx.fixture.staffPhones[0]!;
        const create = await ctx.app.inject({
          method: 'POST',
          url: staffPath(ctx.fixture.projectId),
          headers: auth(ctx.fixture.ownerToken, ctx.fixture.tenantAId),
          payload: {
            tenantMemberId: ctx.fixture.staffMemberIds[0],
            position: 'prof_supervisor',
          },
        });
        expect(create.statusCode).toBe(201);
        const list = await ctx.app.inject({
          method: 'GET',
          url: staffPath(ctx.fixture.projectId),
          headers: auth(ctx.fixture.ownerToken, ctx.fixture.tenantAId),
        });
        expect(list.statusCode).toBe(200);

        for (const body of [create.body, list.body]) {
          expect(body).not.toContain(candidatePhone);
          expect(body).not.toMatch(/password|password_hash|id_card/iu);
          expect(body).not.toMatch(/SELECT |INSERT INTO|UPDATE project_members/iu);
          expect(body).not.toMatch(/at .*\.ts:\d+/u);
        }

        const logText = ctx.logs.join('\n');
        expect(logText).not.toContain(candidatePhone);
        expect(logText).not.toContain(ACCESS_TEST_PASSWORD);
        expect(logText).not.toMatch(/password_hash/iu);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('验收8：两个不同候选人并发 POST 同一岗位均成功，回读两人都在', async () => {
      const ctx = await setup(config, 'concurrent');
      try {
        expect(
          (await addStaffViaApi(ctx, ctx.fixture.staffMemberIds[0]!, 'prof_supervisor')).statusCode,
        ).toBe(201);

        const headers = auth(ctx.fixture.ownerToken, ctx.fixture.tenantAId);
        const [first, second] = await Promise.all([
          ctx.app.inject({
            method: 'POST',
            url: staffPath(ctx.fixture.projectId),
            headers,
            payload: {
              tenantMemberId: ctx.fixture.staffMemberIds[1],
              position: 'prof_supervisor',
            },
          }),
          ctx.app.inject({
            method: 'POST',
            url: staffPath(ctx.fixture.projectId),
            headers,
            payload: {
              tenantMemberId: ctx.fixture.staffMemberIds[2],
              position: 'prof_supervisor',
            },
          }),
        ]);

        expect([first.statusCode, second.statusCode]).toEqual([201, 201]);

        const prof = (await getStaff(ctx, ctx.fixture.ownerToken)).filter(
          (item) => item.position === 'prof_supervisor',
        );
        expect(prof).toHaveLength(3);
        const memberIds = new Set(prof.map((item) => item.tenantMemberId));
        expect(memberIds.has(ctx.fixture.staffMemberIds[1]!)).toBe(true);
        expect(memberIds.has(ctx.fixture.staffMemberIds[2]!)).toBe(true);
      } finally {
        await ctx.close();
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);
  });
});