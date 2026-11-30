-- F-68 每日记录尾部「上传文件 / 上传图片」在提交时按立达目录归档。
--
-- 归档副本直接写资料域 document_files，用 `source_record_attachment_id` 指回
-- record_attachments：同一附件只归档一次（部分唯一索引），记录附件被移除或记录
-- 被删除时归档副本随外键级联删除。外键要求引用端有 (tenant_id, id) 唯一约束，
-- 这里给 record_attachments 补一个；同租户约束防止把别家附件挂到本租户文件上。
--
-- extension 增加 jpeg / png，仅供系统归档的记录图片使用；归档页手工上传白名单
-- 不变。迁移可重复执行（IF NOT EXISTS / DROP + ADD），不写死任何角色名，
-- 表权限依赖建库时的默认授权。

BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS record_attachments_tenant_id_id_key
  ON record_attachments (tenant_id, id);

ALTER TABLE document_files
  ADD COLUMN IF NOT EXISTS source_record_attachment_id UUID;

ALTER TABLE document_files
  DROP CONSTRAINT IF EXISTS document_files_source_record_attachment_fkey;
ALTER TABLE document_files
  ADD CONSTRAINT document_files_source_record_attachment_fkey
  FOREIGN KEY (tenant_id, source_record_attachment_id)
  REFERENCES record_attachments (tenant_id, id) ON DELETE CASCADE;

-- 同一记录附件只允许一条归档副本；手工删除归档副本后行不再存在，但保存记录时
-- 只归档本次新转正的附件，因此不会被自动补回。
CREATE UNIQUE INDEX IF NOT EXISTS document_files_source_record_attachment_key
  ON document_files (source_record_attachment_id)
  WHERE source_record_attachment_id IS NOT NULL;

ALTER TABLE document_files
  DROP CONSTRAINT IF EXISTS document_files_extension_check;
ALTER TABLE document_files
  ADD CONSTRAINT document_files_extension_check CHECK (
    extension IN ('rar', 'zip', 'doc', 'docx', 'pdf', 'jpg', 'jpeg', 'png')
  );

COMMIT;