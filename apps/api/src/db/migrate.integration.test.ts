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
        expect(second.output).toContain('演示种子未启用');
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

    it('多个不同 schema 同时迁移都成功（Prisma 迁移锁是整库级，不按 schema 分开）', async () => {
      const schemas = Array.from({ length: 6 }, (_, index) => `${config.schema}_c${index}`);
      const expected = (await readMigrations(MIGRATIONS_DIR)).length;

      try {
        await Promise.all(schemas.map((schema) => createSchema(config.migrationUrl, schema)));

        const results = await Promise.all(
          schemas.map((schema) =>
            runCli(['migrate'], { DATABASE_URL: withSchema(config.migrationUrl, schema) }),
          ),
        );

        // 循环之外再整体断言一次：并发数量与全部退出码都要符合预期。
        expect(results).toHaveLength(schemas.length);
        expect(results.map((result) => result.code)).toEqual(schemas.map(() => 0));

        for (const result of results) {
          expect(result.code, result.output).toBe(0);
        }
        for (const schema of schemas) {
          expect(await countAppliedMigrations(config.migrationUrl, schema)).toBe(expected);
        }

        const [dropped, ...remaining] = schemas;
        if (dropped === undefined) throw new Error('并发迁移用例没有生成 schema');
        await dropSchema(config.migrationUrl, dropped);
        // 其余 schema 不受影响：两组测试并发跑不会互相污染。
        expect(await countAppliedMigrations(config.migrationUrl, dropped)).toBeNull();
        for (const schema of remaining) {
          expect(await countAppliedMigrations(config.migrationUrl, schema)).toBe(expected);
        }
      } finally {
        await Promise.all(schemas.map((schema) => dropSchema(config.migrationUrl, schema)));
      }
    });

    it('两个进程同时迁移同一个 schema 不会互相破坏（整库级锁由 runPrisma 排队）', async () => {
      const schema = `${config.schema}_lock`;
      await createSchema(config.migrationUrl, schema);
      const url = withSchema(config.migrationUrl, schema);

      try {
        const codes = await Promise.all([
          runPrisma({ args: ['migrate', 'deploy'], databaseUrl: url }),
          runPrisma({ args: ['migrate', 'deploy'], databaseUrl: url }),
        ]);

        // Prisma 的 advisory lock 是整库一把键（72707369），不按 schema 区分；
        // 这里两个 runPrisma 先在一把等待更长的排队锁上串行，再依次进入 Prisma。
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
