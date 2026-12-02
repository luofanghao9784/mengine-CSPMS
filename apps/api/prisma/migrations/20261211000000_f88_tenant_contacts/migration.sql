-- F-88 监理公司（租户）账户设置：补齐公司与联系人字段。
--
-- 立达平台级规格 §6.3 的添加/编辑弹窗包含「联系人姓名、联系人电话、备注」，
-- 我方 tenants 原表只有名称与启停状态。本迁移只新增可空列，旧数据保持 NULL，
-- 不改任何现有列，避免影响公司级与项目级查询。
--
-- 可逆（down）：在空库或升级库上回滚时执行
--   ALTER TABLE tenants
--     DROP COLUMN IF EXISTS remark,
--     DROP COLUMN IF EXISTS contact_phone,
--     DROP COLUMN IF EXISTS contact_name;
--
-- 迁移可重复执行（ADD COLUMN IF NOT EXISTS）。

BEGIN;

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS contact_name TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS contact_phone TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS remark TEXT;

COMMIT;