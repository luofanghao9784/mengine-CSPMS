-- F-48：资料归档目录树与台账对齐立达。
--
-- 旧目录代码（8 个一级目录 + ledger.<台账代码>）映射到新代码 `f<立达目录id>`。
-- 一级目录现在都有子目录，旧数据里直接挂在一级目录下的文件保留并映射到对应的一级目录；
-- 前端选中一级目录时按「该目录及全部后代」列出，因此这些文件仍可见。
-- 迁移可重复执行（只命中旧代码），不写死任何角色名，表权限依赖建库时的默认授权。

BEGIN;

UPDATE document_files AS df
SET folder_code = mapping.new_code
FROM (VALUES
  ('project_info', 'f1'),
  ('compilation', 'f2'),
  ('issued', 'f3'),
  ('review', 'f4'),
  ('records', 'f5'),
  ('ledger', 'f6'),
  ('hazard', 'f7'),
  ('self_compiled', 'f241'),
  ('ledger.hazard_inspection', 'f236'),
  ('ledger.hazard_side_station', 'f237'),
  ('ledger.hazard_acceptance', 'f238'),
  ('ledger.quality_notice', 'f245'),
  ('ledger.safety_notice', 'f246'),
  ('ledger.contact_sheet', 'f248'),
  ('ledger.quality_nonconformity', 'f121'),
  ('ledger.safety_nonconformity', 'f121'),
  ('ledger.side_station', 'f249'),
  ('ledger.check', 'f255'),
  ('ledger.meeting', 'f257'),
  ('ledger.material_entry', 'f119'),
  ('ledger.witness_sampling', 'f120'),
  ('ledger.safety_acceptance', 'f262'),
  ('ledger.inspection_lot_acceptance', 'f263'),
  ('ledger.division_unit_acceptance', 'f264'),
  ('ledger.contractor_qualification', 'f124'),
  ('ledger.personnel_qualification', 'f125'),
  ('ledger.equipment', 'f126'),
  ('ledger.contractor_personnel', 'f268'),
  ('ledger.technical_documents', 'f127'),
  ('ledger.contract', 'f128'),
  ('ledger.construction_plan_review', 'f243'),
  ('ledger.supervision_plans', 'f244'),
  ('ledger.progress_payment', 'f122'),
  ('ledger.investment_advice', 'f247'),
  ('ledger.site_visa', 'f258'),
  ('ledger.price_inquiry', 'f259'),
  ('ledger.design_change', 'f123'),
  ('ledger.schedule_claim', 'f260'),
  ('ledger.cost_claim', 'f261'),
  ('ledger.migrant_worker_check', 'f256'),
  ('ledger.weather', 'f269')
) AS mapping(old_code, new_code)
WHERE df.folder_code = mapping.old_code;

UPDATE ledger_exports
SET ledger_code = 'nonconformity'
WHERE ledger_code IN ('quality_nonconformity', 'safety_nonconformity');

UPDATE ledger_exports
SET ledger_code = 'division_acceptance'
WHERE ledger_code = 'division_unit_acceptance';

COMMIT;