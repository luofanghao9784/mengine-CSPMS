-- F-61 每日记录「提醒时间设置」与总监审批通过时生成提醒事件。
--
-- 事件来源从通知单/联系单扩展到 5 类每日记录（质量/安全巡视、检验批/安全验收、
-- 外部检查），记录来源用 `source_record_id` 复合外键到 daily_records。
-- 同时补立达「提交时间」「处理时间」两列：提交时间取来源单据/记录的创建时间，
-- 处理时间取提醒时间（外部检查为回复日期 00:00）。
--
-- 迁移可重复执行（列/索引/约束先存在判断），不写死任何角色名，
-- 表权限依赖建库时的默认授权。

BEGIN;

-- 记录来源列；通知单/联系单来源保持 source_id。
ALTER TABLE project_events ADD COLUMN IF NOT EXISTS source_record_id UUID;

-- 立达「提交时间」「处理时间」，先加可空列，回填后再置 NOT NULL。
ALTER TABLE project_events ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ;
ALTER TABLE project_events ADD COLUMN IF NOT EXISTS due_at TIMESTAMPTZ;

-- source_id 改为可空：记录来源没有通知单/联系单。
ALTER TABLE project_events ALTER COLUMN source_id DROP NOT NULL;

-- 复合外键 project_events(tenant_id, source_record_id) → daily_records(tenant_id, id)
ALTER TABLE project_events DROP CONSTRAINT IF EXISTS project_events_source_record_fkey;
ALTER TABLE project_events ADD CONSTRAINT project_events_source_record_fkey
  FOREIGN KEY (tenant_id, source_record_id)
  REFERENCES daily_records (tenant_id, id) ON DELETE CASCADE;

-- 来源类型 CHECK：通知单/联系单 + 本任务接入的 5 类记录来源。
ALTER TABLE project_events DROP CONSTRAINT IF EXISTS project_events_source_type_check;
ALTER TABLE project_events ADD CONSTRAINT project_events_source_type_check CHECK (
  source_type IN (
    'notice',
    'contact_form',
    'inspection_quality',
    'inspection_safety',
    'acceptance_inspection_lot',
    'acceptance_safety',
    'check_external'
  )
);

-- 通知单/联系单来源必须带 source_id；5 类记录来源必须带 source_record_id。
ALTER TABLE project_events DROP CONSTRAINT IF EXISTS project_events_source_ref_check;
ALTER TABLE project_events ADD CONSTRAINT project_events_source_ref_check CHECK (
  (
    source_type IN ('notice', 'contact_form')
    AND source_id IS NOT NULL
    AND source_record_id IS NULL
  )
  OR (
    source_type IN (
      'inspection_quality',
      'inspection_safety',
      'acceptance_inspection_lot',
      'acceptance_safety',
      'check_external'
    )
    AND source_id IS NULL
    AND source_record_id IS NOT NULL
  )
);

-- 一条记录最多生成一条事件；通知单/联系单唯一索引保持不变。
CREATE UNIQUE INDEX IF NOT EXISTS project_events_tenant_record_key
  ON project_events (tenant_id, source_record_id)
  WHERE source_record_id IS NOT NULL;

-- 回填已有事件（通知单/联系单来源）：
--   提交时间 = 单据创建时间；处理时间 = 事件生成时间。
UPDATE project_events e
SET submitted_at = COALESCE(e.submitted_at, f.created_at),
    due_at = COALESCE(e.due_at, e.created_at)
FROM notice_contact_forms f
WHERE f.tenant_id = e.tenant_id
  AND f.id = e.source_id
  AND e.source_id IS NOT NULL
  AND (e.submitted_at IS NULL OR e.due_at IS NULL);

-- 回填完成后两列 NOT NULL（重复执行时 SET NOT NULL 幂等）。
ALTER TABLE project_events ALTER COLUMN submitted_at SET NOT NULL;
ALTER TABLE project_events ALTER COLUMN due_at SET NOT NULL;

COMMIT;