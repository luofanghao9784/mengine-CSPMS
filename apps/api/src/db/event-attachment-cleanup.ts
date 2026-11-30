/**
 * F-63：清理事件附件孤儿文件（运维命令，手工执行）。
 *
 * 事件或来源单据/记录删除时，附件库行随外键级联删除，物理文件留在存储里。
 * 本命令用应用连接（DATABASE_URL）列出存储根目录下未被
 * `project_event_attachments` 或 `document_files` 引用的文件并删除；
 * 有库记录的文件（含资料归档、知识库、危大附件）一律不删。
 *
 * 只输出删除条数，不输出文件名、存储键或路径。部署时由负责人手工执行。
 */

import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';

import { createDb } from '../data/db.ts';
import {
  STORAGE_CLEANUP_SCOPE,
  listKnownStorageKeys,
} from '../data/event-attachments.ts';
import { DEFAULT_FILE_STORAGE_DIR } from '../env.ts';
import { resolveStoragePath, StoragePathError } from '../files/storage.ts';
import type { CommandIo, CommandResult } from './commands.ts';
import { assertProductionDatabaseUrlWithoutSchema, parseDatabaseUrl } from './target.ts';

/** 暂存目录名为 `tmp`，不会被当成正式文件删除。 */
const TEMP_DIR_NAME = 'tmp';

function resolveStorageDir(env: Readonly<Record<string, string | undefined>>): string {
  const configured = env['FILE_STORAGE_DIR'];
  if (configured === undefined || configured.length === 0) {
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

async function listStoredFiles(rootDir: string): Promise<string[]> {
  const files: string[] = [];
  async function walk(relativeDir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(path.join(rootDir, relativeDir), { withFileTypes: true });
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code)
          : undefined;
      if (code === 'ENOENT' && relativeDir === '') return;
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
    storageDir = resolveStorageDir(env);
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return { exitCode: 1 };
  }

  const db = createDb(databaseUrl);
  try {
    const known = new Set(await listKnownStorageKeys(db, STORAGE_CLEANUP_SCOPE));
    const stored = await listStoredFiles(storageDir);
    const orphans = stored.filter((storageKey) => !known.has(storageKey));

    let failures = 0;
    for (const storageKey of orphans) {
      try {
        await rm(resolveStoragePath(storageDir, storageKey), { force: true });
      } catch (error) {
        if (error instanceof StoragePathError) {
          failures += 1;
          io.err('存储路径不合法，已跳过');
          continue;
        }
        failures += 1;
        io.err(`存储文件删除失败：${error instanceof Error ? error.name : 'unknown'}`);
      }
    }
    io.out(`已清理事件附件孤儿文件 ${orphans.length - failures} 个`);
    return { exitCode: failures === 0 ? 0 : 1 };
  } catch (error) {
    io.err(`清理事件附件孤儿文件失败：${error instanceof Error ? error.name : 'unknown'}`);
    return { exitCode: 1 };
  } finally {
    await db.close();
  }
}