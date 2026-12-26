-- 周报与月报复用每日记录附件的临时上传和清理流程。一个文件只能归属一条记录。
BEGIN;

ALTER TABLE weekly_reports ADD UNIQUE (tenant_id, project_id, id);
ALTER TABLE monthly_reports ADD UNIQUE (tenant_id, project_id, id);

ALTER TABLE record_attachments
  ADD COLUMN weekly_report_id UUID,
  ADD COLUMN monthly_report_id UUID,
  ADD FOREIGN KEY (tenant_id, project_id, weekly_report_id)
    REFERENCES weekly_reports (tenant_id, project_id, id) ON DELETE CASCADE,
  ADD FOREIGN KEY (tenant_id, project_id, monthly_report_id)
    REFERENCES monthly_reports (tenant_id, project_id, id) ON DELETE CASCADE,
  DROP CONSTRAINT record_attachments_claim_check,
  ADD CONSTRAINT record_attachments_claim_check CHECK (
    (claimed_at IS NULL
      AND num_nonnulls(daily_record_id, notice_contact_form_id, weekly_report_id, monthly_report_id) = 0)
    OR
    (claimed_at IS NOT NULL
      AND num_nonnulls(daily_record_id, weekly_report_id, monthly_report_id) = 1
      AND (
        (daily_record_id IS NOT NULL AND (
          (slot IN ('contact_form_image', 'notice_image') AND notice_contact_form_id IS NOT NULL)
          OR (slot IN ('record_file', 'record_image') AND notice_contact_form_id IS NULL)
          OR (slot IN ('form_file', 'form_image') AND notice_contact_form_id IS NULL AND field_code IS NOT NULL)
        ))
        OR (daily_record_id IS NULL AND slot = 'record_file' AND notice_contact_form_id IS NULL)
      ))
  );

CREATE INDEX record_attachments_weekly_idx ON record_attachments (weekly_report_id)
  WHERE weekly_report_id IS NOT NULL;
CREATE INDEX record_attachments_monthly_idx ON record_attachments (monthly_report_id)
  WHERE monthly_report_id IS NOT NULL;

COMMIT;
