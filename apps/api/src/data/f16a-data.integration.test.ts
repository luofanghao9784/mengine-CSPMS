/**
 * F-16a 项目、参建单位、项目成员数据层集成用例。
 */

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
import { createParty, linkPartyToProject } from './parties.ts';
import { createProject, findProjectById, listProjectsForMember } from './projects.ts';
import { nextUniqueTestPhone } from './test-phone.ts';
import {
  addTenantMember,
  findRoleIdByCode,
  provisionTenantOwnerMember,
} from './tenant-members.ts';
import { createTenant } from './tenants.ts';
import { createUser } from './users.ts';

const TEST_PASSWORD = '测试-口令-仅用例';
const FAKE_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$VGVzdFNhbHQ$VGVzdEhhc2hWYWx1ZVRlc3RBcHB0ZXN0';

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  return url;
}

async function seedTenantWithStaff(dbUrl: string): Promise<{
  tenantId: string;
  staffMemberId: string;
  staffUserId: string;
}> {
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
    await provisionTenantOwnerMember(db, {
      tenantId: tenant.id,
      userId: ownerUser.id,
      adminRoleId,
    });
    const staffMember = await addTenantMember(db, {
      tenantId: tenant.id,
      userId: staffUser.id,
      kind: 'staff',
      roleId: userRoleId,
    });
    return { tenantId: tenant.id, staffMemberId: staffMember.id, staffUserId: staffUser.id };
  } finally {
    await db.close();
  }
}

