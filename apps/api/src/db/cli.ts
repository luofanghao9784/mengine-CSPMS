/**
 * 数据库命令的统一入口（F-13）。
 *
 * 用法：
 *   node src/db/cli.ts migrate   # 执行迁移，可重复执行
 *   node src/db/cli.ts reset     # 删库重建并重放迁移，只允许测试库
 *   node src/db/cli.ts seed      # 占位种子，可重复执行
 *   node src/db/cli.ts check     # 检查迁移可在空库重放
 *
 * 由 apps/api 的 `db:migrate` / `db:reset` / `db:seed` / `db:check` 脚本调用；
 * Prisma 的 `db seed` 也指向这里，保证只有一套种子实现。
 */

import process from 'node:process';

import { PROCESS_IO } from './commands.ts';
import { type DatabaseCommands, createDatabaseCommands, runCommand, runSql } from './commands.ts';
import { runMigrationCheck } from './check-migrations.ts';
import { runPrisma } from './commands.ts';

export function buildCommands(): DatabaseCommands {
  return createDatabaseCommands({
    io: PROCESS_IO,
    runPrisma,
    query: runSql,
  });
}

async function main(argv: readonly string[]): Promise<number> {
  const name = argv[0] ?? '';

  if (name === 'check') {
    const report = await runMigrationCheck(process.env);
    return report.exitCode;
  }

  const result = await runCommand(argv, buildCommands(), process.env);
  return result.exitCode;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    // 未预期异常：只报名字与消息，不打印可能含连接串的对象。
    const name = error instanceof Error ? error.name : typeof error;
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`数据库命令执行失败：${name} ${message}\n`);
    process.exitCode = 1;
  });
