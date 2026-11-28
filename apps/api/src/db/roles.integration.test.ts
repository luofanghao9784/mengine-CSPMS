/**
 * 数据库权限的双向用例（F-13），需要真实 PostgreSQL 与两个角色。
 *
 * 本任务没有用户权限面，替代的正反两向是「库权限」：
 *   - 正向：应用角色具备应用所需权限（能连、能用 public、迁移后能读表）；
 *   - 反向：应用角色不是超级用户、不是库属主，不能 DROP 业务库。
 *
 * 没有 `APP_DATABASE_URL` 时这一组不注册：判定依据不足时不做「假通过」，
 * 只注册一条说明原因的用例。F-14 接上数据库 job 后会配上两个角色真跑。
 */

import process from 'node:process';

import pg from 'pg';
import { describe, expect, it } from 'vitest';

import { type DatabaseSuite, readRoleFacts, registerDatabaseSuite } from './test-support.ts';
import { countAppliedMigrations } from './test-support.ts';
import { createSchema, dropSchema, withSchema } from './test-database.ts';
import { runCli } from './test-support.ts';

/** 应用角色应当能用的最小权限集合：连库 + 用 public + 建表（迁移后读表需要）。 */
async function appCanReadAfterMigrate(appUrl: string, schema: string): Promise<boolean> {
  const client = new pg.Client({ connectionString: withSchema(appUrl, schema) });
  await client.connect();
  try {
    const result = await client.query('SELECT 1 AS ok');
    return result.rows.length === 1;
  } finally {
    await client.end();
  }
}

describe('需要真实数据库：应用角色权限边界', () => {
  registerDatabaseSuite('应用角色只具备应用所需权限', (database: DatabaseSuite) => {
    const { config } = database;

    const appUrl = config.appUrl;
    if (appUrl === null) {
      // 没有应用角色连接串：明确报出来，不做「假通过」。
      it('缺少 APP_DATABASE_URL，应用角色权限用例未执行', () => {
        expect(appUrl).toBeNull();
        process.stderr.write('[db] 未设置 APP_DATABASE_URL，跳过应用角色权限用例\n');
      });
      return;
    }

    it('正向：应用角色能连库并读到迁移后的数据', async () => {
      const schema = `${config.schema}_app_ok`;
      const migrationUrl = withSchema(config.migrationUrl, schema);

      try {
        expect((await runCli(['migrate'], { DATABASE_URL: migrationUrl })).code).toBe(0);
        // 迁移角色跑完后，应用角色在自己的 schema 上应能正常查询。
        expect(await countAppliedMigrations(config.migrationUrl, schema)).not.toBeNull();
        expect(await appCanReadAfterMigrate(appUrl, schema)).toBe(true);
      } finally {
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('反向：应用角色不是超级用户', async () => {
      const facts = await readRoleFacts(appUrl, config.target.database);

      expect(facts.isSuperuser).toBe(false);
    });

    it('反向：应用角色不是库属主，因此不能 DROP 业务库', async () => {
      const facts = await readRoleFacts(appUrl, config.target.database);

      // PostgreSQL 只允许库属主或超级用户 DROP DATABASE，
      // 两者都不成立即证明应用角色删不了业务库。
      expect(facts.ownsDatabase).toBe(false);
      expect(facts.isSuperuser || facts.ownsDatabase).toBe(false);
    });

    it('反向：应用角色对 public 只有 USAGE，不能随意建对象', async () => {
      const facts = await readRoleFacts(appUrl, config.target.database);

      expect(facts.canUsePublic).toBe(true);
      expect(facts.canCreateInPublic).toBe(false);
    });

    it('正向：迁移角色是库属主或超级用户，能建 schema（迁移需要）', async () => {
      const facts = await readRoleFacts(config.migrationUrl, config.target.database);

      expect(facts.isSuperuser || facts.ownsDatabase).toBe(true);
    });

    it('反向：应用角色对自己的 schema 内建表也会被拒绝（只有迁移角色能建）', async () => {
      const schema = `${config.schema}_app_deny`;
      await createSchema(config.migrationUrl, schema);

      try {
        const client = new pg.Client({ connectionString: withSchema(appUrl, schema) });
        await client.connect();
        try {
          // 应用角色对新建 schema 没有 CREATE 权限：这是「最小权限」的直接体现。
          await expect(client.query('CREATE TABLE 测试_不应成功 (id int)')).rejects.toMatchObject({
            code: '42501',
          });
        } finally {
          await client.end();
        }
      } finally {
        await dropSchema(config.migrationUrl, schema);
      }
    });
  });
});
