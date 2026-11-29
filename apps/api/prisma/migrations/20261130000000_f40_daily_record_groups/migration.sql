-- F-40：一次放行本批 12 个分组的全部子类型（含 F-41～F-43 的分组）。
--
-- 只替换 daily_records_group_sub_check，不改表结构其他部分。
-- F-41～F-43 因此不需要任何迁移。
-- 重复执行幂等：先 DROP IF EXISTS 再 ADD；不写死任何角色名，表权限依赖建库时的默认授权。

BEGIN;

ALTER TABLE daily_records DROP CONSTRAINT IF EXISTS daily_records_group_sub_check;

ALTER TABLE daily_records ADD CONSTRAINT daily_records_group_sub_check CHECK (
  (group_code = 'construction' AND sub_type IN ('environment', 'progress', 'safety'))
  OR (group_code = 'inspection' AND sub_type IN ('quality', 'safety'))
  OR (group_code = 'side_station' AND sub_type IN ('quality', 'safety'))
  OR (group_code = 'material_inspection' AND sub_type IN ('entry'))
  OR (group_code = 'sampling' AND sub_type IN ('witness', 'parallel'))
  OR (group_code = 'review' AND sub_type IN ('company_qualification', 'personnel_qualification', 'construction_plan'))
  OR (group_code = 'acceptance' AND sub_type IN ('equipment_entry', 'safety', 'inspection_lot', 'division', 'unit'))
  OR (group_code = 'check' AND sub_type IN ('periodic', 'special', 'external', 'migrant_worker'))
  OR (group_code = 'meeting' AND sub_type IN ('first_site', 'regular', 'topic'))
  OR (group_code = 'payment_claim' AND sub_type IN ('construction_payment', 'other_payment', 'investment_advice', 'cost_claim', 'schedule_claim'))
  OR (group_code = 'document' AND sub_type IN ('contact_sheet', 'design_change', 'site_visa', 'price_inquiry'))
  OR (group_code = 'other' AND sub_type IN ('other', 'summary'))
);

COMMIT;