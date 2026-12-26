-- 危大工程只开放本次表单尚未转正的上传件。原来的项目、公司和平台范围约束保持不变。
ALTER TABLE office_edit_rooms
  DROP CONSTRAINT office_edit_rooms_kind_check,
  DROP CONSTRAINT office_edit_rooms_check1,
  ADD CONSTRAINT office_edit_rooms_kind_check
    CHECK (kind IN ('platform', 'knowledge', 'record', 'event', 'hazard')),
  ADD CONSTRAINT office_edit_rooms_project_check
    CHECK ((project_id IS NOT NULL) = (kind IN ('record', 'event', 'hazard')));
