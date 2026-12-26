BEGIN;
SET LOCAL lock_timeout = '5s';

-- 经办人属于一次跟进，负责人属于公司。既有客户不根据历史经办人猜测归属。
ALTER TABLE tenants
  ADD COLUMN followup_owner_id uuid REFERENCES users(id),
  ADD COLUMN followup_revision uuid;
CREATE INDEX tenants_followup_owner ON tenants (followup_owner_id) WHERE followup_owner_id IS NOT NULL;

CREATE TABLE tenant_followup_transfers (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES users(id),
  previous_id uuid REFERENCES users(id),
  successor_id uuid NOT NULL REFERENCES users(id),
  reason text NOT NULL CHECK (char_length(trim(reason)) BETWEEN 1 AND 300),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (previous_id IS DISTINCT FROM successor_id)
);
CREATE INDEX tenant_followup_transfers_history ON tenant_followup_transfers (tenant_id,id DESC);

-- 只向运维提供单独填写的问题说明。跟进原文仍限客户管理岗位查看。
ALTER TABLE tenant_followups
  ADD COLUMN incident_id uuid UNIQUE REFERENCES platform_incidents(id),
  ADD COLUMN technical_summary text,
  ADD CONSTRAINT tenant_followups_technical CHECK (
    (incident_id IS NULL AND technical_summary IS NULL) OR
    (incident_id IS NOT NULL AND technical_summary IS NOT NULL AND cause='technical' AND outcome='scheduled'
      AND char_length(trim(technical_summary)) BETWEEN 1 AND 300)
  );

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mengine_app') THEN
    GRANT SELECT,INSERT ON tenant_followup_transfers TO mengine_app;
    GRANT USAGE ON SEQUENCE tenant_followup_transfers_id_seq TO mengine_app;
  END IF;
END $$;
COMMIT;
