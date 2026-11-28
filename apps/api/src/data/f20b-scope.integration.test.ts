/**
 * F-20b 仓储范围对象与可见性集成用例。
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
import { assertOwnRecord, listVisibleProjects, selfScopeForProvisioning } from '../permissions/scope.ts';
import { createDb } from './db.ts';
import { addProjectMember, listProjectMembers } from './project-members.ts';
import { findPartyById, createParty } from './parties.ts';
import { createProject, findProjectById, listProjectsForTenant } from './projects.ts';
import { tScope, pScope } from './test-scope.ts';
import { findTenantMemberById, addTenantMember, findRoleIdByCode, provisionTenantOwnerMember } from './tenant-members.ts';
import { createTenant } from './tenants.ts';
import { createUser } from './users.ts';
import { nextUniqueTestPhone } from './test-phone.ts';

const TEST_PASSWORD = '测试-口令-仅用例';

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  return url;
}

async function seedTwoTenants(dbUrl: string): Promise<{
  tenantAId: string;
  tenantBId: string;
  adminAUserId: string;
  staffAUserId: string;
  staffAMemberId: string;
  adminBUserId: string;
  projectA1Id: string;
  projectA2Id: string;
  projectB1Id: string;
}> {
  const db = createDb(dbUrl);
  const passwordHash = await hashPassword(TEST_PASSWORD);
  const adminRoleId = await findRoleIdByCode(db, 'company_admin');
  const userRoleId = await findRoleIdByCode(db, 'company_user');

  const adminA = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-A主管理（演示）',
    passwordHash,
  });
  const staffA = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-A员工（演示）',
    passwordHash,
  });
  const adminB = await createUser(db, {
    phone: nextUniqueTestPhone(),
    displayName: '测试-B主管理（演示）',
    passwordHash,
  });

  const tenantA = await createTenant(db, `测试-租户A（演示）-${Date.now()}`);
  const tenantB = await createTenant(db, `测试-租户B（演示）-${Date.now()}`);

  await provisionTenantOwnerMember(db, {
    tenantId: tenantA.id,
    userId: adminA.id,
    adminRoleId,
  });
  const staffMemberA = await addTenantMember(db, tScope(tenantA.id), {
    userId: staffA.id,
    kind: 'staff',
    roleId: userRoleId,
  });
  await provisionTenantOwnerMember(db, {
    tenantId: tenantB.id,
    userId: adminB.id,
    adminRoleId,
  });

  const projectA1 = await createProject(db, tScope(tenantA.id), {
    code: '测试-A1',
    name: '测试-项目A1（演示）',
    startDate: '2026-01-01',
  });
  const projectA2 = await createProject(db, tScope(tenantA.id), {
    code: '测试-A2',
    name: '测试-项目A2（演示）',
    startDate: '2026-02-01',
  });
  const projectB1 = await createProject(db, tScope(tenantB.id), {
    code: '测试-B1',
    name: '测试-项目B1（演示）',
    startDate: '2026-01-01',
  });

  await addProjectMember(db, pScope(tenantA.id, projectA1.id), {
    tenantMemberId: staffMemberA.id,
    position: 'chief_supervisor',
  });

  await db.close();

  return {
    tenantAId: tenantA.id,
    tenantBId: tenantB.id,
    adminAUserId: adminA.id,
    staffAUserId: staffA.id,
    staffAMemberId: staffMemberA.id,
    adminBUserId: adminB.id,
    projectA1Id: projectA1.id,
    projectA2Id: projectA2.id,
    projectB1Id: projectB1.id,
  };
}

describe('需要真实数据库：F-20b 数据范围', () => {
  registerDatabaseSuite('仓储范围与可见性', (database: DatabaseSuite) => {
    const { config } = database;

    it('跨租户：租户 A 范围查不到租户 B 的项目', async () => {
      const schema = `${config.schema}_xtenant_proj`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const db = createDb(url);
      try {
        const seed = await seedTwoTenants(url);
        expect(await findProjectById(db, tScope(seed.tenantAId), seed.projectB1Id)).toBeNull();
        expect(await findProjectById(db, tScope(seed.tenantBId), seed.projectA1Id)).toBeNull();
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('跨租户：租户 A 范围查不到租户 B 的成员', async () => {
      const schema = `${config.schema}_xtenant_mem`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const db = createDb(url);
      try {
        const seed = await seedTwoTenants(url);
        expect(
          await findTenantMemberById(db, tScope(seed.tenantBId), seed.staffAMemberId),
        ).toBeNull();
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('跨租户：租户 A 范围查不到租户 B 的参建单位', async () => {
      const schema = `${config.schema}_xtenant_party`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const db = createDb(url);
      const client = await connectPg(url);
      try {
        const seed = await seedTwoTenants(url);
        const partyB = await createParty(db, tScope(seed.tenantBId), {
          type: 'owner',
          name: '测试-单位B（演示）',
        });
        expect(await findPartyById(db, tScope(seed.tenantAId), partyB.id)).toBeNull();
        const row = await client.query(`SELECT id FROM parties WHERE id = $1`, [partyB.id]);
        expect(row.rows).toHaveLength(1);
      } finally {
        await client.end();
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('同租户跨项目：项目 1 范围读不到项目 2 成员', async () => {
      const schema = `${config.schema}_xproject_mem`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const db = createDb(url);
      try {
        const seed = await seedTwoTenants(url);
        const membersP1 = await listProjectMembers(db, pScope(seed.tenantAId, seed.projectA1Id));
        const membersP2 = await listProjectMembers(db, pScope(seed.tenantAId, seed.projectA2Id));
        expect(membersP1.length).toBeGreaterThan(0);
        expect(membersP2).toHaveLength(0);
        const crossIds = membersP1.filter((m) => m.projectId !== seed.projectA1Id);
        expect(crossIds).toHaveLength(0);
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it(
      '双向：公司管理员见本租户全部项目 / 非管理员只见参与项目',
      async () => {
        const schema = `${config.schema}_visible`;
        const url = await migrateFreshSchema(config.migrationUrl, schema);
        const db = createDb(url);
        try {
          const seed = await seedTwoTenants(url);
          const adminList = await listVisibleProjects(db, tScope(seed.tenantAId), {
            userId: seed.adminAUserId,
            kind: 'staff',
            roleCode: 'company_admin',
          });
          const staffList = await listVisibleProjects(db, tScope(seed.tenantAId), {
            userId: seed.staffAUserId,
            kind: 'staff',
            roleCode: 'company_user',
          });
          expect(adminList.map((p) => p.id).sort()).toEqual(
            [seed.projectA1Id, seed.projectA2Id].sort(),
          );
          expect(staffList.map((p) => p.id)).toEqual([seed.projectA1Id]);

          const adminBList = await listProjectsForTenant(db, tScope(seed.tenantBId));
          const adminAScopeOnB = adminBList.filter((p) => p.tenantId === seed.tenantAId);
          expect(adminAScopeOnB).toHaveLength(0);
        } finally {
          await db.close();
          await dropSchema(config.migrationUrl, schema);
        }
      },
    );

    it('双向：项目成员能读本项目成员 / 非成员项目范围为空', async () => {
      const schema = `${config.schema}_pm_read`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const db = createDb(url);
      try {
        const seed = await seedTwoTenants(url);
        const asMember = await listProjectMembers(db, pScope(seed.tenantAId, seed.projectA1Id));
        const asNonMember = await listProjectMembers(db, pScope(seed.tenantAId, seed.projectA2Id));
        expect(asMember.length).toBe(1);
        expect(asMember[0]?.tenantMemberId).toBe(seed.staffAMemberId);
        expect(asNonMember).toHaveLength(0);
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('本人范围：临时表记录校验 create_by_member_id', async () => {
      const schema = `${config.schema}_self_row`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        const seed = await seedTwoTenants(url);
        await client.query(`
          CREATE TEMP TABLE test_scope_own_records (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id uuid NOT NULL,
            created_by_member_id uuid NOT NULL
          )`);
        await client.query(
          `INSERT INTO test_scope_own_records (tenant_id, created_by_member_id)
           VALUES ($1, $2)`,
          [seed.tenantAId, seed.staffAMemberId],
        );
        const row = await client.query<{ created_by_member_id: string }>(
          `SELECT created_by_member_id FROM test_scope_own_records LIMIT 1`,
        );
        const createdBy = row.rows[0]?.created_by_member_id;
        expect(createdBy).toBe(seed.staffAMemberId);
        const ownScope = selfScopeForProvisioning(seed.tenantAId, seed.staffAMemberId);
        expect(() => assertOwnRecord(ownScope, { createdByMemberId: createdBy! })).not.toThrow();
        const otherScope = selfScopeForProvisioning(
          seed.tenantAId,
          '00000000-0000-4000-8000-000000000099',
        );
        expect(() =>
          assertOwnRecord(otherScope, { createdByMemberId: createdBy! }),
        ).toThrow();
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });
  });
});