import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { MigrationLayoutError, isCommentOnly, readMigrations } from './migrations.ts';

const created: string[] = [];

async function makeMigrationsDir(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), '测试-迁移目录-'));
  created.push(root);
  return root;
}

/** 造一个迁移目录；`sql` 为 undefined 时不写 migration.sql，用来验证缺文件的情况。 */
async function addMigration(root: string, name: string, sql: string | undefined): Promise<void> {
  const dir = path.join(root, name);
  await mkdir(dir, { recursive: true });
  if (sql !== undefined) {
    await writeFile(path.join(dir, 'migration.sql'), sql, 'utf8');
  }
}

afterEach(async () => {
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('readMigrations', () => {
  it('读出全部迁移并按名字排序，跳过 migration_lock.toml', async () => {
    const root = await makeMigrationsDir();
    await addMigration(root, '00000000000000_baseline', '-- 空基线\n');
    await addMigration(root, '20260101000000_add_user', 'CREATE TABLE t (id int);\n');
    await writeFile(path.join(root, 'migration_lock.toml'), 'provider = "postgresql"\n', 'utf8');

    const migrations = await readMigrations(root);

    expect(migrations.map((migration) => migration.name)).toEqual([
      '00000000000000_baseline',
      '20260101000000_add_user',
    ]);
    expect(migrations[0]?.timestamp).toBe('00000000000000');
    expect(migrations[1]?.sql).toContain('CREATE TABLE');
  });

  it('目录名不符合约定时抛错', async () => {
    const root = await makeMigrationsDir();
    await addMigration(root, 'baseline', '-- x\n');

    await expect(readMigrations(root)).rejects.toBeInstanceOf(MigrationLayoutError);
  });

  it('迁移目录缺少 migration.sql 时抛错', async () => {
    const root = await makeMigrationsDir();
    await addMigration(root, '00000000000000_baseline', undefined);

    await expect(readMigrations(root)).rejects.toBeInstanceOf(MigrationLayoutError);
  });

  it('两个迁移时间戳重复时抛错，避免顺序不确定', async () => {
    const root = await makeMigrationsDir();
    await addMigration(root, '20260101000000_a', '-- a\n');
    await addMigration(root, '20260101000000_b', '-- b\n');

    await expect(readMigrations(root)).rejects.toThrow(/相同的时间戳/u);
  });

  it('目录下出现非迁移文件时抛错', async () => {
    const root = await makeMigrationsDir();
    await addMigration(root, '00000000000000_baseline', '-- x\n');
    await writeFile(path.join(root, 'notes.txt'), '测试-随手记\n', 'utf8');

    await expect(readMigrations(root)).rejects.toBeInstanceOf(MigrationLayoutError);
  });

  it('没有任何迁移时抛错（空库无从重放）', async () => {
    const root = await makeMigrationsDir();

    await expect(readMigrations(root)).rejects.toThrow(/没有任何迁移/u);
  });
});

describe('isCommentOnly', () => {
  it('只有注释与空行的 SQL 被判为空基线', () => {
    expect(isCommentOnly('-- 说明\n\n   \n-- 另一行\n')).toBe(true);
    expect(isCommentOnly('')).toBe(true);
  });

  it('含任何 DDL 或 DML 时不再算空基线', () => {
    expect(isCommentOnly('CREATE TABLE t (id int);\n')).toBe(false);
    expect(isCommentOnly('-- 说明\nSELECT 1;\n')).toBe(false);
  });
});
