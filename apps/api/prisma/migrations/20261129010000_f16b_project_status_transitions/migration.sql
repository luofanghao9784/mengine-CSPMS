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

-- ---------------------------------------------------------------------------
-- 新建项目 status 只能是 pending_approval；删除只能针对 closed
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION enforce_project_insert_status()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM 'pending_approval' THEN
    RAISE EXCEPTION 'projects: 新建项目状态必须是 pending_approval'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION enforce_project_delete_closed_only()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status IS DISTINCT FROM 'closed' THEN
    RAISE EXCEPTION 'projects: 只有已结束的项目可以删除'
      USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER projects_enforce_insert_status
  BEFORE INSERT ON projects
  FOR EACH ROW
  EXECUTE FUNCTION enforce_project_insert_status();

CREATE TRIGGER projects_enforce_delete_closed_only
  BEFORE DELETE ON projects
  FOR EACH ROW
  EXECUTE FUNCTION enforce_project_delete_closed_only();

-- ---------------------------------------------------------------------------
-- 项目成员：公司成员与用户均须为活跃状态方可担任有效岗位
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION validate_project_member()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  role_scope TEXT;
  bound_role_code TEXT;
  member_tenant UUID;
  member_kind TEXT;
  member_party_id UUID;
  member_is_active BOOLEAN;
  member_user_id UUID;
  user_is_active BOOLEAN;
  party_type TEXT;
  expected_ext_role TEXT;
BEGIN
  SELECT scope, code INTO role_scope, bound_role_code FROM roles WHERE id = NEW.role_id;
  IF role_scope IS DISTINCT FROM 'project' THEN
    RAISE EXCEPTION 'project_members: role_id 必须是 scope=project 的角色'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM project_position_role_allowed a
    WHERE a.position = NEW.position AND a.role_code = bound_role_code
  ) THEN
    RAISE EXCEPTION 'project_members: 岗位 % 不允许绑定角色 %', NEW.position, bound_role_code
      USING ERRCODE = '23514';
  END IF;

  SELECT tenant_id, kind, party_id, is_active, user_id
    INTO member_tenant, member_kind, member_party_id, member_is_active, member_user_id
  FROM tenant_members
  WHERE id = NEW.tenant_member_id
  FOR SHARE;

  SELECT scope INTO role_scope FROM roles WHERE id = NEW.role_id;
  IF member_tenant IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION 'project_members: tenant_member 与项目不属于同一租户'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.is_active IS TRUE THEN
    IF member_is_active IS NOT TRUE THEN
      RAISE EXCEPTION 'project_members: 公司成员已停用'
        USING ERRCODE = '23514';
    END IF;
    SELECT is_active INTO user_is_active FROM users WHERE id = member_user_id FOR SHARE;
    IF user_is_active IS NOT TRUE THEN
      RAISE EXCEPTION 'project_members: 用户已停用'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF member_kind = 'staff' THEN
    IF NEW.position = 'external' THEN
      RAISE EXCEPTION 'project_members: 内部员工不能使用 external 岗位'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.party_id IS NOT NULL THEN
      RAISE EXCEPTION 'project_members: 内部员工不应填写 party_id'
        USING ERRCODE = '23514';
    END IF;
  ELSIF member_kind = 'external' THEN
    IF NEW.position IS DISTINCT FROM 'external' THEN
      RAISE EXCEPTION 'project_members: 外部公司成员岗位必须是 external'
        USING ERRCODE = '23514';
    END IF;
    IF member_party_id IS NULL THEN
      RAISE EXCEPTION 'project_members: 外部公司成员缺少 party_id'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.party_id IS DISTINCT FROM member_party_id THEN
      RAISE EXCEPTION 'project_members: party_id 必须与公司成员 party_id 一致'
        USING ERRCODE = '23514';
    END IF;
    SELECT type INTO party_type FROM parties
      WHERE tenant_id = NEW.tenant_id AND id = NEW.party_id
      FOR SHARE;
    expected_ext_role := CASE party_type
      WHEN 'authority' THEN 'ext_authority'
      WHEN 'owner' THEN 'ext_owner'
      WHEN 'contractor' THEN 'ext_contractor'
      ELSE NULL
    END;
    IF expected_ext_role IS NULL OR bound_role_code IS DISTINCT FROM expected_ext_role THEN
      RAISE EXCEPTION 'project_members: 外部成员角色与参建单位类型不匹配'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'project_members: 公司成员 kind 非法'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

COMMIT;