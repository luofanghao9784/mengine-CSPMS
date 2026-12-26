-- 仅记录正文栏目与附件的对应关系，文件访问仍以 record_attachments 归属为准。
ALTER TABLE monthly_reports ADD COLUMN file_sections jsonb NOT NULL DEFAULT '{}'
  CHECK (jsonb_typeof(file_sections) = 'object');
