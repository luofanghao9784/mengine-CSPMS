-- F-16a：项目、参建单位、项目成员与项目级目录种子。

BEGIN;

-- ---------------------------------------------------------------------------
-- 岗位 → 允许绑定的项目角色（防权限提升）
-- ---------------------------------------------------------------------------
CREATE TABLE project_position_role_allowed (
  position TEXT NOT NULL,
  role_code TEXT NOT NULL REFERENCES roles (code),
  PRIMARY KEY (position, role_code),
  CONSTRAINT project_position_role_allowed_position_check CHECK (
    position IN (
      'chief_supervisor', 'prof_supervisor', 'safety_supervisor', 'inspector', 'external'
    )
  )
);

-- ---------------------------------------------------------------------------
-- validate_project_member：岗位/种类、party 一致性、角色绑定、外部单位在本项目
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

  SELECT tenant_id, kind, party_id
    INTO member_tenant, member_kind, member_party_id
  FROM tenant_members
  WHERE id = NEW.tenant_member_id
  FOR SHARE;

  SELECT scope INTO role_scope FROM roles WHERE id = NEW.role_id;
  IF member_tenant IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION 'project_members: tenant_member 与项目不属于同一租户'
      USING ERRCODE = '23514';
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

-- ---------------------------------------------------------------------------
-- 已加入项目的公司成员不得修改 kind / party_id
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION prevent_tenant_member_identity_change()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (OLD.kind IS DISTINCT FROM NEW.kind OR OLD.party_id IS DISTINCT FROM NEW.party_id) THEN
      IF EXISTS (
        SELECT 1 FROM project_members pm WHERE pm.tenant_member_id = NEW.id
      ) THEN
        RAISE EXCEPTION 'tenant_members: 已加入项目后不能修改 kind 或 party_id'
          USING ERRCODE = '23514';
      END IF;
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

-- prevent_party_type_change 在 project_members 表创建后挂载（见下文）

-- tenant_members.party_id 外键（F-15a 预留列）
ALTER TABLE tenant_members
  ADD CONSTRAINT tenant_members_party_fkey
  FOREIGN KEY (tenant_id, party_id) REFERENCES parties (tenant_id, id)
  ON DELETE RESTRICT;

CREATE UNIQUE INDEX tenant_members_tenant_id_id_key ON tenant_members (tenant_id, id);

CREATE TRIGGER tenant_members_project_identity_lock
  BEFORE UPDATE ON tenant_members
  FOR EACH ROW
  EXECUTE FUNCTION prevent_tenant_member_identity_change();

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
  CONSTRAINT project_members_project_party_fkey
    FOREIGN KEY (tenant_id, project_id, party_id)
    REFERENCES project_parties (tenant_id, project_id, party_id) ON DELETE RESTRICT,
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

CREATE OR REPLACE FUNCTION prevent_party_type_change()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.type IS DISTINCT FROM NEW.type THEN
    IF EXISTS (
      SELECT 1 FROM project_members pm
      WHERE pm.tenant_id = NEW.tenant_id AND pm.party_id = NEW.id
      FOR SHARE
    ) THEN
      RAISE EXCEPTION 'parties: 已有项目成员引用时不能修改 type'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER parties_prevent_type_change
  BEFORE UPDATE ON parties
  FOR EACH ROW
  EXECUTE FUNCTION prevent_party_type_change();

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

-- 岗位 → 允许角色（依赖上文的 roles 种子）
INSERT INTO project_position_role_allowed (position, role_code) VALUES
  ('chief_supervisor', 'chief'),
  ('prof_supervisor', 'prof_supervisor'),
  ('safety_supervisor', 'safety_supervisor'),
  ('inspector', 'inspector'),
  ('external', 'ext_authority'),
  ('external', 'ext_owner'),
  ('external', 'ext_contractor');

COMMIT;