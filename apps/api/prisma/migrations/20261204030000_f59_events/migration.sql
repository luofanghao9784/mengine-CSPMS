-- F-59 事件提醒：总监通过通知单/联系单时生成事件，事件可在列表里改类别并处理。
--
-- 一张单据最多生成一条事件（tenant_id + source_id 唯一），随单据级联删除；
-- 事件的处理记录随事件级联删除。迁移可重复执行（表/索引/约束先存在判断），
-- 不写死任何角色名，表权限依赖建库时的默认授权。

BEGIN;

-- 复合外键 project_events(tenant_id, source_id) → notice_contact_forms(tenant_id, id)
-- 需要先补齐被引用列的唯一索引（F-56 建表时只有 id 主键）。
CREATE UNIQUE INDEX IF NOT EXISTS notice_contact_forms_tenant_id_id_key
  ON notice_contact_forms (tenant_id, id);

CREATE TABLE IF NOT EXISTS project_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  source_type TEXT NOT NULL,
  source_id UUID NOT NULL,
  name TEXT NOT NULL,
  content TEXT,
  is_quality BOOLEAN NOT NULL DEFAULT FALSE,
  is_safety BOOLEAN NOT NULL DEFAULT FALSE,
  -- 立达口径：0 未处理、1 已完成、2 未通过。
  status SMALLINT NOT NULL DEFAULT 0,
  draft_conclusion TEXT,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT project_events_project_fkey
    FOREIGN KEY (tenant_id, project_id)
    REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT project_events_source_fkey
    FOREIGN KEY (tenant_id, source_id)
    REFERENCES notice_contact_forms (tenant_id, id) ON DELETE CASCADE,
  -- 本任务只做通知单与联系单来源；外部检查、巡视/验收来源立达口径未接入。
  CONSTRAINT project_events_source_type_check CHECK (
    source_type IN ('notice', 'contact_form')
  ),
  CONSTRAINT project_events_status_check CHECK (
    status IN (0, 1, 2)
  ),
  CONSTRAINT project_events_name_length_check CHECK (
    char_length(name) BETWEEN 1 AND 500
  ),
  CONSTRAINT project_events_content_length_check CHECK (
    content IS NULL OR char_length(content) <= 2000
  ),
  CONSTRAINT project_events_draft_conclusion_length_check CHECK (
    draft_conclusion IS NULL OR char_length(draft_conclusion) <= 2000
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS project_events_tenant_id_id_key
  ON project_events (tenant_id, id);

-- 一张单据最多一条事件；唯一约束冲突时路由返回 409。
CREATE UNIQUE INDEX IF NOT EXISTS project_events_tenant_source_key
  ON project_events (tenant_id, source_id);

CREATE INDEX IF NOT EXISTS project_events_project_created_idx
  ON project_events (tenant_id, project_id, created_at DESC);

DROP TRIGGER IF EXISTS project_events_set_updated_at ON project_events;
CREATE TRIGGER project_events_set_updated_at
  BEFORE UPDATE ON project_events
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS project_event_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  event_id UUID NOT NULL,
  conclusion TEXT NOT NULL,
  passed BOOLEAN NOT NULL,
  handled_by_user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  handled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT project_event_records_project_fkey
    FOREIGN KEY (tenant_id, project_id)
    REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT project_event_records_event_fkey
    FOREIGN KEY (tenant_id, event_id)
    REFERENCES project_events (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT project_event_records_conclusion_length_check CHECK (
    char_length(btrim(conclusion)) BETWEEN 1 AND 2000
  )
);

CREATE INDEX IF NOT EXISTS project_event_records_event_handled_idx
  ON project_event_records (tenant_id, project_id, event_id, handled_at DESC);

-- 总监审批对象新增 notice_contact_form；即时审批「不通过」用 rejected，
-- 不要求退回原因、不带批次，与每日记录/周报/月报的 returned 区分开。
ALTER TABLE approval_logs DROP CONSTRAINT IF EXISTS approval_logs_target_type_check;
ALTER TABLE approval_logs ADD CONSTRAINT approval_logs_target_type_check CHECK (
  target_type IN ('daily_record', 'weekly_report', 'monthly_report', 'notice_contact_form')
);

ALTER TABLE approval_logs DROP CONSTRAINT IF EXISTS approval_logs_decision_check;
ALTER TABLE approval_logs ADD CONSTRAINT approval_logs_decision_check CHECK (
  decision IN ('approved', 'returned', 'rejected')
);

ALTER TABLE approval_logs DROP CONSTRAINT IF EXISTS approval_logs_reason_check;
ALTER TABLE approval_logs ADD CONSTRAINT approval_logs_reason_check CHECK (
  (decision = 'approved' AND reason IS NULL)
  OR (
    decision = 'returned'
    AND reason IS NOT NULL
    AND char_length(btrim(reason)) BETWEEN 1 AND 500
  )
  OR (decision = 'rejected' AND reason IS NULL)
);

ALTER TABLE approval_logs DROP CONSTRAINT IF EXISTS approval_logs_batch_check;
ALTER TABLE approval_logs ADD CONSTRAINT approval_logs_batch_check CHECK (
  (decision = 'approved' AND batch_id IS NOT NULL)
  OR (decision IN ('returned', 'rejected') AND batch_id IS NULL)
);

-- rejected 只用于通知单/联系单的即时审批，不扩大到每日记录/周报/月报。
ALTER TABLE approval_logs DROP CONSTRAINT IF EXISTS approval_logs_rejected_target_check;
ALTER TABLE approval_logs ADD CONSTRAINT approval_logs_rejected_target_check CHECK (
  decision <> 'rejected' OR target_type = 'notice_contact_form'
);

COMMIT;