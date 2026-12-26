BEGIN;
SET LOCAL lock_timeout = '5s';

-- 文件编辑每次都会产生新存储键。发文保留当时的原件，换版和撤回不改历史版本。
CREATE TABLE platform_knowledge_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES platform_knowledge_files(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  file_name text NOT NULL,
  original_name text NOT NULL,
  extension text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  storage_key text NOT NULL,
  sha256 text NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  issued_by uuid NOT NULL,
  issuer_name text NOT NULL,
  ended_at timestamptz,
  ended_by uuid,
  ended_by_name text,
  end_kind text CHECK (end_kind IN ('replaced', 'withdrawn')),
  UNIQUE (file_id, version),
  CHECK (num_nonnulls(ended_at, ended_by, ended_by_name, end_kind) IN (0, 4))
);

CREATE UNIQUE INDEX platform_knowledge_active_issue ON platform_knowledge_issues(file_id) WHERE ended_at IS NULL;

-- 接收单位与阅读人保留当时的名称。公司注销后保留历史回执，不影响原有注销流程。
CREATE TABLE platform_knowledge_recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issue_id uuid NOT NULL REFERENCES platform_knowledge_issues(id) ON DELETE RESTRICT,
  tenant_id uuid REFERENCES tenants(id) ON DELETE SET NULL,
  tenant_name text NOT NULL,
  read_at timestamptz,
  read_by uuid,
  reader_name text,
  download_count integer NOT NULL DEFAULT 0 CHECK (download_count >= 0),
  UNIQUE (issue_id, tenant_id),
  CHECK (num_nonnulls(read_at, read_by, reader_name) IN (0, 3))
);
CREATE INDEX platform_knowledge_inbox ON platform_knowledge_recipients(tenant_id, issue_id);

COMMIT;
