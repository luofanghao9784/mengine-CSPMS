-- F-95e 公司成员电子签名：保存签名文件元数据（文件本体在本地存储）。
--
-- 1) tenant_members 增加可空列：签名归属到「租户内的成员」；存储键由服务端生成
--    `<tenantId>/sig/<随机 UUID>`，用户文件名不进路径，也不在接口里回传存储键。
-- 2) signature_content_type 记录客户端声明的类型，仅用于读取时决定能否按位图输出，
--    不参与上传校验（按需求不新增类型限制）。
-- 3) 纯加法、可空库重放，不改既有数据，不关触发器。
--
-- 手工回滚（只回滚本迁移新增列，不丢失其他业务数据）：
--   ALTER TABLE tenant_members
--     DROP COLUMN IF EXISTS signature_storage_key,
--     DROP COLUMN IF EXISTS signature_size_bytes,
--     DROP COLUMN IF EXISTS signature_content_type,
--     DROP COLUMN IF EXISTS signature_updated_at;
--
-- 不保存口令摘要，也不把存储键返回给前端。

BEGIN;

ALTER TABLE tenant_members
  ADD COLUMN IF NOT EXISTS signature_storage_key TEXT;

ALTER TABLE tenant_members
  ADD COLUMN IF NOT EXISTS signature_size_bytes BIGINT;

ALTER TABLE tenant_members
  ADD COLUMN IF NOT EXISTS signature_content_type TEXT;

ALTER TABLE tenant_members
  ADD COLUMN IF NOT EXISTS signature_updated_at TIMESTAMPTZ(6);

COMMIT;