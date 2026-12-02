-- F-92：平台知识库文件独立存放。
--
-- 平台管理员维护的平台域文件不进 document_files，避免与公司知识库、项目资料混写；
-- 公司端只在「平台知识库（国标）」（kb270）只读展示平台下发的文件。
-- 文件类型白名单、大小上限与文件头校验沿用 F-49/F-44 规则，不在此放宽。
-- 迁移可重复执行（IF NOT EXISTS），空库可重放；回滚见文件末尾注释。

BEGIN;

CREATE TABLE IF NOT EXISTS platform_knowledge_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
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
  CONSTRAINT platform_knowledge_files_folder_code_check CHECK (char_length(folder_code) <= 64),
  CONSTRAINT platform_knowledge_files_file_name_check CHECK (char_length(file_name) BETWEEN 1 AND 120),
  CONSTRAINT platform_knowledge_files_original_name_check CHECK (
    char_length(original_name) BETWEEN 1 AND 255
  ),
  CONSTRAINT platform_knowledge_files_extension_check CHECK (
    extension IN ('rar', 'zip', 'doc', 'docx', 'pdf', 'jpg')
  ),
  CONSTRAINT platform_knowledge_files_size_check CHECK (size_bytes > 0),
  CONSTRAINT platform_knowledge_files_sha256_check CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT platform_knowledge_files_publication_check CHECK (
    publication IN ('kb_normal', 'kb_internal', 'kb_public', 'kb_company')
  ),
  CONSTRAINT platform_knowledge_files_download_count_check CHECK (download_count >= 0)
);

CREATE INDEX IF NOT EXISTS platform_knowledge_files_folder_created_idx
  ON platform_knowledge_files (folder_code, created_at DESC);

DROP TRIGGER IF EXISTS platform_knowledge_files_set_updated_at ON platform_knowledge_files;
CREATE TRIGGER platform_knowledge_files_set_updated_at
  BEFORE UPDATE ON platform_knowledge_files
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

COMMIT;

-- 回滚（人工执行）：
-- BEGIN;
-- DROP TABLE IF EXISTS platform_knowledge_files;
-- COMMIT;