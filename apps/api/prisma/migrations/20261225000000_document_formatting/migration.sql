ALTER TABLE daily_records ADD COLUMN formatting jsonb;
ALTER TABLE weekly_reports ADD COLUMN formatting jsonb;
ALTER TABLE monthly_reports ADD COLUMN formatting jsonb;
ALTER TABLE notice_contact_forms ADD COLUMN formatting jsonb;
