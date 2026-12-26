BEGIN;
SET LOCAL lock_timeout = '5s';

-- NULL 表示旧版未验证原文件，0 表示已确认这一份快照没有附件。
ALTER TABLE platform_monitors
  ADD COLUMN attachment_count integer CHECK (attachment_count >= 0),
  ADD COLUMN attachment_bytes bigint CHECK (attachment_bytes >= 0);

COMMIT;
