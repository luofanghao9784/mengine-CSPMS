/**
 * F-97-1（CSP-278）参建单位账号化数据底座的数据库级用例（真实数据库）。
 *
 * 只验证存储：4 个新列的类型与可空、4 条 CHECK 的正反边界、既有行升级后新列为 NULL、
 * 迁移不改变旧列值，以及重复执行本迁移文件不报错。
 * 业务代码本任务不读写新列，因此这里全部走 SQL，不经接口。
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type pg from 'pg';
import { describe, expect, it } from 'vitest';

import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { MIGRATIONS_DIR } from './commands.ts';
import { readMigrations } from './migrations.ts';
import { DEMO_TENANT_A_NAME } from './seed-demo-catalog.ts';
import { createSchema, dropSchema, withSchema } from './test-database.ts';
import { connectPg, type DatabaseSuite, registerDatabaseSuite, runCli } from './test-support.ts';

const MIGRATION_NAME = '20261218000000_f97_party_accounts';
const MIGRATION_FILE = path.join(MIGRATIONS_DIR, MIGRATION_NAME, 'migration.sql');
const FAKE_PASSWORD_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$VGVzdFNhbHQ$VGVzdEhhc2hWYWx1ZVRlc3RBcHB0ZXN0';

const NEW_CONSTRAINTS = [
  ['tenant_members_party_access_check', 'tenant_members'],
  ['tenant_members_deleted_at_check', 'tenant_members'],
  ['parties_deleted_at_check', 'parties'],
  ['parties_region_codes_check', 'parties'],
] as const;

async function migrateFreshSchema(migrationUrl: string, schema: string): Promise<string> {
  const url = withSchema(migrationUrl, schema);
  expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
  return url;
}

function requireId(result: pg.QueryResult<{ id: string }>, label: string): string {
  const id = result.rows[0]?.id;
  if (id === undefined) {
    throw new Error(`${label}没有生成 id`);
  }
  return id;
}

async function insertTenant(client: pg.Client, label: string): Promise<string> {
  return requireId(
    await client.query<{ id: string }>(
      `INSERT INTO tenants (name) VALUES ($1) RETURNING id`,
      [`测试-F97-1-${label}（演示）`],
    ),
    '测试租户',
  );
}

async function insertUser(client: pg.Client, label: string): Promise<string> {
  return requireId(
    await client.query<{ id: string }>(
      `INSERT INTO users (phone, display_name, password_hash)
       VALUES ($1, $2, $3) RETURNING id`,
      [nextUniqueTestPhone(), `测试-${label}（演示）`, FAKE_PASSWORD_HASH],
    ),
    '测试用户',
  );
}

async function insertParty(
  client: pg.Client,
  tenantId: string,
  type: 'authority' | 'owner' | 'contractor',
  label: string,
): Promise<string> {
  return requireId(
    await client.query<{ id: string }>(
      `INSERT INTO parties (tenant_id, type, name)
       VALUES ($1, $2, $3) RETURNING id`,
      [tenantId, type, `测试-${label}（演示）`],
    ),
    '测试单位',
  );
}

async function fetchRoleId(client: pg.Client, code: string): Promise<string> {
  const result = await client.query<{ id: string }>('SELECT id FROM roles WHERE code = $1', [code]);
  const id = result.rows[0]?.id;
  if (id === undefined) {
    throw new Error(`角色 ${code} 不存在`);
  }
  return id;
}

async function assertConstraintExists(
  client: pg.Client,
  name: string,
  table: string,
): Promise<void> {
  const result = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count
     FROM pg_constraint
     WHERE conname = $1 AND conrelid = $2::regclass`,
    [name, table],
  );
  expect(result.rows[0]?.count).toBe('1');
}

describe('F-97-1 参建单位账号化数据底座', () => {
  registerDatabaseSuite('参建单位账号化迁移', (database: DatabaseSuite) => {
    const { config } = database;

    it('party_access：外部成员可写 0–7；员工写入与 8/-1 被 CHECK 拒绝', async () => {
      const schema = `${config.schema}_f97_party_access`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        const column = await client.query<{ data_type: string; is_nullable: string }>(
          `SELECT data_type, is_nullable
           FROM information_schema.columns
           WHERE table_schema = current_schema()
             AND table_name = 'tenant_members'
             AND column_name = 'party_access'`,
        );
        expect(column.rows[0]).toEqual({ data_type: 'smallint', is_nullable: 'YES' });

        const tenantId = await insertTenant(client, '访问位');
        const userRoleId = await fetchRoleId(client, 'company_user');

        // 员工行写 party_access：INSERT 与 UPDATE 都被拒绝。
        const staffUser = await insertUser(client, '员工访问位');
        const staffMember = requireId(
          await client.query<{ id: string }>(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id)
             VALUES ($1, $2, 'staff', $3) RETURNING id`,
            [tenantId, staffUser, userRoleId],
          ),
          '员工成员',
        );
        const staffInsert = await client
          .query(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id, party_access)
             VALUES ($1, $2, 'staff', $3, 3)`,
            [tenantId, await insertUser(client, '员工访问位插入'), userRoleId],
          )
          .catch((error: unknown) => error);
        expect(staffInsert).toMatchObject({ code: '23514' });

        await expect(
          client.query(`UPDATE tenant_members SET party_access = 0 WHERE id = $1`, [staffMember]),
        ).rejects.toMatchObject({ code: '23514' });

        // 外部成员：NULL 与 0/7 允许，8 与 -1 被拒绝。
        const ownerPartyId = await insertParty(client, tenantId, 'owner', '建设单位访问位');
        const externalUser = await insertUser(client, '外部联系人访问位');
        const externalMember = requireId(
          await client.query<{ id: string }>(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, party_id)
             VALUES ($1, $2, 'external', $3) RETURNING id`,
            [tenantId, externalUser, ownerPartyId],
          ),
          '外部成员',
        );

        const initial = await client.query<{ party_access: number | null }>(
          `SELECT party_access FROM tenant_members WHERE id = $1`,
          [externalMember],
        );
        expect(initial.rows[0]?.party_access).toBeNull();

        await client.query(`UPDATE tenant_members SET party_access = 0 WHERE id = $1`, [
          externalMember,
        ]);
        const zero = await client.query<{ party_access: number | null }>(
          `SELECT party_access FROM tenant_members WHERE id = $1`,
          [externalMember],
        );
        expect(zero.rows[0]?.party_access).toBe(0);

        await client.query(`UPDATE tenant_members SET party_access = 7 WHERE id = $1`, [
          externalMember,
        ]);
        const seven = await client.query<{ party_access: number | null }>(
          `SELECT party_access FROM tenant_members WHERE id = $1`,
          [externalMember],
        );
        expect(seven.rows[0]?.party_access).toBe(7);

        await expect(
          client.query(`UPDATE tenant_members SET party_access = 8 WHERE id = $1`, [
            externalMember,
          ]),
        ).rejects.toMatchObject({ code: '23514' });

        const negativeInsert = await client
          .query(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, party_id, party_access)
             VALUES ($1, $2, 'external', $3, -1)`,
            [tenantId, await insertUser(client, '外部越界访问位'), ownerPartyId],
          )
          .catch((error: unknown) => error);
        expect(negativeInsert).toMatchObject({ code: '23514' });

        const unchanged = await client.query<{ party_access: number | null }>(
          `SELECT party_access FROM tenant_members WHERE id = $1`,
          [externalMember],
        );
        expect(unchanged.rows[0]?.party_access).toBe(7);

        await assertConstraintExists(client, 'tenant_members_party_access_check', 'tenant_members');
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('外部成员 deleted_at 非空必须 is_active=false；员工不得写 deleted_at', async () => {
      const schema = `${config.schema}_f97_member_deleted_at`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        const column = await client.query<{ data_type: string; is_nullable: string }>(
          `SELECT data_type, is_nullable
           FROM information_schema.columns
           WHERE table_schema = current_schema()
             AND table_name = 'tenant_members'
             AND column_name = 'deleted_at'`,
        );
        expect(column.rows[0]).toEqual({ data_type: 'timestamp with time zone', is_nullable: 'YES' });

        const tenantId = await insertTenant(client, '成员软删');
        const userRoleId = await fetchRoleId(client, 'company_user');
        const ownerPartyId = await insertParty(client, tenantId, 'owner', '建设单位成员软删');

        const externalUser = await insertUser(client, '外部成员软删');
        const externalMember = requireId(
          await client.query<{ id: string }>(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, party_id)
             VALUES ($1, $2, 'external', $3) RETURNING id`,
            [tenantId, externalUser, ownerPartyId],
          ),
          '外部成员',
        );

        // 仍启用时写 deleted_at：UPDATE 与 INSERT 都拒绝。
        await expect(
          client.query(`UPDATE tenant_members SET deleted_at = NOW() WHERE id = $1`, [
            externalMember,
          ]),
        ).rejects.toMatchObject({ code: '23514' });
        const insertActive = await client
          .query(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, party_id, deleted_at)
             VALUES ($1, $2, 'external', $3, NOW())`,
            [tenantId, await insertUser(client, '外部成员软删插入'), ownerPartyId],
          )
          .catch((error: unknown) => error);
        expect(insertActive).toMatchObject({ code: '23514' });

        // 同时停用才允许软删。
        await client.query(
          `UPDATE tenant_members SET deleted_at = NOW(), is_active = FALSE WHERE id = $1`,
          [externalMember],
        );
        const softDeleted = await client.query<{ deleted_at: Date | null; is_active: boolean }>(
          `SELECT deleted_at, is_active FROM tenant_members WHERE id = $1`,
          [externalMember],
        );
        expect(softDeleted.rows[0]?.deleted_at).toBeInstanceOf(Date);
        expect(softDeleted.rows[0]?.is_active).toBe(false);

        // 仅停用、不软删（deleted_at 为 NULL）仍允许。
        await client.query(
          `UPDATE tenant_members SET deleted_at = NULL, is_active = FALSE WHERE id = $1`,
          [externalMember],
        );
        const inactiveWithoutDelete = await client.query<{
          deleted_at: Date | null;
          is_active: boolean;
        }>(`SELECT deleted_at, is_active FROM tenant_members WHERE id = $1`, [externalMember]);
        expect(inactiveWithoutDelete.rows[0]?.deleted_at).toBeNull();
        expect(inactiveWithoutDelete.rows[0]?.is_active).toBe(false);

        // 员工写 deleted_at 一律拒绝；员工停用沿用 is_active=false 且 deleted_at 保持 NULL。
        const staffUser = await insertUser(client, '员工软删');
        const staffMember = requireId(
          await client.query<{ id: string }>(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id)
             VALUES ($1, $2, 'staff', $3) RETURNING id`,
            [tenantId, staffUser, userRoleId],
          ),
          '员工成员',
        );
        await expect(
          client.query(
            `UPDATE tenant_members SET deleted_at = NOW(), is_active = FALSE WHERE id = $1`,
            [staffMember],
          ),
        ).rejects.toMatchObject({ code: '23514' });
        const staffInsert = await client
          .query(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id, deleted_at, is_active)
             VALUES ($1, $2, 'staff', $3, NOW(), FALSE)`,
            [tenantId, await insertUser(client, '员工软删插入'), userRoleId],
          )
          .catch((error: unknown) => error);
        expect(staffInsert).toMatchObject({ code: '23514' });

        await client.query(`UPDATE tenant_members SET is_active = FALSE WHERE id = $1`, [
          staffMember,
        ]);
        const staffInactive = await client.query<{
          deleted_at: Date | null;
          is_active: boolean;
        }>(`SELECT deleted_at, is_active FROM tenant_members WHERE id = $1`, [staffMember]);
        expect(staffInactive.rows[0]?.deleted_at).toBeNull();
        expect(staffInactive.rows[0]?.is_active).toBe(false);

        await assertConstraintExists(client, 'tenant_members_deleted_at_check', 'tenant_members');
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('单位 deleted_at 非空必须 is_active=false', async () => {
      const schema = `${config.schema}_f97_party_deleted_at`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        const column = await client.query<{ data_type: string; is_nullable: string }>(
          `SELECT data_type, is_nullable
           FROM information_schema.columns
           WHERE table_schema = current_schema()
             AND table_name = 'parties'
             AND column_name = 'deleted_at'`,
        );
        expect(column.rows[0]).toEqual({ data_type: 'timestamp with time zone', is_nullable: 'YES' });

        const tenantId = await insertTenant(client, '单位软删');
        const partyId = await insertParty(client, tenantId, 'owner', '建设单位软删');

        await expect(
          client.query(`UPDATE parties SET deleted_at = NOW() WHERE id = $1`, [partyId]),
        ).rejects.toMatchObject({ code: '23514' });
        const insertActive = await client
          .query(
            `INSERT INTO parties (tenant_id, type, name, deleted_at)
             VALUES ($1, 'owner', '测试-建设单位软删插入（演示）', NOW())`,
            [tenantId],
          )
          .catch((error: unknown) => error);
        expect(insertActive).toMatchObject({ code: '23514' });

        await client.query(
          `UPDATE parties SET deleted_at = NOW(), is_active = FALSE WHERE id = $1`,
          [partyId],
        );
        const softDeleted = await client.query<{ deleted_at: Date | null; is_active: boolean }>(
          `SELECT deleted_at, is_active FROM parties WHERE id = $1`,
          [partyId],
        );
        expect(softDeleted.rows[0]?.deleted_at).toBeInstanceOf(Date);
        expect(softDeleted.rows[0]?.is_active).toBe(false);

        // 仅停用、不软删（deleted_at 为 NULL）仍允许。
        const otherPartyId = await insertParty(client, tenantId, 'contractor', '施工单位仅停用');
        await client.query(`UPDATE parties SET is_active = FALSE WHERE id = $1`, [otherPartyId]);
        const inactive = await client.query<{ deleted_at: Date | null; is_active: boolean }>(
          `SELECT deleted_at, is_active FROM parties WHERE id = $1`,
          [otherPartyId],
        );
        expect(inactive.rows[0]?.deleted_at).toBeNull();
        expect(inactive.rows[0]?.is_active).toBe(false);

        await assertConstraintExists(client, 'parties_deleted_at_check', 'parties');
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('region_codes：仅主管部门可写 1–3 级；空数组与 4 级被拒', async () => {
      const schema = `${config.schema}_f97_region_codes`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        const column = await client.query<{ data_type: string; udt_name: string; is_nullable: string }>(
          `SELECT data_type, udt_name, is_nullable
           FROM information_schema.columns
           WHERE table_schema = current_schema()
             AND table_name = 'parties'
             AND column_name = 'region_codes'`,
        );
        expect(column.rows[0]).toEqual({
          data_type: 'ARRAY',
          udt_name: '_text',
          is_nullable: 'YES',
        });

        const tenantId = await insertTenant(client, '地区路径');
        const authorityId = await insertParty(client, tenantId, 'authority', '主管部门地区路径');
        const emptyAuthority = await client.query<{ region_codes: string[] | null }>(
          `SELECT region_codes FROM parties WHERE id = $1`,
          [authorityId],
        );
        expect(emptyAuthority.rows[0]?.region_codes).toBeNull();

        await client.query(
          `UPDATE parties SET region_codes = ARRAY['990000']::text[] WHERE id = $1`,
          [authorityId],
        );
        const provinceLevel = await client.query<{ region_codes: string[] | null }>(
          `SELECT region_codes FROM parties WHERE id = $1`,
          [authorityId],
        );
        expect(provinceLevel.rows[0]?.region_codes).toEqual(['990000']);

        await client.query(
          `UPDATE parties SET region_codes = ARRAY['990000', '990100']::text[] WHERE id = $1`,
          [authorityId],
        );
        const cityLevel = await client.query<{ region_codes: string[] | null }>(
          `SELECT region_codes FROM parties WHERE id = $1`,
          [authorityId],
        );
        expect(cityLevel.rows[0]?.region_codes).toEqual(['990000', '990100']);

        await client.query(
          `UPDATE parties SET region_codes = ARRAY['990000', '990100', '990101']::text[] WHERE id = $1`,
          [authorityId],
        );
        const districtLevel = await client.query<{ region_codes: string[] | null }>(
          `SELECT region_codes FROM parties WHERE id = $1`,
          [authorityId],
        );
        expect(districtLevel.rows[0]?.region_codes).toEqual(['990000', '990100', '990101']);

        // 空数组（0 级）与 4 级路径都拒绝。
        await expect(
          client.query(`UPDATE parties SET region_codes = ARRAY[]::text[] WHERE id = $1`, [
            authorityId,
          ]),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(
          client.query(
            `UPDATE parties SET region_codes = ARRAY['990000', '990100', '990101', '990102']::text[]
             WHERE id = $1`,
            [authorityId],
          ),
        ).rejects.toMatchObject({ code: '23514' });

        // 非主管部门（建设/施工）不得写地区路径。
        const ownerId = await insertParty(client, tenantId, 'owner', '建设单位地区路径');
        const contractorId = await insertParty(client, tenantId, 'contractor', '施工单位地区路径');
        await expect(
          client.query(`UPDATE parties SET region_codes = ARRAY['990000']::text[] WHERE id = $1`, [
            ownerId,
          ]),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(
          client.query(`UPDATE parties SET region_codes = ARRAY['990000']::text[] WHERE id = $1`, [
            contractorId,
          ]),
        ).rejects.toMatchObject({ code: '23514' });

        // 被拒绝的写入不改变原值。
        const unchanged = await client.query<{ region_codes: string[] | null }>(
          `SELECT region_codes FROM parties WHERE id = $1`,
          [authorityId],
        );
        expect(unchanged.rows[0]?.region_codes).toEqual(['990000', '990100', '990101']);

        await assertConstraintExists(client, 'parties_region_codes_check', 'parties');
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('已有单位与外部成员升级后新列为 NULL，旧列不变，重复执行不报错', async () => {
      const schema = `${config.schema}_f97_upgrade`;
      // 手工重放「本迁移之前」的全部迁移，模拟已有数据的库升级，而不是先建最新结构再插数据。
      await createSchema(config.migrationUrl, schema);
      const url = withSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        const migrations = await readMigrations(MIGRATIONS_DIR);
        for (const migration of migrations) {
          // 只重放本迁移之前的版本；本文件与更晚的迁移留给下面的升级/重复执行步骤。
          if (migration.name >= MIGRATION_NAME) continue;
          await client.query(migration.sql);
        }

        const tenantId = await insertTenant(client, '升级前');
        const userRoleId = await fetchRoleId(client, 'company_user');
        const staffUser = await insertUser(client, '升级前员工');
        const staffMember = requireId(
          await client.query<{ id: string }>(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id)
             VALUES ($1, $2, 'staff', $3) RETURNING id`,
            [tenantId, staffUser, userRoleId],
          ),
          '升级前员工成员',
        );
        const partyId = requireId(
          await client.query<{ id: string }>(
            `INSERT INTO parties
               (tenant_id, type, name, credit_code, region, contact_name, contact_phone, remark, is_active)
             VALUES ($1, 'authority', '测试-升级前主管单位（演示）', 'TEST-F97-1-CREDIT',
                     '测试-旧地区自由文本（演示）', '测试-联系人（演示）', $2,
                     '测试-备注（演示）', TRUE)
             RETURNING id`,
            [tenantId, nextUniqueTestPhone()],
          ),
          '升级前单位',
        );
        const externalUser = await insertUser(client, '升级前外部成员');
        const externalMember = requireId(
          await client.query<{ id: string }>(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, party_id)
             VALUES ($1, $2, 'external', $3) RETURNING id`,
            [tenantId, externalUser, partyId],
          ),
          '升级前外部成员',
        );

        const partyOldColumns = `id, tenant_id, type, name, credit_code, region,
          contact_name, contact_phone, remark, is_active, created_at, updated_at`;
        const memberOldColumns = `id, tenant_id, user_id, kind, role_id, is_owner,
          party_id, is_active, signature_storage_key, signature_size_bytes,
          signature_content_type, signature_updated_at, created_at, updated_at`;
        const partyBefore = (
          await client.query(`SELECT ${partyOldColumns} FROM parties WHERE id = $1`, [partyId])
        ).rows[0];
        const membersBefore = (
          await client.query(
            `SELECT ${memberOldColumns} FROM tenant_members
             WHERE id = ANY($1::uuid[]) ORDER BY id`,
            [[staffMember, externalMember]],
          )
        ).rows;

        // 「升级前」的旧程序不写新列，因此新列必须可空且对既有行为 NULL。
        const partyNewBefore = await client.query<{
          deleted_at: Date | null;
          region_codes: string[] | null;
        }>(`SELECT deleted_at, region_codes FROM parties WHERE id = $1`, [partyId]);
        expect(partyNewBefore.rows[0]?.deleted_at).toBeNull();
        expect(partyNewBefore.rows[0]?.region_codes).toBeNull();
        const membersNewBefore = await client.query<{
          id: string;
          party_access: number | null;
          deleted_at: Date | null;
        }>(
          `SELECT id, party_access, deleted_at FROM tenant_members
           WHERE id = ANY($1::uuid[]) ORDER BY id`,
          [[staffMember, externalMember]],
        );
        expect(membersNewBefore.rows.map((row) => row.party_access)).toEqual([null, null]);
        expect(membersNewBefore.rows.map((row) => row.deleted_at)).toEqual([null, null]);

        // 升级：执行本迁移文件，重复执行两次都必须成功且不改任何旧列值。
        const migrationSql = await readFile(MIGRATION_FILE, 'utf8');
        await client.query(migrationSql);

        const partyAfter = (
          await client.query(`SELECT ${partyOldColumns} FROM parties WHERE id = $1`, [partyId])
        ).rows[0];
        expect(partyAfter).toEqual(partyBefore);
        const membersAfter = (
          await client.query(
            `SELECT ${memberOldColumns} FROM tenant_members
             WHERE id = ANY($1::uuid[]) ORDER BY id`,
            [[staffMember, externalMember]],
          )
        ).rows;
        expect(membersAfter).toEqual(membersBefore);

        const partyNewAfter = await client.query<{
          deleted_at: Date | null;
          region_codes: string[] | null;
        }>(`SELECT deleted_at, region_codes FROM parties WHERE id = $1`, [partyId]);
        expect(partyNewAfter.rows[0]?.deleted_at).toBeNull();
        expect(partyNewAfter.rows[0]?.region_codes).toBeNull();
        const membersNewAfter = await client.query<{
          id: string;
          party_access: number | null;
          deleted_at: Date | null;
        }>(
          `SELECT id, party_access, deleted_at FROM tenant_members
           WHERE id = ANY($1::uuid[]) ORDER BY id`,
          [[staffMember, externalMember]],
        );
        expect(membersNewAfter.rows.map((row) => row.party_access)).toEqual([null, null]);
        expect(membersNewAfter.rows.map((row) => row.deleted_at)).toEqual([null, null]);

        await client.query(migrationSql);

        expect(
          (await client.query(`SELECT ${partyOldColumns} FROM parties WHERE id = $1`, [partyId]))
            .rows[0],
        ).toEqual(partyBefore);
        expect(
          (
            await client.query(
              `SELECT ${memberOldColumns} FROM tenant_members
               WHERE id = ANY($1::uuid[]) ORDER BY id`,
              [[staffMember, externalMember]],
            )
          ).rows,
        ).toEqual(membersBefore);

        for (const [name, table] of NEW_CONSTRAINTS) {
          await assertConstraintExists(client, name, table);
        }
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('演示种子既有单位与外部成员升级后新列全为 NULL', async () => {
      const schema = `${config.schema}_f97_seed_upgrade`;
      const credentialsDir = await mkdtemp(path.join(os.tmpdir(), 'mengine-f97-seed-'));
      const credentialsPath = path.join(credentialsDir, 'credentials.json');
      let client: pg.Client | null = null;
      try {
        // 先重放本迁移之前的结构，再写入真实演示种子，最后才升级，模拟发布升级路径。
        await createSchema(config.migrationUrl, schema);
        const url = withSchema(config.migrationUrl, schema);
        client = await connectPg(url);

        const migrations = await readMigrations(MIGRATIONS_DIR);
        for (const migration of migrations) {
          if (migration.name >= MIGRATION_NAME) continue;
          await client.query(migration.sql);
        }

        const seeded = await runCli(['seed'], {
          DATABASE_URL: url,
          APP_ENV: 'test',
          SEED_DEMO_ENABLED: '1',
          SEED_CREDENTIALS_FILE: credentialsPath,
        });
        expect(seeded.code).toBe(0);

        const partiesBefore = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM parties p
           INNER JOIN tenants t ON t.id = p.tenant_id
           WHERE t.name = $1`,
          [DEMO_TENANT_A_NAME],
        );
        expect(partiesBefore.rows[0]?.count).toBe('3');
        const externalBefore = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM tenant_members tm
           INNER JOIN tenants t ON t.id = tm.tenant_id
           WHERE t.name = $1 AND tm.kind = 'external'`,
          [DEMO_TENANT_A_NAME],
        );
        expect(externalBefore.rows[0]?.count).toBe('3');

        await client.query(await readFile(MIGRATION_FILE, 'utf8'));

        const partiesNew = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM parties
           WHERE deleted_at IS NOT NULL OR region_codes IS NOT NULL`,
        );
        expect(partiesNew.rows[0]?.count).toBe('0');
        const membersNew = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM tenant_members
           WHERE party_access IS NOT NULL OR deleted_at IS NOT NULL`,
        );
        expect(membersNew.rows[0]?.count).toBe('0');
      } finally {
        if (client !== null) {
          await client.end();
        }
        await rm(credentialsDir, { recursive: true, force: true });
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('手工回滚只删本迁移的约束与列，旧列读写正常，再执行可恢复', async () => {
      const schema = `${config.schema}_f97_rollback`;
      const url = await migrateFreshSchema(config.migrationUrl, schema);
      const client = await connectPg(url);
      try {
        const tenantId = await insertTenant(client, '回滚');
        const userRoleId = await fetchRoleId(client, 'company_user');
        const staffUser = await insertUser(client, '回滚员工');
        const staffMember = requireId(
          await client.query<{ id: string }>(
            `INSERT INTO tenant_members (tenant_id, user_id, kind, role_id)
             VALUES ($1, $2, 'staff', $3) RETURNING id`,
            [tenantId, staffUser, userRoleId],
          ),
          '回滚员工成员',
        );
        const partyId = await insertParty(client, tenantId, 'authority', '回滚单位');

        const recordedBefore = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM _prisma_migrations WHERE migration_name = $1`,
          [MIGRATION_NAME],
        );
        expect(recordedBefore.rows[0]?.count).toBe('1');

        // 按 migration.sql 头部的手工回滚 SQL 执行：只删本迁移新增的约束与列。
        await client.query(
          `ALTER TABLE tenant_members
             DROP CONSTRAINT IF EXISTS tenant_members_party_access_check,
             DROP CONSTRAINT IF EXISTS tenant_members_deleted_at_check`,
        );
        await client.query(
          `ALTER TABLE tenant_members
             DROP COLUMN IF EXISTS party_access,
             DROP COLUMN IF EXISTS deleted_at`,
        );
        await client.query(
          `ALTER TABLE parties
             DROP CONSTRAINT IF EXISTS parties_deleted_at_check,
             DROP CONSTRAINT IF EXISTS parties_region_codes_check`,
        );
        await client.query(
          `ALTER TABLE parties
             DROP COLUMN IF EXISTS deleted_at,
             DROP COLUMN IF EXISTS region_codes`,
        );

        const newColumns = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count
           FROM information_schema.columns
           WHERE table_schema = current_schema()
             AND ((table_name = 'tenant_members' AND column_name IN ('party_access', 'deleted_at'))
               OR (table_name = 'parties' AND column_name IN ('deleted_at', 'region_codes')))`,
        );
        expect(newColumns.rows[0]?.count).toBe('0');
        const newConstraints = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count
           FROM pg_constraint
           WHERE conname = ANY($1::text[])`,
          [NEW_CONSTRAINTS.map(([name]) => name)],
        );
        expect(newConstraints.rows[0]?.count).toBe('0');

        // 旧程序仍可读写旧列（这里挑 F-36/F-95e 的旧列验证，不碰新列）。
        await client.query(
          `UPDATE parties
           SET region = '测试-回滚后旧地区（演示）', contact_name = '测试-回滚后联系人（演示）'
           WHERE id = $1`,
          [partyId],
        );
        await client.query(
          `UPDATE tenant_members SET signature_content_type = 'image/png' WHERE id = $1`,
          [staffMember],
        );
        const oldRead = await client.query<{
          region: string | null;
          contact_name: string | null;
        }>(`SELECT region, contact_name FROM parties WHERE id = $1`, [partyId]);
        expect(oldRead.rows[0]).toEqual({
          region: '测试-回滚后旧地区（演示）',
          contact_name: '测试-回滚后联系人（演示）',
        });
        const signatureRead = await client.query<{ signature_content_type: string | null }>(
          `SELECT signature_content_type FROM tenant_members WHERE id = $1`,
          [staffMember],
        );
        expect(signatureRead.rows[0]?.signature_content_type).toBe('image/png');

        // 回滚不触碰 _prisma_migrations；重新执行本文件即可恢复列与约束。
        const recordedAfter = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM _prisma_migrations WHERE migration_name = $1`,
          [MIGRATION_NAME],
        );
        expect(recordedAfter.rows[0]?.count).toBe(recordedBefore.rows[0]?.count);

        await client.query(await readFile(MIGRATION_FILE, 'utf8'));
        const restoredColumns = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count
           FROM information_schema.columns
           WHERE table_schema = current_schema()
             AND ((table_name = 'tenant_members' AND column_name IN ('party_access', 'deleted_at'))
               OR (table_name = 'parties' AND column_name IN ('deleted_at', 'region_codes')))`,
        );
        expect(restoredColumns.rows[0]?.count).toBe('4');
        for (const [name, table] of NEW_CONSTRAINTS) {
          await assertConstraintExists(client, name, table);
        }

        const restoredNewValues = await client.query<{
          deleted_at: Date | null;
          region_codes: string[] | null;
        }>(`SELECT deleted_at, region_codes FROM parties WHERE id = $1`, [partyId]);
        expect(restoredNewValues.rows[0]?.deleted_at).toBeNull();
        expect(restoredNewValues.rows[0]?.region_codes).toBeNull();
        const restoredParty = await client.query<{ region: string | null }>(
          `SELECT region FROM parties WHERE id = $1`,
          [partyId],
        );
        expect(restoredParty.rows[0]?.region).toBe('测试-回滚后旧地区（演示）');
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });
  });
});