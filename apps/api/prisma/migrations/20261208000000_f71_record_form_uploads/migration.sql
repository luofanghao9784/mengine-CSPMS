-- F-71 每日记录「表单专用上传字段」底座。
--
-- 立达部分子表单除公共尾部外还有表单自带的命名上传框（每个框最多 3 个文件），
-- 保存时各框文件分别归档到资料库指定目录。本任务在 record_attachments 上增加
-- form_file / form_image 两个槽位与 field_code 列：
--   - 暂存时 field_code 为空；
--   - 转正后可空列必须写字段代码，同一附件只属于一个字段；
--   - 其余槽位（单据图片、记录尾部）field_code 必须为空。
--
-- 迁移可重复执行（DROP ... IF EXISTS + ADD / IF NOT EXISTS），不写死任何角色名，
-- 表权限依赖建库时的默认授权。

BEGIN;

ALTER TABLE record_attachments
  DROP CONSTRAINT IF EXISTS record_attachments_slot_check;
ALTER TABLE record_attachments
  ADD CONSTRAINT record_attachments_slot_check CHECK (
    slot IN (
      'contact_form_image',
      'notice_image',
      'record_file',
      'record_image',
      'form_file',
      'form_image'
    )
  );

ALTER TABLE record_attachments
  ADD COLUMN IF NOT EXISTS field_code TEXT;

ALTER TABLE record_attachments
  DROP CONSTRAINT IF EXISTS record_attachments_field_code_format_check;
ALTER TABLE record_attachments
  ADD CONSTRAINT record_attachments_field_code_format_check CHECK (
    field_code IS NULL
    OR (char_length(field_code) <= 64 AND field_code ~ '^[a-z][a-z0-9_]*$')
  );

-- 转正后的 form_* 行必须挂记录并写字段代码；其余槽位不允许写字段代码。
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
        OR (
          slot IN ('form_file', 'form_image')
          AND daily_record_id IS NOT NULL
          AND notice_contact_form_id IS NULL
          AND field_code IS NOT NULL
        )
      )
    )
  );

-- 字段代码只允许出现在表单专用上传槽位。
ALTER TABLE record_attachments
  DROP CONSTRAINT IF EXISTS record_attachments_field_code_slot_check;
ALTER TABLE record_attachments
  ADD CONSTRAINT record_attachments_field_code_slot_check CHECK (
    field_code IS NULL OR slot IN ('form_file', 'form_image')
  );

-- 详情按记录 + 字段取附件。
CREATE INDEX IF NOT EXISTS record_attachments_form_field_idx
  ON record_attachments (tenant_id, daily_record_id, field_code)
  WHERE field_code IS NOT NULL;

COMMIT;