-- F-96e 项目电子章：保存电子章文件元数据（文件本体在本地存储）。
--
-- 1) projects 增加可空列：存储键由服务端生成 `<tenantId>/seal/<随机 UUID>`，
--    用户文件名不进路径，也不在接口里回传存储键。
-- 2) seal_content_type 记录客户端声明的类型，仅用于读取时决定能否按位图输出，
--    不参与上传校验（按需求不新增类型/大小业务限制，只保留 FILE_MAX_BYTES 兜底）。
-- 3) 纯加法、可空库重放，不改既有数据，不关触发器。
--
-- 手工回滚（只回滚本迁移新增列，不丢失其他业务数据）：
--   ALTER TABLE projects
--     DROP COLUMN IF EXISTS seal_storage_key,
--     DROP COLUMN IF EXISTS seal_size_bytes,
--     DROP COLUMN IF EXISTS seal_content_type,
--     DROP COLUMN IF EXISTS seal_updated_at;
--
-- 不保存口令摘要，也不把存储键返回给前端。

BEGIN;

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS seal_storage_key TEXT;

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS seal_size_bytes BIGINT;

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS seal_content_type TEXT;

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS seal_updated_at TIMESTAMPTZ(6);

COMMIT;