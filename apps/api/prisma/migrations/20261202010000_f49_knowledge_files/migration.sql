-- F-49：在公司知识库/项目「规范查询」复用统一资料域。
--
-- 既有 document_files 已按 F-44 预留 scope_kind = 'tenant'（project_id 为空），
-- 本迁移只补齐公司级文件需要的来源项目与知识库公开方式约束，不改项目文件行为。
-- 知识库公开方式独立取值 kb_normal / kb_internal / kb_public / kb_company，
-- 对应立达存储值 0/1/2/3，避免与项目的 public / internal 混用。
-- 迁移可重复执行（IF NOT EXISTS / 先 DROP 再 ADD），不写死任何角色名，
-- 表权限依赖建库时的默认授权。

BEGIN;

ALTER TABLE document_files ADD COLUMN IF NOT EXISTS source_project_id UUID;

ALTER TABLE document_files DROP CONSTRAINT IF EXISTS document_files_publication_check;
ALTER TABLE document_files ADD CONSTRAINT document_files_publication_check CHECK (
  (scope_kind = 'project' AND publication IN ('public', 'internal'))
  OR (scope_kind = 'tenant' AND publication IN ('kb_normal', 'kb_internal', 'kb_public', 'kb_company'))
);

ALTER TABLE document_files DROP CONSTRAINT IF EXISTS document_files_source_project_scope_check;
ALTER TABLE document_files ADD CONSTRAINT document_files_source_project_scope_check CHECK (
  scope_kind = 'tenant' OR source_project_id IS NULL
);

ALTER TABLE document_files DROP CONSTRAINT IF EXISTS document_files_source_project_fkey;
ALTER TABLE document_files ADD CONSTRAINT document_files_source_project_fkey
  FOREIGN KEY (tenant_id, source_project_id)
  REFERENCES projects (tenant_id, id)
  ON DELETE SET NULL (source_project_id);

CREATE INDEX IF NOT EXISTS document_files_tenant_folder_created_idx
  ON document_files (tenant_id, folder_code, created_at DESC)
  WHERE scope_kind = 'tenant';

COMMIT;