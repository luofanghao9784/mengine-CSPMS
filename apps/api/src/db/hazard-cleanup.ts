/**
 * F-52：清理过期危大表单未保存附件（运维命令）。
 *
 * 用应用连接（DATABASE_URL）查出全部租户/项目里 staging 超过 24 小时、
 * 且未转正的文件；先删库行（事务提交），再删存储文件。
 * 只输出删除条数，不输出文件名、存储键或路径。
 * 部署时由负责人手工执行，不改部署脚本与 systemd。
 */

import path from 'node:path';

import { createDb } from '../data/db.ts';
import {
  HAZARD_UPLOAD_CLEANUP_SCOPE,
  takeAllExpiredHazardUploads,
} from '../data/hazard-upload-staging.ts';
import { DEFAULT_FILE_STORAGE_DIR } from '../env.ts';
import { removeStoredFile } from '../files/storage.ts';
import type { CommandIo, CommandResult } from './commands.ts';
import { assertProductionDatabaseUrlWithoutSchema, parseDatabaseUrl } from './target.ts';

function resolveStorageDir(env: Readonly<Record<string, string | undefined>>): string {
  const configured = env['FILE_STORAGE_DIR'];
  if (configured === undefined || configured.length === 0) {
    // 生产环境不能落到临时目录，否则会删库行却删不到真实文件。
    if (env['APP_ENV'] === 'production') {
      throw new Error('FILE_STORAGE_DIR 未配置');
    }
    return DEFAULT_FILE_STORAGE_DIR;
  }
  if (!path.isAbsolute(configured)) {
    throw new Error('FILE_STORAGE_DIR 必须是绝对路径');
  }
  return configured;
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
    storageDir = resolveStorageDir(env);
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return { exitCode: 1 };
  }

  const db = createDb(databaseUrl);
  try {
    const expired = await takeAllExpiredHazardUploads(db, HAZARD_UPLOAD_CLEANUP_SCOPE);
    let storageFailures = 0;
    for (const upload of expired) {
      try {
        await removeStoredFile(storageDir, upload.storageKey);
      } catch (error) {
        storageFailures += 1;
        io.err(`存储文件删除失败：${error instanceof Error ? error.name : 'unknown'}`);
      }
    }
    io.out(`已清理危大未保存附件 ${expired.length} 个`);
    return { exitCode: storageFailures === 0 ? 0 : 1 };
  } catch (error) {
    io.err(`清理危大未保存附件失败：${error instanceof Error ? error.name : 'unknown'}`);
    return { exitCode: 1 };
  } finally {
    await db.close();
  }
}