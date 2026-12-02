/**
 * 数据库命令的统一入口（F-13）。
 *
 * 用法：
 *   node src/db/cli.ts migrate   # 执行迁移，可重复执行
 *   node src/db/cli.ts reset     # 清空 schema 并重放迁移，只允许测试库
 *   node src/db/cli.ts seed      # 占位种子，可重复执行
 *   node src/db/cli.ts check     # 检查迁移可在空库重放
 *   node src/db/cli.ts hazard:cleanup-uploads  # F-52 清理过期危大未保存附件
 *   node src/db/cli.ts event:cleanup-attachments  # F-63 清理事件附件孤儿文件
 *   node src/db/cli.ts record:cleanup-uploads  # F-64 清理过期单据图片暂存
 *   node src/db/cli.ts reset-password --phone <电话>  # F-94 应急重置口令（生产限 root）
 *
 * 由 apps/api 的 `db:migrate` / `db:reset` / `db:seed` / `db:check` 脚本调用；
 * Prisma 的 `db seed` 也指向这里，保证只有一套种子实现。
 *
 * 入口只做分发：不在这里写业务分支，具体行为都在可单测的 commands / check-migrations 里。
 */

import process from 'node:process';

import { PROCESS_IO, createDatabaseCommands, runCommand, runPrisma, runSql } from './commands.ts';
import { runMigrationCheck } from './check-migrations.ts';
import { runEventAttachmentCleanup } from './event-attachment-cleanup.ts';
import { runHazardUploadCleanup } from './hazard-cleanup.ts';
import { runRecordUploadCleanup } from './record-upload-cleanup.ts';
import { runResetPassword } from './reset-password.ts';
import { runTenantCreate } from './tenant-create.ts';

async function main(argv: readonly string[]): Promise<number> {
  const commands = createDatabaseCommands({ io: PROCESS_IO, runPrisma, query: runSql });

  if (argv[0] === 'check') {
    const report = await runMigrationCheck(process.env, PROCESS_IO);
    return report.exitCode;
  }

  if (argv[0] === 'tenant:create') {
    const result = await runTenantCreate(argv.slice(1), process.env, PROCESS_IO);
    return result.exitCode;
  }

  if (argv[0] === 'reset-password') {
    const result = await runResetPassword(argv.slice(1), process.env, PROCESS_IO);
    return result.exitCode;
  }

  if (argv[0] === 'hazard:cleanup-uploads') {
    const result = await runHazardUploadCleanup(process.env, PROCESS_IO);
    return result.exitCode;
  }

  if (argv[0] === 'event:cleanup-attachments') {
    const result = await runEventAttachmentCleanup(process.env, PROCESS_IO);
    return result.exitCode;
  }

  if (argv[0] === 'record:cleanup-uploads') {
    const result = await runRecordUploadCleanup(process.env, PROCESS_IO);
    return result.exitCode;
  }

  if (argv[0] === 'seed') {
    const { runDemoSeed } = await import('./seed-demo.ts');
    const result = await runDemoSeed(argv.slice(1), process.env, PROCESS_IO);
    return result.exitCode;
  }

  const result = await runCommand(argv, commands, process.env, PROCESS_IO);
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
