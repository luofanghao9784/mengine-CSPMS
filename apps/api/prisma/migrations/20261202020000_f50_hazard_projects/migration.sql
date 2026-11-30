-- F-50：危大工程管理。
--
-- hazard_projects 保存立达「危大管理」记录；类别 0～7 与状态 0～2 加 CHECK。
-- hazard_attachments 关联资料域 document_files，附件归档到 F-48 的立达目录；
-- 上传项见 apps/api/src/data/hazard-upload-items.ts。
-- 迁移可重复执行（表/索引不存在才建），不写死任何角色名，表权限依赖建库时的默认授权。

BEGIN;

CREATE TABLE IF NOT EXISTS hazard_projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  category INTEGER NOT NULL,
  content TEXT NOT NULL,
  part TEXT NOT NULL,
  is_super_danger BOOLEAN NOT NULL,
  description TEXT,
  construction_plan_name TEXT,
  approval_unit TEXT,
  approval_time DATE,
  reviewer TEXT,
  audit_conclusion TEXT,
  argument_situation TEXT,
  review_status TEXT,
  declaration_date DATE NOT NULL,
  is_pass BOOLEAN,
  passing_time DATE,
  status INTEGER NOT NULL DEFAULT 0,
  created_by_user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT hazard_projects_category_check CHECK (category BETWEEN 0 AND 7),
  CONSTRAINT hazard_projects_status_check CHECK (status IN (0, 1, 2)),
  CONSTRAINT hazard_projects_part_check CHECK (char_length(part) BETWEEN 1 AND 200),
  CONSTRAINT hazard_projects_content_check CHECK (char_length(content) BETWEEN 1 AND 1000),
  CONSTRAINT hazard_projects_project_fkey
    FOREIGN KEY (tenant_id, project_id)
    REFERENCES projects (tenant_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS hazard_projects_tenant_project_id_key
  ON hazard_projects (tenant_id, project_id, id);

CREATE INDEX IF NOT EXISTS hazard_projects_project_created_idx
  ON hazard_projects (tenant_id, project_id, created_at DESC, id);

CREATE TABLE IF NOT EXISTS hazard_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  project_id UUID NOT NULL,
  hazard_id UUID NOT NULL,
  document_file_id UUID NOT NULL REFERENCES document_files (id) ON DELETE CASCADE,
  upload_item TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT hazard_attachments_upload_item_check CHECK (
    upload_item IN (
      'construction_plan',
      'supervision_implementation_rules',
      'supervision_review_comments',
      'super_danger_review_conclusion',
      'expert_review'
    )
  ),
  CONSTRAINT hazard_attachments_hazard_fkey
    FOREIGN KEY (tenant_id, project_id, hazard_id)
    REFERENCES hazard_projects (tenant_id, project_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS hazard_attachments_hazard_upload_item_key
  ON hazard_attachments (hazard_id, upload_item);

CREATE INDEX IF NOT EXISTS hazard_attachments_hazard_idx
  ON hazard_attachments (tenant_id, project_id, hazard_id);

DROP TRIGGER IF EXISTS hazard_projects_set_updated_at ON hazard_projects;
CREATE TRIGGER hazard_projects_set_updated_at
  BEFORE UPDATE ON hazard_projects
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

COMMIT;