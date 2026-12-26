BEGIN;
SET LOCAL lock_timeout = '5s';

-- 合作期限仅用于运营登记，成员访问资格仍以原有启停规则为准。
ALTER TABLE tenants
  ADD COLUMN service_until date,
  ADD COLUMN service_ended_at timestamptz,
  ADD CONSTRAINT tenant_service_ended_inactive CHECK (service_ended_at IS NULL OR NOT is_active);

-- 开户以前的客户不补造操作人。保管记录仅描述服务约定，不改项目或资料内容。
CREATE TABLE tenant_service_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  actor_user_id uuid NOT NULL REFERENCES users(id),
  action text NOT NULL CHECK (action IN ('open','edit','activate','deactivate','renew','terminate','restore','retain','release')),
  project_id uuid,
  project_name text,
  until_date date,
  reason text CHECK (char_length(trim(reason)) BETWEEN 1 AND 300),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((action IN ('retain','release')) = (project_id IS NOT NULL)),
  CHECK ((action IN ('renew','retain')) = (until_date IS NOT NULL)),
  CHECK (action NOT IN ('terminate','restore','retain','release','renew') OR reason IS NOT NULL)
);
CREATE INDEX tenant_service_history ON tenant_service_events (tenant_id,id DESC);
CREATE INDEX tenant_service_retention ON tenant_service_events (tenant_id,project_id,id DESC) WHERE project_id IS NOT NULL;
COMMIT;
