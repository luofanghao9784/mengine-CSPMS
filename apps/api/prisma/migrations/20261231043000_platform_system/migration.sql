BEGIN;
SET LOCAL lock_timeout = '5s';

-- 原平台管理员沿用完整权限，新增平台账号必须显式指定岗位。
ALTER TABLE users
  ADD COLUMN platform_role text CHECK (platform_role IS NULL OR
    (is_platform_admin AND platform_role IN ('admin','operations','billing','knowledge','maintenance'))),
  ADD COLUMN platform_revision uuid;
ALTER TABLE users ADD CONSTRAINT platform_assignment_complete
  CHECK ((platform_role IS NULL) = (platform_revision IS NULL));

-- 只保存操作摘要和当时的名称，不关联可被删除的业务记录。
CREATE TABLE platform_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_id uuid NOT NULL,
  actor_name text NOT NULL,
  action text NOT NULL,
  target text NOT NULL,
  target_id uuid,
  detail text,
  result text NOT NULL CHECK (result IN ('success','denied','failed'))
);
CREATE INDEX platform_audit_result ON platform_audit(result,id DESC);

CREATE TABLE platform_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  source text NOT NULL,
  area text NOT NULL,
  tenant_id uuid,
  customer text,
  first_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  occurrences integer NOT NULL DEFAULT 1,
  handler_id uuid,
  handler text,
  started_at timestamptz,
  resolved_at timestamptz,
  verification text
);
CREATE UNIQUE INDEX platform_incidents_open ON platform_incidents
  (source,coalesce(tenant_id,'00000000-0000-0000-0000-000000000000'::uuid)) WHERE resolved_at IS NULL;
CREATE INDEX platform_incidents_recent ON platform_incidents(last_at DESC);

-- 网页、微信端与备份恢复的人工巡检保留独立记录，不推断外部系统是否可用。
CREATE TABLE platform_checks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  area text NOT NULL CHECK (area IN ('网页','微信小程序','数据备份','恢复验证')),
  passed boolean NOT NULL,
  detail text NOT NULL,
  operator_name text NOT NULL
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mengine_app') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON platform_audit, platform_checks FROM mengine_app;
    GRANT SELECT,INSERT ON platform_audit, platform_checks TO mengine_app;
    GRANT SELECT,INSERT,UPDATE ON platform_incidents TO mengine_app;
    GRANT USAGE ON SEQUENCE platform_audit_id_seq, platform_checks_id_seq TO mengine_app;
  END IF;
END $$;
COMMIT;
