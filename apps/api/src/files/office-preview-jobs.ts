import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

import type { Db } from '../data/db.ts';
import type { AppLogger } from '../logging.ts';

const schema = z.object({
  day: z.number().int(),
  pending: z.array(z.string()),
  failures: z.array(z.tuple([z.string(), z.string()])),
});

type Snapshot = z.infer<typeof schema>;

// 北京时间凌晨 2 点进入下一个维护周期。停机跨过多个周期只补一轮。
export function maintenanceDay(now: number): number {
  return Math.floor((now + 6 * 3600_000) / 86_400_000);
}

// 只从数据库取得当前有效的存储键，磁盘上的旧任务不能指定任意原件路径。
export async function previewSources(db: Db) {
  const result = await db.query<{ storageKey: string; extension: string; sha256: string }>(
    `SELECT storage_key AS "storageKey", extension, sha256
       FROM (
         SELECT storage_key, extension, sha256, created_at FROM document_files
         UNION ALL
         SELECT storage_key, extension, sha256, created_at FROM platform_knowledge_files
         UNION ALL
         SELECT storage_key, lower(substring(file_name from '[.]([^.]+)$')), sha256, created_at
           FROM record_attachments WHERE claimed_at IS NOT NULL
         UNION ALL
         SELECT storage_key, lower(substring(file_name from '[.]([^.]+)$')), sha256, created_at
           FROM approval_attachment_history
         UNION ALL
         SELECT storage_key, lower(substring(file_name from '[.]([^.]+)$')), sha256, created_at
           FROM project_event_attachments
       ) sources
      WHERE extension = ANY($1::text[])
      ORDER BY created_at DESC`,
    [OFFICE_EXTENSIONS],
  );
  return result.rows;
}

export const OFFICE_EXTENSIONS = ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'];

// 单个存储目录由一个服务进程维护。串行替换完整快照，合并写入期间的状态变化。
export class PreviewJournal {
  private readonly directory: string;
  private readonly path: string;
  private readonly logger: AppLogger;
  private next?: () => Snapshot;
  private writing: Promise<void> | undefined;

  constructor(root: string, logger: AppLogger) {
    this.directory = join(root, '.office-previews');
    this.path = join(this.directory, 'jobs-v1.json');
    this.logger = logger;
  }

  async read(): Promise<Snapshot | undefined> {
    try {
      return schema.parse(JSON.parse(await readFile(this.path, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      if (error instanceof SyntaxError || error instanceof z.ZodError) {
        await rename(this.path, this.path + '.invalid');
        this.logger.warn({}, '预览任务快照损坏，按有效原件重建队列');
        return { day: maintenanceDay(Date.now()) - 1, pending: [], failures: [] };
      }
      throw error;
    }
  }

  save(snapshot: () => Snapshot): Promise<void> {
    this.next = snapshot;
    if (!this.writing) this.writing = this.flush();
    return this.writing;
  }

  private async flush(): Promise<void> {
    while (this.next) {
      const snapshot = this.next();
      delete this.next;
      const temp = join(this.directory, 'v1', randomUUID() + '.part');
      try {
        await mkdir(join(this.directory, 'v1'), { recursive: true, mode: 0o700 });
        await writeFile(temp, JSON.stringify(snapshot), { mode: 0o600, flag: 'wx', flush: true });
        await rename(temp, this.path);
      } catch (error) {
        this.logger.warn({ code: (error as NodeJS.ErrnoException).code }, '预览任务未能写入磁盘，保留内存队列');
        await rm(temp, { force: true }).catch(() => this.logger.warn({}, '无法清理预览任务临时文件'));
      }
    }
    this.writing = undefined;
  }
}
