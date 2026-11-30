/**
 * F-63：清理事件附件孤儿文件（运维命令，手工执行；F-67 起也由 API 服务内定时调用）。
 *
 * 事件或来源单据/记录删除时，附件库行随外键级联删除，物理文件留在存储里。
 * 本命令用应用连接（DATABASE_URL）列出存储根目录下没有任何库记录引用的文件并删除；
 * 「哪些库记录」由 `data/event-attachments.ts` 的 `listKnownStorageKeys` 按
 * `storage_key` 列自动识别（事件附件、资料归档、记录附件及以后新增的表）。
 *
 * F-67 起只删「最后修改时间早于 当前时间 − 宽限」的孤儿文件：上传流程是先把文件
 * 从 `tmp/` 移到正式路径、再写库，两步之间如果正好执行清理，宽限能避免误删。
 * 宽限默认 60 分钟，见 `FILE_ORPHAN_GRACE_MINUTES`。
 *
 * 只输出删除条数，不输出文件名、存储键或路径。
 */

import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { createDb, type Db } from '../data/db.ts';
import {
  STORAGE_CLEANUP_SCOPE,
  listKnownStorageKeys,
} from '../data/event-attachments.ts';
import { parseFileOrphanGraceMinutes } from '../maintenance/cleanup-config.ts';
import { resolveStoragePath } from '../files/storage.ts';
import type { CommandIo, CommandResult } from './commands.ts';
import {
  errorNameOf,
  isMissingFileError,
  resolveCleanupStorageDir,
  type CleanupFailureHandler,
  type CleanupOutcome,
} from './cleanup-common.ts';
import { assertProductionDatabaseUrlWithoutSchema, parseDatabaseUrl } from './target.ts';

/** 暂存目录名为 `tmp`，不会被当成正式文件删除。 */
const TEMP_DIR_NAME = 'tmp';

const MINUTE_MS = 60_000;

async function listStoredFiles(rootDir: string): Promise<string[]> {
  const files: string[] = [];
  async function walk(relativeDir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(path.join(rootDir, relativeDir), { withFileTypes: true });
    } catch (error) {
      if (isMissingFileError(error) && relativeDir === '') return;
      throw error;
    }
    for (const entry of entries) {
      const relativePath =
        relativeDir.length === 0 ? entry.name : `${relativeDir}${path.sep}${entry.name}`;
      if (entry.isDirectory()) {
        if (relativeDir.length === 0 && entry.name === TEMP_DIR_NAME) continue;
        await walk(relativePath);
        continue;
      }
      if (entry.isFile()) {
        files.push(relativePath.split(path.sep).join('/'));
      }
    }
  }
  await walk('');
  return files;
}

/**
 * 清理孤儿文件：库记录里有、在宽限内刚写入、或位于顶层 `tmp/` 的文件都不动。
 * 返回删除条数与失败条数；失败只通过回调报错误名，不带文件名/存储键/路径。
 */
export async function cleanupOrphanAttachments(
  db: Db,
  env: Readonly<Record<string, string | undefined>>,
  onFailure: CleanupFailureHandler = () => {},
): Promise<CleanupOutcome> {
  const storageDir = resolveCleanupStorageDir(env);
  const graceMs = parseFileOrphanGraceMinutes(env) * MINUTE_MS;
  const cutoff = Date.now() - graceMs;
  const known = new Set(await listKnownStorageKeys(db, STORAGE_CLEANUP_SCOPE));
  const stored = await listStoredFiles(storageDir);

  let deletedCount = 0;
  let failureCount = 0;
  for (const storageKey of stored) {
    if (known.has(storageKey)) continue;
    let mtimeMs: number;
    try {
      mtimeMs = (await stat(resolveStoragePath(storageDir, storageKey))).mtimeMs;
    } catch (error) {
      if (!isMissingFileError(error)) {
        failureCount += 1;
        onFailure(errorNameOf(error));
      }
      continue;
    }
    if (mtimeMs >= cutoff) continue;
    try {
      await rm(resolveStoragePath(storageDir, storageKey), { force: true });
      deletedCount += 1;
    } catch (error) {
      failureCount += 1;
      onFailure(errorNameOf(error));
    }
  }
  return { deletedCount, failureCount };
}

export async function runEventAttachmentCleanup(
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
    parseFileOrphanGraceMinutes(env);
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return { exitCode: 1 };
  }

  const db = createDb(databaseUrl);
  try {
    const outcome = await cleanupOrphanAttachments(db, {
      ...env,
      FILE_STORAGE_DIR: storageDir,
    }, (name) => {
      io.err(`存储文件删除失败：${name}`);
    });
    io.out(`已清理事件附件孤儿文件 ${outcome.deletedCount} 个`);
    return { exitCode: outcome.failureCount === 0 ? 0 : 1 };
  } catch (error) {
    io.err(`清理事件附件孤儿文件失败：${errorNameOf(error)}`);
    return { exitCode: 1 };
  } finally {
    await db.close();
  }
}