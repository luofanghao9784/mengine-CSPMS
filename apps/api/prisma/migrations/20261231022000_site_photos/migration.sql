BEGIN;

-- 现场影像独立保留。取消填表或清理暂存附件时，照片回到待整理。
CREATE TABLE IF NOT EXISTS site_photos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  project_id UUID NOT NULL,
  actor_id UUID NOT NULL REFERENCES users(id),
  batch_id UUID NOT NULL,
  position INTEGER NOT NULL,
  photographer TEXT NOT NULL,
  project_name TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('camera','album')),
  captured_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  location TEXT NOT NULL,
  weather TEXT NOT NULL,
  category TEXT NOT NULL,
  part TEXT NOT NULL,
  subject TEXT NOT NULL,
  hazard_id UUID,
  original_storage_key TEXT NOT NULL UNIQUE,
  original_mime TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  sha256 TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  attachment_id UUID UNIQUE REFERENCES record_attachments(id) ON DELETE SET NULL,
  archive_id UUID UNIQUE REFERENCES document_files(id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, project_id, actor_id, batch_id, position)
);
CREATE INDEX IF NOT EXISTS site_photos_project_time ON site_photos(tenant_id, project_id, created_at DESC);
COMMIT;
