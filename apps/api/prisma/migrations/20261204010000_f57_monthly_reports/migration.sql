-- F-57：监理月报表（状态口径与周报、每日记录、总监审批统一）。
-- 14 个正文列沿用立达字段名；期间跨度不限（立达对跨度无限制），只要求结束不早于开始。
-- 不写死角色名：表权限依赖建库时的默认授权。

BEGIN;

CREATE TABLE IF NOT EXISTS monthly_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  finished_progress TEXT,
  next_month_plan_progress TEXT,
  progress_comparison TEXT,
  safety_management_review TEXT,
  progress_control_work TEXT,
  quality_control_work TEXT,
  safety_supervision_work TEXT,
  progress_control_problem TEXT,
  quality_control_problem TEXT,
  safety_management_problem TEXT,
  measurement_payment_problem TEXT,
  contract_management_problem TEXT,
  supervision_emphasis TEXT,
  internal_management_emphasis TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  created_by_user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_at TIMESTAMPTZ,
  decided_at TIMESTAMPTZ,
  decided_by_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  return_reason TEXT,
  CONSTRAINT monthly_reports_project_fkey
    FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT monthly_reports_status_check CHECK (
    status IN ('draft', 'submitted', 'approved', 'returned')
  ),
  CONSTRAINT monthly_reports_period_check CHECK (
    period_end >= period_start
  ),
  CONSTRAINT monthly_reports_finished_progress_length_check CHECK (
    finished_progress IS NULL OR char_length(finished_progress) <= 2000
  ),
  CONSTRAINT monthly_reports_next_month_plan_progress_length_check CHECK (
    next_month_plan_progress IS NULL OR char_length(next_month_plan_progress) <= 2000
  ),
  CONSTRAINT monthly_reports_progress_comparison_length_check CHECK (
    progress_comparison IS NULL OR char_length(progress_comparison) <= 2000
  ),
  CONSTRAINT monthly_reports_safety_management_review_length_check CHECK (
    safety_management_review IS NULL OR char_length(safety_management_review) <= 2000
  ),
  CONSTRAINT monthly_reports_progress_control_work_length_check CHECK (
    progress_control_work IS NULL OR char_length(progress_control_work) <= 2000
  ),
  CONSTRAINT monthly_reports_quality_control_work_length_check CHECK (
    quality_control_work IS NULL OR char_length(quality_control_work) <= 2000
  ),
  CONSTRAINT monthly_reports_safety_supervision_work_length_check CHECK (
    safety_supervision_work IS NULL OR char_length(safety_supervision_work) <= 2000
  ),
  CONSTRAINT monthly_reports_progress_control_problem_length_check CHECK (
    progress_control_problem IS NULL OR char_length(progress_control_problem) <= 2000
  ),
  CONSTRAINT monthly_reports_quality_control_problem_length_check CHECK (
    quality_control_problem IS NULL OR char_length(quality_control_problem) <= 2000
  ),
  CONSTRAINT monthly_reports_safety_management_problem_length_check CHECK (
    safety_management_problem IS NULL OR char_length(safety_management_problem) <= 2000
  ),
  CONSTRAINT monthly_reports_measurement_payment_problem_length_check CHECK (
    measurement_payment_problem IS NULL OR char_length(measurement_payment_problem) <= 2000
  ),
  CONSTRAINT monthly_reports_contract_management_problem_length_check CHECK (
    contract_management_problem IS NULL OR char_length(contract_management_problem) <= 2000
  ),
  CONSTRAINT monthly_reports_supervision_emphasis_length_check CHECK (
    supervision_emphasis IS NULL OR char_length(supervision_emphasis) <= 2000
  ),
  CONSTRAINT monthly_reports_internal_management_emphasis_length_check CHECK (
    internal_management_emphasis IS NULL OR char_length(internal_management_emphasis) <= 2000
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS monthly_reports_tenant_id_id_key
  ON monthly_reports (tenant_id, id);

CREATE UNIQUE INDEX IF NOT EXISTS monthly_reports_tenant_project_period_key
  ON monthly_reports (tenant_id, project_id, period_start);

CREATE INDEX IF NOT EXISTS monthly_reports_tenant_project_period_idx
  ON monthly_reports (tenant_id, project_id, period_start DESC, period_end);

DROP TRIGGER IF EXISTS monthly_reports_set_updated_at ON monthly_reports;
CREATE TRIGGER monthly_reports_set_updated_at
  BEFORE UPDATE ON monthly_reports
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- 总监审批对象类型新增 monthly_report；已有 daily_record / weekly_report 数据不受影响。
ALTER TABLE approval_logs DROP CONSTRAINT IF EXISTS approval_logs_target_type_check;
ALTER TABLE approval_logs ADD CONSTRAINT approval_logs_target_type_check CHECK (
  target_type IN ('daily_record', 'weekly_report', 'monthly_report')
);

COMMIT;