-- F-63 事件提醒：回复文件与图片附件。
--
-- 附件直接挂在事件上（不做暂存区）：回复文件最多 3 个、图片最多 9 张（立达口径），
-- 不计入资料归档 document_files。事件或来源单据/记录删除时附件行级联删除，
-- 物理文件由 `event:cleanup-attachments` 命令手工清理。
--
-- 迁移可重复执行（表/索引/约束先存在判断），不写死任何角色名，
-- 表权限依赖建库时的默认授权。

BEGIN;

CREATE TABLE IF NOT EXISTS project_event_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  event_id UUID NOT NULL,
  -- 立达口径：回复文件与图片两类。
  kind TEXT NOT NULL,
  -- 用户文件名只存库，不参与服务器存储路径。
  file_name TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  size_bytes BIGINT NOT NULL,
  sha256 TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  uploaded_by_user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT project_event_attachments_project_fkey
    FOREIGN KEY (tenant_id, project_id)
    REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT project_event_attachments_event_fkey
    FOREIGN KEY (tenant_id, event_id)
    REFERENCES project_events (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT project_event_attachments_kind_check CHECK (
    kind IN ('reply_file', 'image')
  ),
  CONSTRAINT project_event_attachments_file_name_check CHECK (
    char_length(btrim(file_name)) BETWEEN 1 AND 255
  ),
  CONSTRAINT project_event_attachments_size_check CHECK (
    size_bytes > 0
  ),
  CONSTRAINT project_event_attachments_sha256_check CHECK (
    sha256 ~ '^[0-9a-f]{64}$'
  )
);

CREATE INDEX IF NOT EXISTS project_event_attachments_event_created_idx
  ON project_event_attachments (tenant_id, event_id, created_at);

COMMIT;