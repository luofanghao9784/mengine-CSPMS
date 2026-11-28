/**
 * 版本化迁移目录的读取与校验（F-13）。
 *
 * 「迁移可在空库重放」的检查脚本靠这里枚举迁移文件，所以校验要足够严格：
 *   - 目录名必须是 `^\d{14}_[a-z0-9_]+$`（Prisma 的命名约定，时间戳在前保证顺序稳定）；
 *   - 每个迁移目录必须有且只有一个 `migration.sql`；
 *   - 目录按名字排序后不能有重复时间戳，避免两个迁移谁先谁后无法确定。
 *
 * 这些校验不连数据库，只读文件系统，因此可以在现有 `test` job 里真实执行。
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

/** Prisma 迁移目录名：14 位时间戳 + 下划线 + 小写名称。 */
const MIGRATION_DIR_PATTERN = /^(\d{14})_[a-z0-9_]+$/u;

export interface MigrationEntry {
  /** 目录名，例如 `00000000000000_baseline`。 */
  readonly name: string;
  /** 14 位时间戳部分，用于判重。 */
  readonly timestamp: string;
  /** `migration.sql` 的绝对路径。 */
  readonly sqlPath: string;
  /** 迁移内容；空基线迁移允许只有注释。 */
  readonly sql: string;
}

export class MigrationLayoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationLayoutError';
  }
}

/**
 * 读取迁移目录下的全部迁移。
 *
 * `migration_lock.toml` 是 Prisma 的元数据文件，不是迁移目录，跳过；
 * 其他任何不是迁移目录的条目都算错误，避免误把备份文件当成迁移。
 */
export async function readMigrations(migrationsDir: string): Promise<MigrationEntry[]> {
  const entries = await readdir(migrationsDir, { withFileTypes: true });
  const migrations: MigrationEntry[] = [];

  for (const entry of entries) {
    if (entry.name === 'migration_lock.toml') continue;
    if (!entry.isDirectory()) {
      throw new MigrationLayoutError(
        `迁移目录 ${migrationsDir} 下出现了非迁移文件：${entry.name}（只允许迁移子目录与 migration_lock.toml）`,
      );
    }
    const match = MIGRATION_DIR_PATTERN.exec(entry.name);
    if (match === null) {
      throw new MigrationLayoutError(
        `迁移目录名不符合约定：${entry.name}（应为 14 位数字时间戳 + 下划线 + 小写名称）`,
      );
    }
    const sqlPath = path.join(migrationsDir, entry.name, 'migration.sql');
    const fileStat = await stat(sqlPath).catch(() => null);
    if (fileStat === null || !fileStat.isFile()) {
      throw new MigrationLayoutError(`迁移 ${entry.name} 缺少 migration.sql`);
    }
    const timestamp = match[1];
    if (timestamp === undefined) {
      throw new MigrationLayoutError(`迁移 ${entry.name} 的时间戳无法解析`);
    }
    migrations.push({
      name: entry.name,
      timestamp,
      sqlPath,
      sql: await readFile(sqlPath, 'utf8'),
    });
  }

  migrations.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

  const seen = new Map<string, string>();
  for (const migration of migrations) {
    const previous = seen.get(migration.timestamp);
    if (previous !== undefined) {
      throw new MigrationLayoutError(
        `两个迁移使用了相同的时间戳 ${migration.timestamp}：${previous} 与 ${migration.name}，顺序将不确定`,
      );
    }
    seen.set(migration.timestamp, migration.name);
  }

  if (migrations.length === 0) {
    throw new MigrationLayoutError(`迁移目录 ${migrationsDir} 下没有任何迁移，空库无法重放`);
  }

  return migrations;
}

/** 判断一条迁移是否只含注释和空白（空基线迁移就该是这样）。 */
export function isCommentOnly(sql: string): boolean {
  return sql
    .split('\n')
    .every((line) => {
      const trimmed = line.trim();
      return trimmed === '' || trimmed.startsWith('--');
    });
}
