/**
 * F-64：清理超过 24 小时仍未转正的每日记录单据图片（运维命令；F-67 起也由
 * API 服务内定时调用）。
 *
 * 用应用连接（DATABASE_URL）删掉全部租户/项目里 claimed_at IS NULL 且
 * created_at 超过 24 小时的行，再删对应存储文件。先删库行（事务提交）再删文件，
 * 只输出条数，不输出文件名、存储键或路径。
 */

import { createDb, type Db } from '../data/db.ts';
import {
  RECORD_ATTACHMENT_CLEANUP_SCOPE,
  takeAllExpiredRecordAttachments,
} from '../data/record-attachments.ts';
import { removeStoredFile } from '../files/storage.ts';
import type { CommandIo, CommandResult } from './commands.ts';
import {
  errorNameOf,
  resolveCleanupStorageDir,
  type CleanupFailureHandler,
  type CleanupOutcome,
} from './cleanup-common.ts';
import { assertProductionDatabaseUrlWithoutSchema, parseDatabaseUrl } from './target.ts';

/** 删库行（一个事务）后逐个删存储文件；单个文件失败不影响其它文件。 */
export async function cleanupExpiredRecordAttachments(
  db: Db,
  env: Readonly<Record<string, string | undefined>>,
  onFailure: CleanupFailureHandler = () => {},
): Promise<CleanupOutcome> {
  const storageDir = resolveCleanupStorageDir(env);
  const expired = await takeAllExpiredRecordAttachments(db, RECORD_ATTACHMENT_CLEANUP_SCOPE);
  let deletedCount = 0;
  let failureCount = 0;
  for (const storageKey of expired) {
    try {
      await removeStoredFile(storageDir, storageKey);
      deletedCount += 1;
    } catch (error) {
      failureCount += 1;
      onFailure(errorNameOf(error));
    }
  }
  return { deletedCount, failureCount };
}

export async function runRecordUploadCleanup(
  env: Readonly<Record<string, string | undefined>>,
  io: CommandIo,
): Promise<CommandResult> {
  let databaseUrl: string;
  let storageDir: string;
  try {
    const target = parseDatabaseUrl(env['DATABASE_URL']);
    assertProductionDatabaseUrlWithoutSchema(target.url, env['APP_ENV']);
    databaseUrl = target.url;
    storageDir = resolveCleanupStorageDir(env);
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return { exitCode: 1 };
  }

  const db = createDb(databaseUrl);
  try {
    const outcome = await cleanupExpiredRecordAttachments(db, {
      ...env,
      FILE_STORAGE_DIR: storageDir,
    }, (name) => {
      io.err(`存储文件删除失败：${name}`);
    });
    io.out(`已清理记录图片暂存 ${outcome.deletedCount + outcome.failureCount} 个`);
    return { exitCode: outcome.failureCount === 0 ? 0 : 1 };
  } catch (error) {
    io.err(`清理记录图片暂存失败：${errorNameOf(error)}`);
    return { exitCode: 1 };
  } finally {
    await db.close();
  }
}