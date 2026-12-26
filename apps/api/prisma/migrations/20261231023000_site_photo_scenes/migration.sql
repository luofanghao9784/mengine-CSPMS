BEGIN;

-- 保留一期照片的原用途、部位和内容，补充二期业务字段和表单内的照片去向。
ALTER TABLE site_photos
  ADD COLUMN extra TEXT NOT NULL DEFAULT '',
  ADD COLUMN field_code TEXT NOT NULL DEFAULT '';

COMMIT;