describe('需要真实数据库：F-16a 项目与成员', () => {
  registerDatabaseSuite('项目仓储与约束', (database: DatabaseSuite) => {
    const { config } = database;

    it('新建项目状态为 pending_approval；日期以 YYYY-MM-DD 字符串返回', async () => {
      const schema = `${config.schema}_project_status`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const db = createDb(url);
      const client = await connectPg(url);
      try {
        const seed = await seedTenantWithStaff(url);
        const project = await createProject(db, {
          tenantId: seed.tenantId,
          code: '测试-PRJ-001',
          name: '测试-项目（演示）',
          startDate: '2026-01-01',
          endDate: '2026-12-31',
        });
        expect(project.status).toBe('pending_approval');
        expect(project.startDate).toBe('2026-01-01');
        expect(project.endDate).toBe('2026-12-31');
        expect(typeof project.startDate).toBe('string');

        const loaded = await findProjectById(db, seed.tenantId, project.id);
        expect(loaded?.startDate).toBe('2026-01-01');
        expect(loaded?.endDate).toBe('2026-12-31');

        await expect(
          client.query(
            `INSERT INTO projects (tenant_id, code, name, status, start_date)
             VALUES ($1, '测试-非法', '测试-非法状态', 'running', '2026-01-01')`,
            [seed.tenantId],
          ),
        ).rejects.toMatchObject({ code: '23514' });
      } finally {
        await db.close();
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('跨租户复合外键引用被数据库拒绝（23503）', async () => {
      const schema = `${config.schema}_cross_tenant_fk`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        const tenantA = (
          await client.query<{ id: string }>(
            `INSERT INTO tenants (name) VALUES ('测试-租户甲') RETURNING id`,
          )
        ).rows[0]?.id;
        const tenantB = (
          await client.query<{ id: string }>(
            `INSERT INTO tenants (name) VALUES ('测试-租户乙') RETURNING id`,
          )
        ).rows[0]?.id;
        const partyB = (
          await client.query<{ id: string }>(
            `INSERT INTO parties (tenant_id, type, name) VALUES ($1, 'owner', '测试-单位乙') RETURNING id`,
            [tenantB],
          )
        ).rows[0]?.id;
        const projectA = (
          await client.query<{ id: string }>(
            `INSERT INTO projects (tenant_id, code, name, start_date)
             VALUES ($1, '测试-A', '测试-项目甲', '2026-01-01') RETURNING id`,
            [tenantA],
          )
        ).rows[0]?.id;
        const projectB = (
          await client.query<{ id: string }>(
            `INSERT INTO projects (tenant_id, code, name, start_date)
             VALUES ($1, '测试-B', '测试-项目乙', '2026-01-01') RETURNING id`,
            [tenantB],
          )
        ).rows[0]?.id;
        const partyA = (
          await client.query<{ id: string }>(
            `INSERT INTO parties (tenant_id, type, name) VALUES ($1, 'owner', '测试-单位甲') RETURNING id`,
            [tenantA],
          )
        ).rows[0]?.id;
        const memberA = (
          await client.query<{ id: string }>(
            `INSERT INTO users (phone, display_name, password_hash) VALUES ($1, '测试-用户甲', $2) RETURNING id`,
            [nextUniqueTestPhone(), FAKE_HASH],
          )
        ).rows[0]?.id;
        const userRole = (
          await client.query<{ id: string }>(`SELECT id FROM roles WHERE code = 'company_user'`)
        ).rows[0]?.id;
        const tenantMemberA = (
          await client.query<{ id: string }>(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id)
             VALUES ($1, $2, 'staff', $3) RETURNING id`,
            [tenantA, memberA, userRole],
          )
        ).rows[0]?.id;
        const inspectorRole = (
          await client.query<{ id: string }>(`SELECT id FROM roles WHERE code = 'inspector'`)
        ).rows[0]?.id;

        await expect(
          client.query(
            `INSERT INTO project_parties (tenant_id, project_id, party_id) VALUES ($1, $2, $3)`,
            [tenantA, projectA, partyB],
          ),
        ).rejects.toMatchObject({ code: '23503' });

        const userCrossParty = (
          await client.query<{ id: string }>(
            `INSERT INTO users (phone, display_name, password_hash) VALUES ($1, '测试-跨租户-party', $2) RETURNING id`,
            [nextUniqueTestPhone(), FAKE_HASH],
          )
        ).rows[0]?.id;
        await expect(
          client.query(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, party_id)
             VALUES ($1, $2, 'external', $3)`,
            [tenantA, userCrossParty, partyB],
          ),
        ).rejects.toMatchObject({ code: '23503' });

        await expect(
          client.query(
            `INSERT INTO project_members (tenant_id, project_id, tenant_member_id, position, role_id)
             VALUES ($1, $2, $3, 'inspector', $4)`,
            [tenantA, projectB, tenantMemberA, inspectorRole],
          ),
        ).rejects.toMatchObject({ code: '23503' });

        const extUserFk = (
          await client.query<{ id: string }>(
            `INSERT INTO users (phone, display_name, password_hash) VALUES ($1, '测试-外部-fk', $2) RETURNING id`,
            [nextUniqueTestPhone(), FAKE_HASH],
          )
        ).rows[0]?.id;
        const extMember = (
          await client.query<{ id: string }>(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, party_id)
             VALUES ($1, $2, 'external', $3) RETURNING id`,
            [tenantA, extUserFk, partyA],
          )
        ).rows[0]?.id;
        const extOwnerRole = (
          await client.query<{ id: string }>(`SELECT id FROM roles WHERE code = 'ext_owner'`)
        ).rows[0]?.id;
        await expect(
          client.query(
            `INSERT INTO project_members (tenant_id, project_id, tenant_member_id, position, role_id, party_id)
             VALUES ($1, $2, $3, 'external', $4, $5)`,
            [tenantA, projectA, extMember, extOwnerRole, partyA],
          ),
        ).rejects.toMatchObject({ code: '23503' });
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('跨租户公司成员挂项目由触发器拒绝（23514）', async () => {
      const schema = `${config.schema}_cross_tenant_trigger`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        const tenantA = (
          await client.query<{ id: string }>(
            `INSERT INTO tenants (name) VALUES ('测试-租户甲-触发器') RETURNING id`,
          )
        ).rows[0]?.id;
        const tenantB = (
          await client.query<{ id: string }>(
            `INSERT INTO tenants (name) VALUES ('测试-租户乙-触发器') RETURNING id`,
          )
        ).rows[0]?.id;
        const projectA = (
          await client.query<{ id: string }>(
            `INSERT INTO projects (tenant_id, code, name, start_date)
             VALUES ($1, '测试-触发器-A', '测试-项目', '2026-01-01') RETURNING id`,
            [tenantA],
          )
        ).rows[0]?.id;
        const userA = (
          await client.query<{ id: string }>(
            `INSERT INTO users (phone, display_name, password_hash) VALUES ($1, '测试-甲', $2) RETURNING id`,
            [nextUniqueTestPhone(), FAKE_HASH],
          )
        ).rows[0]?.id;
        const userB = (
          await client.query<{ id: string }>(
            `INSERT INTO users (phone, display_name, password_hash) VALUES ($1, '测试-乙', $2) RETURNING id`,
            [nextUniqueTestPhone(), FAKE_HASH],
          )
        ).rows[0]?.id;
        const userRole = (
          await client.query<{ id: string }>(`SELECT id FROM roles WHERE code = 'company_user'`)
        ).rows[0]?.id;
        const memberB = (
          await client.query<{ id: string }>(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id)
             VALUES ($1, $2, 'staff', $3) RETURNING id`,
            [tenantB, userB, userRole],
          )
        ).rows[0]?.id;
        const chiefRole = (
          await client.query<{ id: string }>(`SELECT id FROM roles WHERE code = 'chief'`)
        ).rows[0]?.id;
        await client.query(
          `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id)
           VALUES ($1, $2, 'staff', $3)`,
          [tenantA, userA, userRole],
        );

        await expect(
          client.query(
            `INSERT INTO project_members (tenant_id, project_id, tenant_member_id, position, role_id)
             VALUES ($1, $2, $3, 'chief_supervisor', $4)`,
            [tenantA, projectA, memberB, chiefRole],
          ),
        ).rejects.toMatchObject({ code: '23514' });
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('仓储：跨租户 addProjectMember 正向失败、本租户成功', async () => {
      const schema = `${config.schema}_repo_cross_tenant`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const db = createDb(url);
      try {
        const seedA = await seedTenantWithStaff(url);
        const seedB = await seedTenantWithStaff(url);
        const projectA = await createProject(db, {
          tenantId: seedA.tenantId,
          code: '测试-仓储-A',
          name: '测试-仓储（演示）',
          startDate: '2026-03-01',
        });
        await expect(
          addProjectMember(db, {
            tenantId: seedA.tenantId,
            projectId: projectA.id,
            tenantMemberId: seedB.staffMemberId,
            position: 'inspector',
          }),
        ).rejects.toMatchObject({ code: DATA_ERROR_CODES.memberNotFound });

        const ok = await addProjectMember(db, {
          tenantId: seedA.tenantId,
          projectId: projectA.id,
          tenantMemberId: seedA.staffMemberId,
          position: 'inspector',
        });
        expect(ok.tenantId).toBe(seedA.tenantId);
        expect(ok.projectId).toBe(projectA.id);
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('同一项目第二个有效总监被拒；停用后可再设总监', async () => {
      const schema = `${config.schema}_chief_unique`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const db = createDb(url);
      try {
        const seed = await seedTenantWithStaff(url);
        const project = await createProject(db, {
          tenantId: seed.tenantId,
          code: '测试-PRJ-总监',
          name: '测试-总监约束（演示）',
          startDate: '2026-01-01',
        });
        const passwordHash = await hashPassword(TEST_PASSWORD);
        const userRoleId = await findRoleIdByCode(db, 'company_user');
        const chiefUser = await createUser(db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-总监甲（演示）',
          passwordHash,
        });
        const chiefUser2 = await createUser(db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-总监乙（演示）',
          passwordHash,
        });
        const chiefMember1 = await addTenantMember(db, {
          tenantId: seed.tenantId,
          userId: chiefUser.id,
          kind: 'staff',
          roleId: userRoleId,
        });
        const chiefMember2 = await addTenantMember(db, {
          tenantId: seed.tenantId,
          userId: chiefUser2.id,
          kind: 'staff',
          roleId: userRoleId,
        });
        await addProjectMember(db, {
          tenantId: seed.tenantId,
          projectId: project.id,
          tenantMemberId: chiefMember1.id,
          position: 'chief_supervisor',
        });
        await expect(
          addProjectMember(db, {
            tenantId: seed.tenantId,
            projectId: project.id,
            tenantMemberId: chiefMember2.id,
            position: 'chief_supervisor',
          }),
        ).rejects.toMatchObject({ code: '23505' });

        await db.query(
          `UPDATE project_members SET is_active = FALSE
           WHERE tenant_id = $1 AND project_id = $2 AND tenant_member_id = $3`,
          [seed.tenantId, project.id, chiefMember1.id],
        );
        const replacement = await addProjectMember(db, {
          tenantId: seed.tenantId,
          projectId: project.id,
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

    it('同一人可在两项目任不同岗位；同项目重复加入被拒', async () => {
      const schema = `${config.schema}_member_dup`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const db = createDb(url);
      try {
        const seed = await seedTenantWithStaff(url);
        const project1 = await createProject(db, {
          tenantId: seed.tenantId,
          code: '测试-PRJ-A',
          name: '测试-项目A（演示）',
          startDate: '2026-01-01',
        });
        const project2 = await createProject(db, {
          tenantId: seed.tenantId,
          code: '测试-PRJ-B',
          name: '测试-项目B（演示）',
          startDate: '2026-02-01',
        });
        await addProjectMember(db, {
          tenantId: seed.tenantId,
          projectId: project1.id,
          tenantMemberId: seed.staffMemberId,
          position: 'inspector',
        });
        await addProjectMember(db, {
          tenantId: seed.tenantId,
          projectId: project2.id,
          tenantMemberId: seed.staffMemberId,
          position: 'prof_supervisor',
        });
        const listed = await listProjectsForMember(db, seed.tenantId, seed.staffUserId);
        expect(listed).toHaveLength(2);

        await expect(
          addProjectMember(db, {
            tenantId: seed.tenantId,
            projectId: project1.id,
            tenantMemberId: seed.staffMemberId,
            position: 'inspector',
          }),
        ).rejects.toMatchObject({ code: '23505' });
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('外部成员须先入 project_parties；party_id 来自公司成员', async () => {
      const schema = `${config.schema}_external_party`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const db = createDb(url);
      const client = await connectPg(url);
      try {
        const seed = await seedTenantWithStaff(url);
        const project = await createProject(db, {
          tenantId: seed.tenantId,
          code: '测试-PRJ-外部',
          name: '测试-外部成员（演示）',
          startDate: '2026-01-01',
        });
        const party = await createParty(db, {
          tenantId: seed.tenantId,
          type: 'owner',
          name: '测试-建设单位（演示）',
        });
        const passwordHash = await hashPassword(TEST_PASSWORD);
        const extUser = await createUser(db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-外部联系人（演示）',
          passwordHash,
        });
        const extMember = await addTenantMember(db, {
          tenantId: seed.tenantId,
          userId: extUser.id,
          kind: 'external',
          partyId: party.id,
        });

        await expect(
          addProjectMember(db, {
            tenantId: seed.tenantId,
            projectId: project.id,
            tenantMemberId: extMember.id,
            position: 'external',
          }),
        ).rejects.toMatchObject({ code: '23503' });

        await linkPartyToProject(db, seed.tenantId, project.id, party.id);
        const linked = await addProjectMember(db, {
          tenantId: seed.tenantId,
          projectId: project.id,
          tenantMemberId: extMember.id,
          position: 'external',
        });
        expect(linked.roleCode).toBe('ext_owner');
        expect(linked.partyId).toBe(party.id);

        const chiefRole = await findRoleIdByCode(db, 'chief');
        await expect(
          client.query(
            `INSERT INTO project_members (tenant_id, project_id, tenant_member_id, position, role_id, party_id)
             VALUES ($1, $2, $3, 'external', $4, $5)`,
            [seed.tenantId, project.id, extMember.id, chiefRole, party.id],
          ),
        ).rejects.toMatchObject({ code: '23514' });

        const extUser2 = await createUser(db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-外部二（演示）',
          passwordHash,
        });
        const extMember2 = await addTenantMember(db, {
          tenantId: seed.tenantId,
          userId: extUser2.id,
          kind: 'external',
          partyId: party.id,
        });
        await expect(
          addProjectMember(db, {
            tenantId: seed.tenantId,
            projectId: project.id,
            tenantMemberId: extMember2.id,
            position: 'external',
            roleId: chiefRole,
          }),
        ).rejects.toMatchObject({ code: DATA_ERROR_CODES.invalidPositionRole });
      } finally {
        await db.close();
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('内部员工不能使用 external 岗位；已入项目后不能改 kind/party_id', async () => {
      const schema = `${config.schema}_kind_lock`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const db = createDb(url);
      const client = await connectPg(url);
      try {
        const seed = await seedTenantWithStaff(url);
        const project = await createProject(db, {
          tenantId: seed.tenantId,
          code: '测试-PRJ-kind',
          name: '测试-kind锁（演示）',
          startDate: '2026-01-01',
        });
        await addProjectMember(db, {
          tenantId: seed.tenantId,
          projectId: project.id,
          tenantMemberId: seed.staffMemberId,
          position: 'inspector',
        });

        const passwordHash = await hashPassword(TEST_PASSWORD);
        const userRoleId = await findRoleIdByCode(db, 'company_user');
        const staff2 = await createUser(db, {
          phone: nextUniqueTestPhone(),
          displayName: '测试-员工二（演示）',
          passwordHash,
        });
        const staffMember2 = await addTenantMember(db, {
          tenantId: seed.tenantId,
          userId: staff2.id,
          kind: 'staff',
          roleId: userRoleId,
        });
        await expect(
          addProjectMember(db, {
            tenantId: seed.tenantId,
            projectId: project.id,
            tenantMemberId: staffMember2.id,
            position: 'external',
          }),
        ).rejects.toMatchObject({ code: DATA_ERROR_CODES.memberKindPositionMismatch });

        const party = await createParty(db, {
          tenantId: seed.tenantId,
          type: 'contractor',
          name: '测试-单位（演示）',
        });
        await expect(
          client.query(`UPDATE tenant_members SET kind = 'external', party_id = $1 WHERE id = $2`, [
            party.id,
            seed.staffMemberId,
          ]),
        ).rejects.toMatchObject({ code: '23514' });
      } finally {
        await db.close();
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('公司级角色不能作为 project_members.role_id', async () => {
      const schema = `${config.schema}_company_role`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        const seed = await seedTenantWithStaff(url);
        const db = createDb(url);
        const project = await createProject(db, {
          tenantId: seed.tenantId,
          code: '测试-PRJ-角色',
          name: '测试-角色约束（演示）',
          startDate: '2026-01-01',
        });
        await db.close();
        const companyUserRole = (
          await client.query<{ id: string }>(`SELECT id FROM roles WHERE code = 'company_user'`)
        ).rows[0]?.id;
        await expect(
          client.query(
            `INSERT INTO project_members (tenant_id, project_id, tenant_member_id, position, role_id)
             VALUES ($1, $2, $3, 'inspector', $4)`,
            [seed.tenantId, project.id, seed.staffMemberId, companyUserRole],
          ),
        ).rejects.toMatchObject({ code: '23514' });
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });
  });
});