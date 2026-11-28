-- F-15a：租户、用户、公司成员、角色与权限点（公司级目录种子）。
--
-- updated_at：由触发器 set_updated_at() 在 UPDATE 时维护（应用层本任务无仓储，选触发器保证库内一致）。
-- role_permissions 与角色的 scope 一致：BEFORE INSERT/UPDATE 触发器校验 roles.scope = permissions.scope
--   （未采用复合外键是因为 role_permissions 不冗余 scope 列，且 permissions.code 已全局唯一）。
-- 每租户主管理员「至少一个」由 F-15b 开租户命令保证；本迁移仅「最多一个」部分唯一索引。
-- tenant_members.party_id 外键在 F-16a 建 parties 时补全。

-- ---------------------------------------------------------------------------
-- 通用：updated_at 维护
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- role_permissions：角色 scope 与权限点 scope 必须一致
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION check_role_permission_scope()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  role_scope TEXT;
  perm_scope TEXT;
BEGIN
  SELECT scope INTO role_scope FROM roles WHERE id = NEW.role_id;
  SELECT scope INTO perm_scope FROM permissions WHERE code = NEW.permission_code;

  IF role_scope IS NULL THEN
    RAISE EXCEPTION 'role_permissions: 角色 % 不存在', NEW.role_id
      USING ERRCODE = '23503';
  END IF;
  IF perm_scope IS NULL THEN
    RAISE EXCEPTION 'role_permissions: 权限点 % 不存在', NEW.permission_code
      USING ERRCODE = '23503';
  END IF;
  IF role_scope <> perm_scope THEN
    RAISE EXCEPTION 'role_permissions: 角色 scope（%）与权限点 scope（%）不一致', role_scope, perm_scope
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- tenant_members：成员种类与角色/主管理员约束（Prisma 无法表达的 CHECK，用触发器）
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION validate_tenant_member()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  role_code TEXT;
  role_scope TEXT;
BEGIN
  IF NEW.kind = 'staff' THEN
    IF NEW.role_id IS NULL THEN
      RAISE EXCEPTION 'tenant_members: kind=staff 时 role_id 必填'
        USING ERRCODE = '23514';
    END IF;
    SELECT code, scope INTO role_code, role_scope FROM roles WHERE id = NEW.role_id;
    IF role_scope IS DISTINCT FROM 'tenant' THEN
      RAISE EXCEPTION 'tenant_members: staff 只能绑定 scope=tenant 的角色'
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.kind = 'external' THEN
    IF NEW.role_id IS NOT NULL THEN
      RAISE EXCEPTION 'tenant_members: kind=external 时 role_id 必须为空'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.party_id IS NULL THEN
      RAISE EXCEPTION 'tenant_members: kind=external 时 party_id 必填'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.is_owner IS TRUE THEN
      RAISE EXCEPTION 'tenant_members: 外部联系人不能为主管理员'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'tenant_members: kind 非法值 %', NEW.kind
      USING ERRCODE = '23514';
  END IF;

  IF NEW.is_owner IS TRUE THEN
    SELECT code INTO role_code FROM roles WHERE id = NEW.role_id;
    IF role_code IS DISTINCT FROM 'company_admin' THEN
      RAISE EXCEPTION 'tenant_members: is_owner 为 true 时角色必须是 company_admin'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- 表：tenants
-- ---------------------------------------------------------------------------
CREATE TABLE tenants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER tenants_set_updated_at
  BEFORE UPDATE ON tenants
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 表：users
-- ---------------------------------------------------------------------------
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone TEXT NOT NULL,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_platform_admin BOOLEAN NOT NULL DEFAULT FALSE,
  token_version INTEGER NOT NULL DEFAULT 0,
  id_card_last6 TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT users_phone_key UNIQUE (phone),
  CONSTRAINT users_id_card_last6_len CHECK (
    id_card_last6 IS NULL OR char_length(id_card_last6) = 6
  )
);

CREATE TRIGGER users_set_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 表：permissions
-- ---------------------------------------------------------------------------
CREATE TABLE permissions (
  code TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  description TEXT NOT NULL,
  CONSTRAINT permissions_scope_check CHECK (scope IN ('tenant', 'project'))
);

-- 支持 (code, scope) 复合引用（role_permissions 触发器校验用；code 已唯一）
CREATE UNIQUE INDEX permissions_code_scope_key ON permissions (code, scope);

-- ---------------------------------------------------------------------------
-- 表：roles
-- ---------------------------------------------------------------------------
CREATE TABLE roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  scope TEXT NOT NULL,
  name TEXT NOT NULL,
  is_system BOOLEAN NOT NULL DEFAULT TRUE,
  CONSTRAINT roles_code_key UNIQUE (code),
  CONSTRAINT roles_scope_check CHECK (scope IN ('tenant', 'project'))
);

