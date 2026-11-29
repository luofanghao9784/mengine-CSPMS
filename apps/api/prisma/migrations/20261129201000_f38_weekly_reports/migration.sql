-- F-38：监理周报表（状态口径与 F-37 每日记录、F-39 总监审批统一）。
-- 不写死角色名：表权限依赖建库时的默认授权。

BEGIN;

CREATE TABLE IF NOT EXISTS weekly_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  progress_completed TEXT,
  progress_next_week TEXT,
  progress_comparison TEXT,
  construction_safety_review TEXT,
  progress_quality_control TEXT,
  safety_supervision TEXT,
  issue_progress TEXT,
  issue_quality TEXT,
  issue_safety TEXT,
  issue_payment TEXT,
  issue_contract TEXT,
  supervision_focus TEXT,
  internal_management TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  created_by_user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_at TIMESTAMPTZ,
  decided_at TIMESTAMPTZ,
  decided_by_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  return_reason TEXT,
  CONSTRAINT weekly_reports_project_fkey
    FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT weekly_reports_status_check CHECK (
    status IN ('draft', 'submitted', 'approved', 'returned')
  ),
  CONSTRAINT weekly_reports_period_check CHECK (
    period_end >= period_start AND period_end - period_start <= 6
  ),
  CONSTRAINT weekly_reports_progress_completed_length_check CHECK (
    progress_completed IS NULL OR char_length(progress_completed) <= 2000
  ),
  CONSTRAINT weekly_reports_progress_next_week_length_check CHECK (
    progress_next_week IS NULL OR char_length(progress_next_week) <= 2000
  ),
  CONSTRAINT weekly_reports_progress_comparison_length_check CHECK (
    progress_comparison IS NULL OR char_length(progress_comparison) <= 2000
  ),
  CONSTRAINT weekly_reports_construction_safety_review_length_check CHECK (
    construction_safety_review IS NULL OR char_length(construction_safety_review) <= 2000
  ),
  CONSTRAINT weekly_reports_progress_quality_control_length_check CHECK (
    progress_quality_control IS NULL OR char_length(progress_quality_control) <= 2000
  ),
  CONSTRAINT weekly_reports_safety_supervision_length_check CHECK (
    safety_supervision IS NULL OR char_length(safety_supervision) <= 2000
  ),
  CONSTRAINT weekly_reports_issue_progress_length_check CHECK (
    issue_progress IS NULL OR char_length(issue_progress) <= 2000
  ),
  CONSTRAINT weekly_reports_issue_quality_length_check CHECK (
    issue_quality IS NULL OR char_length(issue_quality) <= 2000
  ),
  CONSTRAINT weekly_reports_issue_safety_length_check CHECK (
    issue_safety IS NULL OR char_length(issue_safety) <= 2000
  ),
  CONSTRAINT weekly_reports_issue_payment_length_check CHECK (
    issue_payment IS NULL OR char_length(issue_payment) <= 2000
  ),
  CONSTRAINT weekly_reports_issue_contract_length_check CHECK (
    issue_contract IS NULL OR char_length(issue_contract) <= 2000
  ),
  CONSTRAINT weekly_reports_supervision_focus_length_check CHECK (
    supervision_focus IS NULL OR char_length(supervision_focus) <= 2000
  ),
  CONSTRAINT weekly_reports_internal_management_length_check CHECK (
    internal_management IS NULL OR char_length(internal_management) <= 2000
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS weekly_reports_tenant_id_id_key
  ON weekly_reports (tenant_id, id);

CREATE UNIQUE INDEX IF NOT EXISTS weekly_reports_tenant_project_period_key
  ON weekly_reports (tenant_id, project_id, period_start);

CREATE INDEX IF NOT EXISTS weekly_reports_tenant_project_period_idx
  ON weekly_reports (tenant_id, project_id, period_start DESC, period_end);

DROP TRIGGER IF EXISTS weekly_reports_set_updated_at ON weekly_reports;
CREATE TRIGGER weekly_reports_set_updated_at
  BEFORE UPDATE ON weekly_reports
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

COMMIT;