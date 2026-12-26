BEGIN;

-- 退回后允许重填。保留每次决定当时的表单正文，不用事后的字段回填历史。
ALTER TABLE approval_logs
  ADD COLUMN content_snapshot jsonb,
  ADD COLUMN archive_ids uuid[] NOT NULL DEFAULT '{}';

-- 同一项目、目录、业务日期只有一份系统日志，手动上传的文件不参与覆盖。
ALTER TABLE document_files ADD COLUMN generated_key text;
CREATE UNIQUE INDEX document_files_generated_project_key
  ON document_files (tenant_id, project_id, folder_code, generated_key)
  WHERE generated_key IS NOT NULL;

COMMIT;