-- ---------------------------------------------------------------------------
-- 表：role_permissions
-- ---------------------------------------------------------------------------
CREATE TABLE role_permissions (
  role_id UUID NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
  permission_code TEXT NOT NULL REFERENCES permissions (code) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_code)
);

CREATE TRIGGER role_permissions_scope_check
  BEFORE INSERT OR UPDATE ON role_permissions
  FOR EACH ROW
  EXECUTE FUNCTION check_role_permission_scope();

-- ---------------------------------------------------------------------------
-- 表：tenant_members（party_id 外键 F-16a 补）
-- ---------------------------------------------------------------------------
CREATE TABLE tenant_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  role_id UUID REFERENCES roles (id),
  is_owner BOOLEAN NOT NULL DEFAULT FALSE,
  party_id UUID,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT tenant_members_tenant_user_key UNIQUE (tenant_id, user_id),
  CONSTRAINT tenant_members_kind_check CHECK (kind IN ('staff', 'external'))
);

-- 每租户最多一个主管理员（至少一个由 F-15b 保证）
CREATE UNIQUE INDEX tenant_members_one_owner_per_tenant
  ON tenant_members (tenant_id)
  WHERE is_owner = TRUE;

CREATE TRIGGER tenant_members_validate
  BEFORE INSERT OR UPDATE ON tenant_members
  FOR EACH ROW
  EXECUTE FUNCTION validate_tenant_member();

CREATE TRIGGER tenant_members_set_updated_at
  BEFORE UPDATE ON tenant_members
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 种子：公司级权限点（与 @mengine/shared access-catalog 一致）
-- ---------------------------------------------------------------------------
INSERT INTO permissions (code, scope, description) VALUES
  ('company.overview.view', 'tenant', '查看公司监理总览（演示）'),
  ('company.project.view', 'tenant', '查看项目列表（演示）'),
  ('company.project.manage', 'tenant', '管理项目（演示）'),
  ('company.project.delete', 'tenant', '删除已结束项目（演示）'),
  ('company.member.view', 'tenant', '查看公司成员（演示）'),
  ('company.member.manage', 'tenant', '管理公司成员（演示）'),
  ('company.party.view', 'tenant', '查看参建单位（演示）'),
  ('company.party.manage', 'tenant', '管理参建单位（演示）'),
  ('company.worker.view', 'tenant', '查看施工人员花名册（演示）'),
  ('company.worker.manage', 'tenant', '管理施工人员花名册（演示）'),
  ('company.knowledge.view', 'tenant', '查看公司知识库（演示）'),
  ('company.knowledge.manage', 'tenant', '管理公司知识库（演示）'),
  ('project.approve', 'tenant', '项目立项审批（演示）'),
  ('project.close', 'tenant', '项目结束审批（演示）'),
  ('project.reopen', 'tenant', '已结束项目重新启动（演示）');

-- ---------------------------------------------------------------------------
-- 种子：公司内置角色（固定 id 便于 role_permissions 插入）
-- ---------------------------------------------------------------------------
INSERT INTO roles (id, code, scope, name, is_system) VALUES
  ('a0000001-0000-4000-8000-000000000001', 'company_admin', 'tenant', '公司管理员', TRUE),
  ('a0000001-0000-4000-8000-000000000002', 'company_special', 'tenant', '特殊用户', TRUE),
  ('a0000001-0000-4000-8000-000000000003', 'company_user', 'tenant', '普通用户', TRUE),
  ('a0000001-0000-4000-8000-000000000004', 'company_readonly', 'tenant', '只读用户', TRUE);

-- company_admin → 全部 15 个公司级权限点
INSERT INTO role_permissions (role_id, permission_code)
SELECT 'a0000001-0000-4000-8000-000000000001', code
FROM permissions
WHERE scope = 'tenant';

-- company_special / company_user / company_readonly → 基础三权限
INSERT INTO role_permissions (role_id, permission_code) VALUES
  ('a0000001-0000-4000-8000-000000000002', 'company.overview.view'),
  ('a0000001-0000-4000-8000-000000000002', 'company.project.view'),
  ('a0000001-0000-4000-8000-000000000002', 'company.knowledge.view'),
  ('a0000001-0000-4000-8000-000000000003', 'company.overview.view'),
  ('a0000001-0000-4000-8000-000000000003', 'company.project.view'),
  ('a0000001-0000-4000-8000-000000000003', 'company.knowledge.view'),
  ('a0000001-0000-4000-8000-000000000004', 'company.overview.view'),
  ('a0000001-0000-4000-8000-000000000004', 'company.project.view'),
  ('a0000001-0000-4000-8000-000000000004', 'company.knowledge.view');