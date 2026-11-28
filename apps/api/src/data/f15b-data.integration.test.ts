/**
 * F-15b 数据访问层、成员规则与事务集成用例。
 */

import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { hashPassword } from '../auth/password.ts';
import { dropSchema, withSchema } from '../db/test-database.ts';
import {
  DATABASE_INTEGRATION_TIMEOUT_MS,
  type DatabaseSuite,
  registerDatabaseSuite,
  runCli,
} from '../db/test-support.ts';
import { createDb } from './db.ts';
import { DATA_ERROR_CODES, DataError } from './errors.ts';
import { assertCanManageCompanyAdmin, transferOwnership } from './member-rules.ts';
import {
  addTenantMember,
  findRoleIdByCode,
  findTenantMemberById,
  listMembershipsForUser,
} from './tenant-members.ts';
import { createTenant } from './tenants.ts';
import {
  createUser,
  deactivateUser,
  findCredentialByPhone,
  findUserById,
  findUserByPhone,
} from './users.ts';

const TEST_PASSWORD = '测试-口令-仅用例';
const FAKE_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$VGVzdFNhbHQ$VGVzdEhhc2hWYWx1ZVRlc3RBcHB0ZXN0';

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  return url;
}

async function seedOwnerTenant(dbUrl: string): Promise<{
  tenantId: string;
  ownerMemberId: string;
  ownerUserId: string;
  adminRoleId: string;
  userRoleId: string;
}> {
  const db = createDb(dbUrl);
  try {
    const passwordHash = await hashPassword(TEST_PASSWORD);
    const adminRoleId = await findRoleIdByCode(db, 'company_admin');
    const userRoleId = await findRoleIdByCode(db, 'company_user');
    const user = await createUser(db, {
      phone: `10000008${Math.floor(Math.random() * 900 + 100)}`,
      displayName: '测试-主管理（演示）',
      passwordHash,
    });
    const tenant = await createTenant(db, `测试-租户（演示）-${Date.now()}`);
    const ownerMember = await addTenantMember(db, {
      tenantId: tenant.id,
      userId: user.id,
      kind: 'staff',
      roleId: adminRoleId,
      isOwner: true,
    });
    return {
      tenantId: tenant.id,
      ownerMemberId: ownerMember.id,
      ownerUserId: user.id,
      adminRoleId,
      userRoleId,
    };
  } finally {
    await db.close();
  }
}

