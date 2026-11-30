-- F-53：每日记录三个危大子类型（危大巡视 / 危大旁站 / 危大工程验收）。
--
-- 只替换 daily_records_group_sub_check，其他组合与原约束逐字一致；
-- 重复执行幂等：先 DROP IF EXISTS 再 ADD；不写死任何角色名，表权限依赖建库时的默认授权。

BEGIN;

ALTER TABLE daily_records DROP CONSTRAINT IF EXISTS daily_records_group_sub_check;

ALTER TABLE daily_records ADD CONSTRAINT daily_records_group_sub_check CHECK (
  (group_code = 'construction' AND sub_type IN ('environment', 'progress', 'safety'))
  OR (group_code = 'inspection' AND sub_type IN ('quality', 'safety', 'hazard'))
  OR (group_code = 'side_station' AND sub_type IN ('quality', 'safety', 'hazard'))
  OR (group_code = 'material_inspection' AND sub_type IN ('entry'))
  OR (group_code = 'sampling' AND sub_type IN ('witness', 'parallel'))
  OR (group_code = 'review' AND sub_type IN ('company_qualification', 'personnel_qualification', 'construction_plan'))
  OR (group_code = 'acceptance' AND sub_type IN ('equipment_entry', 'safety', 'inspection_lot', 'division', 'unit', 'hazard'))
  OR (group_code = 'check' AND sub_type IN ('periodic', 'special', 'external', 'migrant_worker'))
  OR (group_code = 'meeting' AND sub_type IN ('first_site', 'regular', 'topic'))
  OR (group_code = 'payment_claim' AND sub_type IN ('construction_payment', 'other_payment', 'investment_advice', 'cost_claim', 'schedule_claim'))
  OR (group_code = 'document' AND sub_type IN ('contact_sheet', 'design_change', 'site_visa', 'price_inquiry'))
  OR (group_code = 'other' AND sub_type IN ('other', 'summary'))
);

COMMIT;