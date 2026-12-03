/**
 * F-16b 项目状态转换与删除集成用例。
 */

import { TENANT_PERMISSION_CODES, defineRoleMatrix } from '@mengine/shared';
import { describe, expect, it } from 'vitest';

import { hashPassword } from '../auth/password.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  connectPg,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import { createDb } from './db.ts';
import { DATA_ERROR_CODES } from './errors.ts';
import { addProjectMember } from './project-members.ts';
import {
  PROJECT_STATUS_ERROR_CODES,
  deleteProject,
  listProjectStatusEvents,
  transitionProjectStatus,
} from './project-status.ts';
import { createProject, findProjectById } from './projects.ts';
import { nextUniqueTestPhone } from './test-phone.ts';
import {
  addTenantMember,
  findRoleIdByCode,
  findTenantMemberById,
  provisionTenantOwnerMember,
  setTenantMemberActive,
} from './tenant-members.ts';
import { createTenant } from './tenants.ts';
import { createUser, deactivateUser, setUserActive } from './users.ts';
import type { ProjectStatus } from './types.ts';
import { pScope, tScope } from './test-scope.ts';

const TEST_PASSWORD = '测试-口令-仅用例';
const ALL_TENANT_PERMISSIONS: readonly string[] = [...TENANT_PERMISSION_CODES];

const CONCURRENCY_MAX_WAIT_MS = 5_000;

const statusTransitionMatrix = defineRoleMatrix({
  table: 'F-16b：权限点 × 状态转换',
  roles: ['有权审批', '无审批权限', '有权删除', '无删除权限'],
  resources: ['pending_approval→negotiating', '删除 closed 项目'],
  cases: [
    {
      name: '有 project.approve 可立项到商议中',
      role: '有权审批',
      resource: 'pending_approval→negotiating',
      effect: 'allow',
    },
    {
      name: '无 project.approve 不能立项到商议中',
      role: '无审批权限',
      resource: 'pending_approval→negotiating',
      effect: 'deny',
    },
    {
      name: '有 company.project.delete 可删已结束项目',
      role: '有权删除',
      resource: '删除 closed 项目',
      effect: 'allow',
    },
    {
      name: '无 company.project.delete 不能删已结束项目',
      role: '无删除权限',
      resource: '删除 closed 项目',
      effect: 'deny',
    },
  ],
});

const MATRIX_CASES = statusTransitionMatrix.rows.map((row, schemaIndex) => ({
  ...row,
  schemaIndex,
}));

const PG_SCHEMA_NAME_MAX_LEN = 63;

/** 权限矩阵用例专用 schema 名：仅 ASCII 小写与数字，总长 ≤63。 */
function schemaNameForMatrixCase(
  baseSchema: string,
  schemaIndex: number,
  kind: 'transition' | 'delete',
): string {
  const tag = kind === 'delete' ? 'mxd' : 'mxt';
  const suffix = `${tag}${String(schemaIndex).padStart(2, '0')}`;
  const name = `${baseSchema}_${suffix}`;
  if (!/^[a-z0-9_]+$/u.test(name) || name.length > PG_SCHEMA_NAME_MAX_LEN) {
    throw new Error(`矩阵用例 schema 名不合法：${name}`);
  }
  return name;
}

function permissionsForRole(role: string): readonly string[] {
  if (role === '有权审批') {
    return ['project.approve'];
  }
  if (role === '无审批权限') {
    return ['company.overview.view'];
  }
  if (role === '有权删除') {
    return ['company.project.delete'];
  }
  return ['company.overview.view'];
}

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  return url;
}

interface StatusSeed {
  readonly tenantId: string;
  readonly ownerMemberId: string;
  readonly staffMemberId: string;
}

