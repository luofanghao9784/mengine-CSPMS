-- F-52：危大表单上传附件的暂存登记。
--
-- 危大表单上传即写入资料域 document_files（F-50）；本表记录「经危大表单上传、
-- 尚未被任何危大记录关联」的文件。保存危大记录时删除对应 staging 行（转正）；
-- 取消/关闭/替换时由接口删除文件；超过 24 小时的 staging 行由定时命令清理。
-- 不回填历史数据：历史文件分不清来源，不动。
-- 迁移可重复执行（表/索引不存在才建），不写死任何角色名，表权限依赖建库时的默认授权。

BEGIN;

CREATE TABLE IF NOT EXISTS hazard_upload_staging (
  document_file_id UUID PRIMARY KEY REFERENCES document_files (id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  uploaded_by_user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS hazard_upload_staging_project_created_idx
  ON hazard_upload_staging (tenant_id, project_id, created_at);

COMMIT;