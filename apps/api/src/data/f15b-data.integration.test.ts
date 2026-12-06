/**
 * F-15b 数据访问层、成员规则与事务集成用例。
 */

import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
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
import { DATA_ERROR_CODES } from './errors.ts';
import { promoteMemberToCompanyAdmin, transferOwnership } from './member-rules.ts';
import { createParty } from './parties.ts';
import {
  addTenantMember,
  findRoleIdByCode,
  findTenantMemberById,
  listMembershipsForUser,
  provisionTenantOwnerMember,
  setTenantMemberActive,
} from './tenant-members.ts';
import { createTenant } from './tenants.ts';
import { tScope } from './test-scope.ts';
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

// 主管理员使用独立的假号码段；递增尾号避免同一 schema 内撞号。
let nextOwnerPhoneSuffix = 100;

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
    const phone = `10000008${nextOwnerPhoneSuffix}`;
    nextOwnerPhoneSuffix += 1;
    const user = await createUser(db, {
      phone,
      displayName: '测试-主管理（演示）',
      passwordHash,
    });
    const tenant = await createTenant(db, `测试-租户（演示）-${Date.now()}`);
    const ownerMember = await provisionTenantOwnerMember(db, {
      tenantId: tenant.id,
      userId: user.id,
      adminRoleId,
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
        const successor = await addTenantMember(db, tScope(seeded.tenantId), {

          userId: successorUser.id,
          kind: 'staff',
          roleId: seeded.userRoleId,
        });
        await promoteMemberToCompanyAdmin(db, tScope(seeded.tenantId), seeded.ownerMemberId,
          successor.id,
        );
        await transferOwnership(db, tScope(seeded.tenantId), seeded.ownerMemberId, successor.id);
        const from = await findTenantMemberById(db, tScope(seeded.tenantId), seeded.ownerMemberId);
        const to = await findTenantMemberById(db, tScope(seeded.tenantId), successor.id);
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
        const member = await addTenantMember(db, tScope(seeded.tenantId), {

          userId: memberUser.id,
          kind: 'staff',
          roleId: seeded.userRoleId,
        });
        await expect(
          transferOwnership(db, tScope(seeded.tenantId), seeded.ownerMemberId, member.id),
        ).rejects.toMatchObject({ code: DATA_ERROR_CODES.transferInvalidTarget });
        const owner = await findTenantMemberById(db, tScope(seeded.tenantId), seeded.ownerMemberId);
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
        await addTenantMember(db, tScope(seeded.tenantId), {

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
        const ownerRow = await findTenantMemberById(db, tScope(seeded.tenantId), seeded.ownerMemberId);
        expect(ownerRow?.isOwner).toBe(true);
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('正向：主管理员可把普通成员升为公司管理员', async () => {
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
        const member = await addTenantMember(db, tScope(seeded.tenantId), {

          userId: memberUser.id,
          kind: 'staff',
          roleId: seeded.userRoleId,
        });
        const promoted = await promoteMemberToCompanyAdmin(db, tScope(seeded.tenantId), seeded.ownerMemberId,
          member.id,
        );
        expect(promoted.roleCode).toBe('company_admin');
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('反向：非主管理员的公司管理员晋升被拒，角色不变', async () => {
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
        const adminMember = await addTenantMember(db, tScope(seeded.tenantId), {

          userId: adminUser.id,
          kind: 'staff',
          roleId: seeded.userRoleId,
        });
        await promoteMemberToCompanyAdmin(db, tScope(seeded.tenantId), seeded.ownerMemberId,
          adminMember.id,
        );
        const target = await addTenantMember(db, tScope(seeded.tenantId), {

          userId: targetUser.id,
          kind: 'staff',
          roleId: seeded.userRoleId,
        });
        await expect(
          promoteMemberToCompanyAdmin(db, tScope(seeded.tenantId), adminMember.id, target.id),
        ).rejects.toMatchObject({ code: DATA_ERROR_CODES.notOwner });
        const after = await findTenantMemberById(db, tScope(seeded.tenantId), target.id);
        expect(after?.roleCode).toBe('company_user');
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('transferOwnership：向已停用成员转移被拒且数据不变', async () => {
      const schema = `${config.schema}_transfer_inactive`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seeded = await seedOwnerTenant(url);
      const db = createDb(url);
      try {
        const user = await createUser(db, {
          phone: '10000006013',
          displayName: '测试-停用受让',
          passwordHash: FAKE_HASH,
        });
        const member = await addTenantMember(db, tScope(seeded.tenantId), {

          userId: user.id,
          kind: 'staff',
          roleId: seeded.userRoleId,
        });
        await promoteMemberToCompanyAdmin(db, tScope(seeded.tenantId), seeded.ownerMemberId, member.id);
        await setTenantMemberActive(db, tScope(seeded.tenantId), member.id, false);
        await expect(
          transferOwnership(db, tScope(seeded.tenantId), seeded.ownerMemberId, member.id),
        ).rejects.toMatchObject({ code: DATA_ERROR_CODES.memberInactive });
        const owner = await findTenantMemberById(db, tScope(seeded.tenantId), seeded.ownerMemberId);
        expect(owner?.isOwner).toBe(true);
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('setTenantMemberActive：可停用普通成员', async () => {
      const schema = `${config.schema}_member_deact_ok`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seeded = await seedOwnerTenant(url);
      const db = createDb(url);
      try {
        const user = await createUser(db, {
          phone: '10000006015',
          displayName: '测试-普通成员停用',
          passwordHash: FAKE_HASH,
        });
        const member = await addTenantMember(db, tScope(seeded.tenantId), {

          userId: user.id,
          kind: 'staff',
          roleId: seeded.userRoleId,
        });
        const updated = await setTenantMemberActive(db, tScope(seeded.tenantId), member.id, false);
        expect(updated.isActive).toBe(false);
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('setTenantMemberActive：主管理员成员被拒且数据不变', async () => {
      const schema = `${config.schema}_member_deact_owner`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seeded = await seedOwnerTenant(url);
      const db = createDb(url);
      try {
        await expect(
          setTenantMemberActive(db, tScope(seeded.tenantId), seeded.ownerMemberId, false),
        ).rejects.toMatchObject({ code: DATA_ERROR_CODES.cannotDeactivateOwner });
        const owner = await findTenantMemberById(db, tScope(seeded.tenantId), seeded.ownerMemberId);
        expect(owner?.isActive).toBe(true);
        expect(owner?.isOwner).toBe(true);
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('setTenantMemberActive：跨租户修改被拒绝且数据不变', async () => {
      const schema = `${config.schema}_tenant_scope`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seededA = await seedOwnerTenant(url);
      const seededB = await seedOwnerTenant(url);
      const db = createDb(url);
      try {
        const extraUser = await createUser(db, {
          phone: '10000006014',
          displayName: '测试-跨租户受害者',
          passwordHash: FAKE_HASH,
        });
        const victim = await addTenantMember(db, tScope(seededA.tenantId), {

          userId: extraUser.id,
          kind: 'staff',
          roleId: seededA.userRoleId,
        });
        await expect(
          setTenantMemberActive(db, tScope(seededB.tenantId), victim.id, false),
        ).rejects.toMatchObject({ code: DATA_ERROR_CODES.memberNotFound });
        const unchanged = await findTenantMemberById(db, tScope(seededA.tenantId), victim.id);
        expect(unchanged?.isActive).toBe(true);
      } finally {
        await db.close();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('并发：两次 transferOwnership 仅一次成功', async () => {
      const schema = `${config.schema}_owner_race`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const seeded = await seedOwnerTenant(url);
      const db = createDb(url);
      try {
        const userA = await createUser(db, {
          phone: '10000006011',
          displayName: '测试-并发A',
          passwordHash: FAKE_HASH,
        });
        const userB = await createUser(db, {
          phone: '10000006012',
          displayName: '测试-并发B',
          passwordHash: FAKE_HASH,
        });
        const memberA = await addTenantMember(db, tScope(seeded.tenantId), {

          userId: userA.id,
          kind: 'staff',
          roleId: seeded.userRoleId,
        });
        const memberB = await addTenantMember(db, tScope(seeded.tenantId), {

          userId: userB.id,
          kind: 'staff',
          roleId: seeded.userRoleId,
        });
        await promoteMemberToCompanyAdmin(db, tScope(seeded.tenantId), seeded.ownerMemberId, memberA.id);
        await promoteMemberToCompanyAdmin(db, tScope(seeded.tenantId), seeded.ownerMemberId, memberB.id);

        const results = await Promise.allSettled([
          transferOwnership(db, tScope(seeded.tenantId), seeded.ownerMemberId, memberA.id),
          transferOwnership(db, tScope(seeded.tenantId), seeded.ownerMemberId, memberB.id),
        ]);
        const fulfilled = results.filter((item) => item.status === 'fulfilled');
        const rejected = results.filter((item) => item.status === 'rejected');
        expect(fulfilled.length).toBe(1);
        expect(rejected.length).toBe(1);
        const failed = rejected[0];
        if (failed !== undefined && failed.status === 'rejected') {
          expect(failed.reason).toMatchObject({ code: DATA_ERROR_CODES.notOwner });
        }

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

    it('连接池：空闲连接被服务端断开后下一查询仍可执行', async () => {
      const schema = `${config.schema}_pool_err`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const errors: string[] = [];
      const db = createDb(url, {
        onPoolError: (detail) => {
          errors.push(detail.message);
        },
      });
      const rawUrl = url;
      try {
        const pooled = await db.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`);
        const pid = pooled.rows[0]?.pid;
        expect(pid).toBeDefined();
        const killer = createDb(rawUrl);
        await killer.query('SELECT pg_terminate_backend($1)', [pid]);
        await killer.close();
        await new Promise((resolve) => setTimeout(resolve, 50));
        const again = await db.query<{ one: number }>('SELECT 1 AS one');
        expect(again.rows[0]?.one).toBe(1);
        expect(errors.length).toBeGreaterThanOrEqual(1);
      } finally {
        await db.close();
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

        const db = createDb(url);
        const owner = await db.query<{ must_change_password: boolean }>(
          `SELECT must_change_password FROM users WHERE phone = $1`,
          [phone],
        );
        expect(owner.rows[0]?.must_change_password).toBe(true);
        await db.close();
      } finally {
        await rm(dir, { recursive: true, force: true });
        await dropSchema(config.migrationUrl, schema);
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('同名租户连跑两次仅一行且提示已存在', async () => {
      const schema = `${config.schema}_tenant_dup`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const dir = await mkdtemp(path.join(tmpdir(), 'mengine-creds-dup-'));
      const tenantName = '测试-同名租户（演示）';
      const phone = '10000007002';
      try {
        const first = await runCli(
          [
            'tenant:create',
            '--name',
            tenantName,
            '--owner-phone',
            phone,
            '--owner-name',
            '测试-主管理甲',
            '--credentials-file',
            path.join(dir, 'owner-dup-1.txt'),
          ],
          { DATABASE_URL: url, APP_ENV: 'test' },
        );
        expect(first.code).toBe(0);
        const second = await runCli(
          [
            'tenant:create',
            '--name',
            tenantName,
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
        expect(second.output).toContain('租户已存在');
        const db = createDb(url);
        const tenants = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM tenants WHERE name = $1`,
          [tenantName],
        );
        expect(tenants.rows[0]?.count).toBe('1');
        const owners = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM tenant_members tm
           INNER JOIN tenants t ON t.id = tm.tenant_id
           WHERE t.name = $1 AND tm.is_owner = TRUE`,
          [tenantName],
        );
        expect(owners.rows[0]?.count).toBe('1');
        await db.close();
      } finally {
        await rm(dir, { recursive: true, force: true });
        await dropSchema(config.migrationUrl, schema);
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('复用已有活跃用户：不重置原口令、不置强制改密、凭据文件注明沿用', async () => {
      const schema = `${config.schema}_tenant_reuse_user`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const dir = await mkdtemp(path.join(tmpdir(), 'mengine-creds-reuse-'));
      const credentialsFile = path.join(dir, 'owner-reuse.txt');
      const phone = '10000007007';
      const originalPassword = '测试-已有账号原口令-仅用例';
      const originalHash = await hashPassword(originalPassword);
      try {
        const seeded = createDb(url);
        await createUser(seeded, {
          phone,
          displayName: '测试-已有账号（演示）',
          passwordHash: originalHash,
        });
        await seeded.close();

        const { code, output } = await runCli(
          [
            'tenant:create',
            '--name',
            '测试-复用已有用户租户（演示）',
            '--owner-phone',
            phone,
            '--owner-name',
            '测试-复用主管理（演示）',
            '--credentials-file',
            credentialsFile,
          ],
          { DATABASE_URL: url, APP_ENV: 'test' },
        );
        expect(code).toBe(0);
        const file = await readFile(credentialsFile, 'utf8');
        expect(file).toContain(`phone=${phone}`);
        expect(file).toContain('password=(沿用已有口令，未重置)');
        expect(output).not.toContain(originalPassword);

        const db = createDb(url);
        const owner = await db.query<{
          display_name: string;
          must_change_password: boolean;
          password_hash: string;
        }>(`SELECT display_name, must_change_password, password_hash FROM users WHERE phone = $1`, [
          phone,
        ]);
        expect(owner.rows[0]?.must_change_password).toBe(false);
        expect(owner.rows[0]?.password_hash).toBe(originalHash);
        expect(owner.rows[0]?.display_name).toBe('测试-复用主管理（演示）');
        await db.close();
      } finally {
        await rm(dir, { recursive: true, force: true });
        await dropSchema(config.migrationUrl, schema);
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('外部单位联系人号码不能开为主管理员：失败且零写入', async () => {
      const schema = `${config.schema}_tenant_external_owner`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const dir = await mkdtemp(path.join(tmpdir(), 'mengine-creds-external-'));
      const credentialsFile = path.join(dir, 'owner-external.txt');
      const phone = '10000007008';
      const externalTenantName = '测试-外部联系人所属租户（测试）';
      const externalPartyName = '测试-外部联系人所属单位（测试）';
      const newTenantName = '测试-外部号码开通租户（测试）';
      const originalDisplayName = '测试-外部联系人本人（测试）';
      const originalPassword = '测试-外部联系人口令-仅用例';
      const originalHash = await hashPassword(originalPassword);
      try {
        const seeded = createDb(url);
        const user = await createUser(seeded, {
          phone,
          displayName: originalDisplayName,
          passwordHash: originalHash,
        });
        const externalTenant = await createTenant(seeded, externalTenantName);
        const party = await createParty(seeded, tScope(externalTenant.id), {
          type: 'owner',
          name: externalPartyName,
        });
        await addTenantMember(seeded, tScope(externalTenant.id), {
          userId: user.id,
          kind: 'external',
          partyId: party.id,
          isActive: false,
        });
        const beforeUser = await seeded.query<{
          display_name: string;
          password_hash: string;
          token_version: number;
        }>(
          `SELECT display_name, password_hash, token_version FROM users WHERE id = $1`,
          [user.id],
        );
        const beforeTotals = await seeded.query<{ tenants: number; members: number }>(
          `SELECT (SELECT count(*)::int FROM tenants) AS tenants,
                  (SELECT count(*)::int FROM tenant_members) AS members`,
        );
        await seeded.close();

        const { code, output } = await runCli(
          [
            'tenant:create',
            '--name',
            newTenantName,
            '--owner-phone',
            phone,
            '--owner-name',
            '测试-外部号码主管理（测试）',
            '--credentials-file',
            credentialsFile,
          ],
          { DATABASE_URL: url, APP_ENV: 'test' },
        );
        expect(code).not.toBe(0);
        expect(output).not.toContain('已写入凭据文件');
        expect(output).not.toContain(phone);
        expect(output).not.toContain(externalTenantName);
        expect(output).not.toContain(externalPartyName);
        expect(output).toContain('不能设为主管理员');
        const credentials = await readFile(credentialsFile, 'utf8').catch(() => null);
        expect(credentials).toBeNull();

        const db = createDb(url);
        const createdTenants = await db.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM tenants WHERE name = $1`,
          [newTenantName],
        );
        expect(createdTenants.rows[0]?.count).toBe(0);
        const afterUser = await db.query<{
          display_name: string;
          password_hash: string;
          token_version: number;
        }>(
          `SELECT display_name, password_hash, token_version FROM users WHERE id = $1`,
          [user.id],
        );
        expect(afterUser.rows).toEqual(beforeUser.rows);
        const afterTotals = await db.query<{ tenants: number; members: number }>(
          `SELECT (SELECT count(*)::int FROM tenants) AS tenants,
                  (SELECT count(*)::int FROM tenant_members) AS members`,
        );
        expect(afterTotals.rows).toEqual(beforeTotals.rows);
        const membership = await db.query<{ kind: string; is_active: boolean; is_owner: boolean }>(
          `SELECT kind, is_active, is_owner FROM tenant_members WHERE user_id = $1`,
          [user.id],
        );
        expect(membership.rows).toHaveLength(1);
        expect(membership.rows[0]).toMatchObject({ kind: 'external', is_active: false, is_owner: false });
        await db.close();
      } finally {
        await rm(dir, { recursive: true, force: true });
        await dropSchema(config.migrationUrl, schema);
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('凭据目录不可写时退出码非 0 且未创建租户', async () => {
      const schema = `${config.schema}_tenant_write_fail`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const dir = await mkdtemp(path.join(tmpdir(), 'mengine-creds-ro-'));
      const credentialsFile = path.join(dir, 'nested', 'owner.txt');
      try {
        const { code } = await runCli(
          [
            'tenant:create',
            '--name',
            '测试-不可写目录',
            '--owner-phone',
            '10000007004',
            '--owner-name',
            '测试-不可写',
            '--credentials-file',
            credentialsFile,
          ],
          { DATABASE_URL: url, APP_ENV: 'test' },
        );
        expect(code).not.toBe(0);
        const db = createDb(url);
        const tenants = await db.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM tenants WHERE name = $1`,
          ['测试-不可写目录'],
        );
        expect(tenants.rows[0]?.count).toBe('0');
        await db.close();
      } finally {
        await rm(dir, { recursive: true, force: true });
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('凭据文件已存在时拒绝覆盖且内容不变', async () => {
      const schema = `${config.schema}_tenant_existing_file`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const dir = await mkdtemp(path.join(tmpdir(), 'mengine-creds-exists-'));
      const credentialsFile = path.join(dir, 'owner-existing.txt');
      const sentinel = '测试-保留凭据哨兵-已有文件';
      try {
        await writeFile(credentialsFile, sentinel, { encoding: 'utf8', mode: 0o600 });
        const { code } = await runCli(
          [
            'tenant:create',
            '--name',
            '测试-已有凭据文件',
            '--owner-phone',
            '10000007005',
            '--owner-name',
            '测试-已有凭据',
            '--credentials-file',
            credentialsFile,
          ],
          { DATABASE_URL: url, APP_ENV: 'test' },
        );
        expect(code).not.toBe(0);
        expect(await readFile(credentialsFile, 'utf8')).toBe(sentinel);
      } finally {
        await rm(dir, { recursive: true, force: true });
        await dropSchema(config.migrationUrl, schema);
      }
    }, DATABASE_INTEGRATION_TIMEOUT_MS);

    it('数据库不可达时已有凭据文件内容不变', async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'mengine-creds-db-down-'));
      const credentialsFile = path.join(dir, 'owner-db-down.txt');
      const sentinel = '测试-保留凭据哨兵-库不可达';
      const unreachableUrl =
        'postgresql://mengine_migrator:local-test-only-migrator@127.0.0.1:9/mengine_test';
      try {
        await writeFile(credentialsFile, sentinel, { encoding: 'utf8', mode: 0o600 });
        const { code } = await runCli(
          [
            'tenant:create',
            '--name',
            '测试-库不可达',
            '--owner-phone',
            '10000007006',
            '--owner-name',
            '测试-库不可达',
            '--credentials-file',
            credentialsFile,
          ],
          { DATABASE_URL: unreachableUrl, APP_ENV: 'test' },
        );
        expect(code).not.toBe(0);
        expect(await readFile(credentialsFile, 'utf8')).toBe(sentinel);
      } finally {
        await rm(dir, { recursive: true, force: true });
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