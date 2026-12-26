BEGIN;
SET LOCAL lock_timeout = '5s';

-- 只读业务事实，不复制照片、位置、文档和记录正文。系统归档副本不重复计入人工上传。
CREATE VIEW platform_activity_events AS
SELECT e.tenant_id, e.project_id, e.user_id, e.at, e.feature
FROM (
  SELECT tenant_id, project_id, created_by_user_id AS user_id, submitted_at AS at, 'record' AS feature
  FROM daily_records WHERE status IN ('submitted','returned','approved')
  UNION ALL
  SELECT tenant_id, project_id, created_by_user_id, submitted_at, 'weekly'
  FROM weekly_reports WHERE status IN ('submitted','returned','approved')
  UNION ALL
  SELECT tenant_id, project_id, decided_by_user_id, decided_at, 'approval' FROM approval_logs
  UNION ALL
  SELECT tenant_id, project_id, uploaded_by_user_id, created_at, 'archive'
  FROM document_files WHERE scope_kind='project' AND generated_key IS NULL AND source_record_attachment_id IS NULL
  UNION ALL
  SELECT tenant_id, project_id, exported_by_user_id, created_at, 'ledger' FROM ledger_exports
  UNION ALL
  SELECT tenant_id, project_id, actor_id, created_at, 'camera' FROM site_photos
) e
JOIN users u ON u.id=e.user_id
WHERE NOT u.is_platform_admin AND e.at IS NOT NULL AND e.at<=CURRENT_TIMESTAMP;

-- 每次办理追加一条，保留当时的异常、原因和约定，复核时与当前业务对照。
CREATE TABLE tenant_followups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  actor_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  cause text NOT NULL CHECK (cause IN ('preparation','suspended','staff','training','technical','other')),
  note text NOT NULL CHECK (char_length(trim(note)) BETWEEN 1 AND 500),
  outcome text NOT NULL CHECK (outcome IN ('scheduled','resolved','confirmed')),
  review_on date,
  signals text[] NOT NULL,
  last_activity timestamptz,
  CHECK ((outcome='scheduled') = (review_on IS NOT NULL))
);
CREATE INDEX tenant_followups_latest ON tenant_followups (tenant_id,created_at DESC,id DESC);
COMMIT;
