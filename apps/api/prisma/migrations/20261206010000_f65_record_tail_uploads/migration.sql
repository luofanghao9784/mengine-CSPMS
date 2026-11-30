-- F-65 每日记录各表单公共尾部：上传文件 / 上传图片 / 水印内容。
--
-- `record_attachments` 复用 F-64 的暂存 → 保存时转正机制，本任务把槽位放宽为
-- record_file / record_image（记录级，转正后只挂 daily_record_id），并同步放宽
-- 一致性 CHECK。`daily_records.watermark` 只保存与回显文本（立达如何烧录
-- 水印未获取，我方不改图片）。
--
-- 迁移可重复执行（DROP ... IF EXISTS + ADD），不写死任何角色名，
-- 表权限依赖建库时的默认授权。

BEGIN;

ALTER TABLE record_attachments
  DROP CONSTRAINT IF EXISTS record_attachments_slot_check;
ALTER TABLE record_attachments
  ADD CONSTRAINT record_attachments_slot_check CHECK (
    slot IN ('contact_form_image', 'notice_image', 'record_file', 'record_image')
  );

ALTER TABLE record_attachments
  DROP CONSTRAINT IF EXISTS record_attachments_claim_check;
ALTER TABLE record_attachments
  ADD CONSTRAINT record_attachments_claim_check CHECK (
    (
      claimed_at IS NULL
      AND daily_record_id IS NULL
      AND notice_contact_form_id IS NULL
    )
    OR (
      claimed_at IS NOT NULL
      AND (
        (
          slot IN ('contact_form_image', 'notice_image')
          AND daily_record_id IS NOT NULL
          AND notice_contact_form_id IS NOT NULL
        )
        OR (
          slot IN ('record_file', 'record_image')
          AND daily_record_id IS NOT NULL
          AND notice_contact_form_id IS NULL
        )
      )
    )
  );

ALTER TABLE daily_records
  ADD COLUMN IF NOT EXISTS watermark TEXT;

ALTER TABLE daily_records
  DROP CONSTRAINT IF EXISTS daily_records_watermark_check;
ALTER TABLE daily_records
  ADD CONSTRAINT daily_records_watermark_check CHECK (
    watermark IS NULL OR char_length(watermark) <= 100
  );

COMMIT;