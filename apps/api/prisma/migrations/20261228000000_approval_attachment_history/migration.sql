-- 保存退回时的文件索引，原文件内容仍由原存储键定位，避免混入重提清单。
CREATE TABLE approval_attachment_history (
  LIKE record_attachments,
  PRIMARY KEY (id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mengine_app') THEN
    GRANT SELECT, INSERT ON approval_attachment_history TO mengine_app;
  END IF;
END $$;
