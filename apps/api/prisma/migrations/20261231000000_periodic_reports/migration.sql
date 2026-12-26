-- 期报与月报共用审批、附件和归档，原有月报的期报专属字段为空。
ALTER TABLE monthly_reports ADD COLUMN periodic_fields jsonb
  CHECK (periodic_fields IS NULL OR jsonb_typeof(periodic_fields) = 'object');

CREATE UNIQUE INDEX reports_project_kind_start_key
  ON monthly_reports (tenant_id, project_id, (periodic_fields IS NOT NULL), period_start);
DROP INDEX monthly_reports_tenant_project_period_key;
