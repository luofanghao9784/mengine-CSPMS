-- 同一份可写文档在多个 API 进程间共用编辑会话。只记录会话标识，不存登录令牌。
CREATE TABLE office_edit_rooms (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('platform', 'knowledge', 'record', 'event')),
  file_id uuid NOT NULL,
  tenant_id uuid,
  project_id uuid,
  event_id uuid,
  storage_key text NOT NULL,
  parent_version text NOT NULL,
  actors jsonb NOT NULL CHECK (jsonb_typeof(actors) = 'array'),
  revision integer NOT NULL DEFAULT 0,
  failed boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL,
  UNIQUE (kind, file_id),
  CHECK ((tenant_id IS NULL) = (kind = 'platform')),
  CHECK ((project_id IS NOT NULL) = (kind IN ('record', 'event'))),
  CHECK ((event_id IS NOT NULL) = (kind = 'event'))
);
