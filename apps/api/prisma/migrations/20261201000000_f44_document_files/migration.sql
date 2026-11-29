-- F-44：资料域统一文件表。
--
-- 本任务只写 scope_kind = 'project'；'tenant' 预留给下一批公司知识库/规范查询
-- （架构方案决策 M：知识库统一为一个资料域）。
-- 服务器存储路径只由服务端生成，用户文件名只存库、不进路径。
-- 迁移可重复执行（表不存在才建），不写死任何角色名，表权限依赖建库时的默认授权。

BEGIN;

CREATE TABLE IF NOT EXISTS document_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  scope_kind TEXT NOT NULL DEFAULT 'project',
  project_id UUID,
  folder_code TEXT NOT NULL,
  file_name TEXT NOT NULL,
  original_name TEXT NOT NULL,
  extension TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL,
  sha256 TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  publication TEXT NOT NULL,
  keywords TEXT[] NOT NULL DEFAULT '{}',
  uploaded_by_user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  download_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT document_files_scope_kind_check CHECK (scope_kind IN ('project', 'tenant')),
  CONSTRAINT document_files_project_scope_check CHECK (
    (scope_kind = 'project' AND project_id IS NOT NULL)
    OR (scope_kind = 'tenant' AND project_id IS NULL)
  ),
  CONSTRAINT document_files_folder_code_check CHECK (char_length(folder_code) <= 64),
  CONSTRAINT document_files_file_name_check CHECK (char_length(file_name) BETWEEN 1 AND 120),
  CONSTRAINT document_files_original_name_check CHECK (char_length(original_name) BETWEEN 1 AND 255),
  CONSTRAINT document_files_extension_check CHECK (extension IN ('rar', 'zip', 'doc', 'docx', 'pdf', 'jpg')),
  CONSTRAINT document_files_size_check CHECK (size_bytes > 0),
  CONSTRAINT document_files_sha256_check CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT document_files_publication_check CHECK (publication IN ('public', 'internal')),
  CONSTRAINT document_files_download_count_check CHECK (download_count >= 0),
  CONSTRAINT document_files_project_fkey
    FOREIGN KEY (tenant_id, project_id)
    REFERENCES projects (tenant_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS document_files_tenant_id_id_key
  ON document_files (tenant_id, id);

CREATE INDEX IF NOT EXISTS document_files_project_folder_created_idx
  ON document_files (tenant_id, project_id, folder_code, created_at DESC);

DROP TRIGGER IF EXISTS document_files_set_updated_at ON document_files;
CREATE TRIGGER document_files_set_updated_at
  BEFORE UPDATE ON document_files
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

COMMIT;