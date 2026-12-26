import { createDb, type DbQueryResult } from '../data/db.ts';
import { archiveText } from '../files/archive-text.ts';
import { readStoredFile } from '../files/storage.ts';

// 迁移后显式补录旧项目资料。分批读取，每次只解析一个文件，可中断后继续。
const database = process.env.DATABASE_URL;
const root = process.env.FILE_STORAGE_DIR;
if (!database || !root) throw new Error('请配置 DATABASE_URL 和 FILE_STORAGE_DIR');

interface PendingFile {
  id: string;
  storage_key: string;
  extension: string;
  size_bytes: string;
}

const db = createDb(database);
let cursor: string | null = null;
const counts = { indexed: 0, withoutText: 0, missing: 0 };
try {
  for (;;) {
    const batch: DbQueryResult<PendingFile> = await db.query<PendingFile>(
      `SELECT id, storage_key, extension, size_bytes FROM document_files
       WHERE scope_kind='project' AND content_text IS NULL AND extension IN ('pdf','docx','xlsx')
         AND ($1::uuid IS NULL OR id > $1) ORDER BY id LIMIT 100`, [cursor],
    );
    if (!batch.rows.length) break;
    for (const file of batch.rows) {
      cursor = file.id;
      let text: string;
      try {
        text = await archiveText(file.extension, Number(file.size_bytes), () => readStoredFile(root, file.storage_key));
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
        counts.missing++;
        continue;
      }
      const result = await db.query(
        `UPDATE document_files SET content_text=$3
         WHERE id=$1 AND storage_key=$2 AND content_text IS NULL`, [file.id, file.storage_key, text],
      );
      if (result.rowCount) {
        if (text) counts.indexed++;
        else counts.withoutText++;
      }
    }
  }
  console.log(JSON.stringify(counts));
} finally {
  await db.close();
}