describe('需要真实数据库：F-15b 数据层', () => {
  registerDatabaseSuite('事务与仓储', (database: DatabaseSuite) => {
    const { config } = database;

    it('transaction：回调抛错时回滚并原样抛出', async () => {
      const schema = `${config.schema}_tx_rollback`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const db = createDb(url);
      const phone = '10000006001';
      const marker = new Error('测试-事务回滚标记');
      try {
        await expect(
          db.transaction(async (tx) => {
            await createUser(tx, {
              phone,
              displayName: '测试-事务回滚',
              passwordHash: FAKE_HASH,
            });
            throw marker;
          }),
        ).rejects.toBe(marker);
        expect(await findUserByPhone(db, phone)).toBeNull();
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('transaction：成功时提交', async () => {
      const schema = `${config.schema}_tx_commit`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const db = createDb(url);
      const phone = '10000006002';
      try {
        await db.transaction(async (tx) => {
          await createUser(tx, {
            phone,
            displayName: '测试-事务提交',
            passwordHash: FAKE_HASH,
          });
        });
        expect(await findUserByPhone(db, phone)).not.toBeNull();
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('findCredentialByPhone 返回哈希；findUserByPhone 不含 password 字段', async () => {
      const schema = `${config.schema}_cred`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const db = createDb(url);
      const phone = '10000006003';
      try {
        await createUser(db, {
          phone,
          displayName: '测试-凭据分离',
          passwordHash: FAKE_HASH,
        });
        const cred = await findCredentialByPhone(db, phone);
        expect(cred?.passwordHash).toBe(FAKE_HASH);
        const user = await findUserByPhone(db, phone);
        expect(user).not.toBeNull();
        expect(user).not.toHaveProperty('passwordHash');
        expect(Object.keys(user!)).not.toContain('password_hash');
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('transferOwnership：新旧主管理员标志正确', async () => {
      const schema = `${config.schema}_transfer`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seeded = await seedOwnerTenant(url);
      const db = createDb(url);
      try {
        const successorUser = await createUser(db, {
          phone: '10000006004',
          displayName: '测试-继任主管理',
          passwordHash: FAKE_HASH,
        });
        const successor = await addTenantMember(db, {
          tenantId: seeded.tenantId,
          userId: successorUser.id,
          kind: 'staff',
          roleId: seeded.adminRoleId,
        });
        await transferOwnership(db, seeded.tenantId, seeded.ownerMemberId, successor.id);
        const from = await findTenantMemberById(db, seeded.ownerMemberId);
        const to = await findTenantMemberById(db, successor.id);
        expect(from?.isOwner).toBe(false);
        expect(to?.isOwner).toBe(true);
        const owners = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM tenant_members
           WHERE tenant_id = $1 AND is_owner = TRUE`,
          [seeded.tenantId],
        );
        expect(owners.rows[0]?.count).toBe('1');
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('transferOwnership：目标是 company_user 时被拒且数据不变', async () => {
      const schema = `${config.schema}_transfer_bad`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seeded = await seedOwnerTenant(url);
      const db = createDb(url);
      try {
        const memberUser = await createUser(db, {
          phone: '10000006005',
          displayName: '测试-普通继任',
          passwordHash: FAKE_HASH,
        });
        const member = await addTenantMember(db, {
          tenantId: seeded.tenantId,
          userId: memberUser.id,
          kind: 'staff',
          roleId: seeded.userRoleId,
        });
        await expect(
          transferOwnership(db, seeded.tenantId, seeded.ownerMemberId, member.id),
        ).rejects.toMatchObject({ code: DATA_ERROR_CODES.transferInvalidTarget });
        const owner = await findTenantMemberById(db, seeded.ownerMemberId);
        expect(owner?.isOwner).toBe(true);
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('deactivateUser：停用成员关系并递增 token_version', async () => {
      const schema = `${config.schema}_deactivate`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seeded = await seedOwnerTenant(url);
      const db = createDb(url);
      try {
        const memberUser = await createUser(db, {
          phone: '10000006006',
          displayName: '测试-停用用户',
          passwordHash: FAKE_HASH,
        });
        await addTenantMember(db, {
          tenantId: seeded.tenantId,
          userId: memberUser.id,
          kind: 'staff',
          roleId: seeded.userRoleId,
        });
        const before = await findUserByPhone(db, memberUser.phone);
        const updated = await deactivateUser(db, memberUser.id);
        expect(updated.isActive).toBe(false);
        expect(updated.tokenVersion).toBe((before?.tokenVersion ?? 0) + 1);
        const memberships = await listMembershipsForUser(db, memberUser.id);
        expect(memberships.every((item) => item.isActive === false)).toBe(true);
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('deactivateUser：主管理员被拒且数据不变', async () => {
      const schema = `${config.schema}_deactivate_owner`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seeded = await seedOwnerTenant(url);
      const db = createDb(url);
      try {
        const versionBefore = (await findUserById(db, seeded.ownerUserId))?.tokenVersion;
        await expect(deactivateUser(db, seeded.ownerUserId)).rejects.toMatchObject({
          code: DATA_ERROR_CODES.cannotDeactivateOwner,
        });
        const after = await findUserById(db, seeded.ownerUserId);
        expect(after?.isActive).toBe(true);
        expect(after?.tokenVersion).toBe(versionBefore);
        const ownerRow = await findTenantMemberById(db, seeded.ownerMemberId);
        expect(ownerRow?.isOwner).toBe(true);
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('正向：主管理员通过规则后可把普通成员升为公司管理员', async () => {
      const schema = `${config.schema}_promote_allow`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seeded = await seedOwnerTenant(url);
      const db = createDb(url);
      try {
        const memberUser = await createUser(db, {
          phone: '10000006008',
          displayName: '测试-待晋升',
          passwordHash: FAKE_HASH,
        });
        const member = await addTenantMember(db, {
          tenantId: seeded.tenantId,
          userId: memberUser.id,
          kind: 'staff',
          roleId: seeded.userRoleId,
        });
        assertCanManageCompanyAdmin(
          { tenantId: seeded.tenantId, isOwner: true },
          { tenantId: seeded.tenantId, roleCode: 'company_admin' },
        );
        await db.query(`UPDATE tenant_members SET role_id = $1 WHERE id = $2`, [
          seeded.adminRoleId,
          member.id,
        ]);
        const promoted = await findTenantMemberById(db, member.id);
        expect(promoted?.roleCode).toBe('company_admin');
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('反向：非主管理员的公司管理员晋升同租户 company_admin 被拒，角色不变', async () => {
      const schema = `${config.schema}_promote_deny`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seeded = await seedOwnerTenant(url);
      const db = createDb(url);
      try {
        const adminUser = await createUser(db, {
          phone: '10000006009',
          displayName: '测试-非主公司管理',
          passwordHash: FAKE_HASH,
        });
        const targetUser = await createUser(db, {
          phone: '10000006010',
          displayName: '测试-晋升目标',
          passwordHash: FAKE_HASH,
        });
        await addTenantMember(db, {
          tenantId: seeded.tenantId,
          userId: adminUser.id,
          kind: 'staff',
          roleId: seeded.adminRoleId,
        });
        const target = await addTenantMember(db, {
          tenantId: seeded.tenantId,
          userId: targetUser.id,
          kind: 'staff',
          roleId: seeded.userRoleId,
        });
        expect(() =>
          assertCanManageCompanyAdmin(
            { tenantId: seeded.tenantId, isOwner: false },
            { tenantId: seeded.tenantId, roleCode: 'company_admin' },
          ),
        ).toThrow(DataError);
        const before = await findTenantMemberById(db, target.id);
        expect(before?.roleCode).toBe('company_user');
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('并发：两个事务争用同一租户主管理员，仅一个成功', async () => {
      const schema = `${config.schema}_owner_race`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seeded = await seedOwnerTenant(url);
      const dbA = createDb(url);
      const dbB = createDb(url);
      try {
        const userA = await createUser(dbA, {
          phone: '10000006011',
          displayName: '测试-并发A',
          passwordHash: FAKE_HASH,
        });
        const userB = await createUser(dbA, {
          phone: '10000006012',
          displayName: '测试-并发B',
          passwordHash: FAKE_HASH,
        });
        const memberA = await addTenantMember(dbA, {
          tenantId: seeded.tenantId,
          userId: userA.id,
          kind: 'staff',
          roleId: seeded.adminRoleId,
        });
        const memberB = await addTenantMember(dbA, {
          tenantId: seeded.tenantId,
          userId: userB.id,
          kind: 'staff',
          roleId: seeded.adminRoleId,
        });

        const attempt = async (fromId: string, toId: string) => {
          await dbA.transaction(async (tx) => {
            await tx.query(`UPDATE tenant_members SET is_owner = FALSE WHERE id = $1`, [fromId]);
            await tx.query('SELECT pg_sleep(0.05)');
            await tx.query(`UPDATE tenant_members SET is_owner = TRUE WHERE id = $1`, [toId]);
          });
        };

        const results = await Promise.allSettled([
          attempt(seeded.ownerMemberId, memberA.id),
          attempt(seeded.ownerMemberId, memberB.id),
        ]);
        const fulfilled = results.filter((item) => item.status === 'fulfilled');
        const rejected = results.filter((item) => item.status === 'rejected');
        expect(fulfilled.length).toBe(1);
        expect(rejected.length).toBe(1);

        const owners = await dbA.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM tenant_members
           WHERE tenant_id = $1 AND is_owner = TRUE`,
          [seeded.tenantId],
        );
        expect(owners.rows[0]?.count).toBe('1');
      } finally {
        await dbA.close();
        await dbB.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });
  });

  registerDatabaseSuite('tenant:create CLI', (database: DatabaseSuite) => {
    const { config } = database;

    it('成功写入凭据文件、权限 0600、标准输出不含口令', async () => {
      const schema = `${config.schema}_tenant_cli`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const dir = await mkdtemp(path.join(tmpdir(), 'mengine-creds-'));
      const credentialsFile = path.join(dir, 'owner.txt');
      try {
        const phone = '10000007001';
        const { code, output } = await runCli(
          [
            'tenant:create',
            '--name',
            '测试-CLI租户（演示）',
            '--owner-phone',
            phone,
            '--owner-name',
            '测试-CLI主管理',
            '--credentials-file',
            credentialsFile,
          ],
          { DATABASE_URL: url, APP_ENV: 'test' },
        );
        expect(code).toBe(0);
        expect(output).toContain('已写入凭据文件');
        expect(output).not.toMatch(/测试-.*演示口令/);
        const file = await readFile(credentialsFile, 'utf8');
        expect(file).toContain(`phone=${phone}`);
        expect(file).toContain('password=');
        const fileStat = await stat(credentialsFile);
        expect(fileStat.mode & 0o777).toBe(0o600);
      } finally {
        await rm(dir, { recursive: true, force: true });
        await dropSchema(config.migrationUrl, schema);
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('同一电话重复开租户不会在同一租户产生两个主管理员', async () => {
      const schema = `${config.schema}_tenant_dup`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const dir = await mkdtemp(path.join(tmpdir(), 'mengine-creds-dup-'));
      const credentialsFile = path.join(dir, 'owner-dup.txt');
      const phone = '10000007002';
      try {
        const first = await runCli(
          [
            'tenant:create',
            '--name',
            '测试-租户甲',
            '--owner-phone',
            phone,
            '--owner-name',
            '测试-主管理甲',
            '--credentials-file',
            credentialsFile,
          ],
          { DATABASE_URL: url, APP_ENV: 'test' },
        );
        expect(first.code).toBe(0);
        const second = await runCli(
          [
            'tenant:create',
            '--name',
            '测试-租户乙',
            '--owner-phone',
            phone,
            '--owner-name',
            '测试-主管理甲',
            '--credentials-file',
            path.join(dir, 'owner-dup-2.txt'),
          ],
          { DATABASE_URL: url, APP_ENV: 'test' },
        );
        expect(second.code).toBe(0);
        const db = createDb(url);
        const owners = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM tenant_members tm
           INNER JOIN users u ON u.id = tm.user_id
           WHERE u.phone = $1 AND tm.is_owner = TRUE`,
          [phone],
        );
        expect(Number(owners.rows[0]?.count)).toBeGreaterThanOrEqual(2);
        const perTenant = await db.query<{ tenant_id: string; count: string }>(
          `SELECT tenant_id, count(*)::text AS count FROM tenant_members tm
           INNER JOIN users u ON u.id = tm.user_id
           WHERE u.phone = $1 AND tm.is_owner = TRUE
           GROUP BY tenant_id`,
          [phone],
        );
        for (const tenantIdRow of perTenant.rows) {
          expect(tenantIdRow.count).toBe('1');
        }
        await db.close();
      } finally {
        await rm(dir, { recursive: true, force: true });
        await dropSchema(config.migrationUrl, schema);
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('凭据文件指向仓库内路径被拒', async () => {
      const schema = `${config.schema}_tenant_repo_path`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const inRepo = path.join(import.meta.dirname, '..', '..', '测试-凭据-不应写入.txt');
      const { code } = await runCli(
        [
          'tenant:create',
          '--name',
          '测试-路径拒绝',
          '--owner-phone',
          '10000007003',
          '--owner-name',
          '测试-路径',
          '--credentials-file',
          inRepo,
        ],
        { DATABASE_URL: url, APP_ENV: 'test' },
      );
      expect(code).not.toBe(0);
      await dropSchema(config.migrationUrl, schema);
    });

    it('缺参数时退出码非 0', async () => {
      const { code } = await runCli(['tenant:create'], { DATABASE_URL: config.migrationUrl });
      expect(code).not.toBe(0);
    });
  });
});