async function seedTenantForStatus(dbUrl: string): Promise<StatusSeed> {
  const db = createDb(dbUrl);
  try {
    const passwordHash = await hashPassword(TEST_PASSWORD);
    const adminRoleId = await findRoleIdByCode(db, 'company_admin');
    const userRoleId = await findRoleIdByCode(db, 'company_user');
    const ownerUser = await createUser(db, {
      phone: nextUniqueTestPhone(),
      displayName: '测试-主管理（演示）',
      passwordHash,
    });
    const staffUser = await createUser(db, {
      phone: nextUniqueTestPhone(),
      displayName: '测试-员工（演示）',
      passwordHash,
    });
    const tenant = await createTenant(db, `测试-租户（演示）-${Date.now()}`);
    const ownerMember = await provisionTenantOwnerMember(db, {
      tenantId: tenant.id,
      userId: ownerUser.id,
      adminRoleId,
    });
    const staffMember = await addTenantMember(db, tScope(tenant.id), {

      userId: staffUser.id,
      kind: 'staff',
      roleId: userRoleId,
    });
    return {
      tenantId: tenant.id,
      ownerMemberId: ownerMember.id,
      staffMemberId: staffMember.id,
    };
  } finally {
    await db.close();
  }
}

async function advanceTo(
  db: ReturnType<typeof createDb>,
  tenantId: string,
  projectId: string,
  actorMemberId: string,
  target: ProjectStatus,
  perms: readonly string[] = ALL_TENANT_PERMISSIONS,
): Promise<void> {
  const loaded = await findProjectById(db, tScope(tenantId), projectId);
  if (loaded === null) {
    throw new Error('项目不存在');
  }
  const chain: ReadonlyArray<{ readonly from: ProjectStatus; readonly to: ProjectStatus }> = [
    { from: 'pending_approval', to: 'negotiating' },
    { from: 'negotiating', to: 'in_progress' },
    { from: 'in_progress', to: 'closing' },
    { from: 'closing', to: 'closed' },
  ];
  let status = loaded.status;
  for (const step of chain) {
    if (status === target) {
      return;
    }
    if (step.from === status) {
      await transitionProjectStatus(db, tScope(tenantId), {
        projectId,
        toStatus: step.to,
        actorMemberId,
        actorPermissions: perms,
        expectedFromStatus: step.from,
      });
      status = step.to;
      if (status === target) {
        return;
      }
    }
  }
  if (status !== target) {
    throw new Error(`无法推进到目标状态 ${target}，当前 ${status}`);
  }
}

