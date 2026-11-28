-- F-16b：项目状态转换表、流转事件与 projects.status 更新触发器兜底。

BEGIN;

-- ---------------------------------------------------------------------------
-- project_status_transitions：合法转换与所需公司级权限点
-- ---------------------------------------------------------------------------
CREATE TABLE project_status_transitions (
  from_status TEXT NOT NULL,
  to_status TEXT NOT NULL,
  permission_code TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'tenant',
  PRIMARY KEY (from_status, to_status),
  CONSTRAINT project_status_transitions_from_check CHECK (
    from_status IN (
      'pending_approval', 'negotiating', 'in_progress', 'closing', 'closed'
    )
  ),
  CONSTRAINT project_status_transitions_to_check CHECK (
    to_status IN (
      'pending_approval', 'negotiating', 'in_progress', 'closing', 'closed'
    )
  ),
  CONSTRAINT project_status_transitions_scope_check CHECK (scope = 'tenant'),
  CONSTRAINT project_status_transitions_permission_fkey
    FOREIGN KEY (permission_code, scope)
    REFERENCES permissions (code, scope)
);

INSERT INTO project_status_transitions (from_status, to_status, permission_code, scope) VALUES
  ('pending_approval', 'negotiating', 'project.approve', 'tenant'),
  ('negotiating', 'in_progress', 'project.approve', 'tenant'),
  ('in_progress', 'closing', 'company.project.manage', 'tenant'),
  ('closing', 'closed', 'project.close', 'tenant'),
  ('closing', 'in_progress', 'project.close', 'tenant'),
  ('closed', 'pending_approval', 'project.reopen', 'tenant');

-- ---------------------------------------------------------------------------
-- project_status_events：每次合法流转一条审计记录
-- ---------------------------------------------------------------------------
CREATE TABLE project_status_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  project_id UUID NOT NULL,
  from_status TEXT NOT NULL,
  to_status TEXT NOT NULL,
  actor_member_id UUID NOT NULL,
  reason TEXT,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT project_status_events_reason_len CHECK (
    reason IS NULL OR char_length(reason) <= 500
  ),
  CONSTRAINT project_status_events_from_check CHECK (
    from_status IN (
      'pending_approval', 'negotiating', 'in_progress', 'closing', 'closed'
    )
  ),
  CONSTRAINT project_status_events_to_check CHECK (
    to_status IN (
      'pending_approval', 'negotiating', 'in_progress', 'closing', 'closed'
    )
  ),
  CONSTRAINT project_status_events_project_fkey
    FOREIGN KEY (tenant_id, project_id)
    REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT project_status_events_actor_fkey
    FOREIGN KEY (tenant_id, actor_member_id)
    REFERENCES tenant_members (tenant_id, id)
);

CREATE INDEX project_status_events_project_idx
  ON project_status_events (tenant_id, project_id, at DESC);

-- ---------------------------------------------------------------------------
-- 数据库层：仅允许转换表中的 status 变更（不变更可放行）
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION enforce_project_status_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status THEN
    IF NOT EXISTS (
      SELECT 1 FROM project_status_transitions t
      WHERE t.from_status = OLD.status AND t.to_status = NEW.status
    ) THEN
      RAISE EXCEPTION 'projects: 不允许的状态转换 % -> %', OLD.status, NEW.status
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER projects_enforce_status_transition
  BEFORE UPDATE ON projects
  FOR EACH ROW
  EXECUTE FUNCTION enforce_project_status_transition();

COMMIT;