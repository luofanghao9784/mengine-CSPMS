-- F-37：每日记录通用表。
--
-- 所有分组共用一张表：分组与子类型用受约束的代码列，子类型特有字段放在 content jsonb，
-- 由后端按子类型用 zod 严格校验。本任务只开放「施工情况」「巡视检查」两个分组；
-- 其余分组待接入时再补校验与迁移，不提前放开 group_code。
--
-- 状态口径与 F-38 监理周报、F-39 总监审批统一：
--   draft 暂存、submitted 待审批、approved 已通过、returned 已退回。
-- 本任务只产生 draft / submitted；approved / returned 由 F-39 写入，
-- 因此 decided_at / decided_by_user_id / return_reason 先建好。

BEGIN;

CREATE TABLE daily_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  group_code TEXT NOT NULL,
  sub_type TEXT NOT NULL,
  record_date DATE NOT NULL,
  content JSONB NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  created_by_user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_at TIMESTAMPTZ,
  decided_at TIMESTAMPTZ,
  decided_by_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  return_reason TEXT,
  CONSTRAINT daily_records_group_sub_check CHECK (
    (group_code = 'construction' AND sub_type IN ('environment', 'progress', 'safety'))
    OR (group_code = 'inspection' AND sub_type IN ('quality', 'safety'))
  ),
  CONSTRAINT daily_records_status_check CHECK (
    status IN ('draft', 'submitted', 'approved', 'returned')
  ),
  CONSTRAINT daily_records_content_object_check CHECK (jsonb_typeof(content) = 'object'),
  CONSTRAINT daily_records_summary_length_check CHECK (char_length(summary) <= 120),
  CONSTRAINT daily_records_return_reason_length_check CHECK (
    return_reason IS NULL OR char_length(return_reason) <= 500
  ),
  CONSTRAINT daily_records_project_fkey
    FOREIGN KEY (tenant_id, project_id)
    REFERENCES projects (tenant_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX daily_records_tenant_id_id_key ON daily_records (tenant_id, id);

CREATE INDEX daily_records_project_group_date_idx
  ON daily_records (tenant_id, project_id, group_code, record_date DESC);

CREATE TRIGGER daily_records_set_updated_at
  BEFORE UPDATE ON daily_records
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

COMMIT;