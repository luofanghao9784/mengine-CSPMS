/**
 * 仓库内迁移目录的真实结构检查（F-13）。
 *
 * 这一组用例不连数据库，只读 `prisma/migrations`，因此在现有 `test` job 里真实执行。
 * 它保证：提交进仓库的迁移能被 `db:migrate` 找到、空基线迁移确实是空的、
 * 结构符合 Prisma 约定（重放脚本依赖这个约定）。
 */

import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { MIGRATIONS_DIR } from './commands.ts';
import { findHardcodedRoleGrants } from './migration-role-grants.ts';
import { isCommentOnly, readMigrations } from './migrations.ts';

describe('仓库里的迁移目录', () => {
  it('迁移目录位于 apps/api/prisma/migrations', () => {
    expect(path.basename(MIGRATIONS_DIR)).toBe('migrations');
    expect(path.basename(path.dirname(MIGRATIONS_DIR))).toBe('prisma');
  });

  it('能读出至少一个迁移，且第一个是空基线迁移', async () => {
    const migrations = await readMigrations(MIGRATIONS_DIR);

    expect(migrations.length).toBeGreaterThanOrEqual(1);
    const baseline = migrations[0];
    expect(baseline?.name).toBe('00000000000000_baseline');
    // 空基线迁移只允许注释：本任务不建任何业务表，出现 DDL 就说明越界了。
    expect(isCommentOnly(baseline?.sql ?? '')).toBe(true);
  });

  it('每个迁移都有非空的 migration.sql', async () => {
    const migrations = await readMigrations(MIGRATIONS_DIR);

    for (const migration of migrations) {
      expect(migration.sql.trim().length).toBeGreaterThan(0);
    }
  });

  it('迁移 SQL 不写死具体应用角色名做授权/回收/改属主（F-31b）', async () => {
    const migrations = await readMigrations(MIGRATIONS_DIR);

    const violations = migrations.flatMap((migration) =>
      findHardcodedRoleGrants(migration.sql).map((violation) => ({
        migration: migration.name,
        ...violation,
      })),
    );

    expect(violations).toEqual([]);
  });
});
