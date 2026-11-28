/**
 * F-15a 访问目录与迁移约束的数据库集成用例。
 *
 * 需要真实 PostgreSQL；目录内容与 @mengine/shared 逐条对齐。
 */

import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  defineRoleMatrix,
  listAllPermissionRecords,
  listAllRoleRecords,
  listProjectRolePermissionEdges,
  listTenantRolePermissionEdges,
  projectReadOnlyPermissions,
  type ProjectPermissionCode,
  type ProjectRoleCode,
  type TenantPermissionCode,
  type TenantRoleCode,
} from '@mengine/shared';

import { dropSchema, withSchema } from './test-database.ts';
import {
  connectPg,
  DATABASE_INTEGRATION_TIMEOUT_MS,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from './test-support.ts';

const FAKE_PASSWORD_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$VGVzdFNhbHQ$VGVzdEhhc2hWYWx1ZVRlc3RBcHB0ZXN0';

const ROLES = ['company_admin', 'company_readonly', 'company_user'] as const;

const PROJECT_ROLES = [
  'chief',
  'prof_supervisor',
  'inspector',
  'ext_owner',
  'ext_contractor',
  'ext_authority',
] as const;

const projectRolePermissionMatrix = defineRoleMatrix({
  table: 'F-16a 项目角色 × 项目权限点（数据层）',
  roles: PROJECT_ROLES,
  resources: [
    'project.approval.decide',
    'project.archive.view',
    'project.record.create',
  ] as const,
  cases: [
    {
      name: '总监可审批',
      role: 'chief',
      resource: 'project.approval.decide',
      effect: 'allow',
    },
    {
      name: '专业监理不能审批',
      role: 'prof_supervisor',
      resource: 'project.approval.decide',
      effect: 'deny',
    },
    {
      name: '监理员不能审批',
      role: 'inspector',
      resource: 'project.approval.decide',
      effect: 'deny',
    },
    {
      name: '建设单位可看归档',
      role: 'ext_owner',
      resource: 'project.archive.view',
      effect: 'allow',
    },
    {
      name: '施工单位不能看归档',
      role: 'ext_contractor',
      resource: 'project.archive.view',
      effect: 'deny',
    },
    {
      name: '监理员可创建记录',
      role: 'inspector',
      resource: 'project.record.create',
      effect: 'allow',
    },
    {
      name: '主管部门不能创建记录',
      role: 'ext_authority',
      resource: 'project.record.create',
      effect: 'deny',
    },
  ],
});

const rolePermissionMatrix = defineRoleMatrix({
  table: 'F-15a 公司角色 × 公司权限点（数据层）',
  roles: ROLES,
  resources: ['company.member.manage', 'project.approve'] as const,
  cases: [
    {
      name: '公司管理员可管理成员',
      role: 'company_admin',
      resource: 'company.member.manage',
      effect: 'allow',
    },
    {
      name: '只读用户不能管理成员',
      role: 'company_readonly',
      resource: 'company.member.manage',
      effect: 'deny',
    },
    {
      name: '公司管理员可审批立项',
      role: 'company_admin',
      resource: 'project.approve',
      effect: 'allow',
    },
    {
      name: '普通用户不能审批立项',
      role: 'company_user',
      resource: 'project.approve',
      effect: 'deny',
    },
  ],
});

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  return url;
}

