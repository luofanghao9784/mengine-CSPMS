/**
 * F-96g2（CSP-248）监理费进度款列的数据库级用例（真实数据库）。
 *
 * 只验证数据底座：列类型与精度、可空、CHECK 拒绝负数、既有行保持 NULL、
 * 迁移可重复执行，以及手工回滚只删本迁移新增的约束与列、不触碰 `_prisma_migrations`。
 * 本任务不读写该列的业务代码，因此这里不经接口。
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { MIGRATIONS_DIR } from './commands.ts';
import { dropSchema, withSchema } from './test-database.ts';
import { connectPg, type DatabaseSuite, registerDatabaseSuite, runCli } from './test-support.ts';

const MIGRATION_NAME = '20261217000000_f96g2_projects_supervision_fee_progress';
const MIGRATION_FILE = path.join(MIGRATIONS_DIR, MIGRATION_NAME, 'migration.sql');
const COLUMN = 'supervision_fee_progress';
const CONSTRAINT = 'projects_supervision_fee_progress_nonneg_check';

describe('F-96g2 监理费进度款列', () => {
  registerDatabaseSuite('监理费进度款列迁移', (database: DatabaseSuite) => {
    const { config } = database;

    it('类型与非负 CHECK 生效；可为 NULL；既有行 NULL；回滚只删本迁移内容', async () => {
      const schema = `${config.schema}_fee_progress`;
      const url = withSchema(config.migrationUrl, schema);
      expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);

      const client = await connectPg(url);
      try {
        const tenantId = (
          await client.query<{ id: string }>(
            `INSERT INTO tenants (name) VALUES ('测试-监理费进度款（演示）') RETURNING id`,
          )
        ).rows[0]?.id;
        if (tenantId === undefined) throw new Error('测试租户没有生成 id');

        const projectId = (
          await client.query<{ id: string }>(
            `INSERT INTO projects (tenant_id, code, name, start_date)
             VALUES ($1, '测试-F96G2-001', '测试-监理费进度款项目（演示）', '2026-01-01')
             RETURNING id`,
            [tenantId],
          )
        ).rows[0]?.id;
        if (projectId === undefined) throw new Error('测试项目没有生成 id');

        // 列类型与精度必须与 schema.prisma 的 Decimal(14, 2) 一致，且允许 NULL。
        const column = await client.query<{
          data_type: string;
          numeric_precision: number | null;
          numeric_scale: number | null;
          is_nullable: string;
        }>(
          `SELECT data_type, numeric_precision, numeric_scale, is_nullable
           FROM information_schema.columns
           WHERE table_schema = current_schema()
             AND table_name = 'projects'
             AND column_name = $1`,
          [COLUMN],
        );
        expect(column.rows).toHaveLength(1);
        expect(column.rows[0]).toEqual({
          data_type: 'numeric',
          numeric_precision: 14,
          numeric_scale: 2,
          is_nullable: 'YES',
        });

        // 迁移前已存在的行（这里在迁移后插入，但未显式赋值）该列应为 NULL。
        const existing = await client.query<{ value: string | null }>(
          `SELECT supervision_fee_progress::text AS value FROM projects WHERE id = $1`,
          [projectId],
        );
        expect(existing.rows[0]?.value).toBeNull();

        // 显式写 NULL 允许；0 与正数允许，且按 NUMERIC(14,2) 原样保存。
        await client.query(
          `UPDATE projects SET supervision_fee_progress = NULL WHERE id = $1`,
          [projectId],
        );
        await client.query(
          `UPDATE projects SET supervision_fee_progress = '0.00'::numeric WHERE id = $1`,
          [projectId],
        );
        const zero = await client.query<{ value: string | null }>(
          `SELECT supervision_fee_progress::text AS value FROM projects WHERE id = $1`,
          [projectId],
        );
        expect(zero.rows[0]?.value).toBe('0.00');

        await client.query(
          `UPDATE projects SET supervision_fee_progress = '1234.56'::numeric WHERE id = $1`,
          [projectId],
        );
        const positive = await client.query<{ value: string | null }>(
          `SELECT supervision_fee_progress::text AS value FROM projects WHERE id = $1`,
          [projectId],
        );
        expect(positive.rows[0]?.value).toBe('1234.56');

        // 负数的 UPDATE 与 INSERT 都由 CHECK 拒绝（SQLSTATE 23514）。
        const negativeUpdate = await client
          .query(
            `UPDATE projects SET supervision_fee_progress = '-0.01'::numeric WHERE id = $1`,
            [projectId],
          )
          .catch((error: unknown) => error);
        expect(negativeUpdate).toMatchObject({ code: '23514' });

        const negativeInsert = await client
          .query(
            `INSERT INTO projects
               (tenant_id, code, name, start_date, supervision_fee_progress)
             VALUES ($1, '测试-F96G2-负数', '测试-负数项目（演示）', '2026-01-02',
                     '-1'::numeric)`,
            [tenantId],
          )
          .catch((error: unknown) => error);
        expect(negativeInsert).toMatchObject({ code: '23514' });

        const constraint = await client.query<{ definition: string }>(
          `SELECT pg_get_constraintdef(oid) AS definition
           FROM pg_constraint
           WHERE conname = $1 AND conrelid = 'projects'::regclass`,
          [CONSTRAINT],
        );
        expect(constraint.rows).toHaveLength(1);
        expect(constraint.rows[0]?.definition).toContain(COLUMN);

        const comment = await client.query<{ comment: string | null }>(
          `SELECT col_description('projects'::regclass, attnum) AS comment
           FROM pg_attribute
           WHERE attrelid = 'projects'::regclass
             AND attname = $1
             AND NOT attisdropped`,
          [COLUMN],
        );
        expect(comment.rows[0]?.comment).toBe('监理费进度款（单位：元，最多 2 位小数）');

        // 手工回滚：只删本迁移新增的 CHECK 与列，不改 `_prisma_migrations` 记录。
        const recordedBefore = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM _prisma_migrations WHERE migration_name = $1`,
          [MIGRATION_NAME],
        );
        expect(recordedBefore.rows[0]?.count).toBe('1');

        await client.query(
          `ALTER TABLE projects DROP CONSTRAINT IF EXISTS ${CONSTRAINT}`,
        );
        await client.query(`ALTER TABLE projects DROP COLUMN IF EXISTS ${COLUMN}`);

        const columnAfter = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count
           FROM information_schema.columns
           WHERE table_schema = current_schema()
             AND table_name = 'projects'
             AND column_name = $1`,
          [COLUMN],
        );
        expect(columnAfter.rows[0]?.count).toBe('0');
        const constraintAfter = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM pg_constraint WHERE conname = $1`,
          [CONSTRAINT],
        );
        expect(constraintAfter.rows[0]?.count).toBe('0');

        const recordedAfter = await client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM _prisma_migrations WHERE migration_name = $1`,
          [MIGRATION_NAME],
        );
        expect(recordedAfter.rows[0]?.count).toBe(recordedBefore.rows[0]?.count);

        // 回滚后可重新执行迁移；既有行该列回到 NULL，再次执行也不改动已写入的值。
        await client.query(await readFile(MIGRATION_FILE, 'utf8'));
        const reapplied = await client.query<{ value: string | null }>(
          `SELECT supervision_fee_progress::text AS value FROM projects WHERE id = $1`,
          [projectId],
        );
        expect(reapplied.rows[0]?.value).toBeNull();

        await client.query(
          `UPDATE projects SET supervision_fee_progress = '99.99'::numeric WHERE id = $1`,
          [projectId],
        );
        await client.query(await readFile(MIGRATION_FILE, 'utf8'));
        const idempotent = await client.query<{ value: string | null }>(
          `SELECT supervision_fee_progress::text AS value FROM projects WHERE id = $1`,
          [projectId],
        );
        expect(idempotent.rows[0]?.value).toBe('99.99');
      } finally {
        await client.end();
        await dropSchema(config.migrationUrl, schema);
      }
    });
  });
});