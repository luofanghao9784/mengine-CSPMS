/**
 * 迁移重放的端到端用例（F-13），需要真实 PostgreSQL。
 *
 * 走真正的 CLI 子进程（`src/db/cli.ts`），验证的是用户实际会跑的那条命令，
 * 而不是内部函数——迁移工具的行为（连库、记录版本、幂等）只有真跑才算数。
 *
 * 没有可用测试库时这一组不注册，改为注册一条「跳过原因」用例，原因会打印出来。
 */

import { describe, expect, it } from 'vitest';

import { MIGRATIONS_DIR, runPrisma } from './commands.ts';
import { readMigrations } from './migrations.ts';
import { createSchema, dropSchema, withSchema } from './test-database.ts';
import {
  type DatabaseSuite,
  countAppliedMigrations,
  registerDatabaseSuite,
  runCli,
} from './test-support.ts';

describe('需要真实数据库：迁移与重置', () => {
  registerDatabaseSuite('空库迁移、幂等与重置重放', (database: DatabaseSuite) => {
    const { config } = database;

    it('空库执行 db:migrate 成功；再次执行幂等；db:reset 后可重放', async () => {
      const schema = `${config.schema}_main`;
      const url = withSchema(config.migrationUrl, schema);
      const expected = (await readMigrations(MIGRATIONS_DIR)).length;

      try {
        const first = await runCli(['migrate'], { DATABASE_URL: url });
        expect(first.code).toBe(0);
        expect(await countAppliedMigrations(config.migrationUrl, schema)).toBe(expected);

        // 幂等：第二次执行不应报错，也不应多出迁移记录。
        const second = await runCli(['migrate'], { DATABASE_URL: url });
        expect(second.code).toBe(0);
        expect(second.output).toContain('No pending migrations to apply');
        expect(await countAppliedMigrations(config.migrationUrl, schema)).toBe(expected);

        // 重置后仍能重放到同样的迁移数量：说明是「清空 + 重放」，不是「跳过」。
        const reset = await runCli(['reset'], { DATABASE_URL: url });
        expect(reset.code).toBe(0);
        expect(await countAppliedMigrations(config.migrationUrl, schema)).toBe(expected);

        const replay = await runCli(['migrate'], { DATABASE_URL: url });
        expect(replay.code).toBe(0);
        expect(replay.output).toContain('No pending migrations to apply');
      } finally {
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('db:seed 可重复执行，且不写任何数据', async () => {
      const schema = `${config.schema}_seed`;
      const url = withSchema(config.migrationUrl, schema);

      try {
        expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
        const first = await runCli(['seed'], { DATABASE_URL: url });
        const second = await runCli(['seed'], { DATABASE_URL: url });

        expect(first.code).toBe(0);
        expect(second.code).toBe(0);
        expect(second.output).toContain('跳过写入');
      } finally {
        await dropSchema(config.migrationUrl, schema);
      }
    });

    it('db:check 在真实库上完成在线重放，并清理自己的 schema', async () => {
      const result = await runCli(['check'], { DATABASE_URL: config.migrationUrl });

      expect(result.code).toBe(0);
      expect(result.output).toContain('迁移目录结构检查通过');
      expect(result.output).toContain('迁移可重放，且重复执行幂等');
      expect(result.output).toContain('已清理 schema');
    });

    it('db:reset 指向非测试库名时拒绝执行（真实入口，双向用例的另一半在单测里）', async () => {
      // 只把库名换成不合规的，主机、端口、凭据都不变；
      // 这样即使闸门失效误执行，也不会碰到真实业务库。
      const parsed = new URL(config.migrationUrl);
      parsed.pathname = '/mengine_保护验证';
      const result = await runCli(['reset'], { DATABASE_URL: parsed.toString() });

      expect(result.code).not.toBe(0);
      expect(result.output).toContain('拒绝');
      expect(result.output).toContain('mengine_保护验证');
    });

    it('并发迁移两个独立 schema：各自完整，删掉一个不影响另一个', async () => {
      const schemaA = `${config.schema}_ca`;
      const schemaB = `${config.schema}_cb`;
      const expected = (await readMigrations(MIGRATIONS_DIR)).length;

      try {
        await Promise.all([
          createSchema(config.migrationUrl, schemaA),
          createSchema(config.migrationUrl, schemaB),
        ]);

        const [resultA, resultB] = await Promise.all([
          runCli(['migrate'], { DATABASE_URL: withSchema(config.migrationUrl, schemaA) }),
          runCli(['migrate'], { DATABASE_URL: withSchema(config.migrationUrl, schemaB) }),
        ]);

        expect(resultA.code).toBe(0);
        expect(resultB.code).toBe(0);
        expect(await countAppliedMigrations(config.migrationUrl, schemaA)).toBe(expected);
        expect(await countAppliedMigrations(config.migrationUrl, schemaB)).toBe(expected);

        await dropSchema(config.migrationUrl, schemaA);
        // B 不受 A 被删的影响：两组测试并发跑不会互相污染。
        expect(await countAppliedMigrations(config.migrationUrl, schemaA)).toBeNull();
        expect(await countAppliedMigrations(config.migrationUrl, schemaB)).toBe(expected);
      } finally {
        await dropSchema(config.migrationUrl, schemaA);
        await dropSchema(config.migrationUrl, schemaB);
      }
    });

    it('测试-F-14-故意失败-验收 pipefail（下一提交还原）', () => {
      expect(true).toBe(false);
    });

    it('两个进程同时迁移同一个 schema 不会互相破坏（锁按 schema 生效）', async () => {
      const schema = `${config.schema}_lock`;
      await createSchema(config.migrationUrl, schema);
      const url = withSchema(config.migrationUrl, schema);

      try {
        const codes = await Promise.all([
          runPrisma({ args: ['migrate', 'deploy'], databaseUrl: url }),
          runPrisma({ args: ['migrate', 'deploy'], databaseUrl: url }),
        ]);

        // Prisma 用 advisory lock 串行化同一 schema 上的迁移，两个进程都应成功。
        expect(codes).toEqual([0, 0]);
        expect(await countAppliedMigrations(config.migrationUrl, schema)).toBe(
          (await readMigrations(MIGRATIONS_DIR)).length,
        );
      } finally {
        await dropSchema(config.migrationUrl, schema);
      }
    });
  });
});
