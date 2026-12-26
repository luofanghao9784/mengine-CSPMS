import { stagedText } from '../files/archive-text.ts';
import type { Readable } from 'node:stream';

import { KNOWLEDGE_EXTENSION_MIME } from '../files/file-types.ts';
import { createStorageKey, stageArchiveFile } from '../files/storage.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import { createArchiveFile, createArchiveFileInTransaction, type ArchiveFileRecord } from './archive-files.ts';
import type { Db } from './db.ts';

/** 工作簿写入正式存储后再提交元数据，失败时整笔回滚。 */
export async function archiveWorkbook(
  db: Db,
  scope: ProjectScope,
  storage: { fileStorageDir: string; fileMaxBytes: number },
  input: {
    ledgerSeries?: string;
    inTransaction?: boolean;
    folderCode: string;
    fileName: string;
    keywords: readonly string[];
    stream: Readable;
    uploadedByUserId: string;
  },
): Promise<ArchiveFileRecord & { reused: boolean }> {
  const staged = await stageArchiveFile({
    rootDir: storage.fileStorageDir,
    storageKey: createStorageKey(scope.tenantId, scope.projectId),
    stream: input.stream,
    maxBytes: storage.fileMaxBytes,
  });
  try {
    const insert = input.inTransaction ? createArchiveFileInTransaction : createArchiveFile;
    const file = await insert(db, scope, {
      folderCode: input.folderCode,
      fileName: input.fileName,
      originalName: `${input.fileName}.xlsx`,
      extension: 'xlsx',
      mimeType: KNOWLEDGE_EXTENSION_MIME.xlsx,
      sizeBytes: staged.sizeBytes,
      sha256: staged.sha256,
      storageKey: staged.storageKey,
      publication: 'internal',
      keywords: input.keywords,
      contentText: await stagedText('xlsx', staged),
      uploadedByUserId: input.uploadedByUserId,
    }, {
      ...(input.ledgerSeries ? { ledgerSeries: input.ledgerSeries } : {}),
      afterInsert: () => staged.commit(),
    });
    const reused = file.storageKey !== staged.storageKey;
    if (reused) await staged.abort();
    return { ...file, reused };
  } catch (error) {
    await staged.abort();
    throw error;
  }
}
