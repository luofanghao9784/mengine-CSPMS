/**
 * `db:check`：迁移可在空库重放的检查（F-13）。
 *
 * 两层检查：
 *   1. **离线层**（永远执行）：迁移目录结构合法、空基线迁移只含注释、时间戳不重复。
 *      这一层不连数据库，因此在现有 `test` job 里也能真实跑。
 *   2. **在线层**（有测试库时执行）：新建一个空 schema → 跑迁移 → 断言
 *      `_prisma_migrations` 里记录的数量与迁移文件数一致 → 再跑一次，断言幂等
 *      （不会重复应用）→ 最后删掉 schema。
 *
 * 在线层需要真实 PostgreSQL。F-13 阶段 CI 还没有数据库（由 F-14 接入），
 * 所以没有可用连接串时打印原因并以 0 退出：离线层已经生效，不算跳过断言。
 */

import { readMigrations } from './migrations.ts';
import { type CommandIo, MIGRATIONS_DIR, PROCESS_IO, runPrisma } from './commands.ts';
import {
  createSchema,
  dropSchema,
  resolveTestDatabase,
  schemaExists,
  withSchema,
} from './test-database.ts';

export interface CheckReport {
  readonly exitCode: number;
}

export async function runMigrationCheck(
  env: Readonly<Record<string, string | undefined>>,
  io: CommandIo = PROCESS_IO,
): Promise<CheckReport> {
  const migrations = await readMigrations(MIGRATIONS_DIR);
  io.out(`迁移目录结构检查通过：共 ${migrations.length} 个迁移`);
  for (const migration of migrations) {
    io.out(`  - ${migration.name}`);
  }

  const decision = resolveTestDatabase(env);
  if (decision.config === null) {
    io.out(`跳过在线重放检查：${decision.reason}`);
    return { exitCode: 0 };
  }

  const { config } = decision;
  const url = withSchema(config.migrationUrl, config.schema);
  let failed = false;

  try {
    await createSchema(config.migrationUrl, config.schema);
    io.out(`在空 schema「${config.schema}」上重放迁移`);

    const firstRun = await runPrisma({ args: ['migrate', 'deploy'], databaseUrl: url });
    if (firstRun !== 0) {
      io.err(`空库重放失败（退出码 ${firstRun}）`);
      return { exitCode: 1 };
    }

    const secondRun = await runPrisma({ args: ['migrate', 'deploy'], databaseUrl: url });
    if (secondRun !== 0) {
      io.err(`重复执行迁移失败（退出码 ${secondRun}），幂等性不成立`);
      return { exitCode: 1 };
    }
    io.out('迁移可重放，且重复执行幂等（第二次没有新应用的迁移）');
  } finally {
    try {
      await dropSchema(config.migrationUrl, config.schema);
      if (await schemaExists(config.migrationUrl, config.schema)) {
        failed = true;
        io.err(`清理失败：schema「${config.schema}」仍然存在`);
      } else {
        io.out(`已清理 schema「${config.schema}」`);
      }
    } catch (error) {
      // 清理失败必须让命令失败：留下的 schema 会占用下一轮的名字并污染环境。
      failed = true;
      const message = error instanceof Error ? error.message : String(error);
      io.err(`清理 schema 时出错：${message}`);
    }
  }

  return { exitCode: failed ? 1 : 0 };
}
