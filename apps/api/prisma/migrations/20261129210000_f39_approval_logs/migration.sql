-- F-39：总监审批日志。
--
-- 只追加，不提供修改/删除接口。target_id 不加外键：被审批对象理论上只能删除 draft，
-- 若对象后来消失，日志仍保留并在列表里显示「对象已删除」。
-- 不写死角色名：表权限依赖建库时的默认授权。

BEGIN;

CREATE TABLE IF NOT EXISTS approval_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  target_type TEXT NOT NULL,
  target_id UUID NOT NULL,
  decision TEXT NOT NULL,
  reason TEXT,
  decided_by_user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  batch_id UUID,
  CONSTRAINT approval_logs_project_fkey
    FOREIGN KEY (tenant_id, project_id)
    REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT approval_logs_target_type_check CHECK (
    target_type IN ('daily_record', 'weekly_report')
  ),
  CONSTRAINT approval_logs_decision_check CHECK (
    decision IN ('approved', 'returned')
  ),
  CONSTRAINT approval_logs_reason_check CHECK (
    (decision = 'approved' AND reason IS NULL)
    OR (
      decision = 'returned'
      AND reason IS NOT NULL
      AND char_length(btrim(reason)) BETWEEN 1 AND 500
    )
  ),
  CONSTRAINT approval_logs_batch_check CHECK (
    (decision = 'approved' AND batch_id IS NOT NULL)
    OR (decision = 'returned' AND batch_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS approval_logs_project_decided_idx
  ON approval_logs (tenant_id, project_id, decided_at DESC);

COMMIT;