describe('需要真实数据库：F-16b 项目状态', () => {
  registerDatabaseSuite('状态转换表与删除', (database: DatabaseSuite) => {
    const { config } = database;

    const legalTransitions: ReadonlyArray<{
      readonly from: ProjectStatus;
      readonly to: ProjectStatus;
      readonly reason: string;
    }> = [
      { from: 'pending_approval', to: 'negotiating', reason: '测试-通过立项（演示）' },
      { from: 'negotiating', to: 'in_progress', reason: '测试-开工（演示）' },
      { from: 'in_progress', to: 'closing', reason: '测试-申请结束（演示）' },
      { from: 'closing', to: 'closed', reason: '测试-结束（演示）' },
      { from: 'closing', to: 'in_progress', reason: '测试-驳回结束（演示）' },
      { from: 'closed', to: 'pending_approval', reason: '测试-重新启动（演示）' },
    ];

    it.each(legalTransitions)(
      '合法转换 $from → $to：状态与事件字段正确',
      async ({ from, to, reason }) => {
        const schema = `${config.schema}_legal_${from}_${to}`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const seed = await seedTenantForStatus(url);
        const db = createDb(url);
        try {
          const project = await createProject(db, tScope(seed.tenantId), {

            code: `测试-PRJ-${from}-${to}`,
            name: '测试-状态链（演示）',
            startDate: '2026-01-01',
          });
          if (from !== 'pending_approval') {
            await advanceTo(db, seed.tenantId, project.id, seed.ownerMemberId, from);
          }

          const beforeEvents = await listProjectStatusEvents(db, pScope(seed.tenantId, project.id));

          const { project: updated, event } = await transitionProjectStatus(db, tScope(seed.tenantId), {
            projectId: project.id,
            toStatus: to,
            actorMemberId: seed.ownerMemberId,
            reason,
            actorPermissions: ALL_TENANT_PERMISSIONS,
            expectedFromStatus: from,
          });

          expect(updated.status).toBe(to);
          expect(event.fromStatus).toBe(from);
          expect(event.toStatus).toBe(to);
          expect(event.actorMemberId).toBe(seed.ownerMemberId);
          expect(event.reason).toBe(reason);

          const events = await listProjectStatusEvents(db, pScope(seed.tenantId, project.id));
          expect(events).toHaveLength(beforeEvents.length + 1);
          expect(events.at(-1)?.id).toBe(event.id);
        } finally {
          await db.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
    );

    it('非法转换被拒：状态与事件表不变', async () => {
      const schema = `${config.schema}_illegal_trans`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seed = await seedTenantForStatus(url);
      const db = createDb(url);
      try {
        const project = await createProject(db, tScope(seed.tenantId), {

          code: '测试-PRJ-非法',
          name: '测试-非法转换（演示）',
          startDate: '2026-01-01',
        });

        const illegal: ReadonlyArray<{ readonly to: ProjectStatus }> = [
          { to: 'closed' },
          // F-89 起 pending_approval → in_progress 是平台「同意」的合法转换，
          // 这里改用仍不在转换表里的 pending_approval → closing。
          { to: 'closing' },
        ];
        for (const { to } of illegal) {
          const eventsBefore = await listProjectStatusEvents(db, pScope(seed.tenantId, project.id));
          await expect(
            transitionProjectStatus(db, tScope(seed.tenantId), {
              projectId: project.id,
              toStatus: to,
              actorMemberId: seed.ownerMemberId,
              actorPermissions: ALL_TENANT_PERMISSIONS,
            }),
          ).rejects.toMatchObject({ code: PROJECT_STATUS_ERROR_CODES.transitionNotAllowed });
          const loaded = await findProjectById(db, tScope(seed.tenantId), project.id);
          expect(loaded?.status).toBe('pending_approval');
          const eventsAfter = await listProjectStatusEvents(db, pScope(seed.tenantId, project.id));
          expect(eventsAfter).toHaveLength(eventsBefore.length);
        }

        await advanceTo(db, seed.tenantId, project.id, seed.ownerMemberId, 'in_progress');
        await expect(
          transitionProjectStatus(db, tScope(seed.tenantId), {
            projectId: project.id,
            toStatus: 'pending_approval',
            actorMemberId: seed.ownerMemberId,
            actorPermissions: ALL_TENANT_PERMISSIONS,
          }),
        ).rejects.toMatchObject({ code: PROJECT_STATUS_ERROR_CODES.transitionNotAllowed });

        await advanceTo(db, seed.tenantId, project.id, seed.ownerMemberId, 'closed');
        await expect(
          transitionProjectStatus(db, tScope(seed.tenantId), {
            projectId: project.id,
            toStatus: 'in_progress',
            actorMemberId: seed.ownerMemberId,
            actorPermissions: ALL_TENANT_PERMISSIONS,
          }),
        ).rejects.toMatchObject({ code: PROJECT_STATUS_ERROR_CODES.transitionNotAllowed });
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('closed 重新启动后可再走完整审批链', async () => {
      const schema = `${config.schema}_reopen_chain`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seed = await seedTenantForStatus(url);
      const db = createDb(url);
      try {
        const project = await createProject(db, tScope(seed.tenantId), {

          code: '测试-PRJ-重启',
          name: '测试-重启链（演示）',
          startDate: '2026-01-01',
        });
        await advanceTo(db, seed.tenantId, project.id, seed.ownerMemberId, 'closed');
        await transitionProjectStatus(db, tScope(seed.tenantId), {
          projectId: project.id,
          toStatus: 'pending_approval',
          actorMemberId: seed.ownerMemberId,
          actorPermissions: ALL_TENANT_PERMISSIONS,
          expectedFromStatus: 'closed',
        });
        await advanceTo(db, seed.tenantId, project.id, seed.ownerMemberId, 'closed');
        const loaded = await findProjectById(db, tScope(seed.tenantId), project.id);
        expect(loaded?.status).toBe('closed');
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('缺权限点 PERMISSION_DENIED，状态不变', async () => {
      const schema = `${config.schema}_perm_denied`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seed = await seedTenantForStatus(url);
      const db = createDb(url);
      try {
        const project = await createProject(db, tScope(seed.tenantId), {

          code: '测试-PRJ-无权限',
          name: '测试-缺权限（演示）',
          startDate: '2026-01-01',
        });
        await expect(
          transitionProjectStatus(db, tScope(seed.tenantId), {
            projectId: project.id,
            toStatus: 'negotiating',
            actorMemberId: seed.ownerMemberId,
            actorPermissions: ['company.overview.view'],
          }),
        ).rejects.toMatchObject({
          code: PROJECT_STATUS_ERROR_CODES.permissionDenied,
          message: expect.stringContaining('project.approve'),
        });
        const loaded = await findProjectById(db, tScope(seed.tenantId), project.id);
        expect(loaded?.status).toBe('pending_approval');
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('绕过服务直接 UPDATE 非法 status 被触发器拒绝', async () => {
      const schema = `${config.schema}_trigger`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seed = await seedTenantForStatus(url);
      const db = createDb(url);
      const client = await connectPg(url);
      try {
        const project = await createProject(db, tScope(seed.tenantId), {

          code: '测试-PRJ-触发器',
          name: '测试-触发器（演示）',
          startDate: '2026-01-01',
        });
        await expect(
          client.query(`UPDATE projects SET status = 'closed' WHERE id = $1`, [project.id]),
        ).rejects.toMatchObject({ code: '23514' });
        const loaded = await findProjectById(db, tScope(seed.tenantId), project.id);
        expect(loaded?.status).toBe('pending_approval');

        await expect(
          client.query(
            `INSERT INTO projects (tenant_id, code, name, status, start_date)
             VALUES ($1, '测试-非法插入', '测试-非法状态（演示）', 'closed', '2026-01-01')`,
            [seed.tenantId],
          ),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(
          client.query(
            `INSERT INTO projects (tenant_id, code, name, status, start_date)
             VALUES ($1, '测试-非法插入2', '测试-非法状态2（演示）', 'in_progress', '2026-01-01')`,
            [seed.tenantId],
          ),
        ).rejects.toMatchObject({ code: '23514' });

        await expect(
          client.query(`DELETE FROM projects WHERE id = $1`, [project.id]),
        ).rejects.toMatchObject({ code: '23514' });
        expect(await findProjectById(db, tScope(seed.tenantId), project.id)).not.toBeNull();

        await advanceTo(db, seed.tenantId, project.id, seed.ownerMemberId, 'closed');
        await client.query(`DELETE FROM projects WHERE id = $1`, [project.id]);
        expect(await findProjectById(db, tScope(seed.tenantId), project.id)).toBeNull();
      } finally {
        await db.close();
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('并发推 negotiating→in_progress：仅一条事件', async () => {
      const schema = `${config.schema}_concurrent`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seed = await seedTenantForStatus(url);
      const db = createDb(url);
      try {
        const project = await createProject(db, tScope(seed.tenantId), {

          code: '测试-PRJ-并发',
          name: '测试-并发（演示）',
          startDate: '2026-01-01',
        });
        await transitionProjectStatus(db, tScope(seed.tenantId), {
          projectId: project.id,
          toStatus: 'negotiating',
          actorMemberId: seed.ownerMemberId,
          actorPermissions: ALL_TENANT_PERMISSIONS,
        });

        const eventsBefore = await listProjectStatusEvents(db, pScope(seed.tenantId, project.id));

        const dbA = createDb(url);
        const dbB = createDb(url);
        const results = await Promise.allSettled([
          transitionProjectStatus(dbA, tScope(seed.tenantId), {
            projectId: project.id,
            toStatus: 'in_progress',
            actorMemberId: seed.ownerMemberId,
            actorPermissions: ALL_TENANT_PERMISSIONS,
            expectedFromStatus: 'negotiating',
          }),
          transitionProjectStatus(dbB, tScope(seed.tenantId), {
            projectId: project.id,
            toStatus: 'in_progress',
            actorMemberId: seed.ownerMemberId,
            actorPermissions: ALL_TENANT_PERMISSIONS,
            expectedFromStatus: 'negotiating',
          }),
        ]);
        await dbA.close();
        await dbB.close();
        const ok = results.filter((r) => r.status === 'fulfilled');
        const bad = results.filter((r) => r.status === 'rejected');
        expect(ok).toHaveLength(1);
        expect(bad).toHaveLength(1);
        const reason = (bad[0] as PromiseRejectedResult).reason as { code?: string };
        expect(
          reason.code === PROJECT_STATUS_ERROR_CODES.staleStatus ||
            reason.code === PROJECT_STATUS_ERROR_CODES.transitionNotAllowed,
        ).toBe(true);

        const loaded = await findProjectById(db, tScope(seed.tenantId), project.id);
        expect(loaded?.status).toBe('in_progress');
        const events = await listProjectStatusEvents(db, pScope(seed.tenantId, project.id));
        expect(events).toHaveLength(eventsBefore.length + 1);
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    }, CONCURRENCY_MAX_WAIT_MS + 10_000);

    it.each(['pending_approval', 'negotiating', 'in_progress', 'closing'] as const)(
      '非 closed 状态删除被拒：%',
      async (status) => {
        const schema = `${config.schema}_delete_${status}`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const seed = await seedTenantForStatus(url);
        const db = createDb(url);
        try {
          const project = await createProject(db, tScope(seed.tenantId), {

            code: `测试-PRJ-DEL-${status}`,
            name: '测试-删除边界（演示）',
            startDate: '2026-01-01',
          });
          if (status !== 'pending_approval') {
            await advanceTo(db, seed.tenantId, project.id, seed.ownerMemberId, status);
          }
          await expect(
            deleteProject(db, tScope(seed.tenantId), {
              projectId: project.id,
              actorMemberId: seed.ownerMemberId,
              actorPermissions: ALL_TENANT_PERMISSIONS,
            }),
          ).rejects.toMatchObject({ code: PROJECT_STATUS_ERROR_CODES.deleteNotAllowed });
          expect(await findProjectById(db, tScope(seed.tenantId), project.id)).not.toBeNull();
        } finally {
          await db.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
    );

    it('closed 项目可硬删除；成员与事件一并清除', async () => {
      const schema = `${config.schema}_delete_ok`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seed = await seedTenantForStatus(url);
      const db = createDb(url);
      const client = await connectPg(url);
      try {
        const project = await createProject(db, tScope(seed.tenantId), {

          code: '测试-PRJ-删',
          name: '测试-删除成功（演示）',
          startDate: '2026-01-01',
        });
        await advanceTo(db, seed.tenantId, project.id, seed.ownerMemberId, 'closed');
        await addProjectMember(db, pScope(seed.tenantId, project.id), {

          tenantMemberId: seed.staffMemberId,
          position: 'inspector',
        });

        await deleteProject(db, tScope(seed.tenantId), {
          projectId: project.id,
          actorMemberId: seed.ownerMemberId,
          actorPermissions: ALL_TENANT_PERMISSIONS,
        });

        expect(await findProjectById(db, tScope(seed.tenantId), project.id)).toBeNull();
        const members = await client.query(
          `SELECT 1 FROM project_members WHERE project_id = $1`,
          [project.id],
        );
        expect(members.rowCount).toBe(0);
        const events = await client.query(
          `SELECT 1 FROM project_status_events WHERE project_id = $1`,
          [project.id],
        );
        expect(events.rowCount).toBe(0);
      } finally {
        await db.close();
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('（测试）非主管理员即使拥有 company.project.delete 也不能删除已结束项目', async () => {
      const schema = `${config.schema}_delete_non_owner`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seed = await seedTenantForStatus(url);
      const db = createDb(url);
      try {
        const project = await createProject(db, tScope(seed.tenantId), {
          code: '测试-PRJ-非主管理员删',
          name: '测试-非主管理员删除（测试）',
          startDate: '2026-01-01',
        });
        await advanceTo(db, seed.tenantId, project.id, seed.ownerMemberId, 'closed');

        // staffMember 不是主管理员（is_owner=false），即便权限点齐全也必须拒绝。
        await expect(
          deleteProject(db, tScope(seed.tenantId), {
            projectId: project.id,
            actorMemberId: seed.staffMemberId,
            actorPermissions: ALL_TENANT_PERMISSIONS,
          }),
        ).rejects.toMatchObject({ code: PROJECT_STATUS_ERROR_CODES.permissionDenied });
        expect(await findProjectById(db, tScope(seed.tenantId), project.id)).not.toBeNull();
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('他租户成员作为 actorMemberId 被拒', async () => {
      const schema = `${config.schema}_cross_tenant_actor`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seedA = await seedTenantForStatus(url);
      const seedB = await seedTenantForStatus(url);
      const db = createDb(url);
      try {
        const project = await createProject(db, tScope(seedA.tenantId), {

          code: '测试-PRJ-跨租户',
          name: '测试-跨租户（演示）',
          startDate: '2026-01-01',
        });
        await expect(
          transitionProjectStatus(db, tScope(seedA.tenantId), {
            projectId: project.id,
            toStatus: 'negotiating',
            actorMemberId: seedB.ownerMemberId,
            actorPermissions: ALL_TENANT_PERMISSIONS,
          }),
        ).rejects.toMatchObject({ code: PROJECT_STATUS_ERROR_CODES.permissionDenied });
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('停用总监所在公司成员后可设新总监', async () => {
      const schema = `${config.schema}_chief_cascade`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seed = await seedTenantForStatus(url);
      const db = createDb(url);
      try {
        const project = await createProject(db, tScope(seed.tenantId), {

          code: '测试-PRJ-总监',
          name: '测试-总监槽位（演示）',
          startDate: '2026-01-01',
        });
        const chiefUser1 = await createUser(db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-总监甲（演示）',
          passwordHash: await hashPassword(TEST_PASSWORD),
        });
        const chiefUser2 = await createUser(db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-总监乙（演示）',
          passwordHash: await hashPassword(TEST_PASSWORD),
        });
        const userRoleId = await findRoleIdByCode(db, 'company_user');
        const chiefMember1 = await addTenantMember(db, tScope(seed.tenantId), {

          userId: chiefUser1.id,
          kind: 'staff',
          roleId: userRoleId,
        });
        const chiefMember2 = await addTenantMember(db, tScope(seed.tenantId), {

          userId: chiefUser2.id,
          kind: 'staff',
          roleId: userRoleId,
        });
        await addProjectMember(db, pScope(seed.tenantId, project.id), {

          tenantMemberId: chiefMember1.id,
          position: 'chief_supervisor',
        });
        await setTenantMemberActive(db, tScope(seed.tenantId), chiefMember1.id, false);
        const memberAfter = await findTenantMemberById(db, tScope(seed.tenantId), chiefMember1.id);
        expect(memberAfter?.isActive).toBe(false);
        const replacement = await addProjectMember(db, pScope(seed.tenantId, project.id), {

          tenantMemberId: chiefMember2.id,
          position: 'chief_supervisor',
        });
        expect(replacement.position).toBe('chief_supervisor');
        expect(replacement.isActive).toBe(true);
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('deactivateUser 后总监名额释放，可设新总监', async () => {
      const schema = `${config.schema}_chief_user_deact`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seed = await seedTenantForStatus(url);
      const db = createDb(url);
      try {
        const project = await createProject(db, tScope(seed.tenantId), {

          code: '测试-PRJ-用户停用',
          name: '测试-deactivateUser 总监（演示）',
          startDate: '2026-01-01',
        });
        const userRoleId = await findRoleIdByCode(db, 'company_user');
        const chiefUser1 = await createUser(db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-总监用户甲（演示）',
          passwordHash: await hashPassword(TEST_PASSWORD),
        });
        const chiefUser2 = await createUser(db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-总监用户乙（演示）',
          passwordHash: await hashPassword(TEST_PASSWORD),
        });
        const chiefMember1 = await addTenantMember(db, tScope(seed.tenantId), {

          userId: chiefUser1.id,
          kind: 'staff',
          roleId: userRoleId,
        });
        const chiefMember2 = await addTenantMember(db, tScope(seed.tenantId), {

          userId: chiefUser2.id,
          kind: 'staff',
          roleId: userRoleId,
        });
        await addProjectMember(db, pScope(seed.tenantId, project.id), {

          tenantMemberId: chiefMember1.id,
          position: 'chief_supervisor',
        });
        await deactivateUser(db, chiefUser1.id);
        const replacement = await addProjectMember(db, pScope(seed.tenantId, project.id), {

          tenantMemberId: chiefMember2.id,
          position: 'chief_supervisor',
        });
        expect(replacement.position).toBe('chief_supervisor');
        expect(replacement.isActive).toBe(true);
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('重新启用用户与公司成员后，不会自动恢复项目成员 is_active', async () => {
      const schema = `${config.schema}_reenable_no_pm`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seed = await seedTenantForStatus(url);
      const db = createDb(url);
      const client = await connectPg(url);
      try {
        const project = await createProject(db, tScope(seed.tenantId), {

          code: '测试-PRJ-重启用',
          name: '测试-重启用（演示）',
          startDate: '2026-01-01',
        });
        const userRoleId = await findRoleIdByCode(db, 'company_user');
        const staffUser = await createUser(db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-员工重启用（演示）',
          passwordHash: await hashPassword(TEST_PASSWORD),
        });
        const staffMember = await addTenantMember(db, tScope(seed.tenantId), {

          userId: staffUser.id,
          kind: 'staff',
          roleId: userRoleId,
        });
        const joined = await addProjectMember(db, pScope(seed.tenantId, project.id), {

          tenantMemberId: staffMember.id,
          position: 'inspector',
        });
        expect(joined.isActive).toBe(true);
        await deactivateUser(db, staffUser.id);
        await setUserActive(db, staffUser.id, true);
        await setTenantMemberActive(db, tScope(seed.tenantId), staffMember.id, true);
        const row = await client.query<{ is_active: boolean }>(
          `SELECT is_active FROM project_members WHERE id = $1`,
          [joined.id],
        );
        expect(row.rows[0]?.is_active).toBe(false);
      } finally {
        await db.close();
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('双向：活跃成员可加入项目；停用后仓储与触发器拒绝任总监', async () => {
      const schema = `${config.schema}_pm_active_gate`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seed = await seedTenantForStatus(url);
      const db = createDb(url);
      const client = await connectPg(url);
      try {
        const project = await createProject(db, tScope(seed.tenantId), {

          code: '测试-PRJ-成员门槛',
          name: '测试-成员活跃（演示）',
          startDate: '2026-01-01',
        });
        const allowed = await addProjectMember(db, pScope(seed.tenantId, project.id), {

          tenantMemberId: seed.staffMemberId,
          position: 'inspector',
        });
        expect(allowed.tenantMemberId).toBe(seed.staffMemberId);
        expect(allowed.isActive).toBe(true);

        const userRoleId = await findRoleIdByCode(db, 'company_user');
        const inactiveUser = await createUser(db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-停用员工（演示）',
          passwordHash: await hashPassword(TEST_PASSWORD),
        });
        const inactiveStaff = await addTenantMember(db, tScope(seed.tenantId), {

          userId: inactiveUser.id,
          kind: 'staff',
          roleId: userRoleId,
        });
        await setTenantMemberActive(db, tScope(seed.tenantId), inactiveStaff.id, false);
        await expect(
          addProjectMember(db, pScope(seed.tenantId, project.id), {

            tenantMemberId: inactiveStaff.id,
            position: 'inspector',
          }),
        ).rejects.toMatchObject({ code: DATA_ERROR_CODES.memberInactive });

        const chiefUser = await createUser(db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-总监停用（演示）',
          passwordHash: await hashPassword(TEST_PASSWORD),
        });
        const chiefMember = await addTenantMember(db, tScope(seed.tenantId), {

          userId: chiefUser.id,
          kind: 'staff',
          roleId: userRoleId,
        });
        await setTenantMemberActive(db, tScope(seed.tenantId), chiefMember.id, false);
        await expect(
          addProjectMember(db, pScope(seed.tenantId, project.id), {

            tenantMemberId: chiefMember.id,
            position: 'chief_supervisor',
          }),
        ).rejects.toMatchObject({ code: DATA_ERROR_CODES.memberInactive });

        const chiefRoleId = await findRoleIdByCode(db, 'chief');
        await expect(
          client.query(
            `INSERT INTO project_members (tenant_id, project_id, tenant_member_id, position, role_id)
             VALUES ($1, $2, $3, 'chief_supervisor', $4)`,
            [seed.tenantId, project.id, chiefMember.id, chiefRoleId],
          ),
        ).rejects.toMatchObject({ code: '23514' });
      } finally {
        await db.close();
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it.each(MATRIX_CASES)(
      '[$effect] $role → $resource：$label',
      async ({ role, resource, effect, schemaIndex }) => {
        if (resource === '删除 closed 项目') {
          const schema = schemaNameForMatrixCase(config.schema, schemaIndex, 'delete');
          const url = await migrateFreshSchema(config.migrationUrl, schema);
          const seed = await seedTenantForStatus(url);
          const db = createDb(url);
          try {
            const project = await createProject(db, tScope(seed.tenantId), {

              code: `测试-MX-DEL-${schemaIndex}`,
              name: '测试-矩阵删除（演示）',
              startDate: '2026-01-01',
            });
            await advanceTo(db, seed.tenantId, project.id, seed.ownerMemberId, 'closed');
            const perms = permissionsForRole(role);
            if (effect === 'allow') {
              await deleteProject(db, tScope(seed.tenantId), {
                projectId: project.id,
                actorMemberId: seed.ownerMemberId,
                actorPermissions: perms,
              });
              expect(await findProjectById(db, tScope(seed.tenantId), project.id)).toBeNull();
            } else {
              await expect(
                deleteProject(db, tScope(seed.tenantId), {
                  projectId: project.id,
                  actorMemberId: seed.ownerMemberId,
                  actorPermissions: perms,
                }),
              ).rejects.toMatchObject({ code: PROJECT_STATUS_ERROR_CODES.permissionDenied });
            }
          } finally {
            await db.close();
            await dropSchema(config.migrationUrl, schema);
          }
          return;
        }

        const schema = schemaNameForMatrixCase(config.schema, schemaIndex, 'transition');
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const seed = await seedTenantForStatus(url);
        const db = createDb(url);
        try {
          const project = await createProject(db, tScope(seed.tenantId), {

            code: `测试-MX-${schemaIndex}`,
            name: '测试-矩阵转换（演示）',
            startDate: '2026-01-01',
          });
          const perms = permissionsForRole(role);
          if (effect === 'allow') {
            const { project: updated } = await transitionProjectStatus(db, tScope(seed.tenantId), {
              projectId: project.id,
              toStatus: 'negotiating',
              actorMemberId: seed.ownerMemberId,
              actorPermissions: perms,
            });
            expect(updated.status).toBe('negotiating');
          } else {
            await expect(
              transitionProjectStatus(db, tScope(seed.tenantId), {
                projectId: project.id,
                toStatus: 'negotiating',
                actorMemberId: seed.ownerMemberId,
                actorPermissions: perms,
              }),
            ).rejects.toMatchObject({ code: PROJECT_STATUS_ERROR_CODES.permissionDenied });
            const loaded = await findProjectById(db, tScope(seed.tenantId), project.id);
            expect(loaded?.status).toBe('pending_approval');
          }
        } finally {
          await db.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
    );
  });
});