async function queryRoleHasPermission(
  client: pg.Client,
  roleCode: TenantRoleCode | ProjectRoleCode,
  permissionCode: TenantPermissionCode | ProjectPermissionCode,
): Promise<boolean> {
  const result = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM roles r
       INNER JOIN role_permissions rp ON rp.role_id = r.id
       WHERE r.code = $1 AND rp.permission_code = $2
     ) AS exists`,
    [roleCode, permissionCode],
  );
  return result.rows[0]?.exists === true;
}

async function fetchRoleId(client: pg.Client, roleCode: TenantRoleCode): Promise<string> {
  const result = await client.query<{ id: string }>('SELECT id FROM roles WHERE code = $1', [
    roleCode,
  ]);
  const id = result.rows[0]?.id;
  if (id === undefined) {
    throw new Error(`角色 ${roleCode} 不存在`);
  }
  return id;
}

describe('需要真实数据库：F-15a 租户/用户/角色目录', () => {
  registerDatabaseSuite('迁移种子与 @mengine/shared 访问目录一致', (database: DatabaseSuite) => {
    const { config } = database;

    it('permissions / roles / role_permissions 与访问目录逐条相等', async () => {
      const schema = `${config.schema}_catalog`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        const permRows = await client.query<{ code: string; scope: string; description: string }>(
          'SELECT code, scope, description FROM permissions ORDER BY code',
        );
        const expectedPerms = listAllPermissionRecords();
        expect(permRows.rows).toHaveLength(expectedPerms.length);
        for (const expected of expectedPerms) {
          const row = permRows.rows.find((item) => item.code === expected.code);
          expect(row).toEqual({
            code: expected.code,
            scope: expected.scope,
            description: expected.description,
          });
        }

        const roleRows = await client.query<{
          code: string;
          scope: string;
          name: string;
          is_system: boolean;
        }>('SELECT code, scope, name, is_system FROM roles ORDER BY code');
        const expectedRoles = listAllRoleRecords();
        expect(roleRows.rows).toHaveLength(expectedRoles.length);
        for (const expected of expectedRoles) {
          const row = roleRows.rows.find((item) => item.code === expected.code);
          expect(row).toEqual({
            code: expected.code,
            scope: expected.scope,
            name: expected.name,
            is_system: expected.isSystem,
          });
        }

        const edgeRows = await client.query<{ role_code: string; permission_code: string }>(
          `SELECT r.code AS role_code, rp.permission_code
           FROM role_permissions rp
           INNER JOIN roles r ON r.id = rp.role_id
           ORDER BY r.code, rp.permission_code`,
        );
        const expectedEdges = [
          ...listTenantRolePermissionEdges(),
          ...listProjectRolePermissionEdges(),
        ];
        expect(edgeRows.rows).toHaveLength(expectedEdges.length);
        for (const expected of expectedEdges) {
          const row = edgeRows.rows.find(
            (item) =>
              item.role_code === expected.roleCode &&
              item.permission_code === expected.permissionCode,
          );
          expect(row).toBeDefined();
        }

        const readonlyDb = await client.query<{ permission_code: string }>(
          `SELECT rp.permission_code
           FROM role_permissions rp
           INNER JOIN roles r ON r.id = rp.role_id
           WHERE r.code = 'chief' AND rp.permission_code LIKE '%.view'
           ORDER BY rp.permission_code`,
        );
        const expectedReadonly = projectReadOnlyPermissions();
        for (const code of expectedReadonly) {
          expect(readonlyDb.rows.some((row) => row.permission_code === code)).toBe(
            code.endsWith('.view') || code === 'project.search.use',
          );
        }
        expect(expectedReadonly).toHaveLength(9);
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    const matrixSchema = `${config.schema}_matrix_shared`;
    let matrixUrl = '';
    let matrixClient: pg.Client | null = null;

    beforeAll(async () => {
      matrixUrl = await migrateFreshSchema(config.migrationUrl, matrixSchema);
      matrixClient = await connectPg(matrixUrl);
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    afterAll(async () => {
      if (matrixClient !== null) {
        await matrixClient.end();
        matrixClient = null;
      }
      await dropSchema(config.migrationUrl, matrixSchema);
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('正向：company_user 拥有 company.overview.view', async () => {
      const client = matrixClient;
      if (client === null) {
        throw new Error('权限矩阵共享库未初始化');
      }
      expect(await queryRoleHasPermission(client, 'company_user', 'company.overview.view')).toBe(
        true,
      );
    });

    it.each(rolePermissionMatrix.rows)('双向权限：$label', async ({ role, resource, effect }) => {
      const client = matrixClient;
      if (client === null) {
        throw new Error('权限矩阵共享库未初始化');
      }
      const has = await queryRoleHasPermission(
        client,
        role as TenantRoleCode,
        resource as TenantPermissionCode,
      );
      expect(has).toBe(effect === 'allow');
    });

    it.each(projectRolePermissionMatrix.rows)(
      '双向权限（项目级）：$label',
      async ({ role, resource, effect }) => {
        const client = matrixClient;
        if (client === null) {
          throw new Error('权限矩阵共享库未初始化');
        }
        const has = await queryRoleHasPermission(
          client,
          role as ProjectRoleCode,
          resource as ProjectPermissionCode,
        );
        expect(has).toBe(effect === 'allow');
      },
    );
  });

  registerDatabaseSuite('F-15a 表约束与边界', (database: DatabaseSuite) => {
    const { config } = database;

    it('电话号重复插入被唯一约束拒绝', async () => {
      const schema = `${config.schema}_phone_dup`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        await client.query(
          `INSERT INTO users (phone, display_name, password_hash)
           VALUES ('10000001001', '测试-用户甲', $1)`,
          [FAKE_PASSWORD_HASH],
        );
        await expect(
          client.query(
            `INSERT INTO users (phone, display_name, password_hash)
             VALUES ('10000001001', '测试-用户乙', $1)`,
            [FAKE_PASSWORD_HASH],
          ),
        ).rejects.toMatchObject({ code: '23505' });
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('同一租户第二个 is_owner=true 被部分唯一索引拒绝；不同租户各有一个主管理员可以', async () => {
      const schema = `${config.schema}_owner`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        const adminRoleId = await fetchRoleId(client, 'company_admin');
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
        expect(tenantA).toBeDefined();
        expect(tenantB).toBeDefined();

        const user1 = (
          await client.query<{ id: string }>(
            `INSERT INTO users (phone, display_name, password_hash)
             VALUES ('10000002001', '测试-主管理甲', $1) RETURNING id`,
            [FAKE_PASSWORD_HASH],
          )
        ).rows[0]?.id;
        const user2 = (
          await client.query<{ id: string }>(
            `INSERT INTO users (phone, display_name, password_hash)
             VALUES ('10000002002', '测试-主管理乙', $1) RETURNING id`,
            [FAKE_PASSWORD_HASH],
          )
        ).rows[0]?.id;
        const user3 = (
          await client.query<{ id: string }>(
            `INSERT INTO users (phone, display_name, password_hash)
             VALUES ('10000002003', '测试-主管理丙', $1) RETURNING id`,
            [FAKE_PASSWORD_HASH],
          )
        ).rows[0]?.id;
        expect(user1).toBeDefined();
        expect(user2).toBeDefined();
        expect(user3).toBeDefined();

        await client.query(
          `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id, is_owner)
           VALUES ($1, $2, 'staff', $3, true)`,
          [tenantA, user1, adminRoleId],
        );
        await expect(
          client.query(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id, is_owner)
             VALUES ($1, $2, 'staff', $3, true)`,
            [tenantA, user2, adminRoleId],
          ),
        ).rejects.toMatchObject({ code: '23505' });

        await client.query(
          `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id, is_owner)
           VALUES ($1, $2, 'staff', $3, true)`,
          [tenantB, user3, adminRoleId],
        );
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('tenant_members kind 与 role_id / party_id / is_owner 组合约束', async () => {
      const schema = `${config.schema}_member_kind`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        const tenantId = (
          await client.query<{ id: string }>(
            `INSERT INTO tenants (name) VALUES ('测试-约束租户') RETURNING id`,
          )
        ).rows[0]?.id;
        const userId = (
          await client.query<{ id: string }>(
            `INSERT INTO users (phone, display_name, password_hash)
             VALUES ('10000003001', '测试-成员约束', $1) RETURNING id`,
            [FAKE_PASSWORD_HASH],
          )
        ).rows[0]?.id;
        const userRoleId = await fetchRoleId(client, 'company_user');
        const partyId = (
          await client.query<{ id: string }>(
            `INSERT INTO parties (tenant_id, type, name)
             VALUES ($1, 'owner', '测试-参建单位（演示）') RETURNING id`,
            [tenantId],
          )
        ).rows[0]?.id;
        expect(tenantId).toBeDefined();
        expect(userId).toBeDefined();
        expect(partyId).toBeDefined();

        await expect(
          client.query(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, party_id)
             VALUES ($1, $2, 'external', NULL)`,
            [tenantId, userId],
          ),
        ).rejects.toMatchObject({ code: '23514' });

        const externalUser = (
          await client.query<{ id: string }>(
            `INSERT INTO users (phone, display_name, password_hash)
             VALUES ('10000003002', '测试-外部联系人', $1) RETURNING id`,
            [FAKE_PASSWORD_HASH],
          )
        ).rows[0]?.id;
        expect(externalUser).toBeDefined();

        await expect(
          client.query(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id, party_id)
             VALUES ($1, $2, 'external', $3, $4)`,
            [tenantId, externalUser, userRoleId, partyId],
          ),
        ).rejects.toMatchObject({ code: '23514' });

        const staffUser = (
          await client.query<{ id: string }>(
            `INSERT INTO users (phone, display_name, password_hash)
             VALUES ('10000003003', '测试-员工无角色', $1) RETURNING id`,
            [FAKE_PASSWORD_HASH],
          )
        ).rows[0]?.id;
        expect(staffUser).toBeDefined();
        await expect(
          client.query(
            `INSERT INTO tenant_members (tenant_id, user_id, kind)
             VALUES ($1, $2, 'staff')`,
            [tenantId, staffUser],
          ),
        ).rejects.toMatchObject({ code: '23514' });

        const ownerWrongRoleUser = (
          await client.query<{ id: string }>(
            `INSERT INTO users (phone, display_name, password_hash)
             VALUES ('10000003004', '测试-错角色主管理', $1) RETURNING id`,
            [FAKE_PASSWORD_HASH],
          )
        ).rows[0]?.id;
        expect(ownerWrongRoleUser).toBeDefined();
        await expect(
          client.query(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id, is_owner)
             VALUES ($1, $2, 'staff', $3, true)`,
            [tenantId, ownerWrongRoleUser, userRoleId],
          ),
        ).rejects.toMatchObject({ code: '23514' });
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('role_permissions 不能把 project 级权限点挂到公司角色（事务回滚）', async () => {
      const schema = `${config.schema}_scope_rp`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        await client.query('BEGIN');
        try {
          await client.query(
            `INSERT INTO permissions (code, scope, description)
             VALUES ('test.demo.view', 'project', '测试-项目级权限点（演示）')`,
          );
          const adminRoleId = await fetchRoleId(client, 'company_admin');
          await expect(
            client.query(
              `INSERT INTO role_permissions (role_id, permission_code, scope)
               VALUES ($1, 'test.demo.view', 'tenant')`,
              [adminRoleId],
            ),
          ).rejects.toMatchObject({ code: '23503' });
        } finally {
          await client.query('ROLLBACK');
        }
        const leftover = await client.query(
          `SELECT 1 FROM permissions WHERE code = 'test.demo.view'`,
        );
        expect(leftover.rows).toHaveLength(0);
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('已被引用的 roles.scope / permissions.scope 不能 UPDATE', async () => {
      const schema = `${config.schema}_scope_update`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        await expect(
          client.query(`UPDATE roles SET scope = 'project' WHERE code = 'company_admin'`),
        ).rejects.toMatchObject({ code: '23503' });
        await expect(
          client.query(
            `UPDATE permissions SET scope = 'project' WHERE code = 'company.overview.view'`,
          ),
        ).rejects.toMatchObject({ code: '23503' });
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('updated_at 触发器在 UPDATE 时刷新时间戳', async () => {
      const schema = `${config.schema}_updated_at`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        const inserted = await client.query<{
          created_at: Date;
          updated_at: Date;
        }>(`INSERT INTO tenants (name) VALUES ('测试-时间戳') RETURNING created_at, updated_at`);
        const row = inserted.rows[0];
        expect(row).toBeDefined();
        expect(row?.created_at.getTime()).toBe(row?.updated_at.getTime());

        await client.query(`SELECT pg_sleep(0.02)`);
        const updated = await client.query<{ updated_at: Date }>(
          `UPDATE tenants SET name = '测试-时间戳-已改' WHERE name = '测试-时间戳' RETURNING updated_at`,
        );
        const next = updated.rows[0]?.updated_at;
        expect(next).toBeDefined();
        expect(next!.getTime()).toBeGreaterThan(row!.updated_at.getTime());
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('UPDATE：主管理员改成非 company_admin 角色被触发器拒绝', async () => {
      const schema = `${config.schema}_owner_update_role`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        const adminRoleId = await fetchRoleId(client, 'company_admin');
        const userRoleId = await fetchRoleId(client, 'company_user');
        const tenantId = (
          await client.query<{ id: string }>(
            `INSERT INTO tenants (name) VALUES ('测试-UPDATE主管理角色') RETURNING id`,
          )
        ).rows[0]?.id;
        const userId = (
          await client.query<{ id: string }>(
            `INSERT INTO users (phone, display_name, password_hash)
             VALUES ('10000005001', '测试-UPDATE主管理', $1) RETURNING id`,
            [FAKE_PASSWORD_HASH],
          )
        ).rows[0]?.id;
        const memberId = (
          await client.query<{ id: string }>(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id, is_owner)
             VALUES ($1, $2, 'staff', $3, true) RETURNING id`,
            [tenantId, userId, adminRoleId],
          )
        ).rows[0]?.id;
        expect(memberId).toBeDefined();

        await expect(
          client.query(`UPDATE tenant_members SET role_id = $1 WHERE id = $2`, [userRoleId, memberId]),
        ).rejects.toMatchObject({ code: '23514' });
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('UPDATE：staff 改成 external 但未清空 role_id 被触发器拒绝', async () => {
      const schema = `${config.schema}_owner_update_kind`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        const userRoleId = await fetchRoleId(client, 'company_user');
        const tenantId = (
          await client.query<{ id: string }>(
            `INSERT INTO tenants (name) VALUES ('测试-UPDATE外部未清角色') RETURNING id`,
          )
        ).rows[0]?.id;
        const userId = (
          await client.query<{ id: string }>(
            `INSERT INTO users (phone, display_name, password_hash)
             VALUES ('10000005002', '测试-UPDATE外部', $1) RETURNING id`,
            [FAKE_PASSWORD_HASH],
          )
        ).rows[0]?.id;
        const partyId = (
          await client.query<{ id: string }>(
            `INSERT INTO parties (tenant_id, type, name)
             VALUES ($1, 'contractor', '测试-施工单位（演示）') RETURNING id`,
            [tenantId],
          )
        ).rows[0]?.id;
        const memberId = (
          await client.query<{ id: string }>(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id)
             VALUES ($1, $2, 'staff', $3) RETURNING id`,
            [tenantId, userId, userRoleId],
          )
        ).rows[0]?.id;
        expect(memberId).toBeDefined();
        expect(partyId).toBeDefined();

        await expect(
          client.query(`UPDATE tenant_members SET kind = 'external', party_id = $1 WHERE id = $2`, [
            partyId,
            memberId,
          ]),
        ).rejects.toMatchObject({ code: '23514' });
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('id_card_last6 写 7 位被拒；password_hash 无默认值', async () => {
      const schema = `${config.schema}_user_cols`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        await expect(
          client.query(
            `INSERT INTO users (phone, display_name, password_hash, id_card_last6)
             VALUES ('10000004001', '测试-证件', $1, '1234567')`,
            [FAKE_PASSWORD_HASH],
          ),
        ).rejects.toMatchObject({ code: '23514' });

        const defaultCol = await client.query<{ column_default: string | null }>(
          `SELECT column_default
           FROM information_schema.columns
           WHERE table_schema = current_schema()
             AND table_name = 'users'
             AND column_name = 'password_hash'`,
        );
        expect(defaultCol.rows[0]?.column_default).toBeNull();
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });
  });
});