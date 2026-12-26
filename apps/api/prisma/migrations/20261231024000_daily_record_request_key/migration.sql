-- 新增请求只在同一公司、项目和填报人内去重。旧版不传请求号，不参与唯一索引。
ALTER TABLE daily_records
  ADD COLUMN create_request_id UUID,
  ADD COLUMN create_request_hash TEXT,
  ADD CONSTRAINT daily_record_request_pair CHECK (
    (create_request_id IS NULL) = (create_request_hash IS NULL)
  );

CREATE UNIQUE INDEX daily_records_creator_request_uidx
  ON daily_records (tenant_id, project_id, created_by_user_id, create_request_id)
  WHERE create_request_id IS NOT NULL;
