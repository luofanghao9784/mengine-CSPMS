-- F-16a：项目、参建单位、项目成员与项目级目录种子。

-- ---------------------------------------------------------------------------
-- validate_project_member：岗位、角色 scope、外部 party、公司角色拒绝
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION validate_project_member()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  role_scope TEXT;
  member_tenant UUID;
  member_kind TEXT;
  party_in_project BOOLEAN;
BEGIN
  SELECT scope INTO role_scope FROM roles WHERE id = NEW.role_id;
  IF role_scope IS DISTINCT FROM 'project' THEN
    RAISE EXCEPTION 'project_members: role_id 必须是 scope=project 的角色'
      USING ERRCODE = '23514';
  END IF;

  SELECT tenant_id, kind INTO member_tenant, member_kind
  FROM tenant_members WHERE id = NEW.tenant_member_id;
  IF member_tenant IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION 'project_members: tenant_member 与项目不属于同一租户'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.position = 'external' OR member_kind = 'external' THEN
    IF NEW.party_id IS NULL THEN
      RAISE EXCEPTION 'project_members: 外部成员 party_id 必填'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.position IS DISTINCT FROM 'external' THEN
      RAISE EXCEPTION 'project_members: 外部公司成员岗位必须是 external'
        USING ERRCODE = '23514';
    END IF;
    SELECT EXISTS (
      SELECT 1 FROM project_parties pp
      WHERE pp.tenant_id = NEW.tenant_id
        AND pp.project_id = NEW.project_id
        AND pp.party_id = NEW.party_id
    ) INTO party_in_project;
    IF NOT party_in_project THEN
      RAISE EXCEPTION 'project_members: 外部成员所在单位未加入本项目'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.party_id IS NOT NULL THEN
      RAISE EXCEPTION 'project_members: 内部员工不应填写 party_id'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.position NOT IN (
      'chief_supervisor', 'prof_supervisor', 'safety_supervisor', 'inspector'
    ) THEN
      RAISE EXCEPTION 'project_members: 内部员工岗位非法 %', NEW.position
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- parties
-- ---------------------------------------------------------------------------
CREATE TABLE parties (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  credit_code TEXT,
  region TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT parties_type_check CHECK (type IN ('authority', 'owner', 'contractor'))
);

CREATE UNIQUE INDEX parties_tenant_id_id_key ON parties (tenant_id, id);

CREATE TRIGGER parties_set_updated_at
  BEFORE UPDATE ON parties
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- tenant_members.party_id 外键（F-15a 预留列）
ALTER TABLE tenant_members
  ADD CONSTRAINT tenant_members_party_fkey
  FOREIGN KEY (tenant_id, party_id) REFERENCES parties (tenant_id, id)
  ON DELETE RESTRICT;

CREATE UNIQUE INDEX tenant_members_tenant_id_id_key ON tenant_members (tenant_id, id);

-- ---------------------------------------------------------------------------
-- projects
-- ---------------------------------------------------------------------------
CREATE TABLE projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_approval',
  start_date DATE NOT NULL,
  end_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT projects_tenant_code_key UNIQUE (tenant_id, code),
  CONSTRAINT projects_status_check CHECK (
    status IN ('pending_approval', 'negotiating', 'in_progress', 'closing', 'closed')
  ),
  CONSTRAINT projects_date_range_check CHECK (
    end_date IS NULL OR end_date >= start_date
  )
);

CREATE UNIQUE INDEX projects_tenant_id_id_key ON projects (tenant_id, id);

