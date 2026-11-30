/**
 * F-52：清理过期危大表单未保存附件（运维命令；F-67 起也由 API 服务内定时调用）。
 *
 * 用应用连接（DATABASE_URL）查出全部租户/项目里 staging 超过 24 小时、
 * 且未转正的文件；先删库行（事务提交），再删存储文件。
 * 只输出删除条数，不输出文件名、存储键或路径。
 */

import { createDb, type Db } from '../data/db.ts';
import {
  HAZARD_UPLOAD_CLEANUP_SCOPE,
  takeAllExpiredHazardUploads,
} from '../data/hazard-upload-staging.ts';
import { removeStoredFile } from '../files/storage.ts';
import type { CommandIo, CommandResult } from './commands.ts';
import {
  errorNameOf,
  resolveCleanupStorageDir,
  type CleanupFailureHandler,
  type CleanupOutcome,
} from './cleanup-common.ts';
import { assertProductionDatabaseUrlWithoutSchema, parseDatabaseUrl } from './target.ts';

/** 删库行后逐个删存储文件；单个文件失败不影响其它文件。 */
export async function cleanupExpiredHazardUploads(
  db: Db,
  env: Readonly<Record<string, string | undefined>>,
  onFailure: CleanupFailureHandler = () => {},
): Promise<CleanupOutcome> {
  const storageDir = resolveCleanupStorageDir(env);
  const expired = await takeAllExpiredHazardUploads(db, HAZARD_UPLOAD_CLEANUP_SCOPE);
  let deletedCount = 0;
  let failureCount = 0;
  for (const upload of expired) {
    try {
      await removeStoredFile(storageDir, upload.storageKey);
      deletedCount += 1;
    } catch (error) {
      failureCount += 1;
      onFailure(errorNameOf(error));
    }
  }
  return { deletedCount, failureCount };
}

export async function runHazardUploadCleanup(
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
    const outcome = await cleanupExpiredHazardUploads(db, {
      ...env,
      FILE_STORAGE_DIR: storageDir,
    }, (name) => {
      io.err(`存储文件删除失败：${name}`);
    });
    io.out(`已清理危大未保存附件 ${outcome.deletedCount + outcome.failureCount} 个`);
    return { exitCode: outcome.failureCount === 0 ? 0 : 1 };
  } catch (error) {
    io.err(`清理危大未保存附件失败：${errorNameOf(error)}`);
    return { exitCode: 1 };
  } finally {
    await db.close();
  }
}