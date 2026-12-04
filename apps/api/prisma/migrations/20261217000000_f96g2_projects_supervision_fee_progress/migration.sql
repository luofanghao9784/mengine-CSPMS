-- F-96g2（CSP-248）：projects 增加「监理费进度款」列（仅数据底座）。
--
-- 1) 只新增一个可空列，不加接口、不加界面，业务代码本任务不读写；既有项目该列为 NULL。
-- 2) 单位：元；NUMERIC(14,2) 表示最多 12 位整数、2 位小数。
-- 3) 允许 NULL（未录入），非 NULL 时必须 >= 0，由 CHECK 在数据库层兜底。
-- 4) 纯加法、可空库重放，不改既有数据，不关触发器。
--
-- 手工回滚（只回滚本迁移新增的约束与列，不丢失其他业务数据）：
--   ALTER TABLE projects
--     DROP CONSTRAINT IF EXISTS projects_supervision_fee_progress_nonneg_check;
--   ALTER TABLE projects
--     DROP COLUMN IF EXISTS supervision_fee_progress;
--
-- 回滚**不处理也不应手工删除** `_prisma_migrations` 里本迁移的记录：
-- 该表由 Prisma Migrate 维护，手工删记录会让迁移状态与库结构不一致；
-- 回滚后如需恢复本列，手工重新执行本文件的 SQL 即可（本文件可重复执行），
-- 不要通过删除迁移记录的方式让 Prisma 重放。
--
-- 迁移可重复执行（ADD COLUMN / ADD CONSTRAINT 均判存在性）。

BEGIN;

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS supervision_fee_progress NUMERIC(14, 2);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'projects_supervision_fee_progress_nonneg_check'
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_supervision_fee_progress_nonneg_check
      CHECK (supervision_fee_progress IS NULL OR supervision_fee_progress >= 0);
  END IF;
END;
$$;

COMMENT ON COLUMN projects.supervision_fee_progress
  IS '监理费进度款（单位：元，最多 2 位小数）';

COMMIT;