CREATE TRIGGER projects_set_updated_at
  BEFORE UPDATE ON projects
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- project_parties
-- ---------------------------------------------------------------------------
CREATE TABLE project_parties (
  tenant_id UUID NOT NULL,
  project_id UUID NOT NULL,
  party_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, project_id, party_id),
  CONSTRAINT project_parties_project_fkey
    FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT project_parties_party_fkey
    FOREIGN KEY (tenant_id, party_id) REFERENCES parties (tenant_id, id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- project_members
-- ---------------------------------------------------------------------------
CREATE TABLE project_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  project_id UUID NOT NULL,
  tenant_member_id UUID NOT NULL,
  position TEXT NOT NULL,
  role_id UUID NOT NULL REFERENCES roles (id),
  party_id UUID,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT project_members_project_member_key UNIQUE (project_id, tenant_member_id),
  CONSTRAINT project_members_project_fkey
    FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT project_members_tenant_member_fkey
    FOREIGN KEY (tenant_id, tenant_member_id) REFERENCES tenant_members (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT project_members_party_fkey
    FOREIGN KEY (tenant_id, party_id) REFERENCES parties (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT project_members_position_check CHECK (
    position IN (
      'chief_supervisor', 'prof_supervisor', 'safety_supervisor', 'inspector', 'external'
    )
  )
);

CREATE UNIQUE INDEX project_members_one_chief_per_project
  ON project_members (tenant_id, project_id)
  WHERE position = 'chief_supervisor' AND is_active = TRUE;

CREATE TRIGGER project_members_validate
  BEFORE INSERT OR UPDATE ON project_members
  FOR EACH ROW
  EXECUTE FUNCTION validate_project_member();

CREATE TRIGGER project_members_set_updated_at
  BEFORE UPDATE ON project_members
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE INDEX project_members_tenant_member_idx ON project_members (tenant_id, tenant_member_id);

-- ---------------------------------------------------------------------------
-- 种子：项目级权限点（与 @mengine/shared access-catalog 一致）
-- ---------------------------------------------------------------------------
INSERT INTO permissions (code, scope, description) VALUES
  ('project.home.view', 'project', '查看项目首页（演示）'),
  ('project.record.view', 'project', '查看每日记录（演示）'),
  ('project.record.create', 'project', '创建每日记录（演示）'),
  ('project.record.update_own', 'project', '修改本人每日记录（演示）'),
  ('project.record.update_any', 'project', '修改任意每日记录（演示）'),
  ('project.approval.view', 'project', '查看总监审批（演示）'),
  ('project.approval.decide', 'project', '总监审批决策（演示）'),
  ('project.hazard.view', 'project', '查看危大工程（演示）'),
  ('project.hazard.manage', 'project', '管理危大工程（演示）'),
  ('project.event.view', 'project', '查看事件提醒（演示）'),
  ('project.event.manage', 'project', '管理事件提醒（演示）'),
  ('project.archive.view', 'project', '查看资料归档（演示）'),
  ('project.archive.upload', 'project', '上传归档资料（演示）'),
  ('project.search.use', 'project', '使用全域搜索（演示）'),
  ('project.ledger.view', 'project', '查看台账（演示）'),
  ('project.standard.view', 'project', '查看规范查询（演示）');

-- ---------------------------------------------------------------------------
-- 种子：项目内置角色（固定 id 便于 role_permissions 插入）
-- ---------------------------------------------------------------------------
INSERT INTO roles (id, code, scope, name, is_system) VALUES
  ('b0000001-0000-4000-8000-000000000001', 'chief', 'project', '总监', TRUE),
  ('b0000001-0000-4000-8000-000000000002', 'prof_supervisor', 'project', '专业监理工程师', TRUE),
  ('b0000001-0000-4000-8000-000000000003', 'safety_supervisor', 'project', '安全监理工程师', TRUE),
  ('b0000001-0000-4000-8000-000000000004', 'inspector', 'project', '监理员', TRUE),
  ('b0000001-0000-4000-8000-000000000005', 'ext_authority', 'project', '主管部门', TRUE),
  ('b0000001-0000-4000-8000-000000000006', 'ext_owner', 'project', '建设单位', TRUE),
  ('b0000001-0000-4000-8000-000000000007', 'ext_contractor', 'project', '施工单位', TRUE);

-- chief → 全部 16 个项目级权限点
INSERT INTO role_permissions (role_id, permission_code, scope)
SELECT 'b0000001-0000-4000-8000-000000000001', code, 'project'
FROM permissions
WHERE scope = 'project';

-- prof_supervisor / safety_supervisor：去掉审批与 update_any
INSERT INTO role_permissions (role_id, permission_code, scope)
SELECT r.id, p.code, 'project'
FROM roles r
CROSS JOIN permissions p
WHERE r.code IN ('prof_supervisor', 'safety_supervisor')
  AND p.scope = 'project'
  AND p.code NOT IN (
    'project.approval.view',
    'project.approval.decide',
    'project.record.update_any'
  );

-- inspector
INSERT INTO role_permissions (role_id, permission_code, scope) VALUES
  ('b0000001-0000-4000-8000-000000000004', 'project.home.view', 'project'),
  ('b0000001-0000-4000-8000-000000000004', 'project.record.view', 'project'),
  ('b0000001-0000-4000-8000-000000000004', 'project.record.create', 'project'),
  ('b0000001-0000-4000-8000-000000000004', 'project.record.update_own', 'project'),
  ('b0000001-0000-4000-8000-000000000004', 'project.hazard.view', 'project'),
  ('b0000001-0000-4000-8000-000000000004', 'project.event.view', 'project'),
  ('b0000001-0000-4000-8000-000000000004', 'project.event.manage', 'project'),
  ('b0000001-0000-4000-8000-000000000004', 'project.archive.view', 'project'),
  ('b0000001-0000-4000-8000-000000000004', 'project.archive.upload', 'project'),
  ('b0000001-0000-4000-8000-000000000004', 'project.search.use', 'project'),
  ('b0000001-0000-4000-8000-000000000004', 'project.ledger.view', 'project'),
  ('b0000001-0000-4000-8000-000000000004', 'project.standard.view', 'project');

-- ext_authority / ext_owner
INSERT INTO role_permissions (role_id, permission_code, scope) VALUES
  ('b0000001-0000-4000-8000-000000000005', 'project.home.view', 'project'),
  ('b0000001-0000-4000-8000-000000000005', 'project.archive.view', 'project'),
  ('b0000001-0000-4000-8000-000000000005', 'project.event.view', 'project'),
  ('b0000001-0000-4000-8000-000000000006', 'project.home.view', 'project'),
  ('b0000001-0000-4000-8000-000000000006', 'project.archive.view', 'project'),
  ('b0000001-0000-4000-8000-000000000006', 'project.event.view', 'project');

-- ext_contractor
INSERT INTO role_permissions (role_id, permission_code, scope) VALUES
  ('b0000001-0000-4000-8000-000000000007', 'project.home.view', 'project');