BEGIN;
ALTER TABLE daily_records DROP CONSTRAINT daily_records_status_check;
ALTER TABLE daily_records ADD CONSTRAINT daily_records_status_check
  CHECK (status IN ('draft','submitted','approved','returned','voided'));

-- 延用工程款审批历史，独立来源用来源类型和主键定位，禁止混用。
ALTER TABLE payment_changes ALTER COLUMN record_id DROP NOT NULL,
  ADD COLUMN source_kind text NOT NULL DEFAULT 'daily',
  ADD COLUMN source_id uuid,
  ADD CONSTRAINT ledger_change_target CHECK (
    (source_kind='daily' AND record_id IS NOT NULL AND source_id IS NULL)
    OR (source_kind IN ('notice','weather','file','personnel') AND record_id IS NULL AND source_id IS NOT NULL)
  );
CREATE UNIQUE INDEX ledger_change_pending ON payment_changes(source_kind,source_id) WHERE status='pending';
ALTER TABLE project_events ADD COLUMN ledger_void boolean NOT NULL DEFAULT false;
ALTER TABLE notice_contact_forms ADD COLUMN ledger_void boolean NOT NULL DEFAULT false;
ALTER TABLE qualification_personnel ADD COLUMN ledger_void boolean NOT NULL DEFAULT false;
ALTER TABLE document_files ADD COLUMN ledger_void boolean NOT NULL DEFAULT false, ADD COLUMN ledger_title text;
ALTER TABLE project_weather ADD COLUMN ledger_void boolean NOT NULL DEFAULT false;
DROP INDEX project_weather_tenant_project_date_key;
CREATE UNIQUE INDEX project_weather_tenant_project_date_key ON project_weather(tenant_id,project_id,record_date) WHERE NOT ledger_void;
COMMIT;
