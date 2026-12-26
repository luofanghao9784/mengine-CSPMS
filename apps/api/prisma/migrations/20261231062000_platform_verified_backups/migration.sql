BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE platform_monitors ADD COLUMN verified_at timestamptz,
  ADD COLUMN restore_failed boolean NOT NULL DEFAULT false;

-- 只公开通道状态，不在业务库保存接收地址、凭据和消息内容。
CREATE TABLE platform_alert_delivery (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false,
  pending integer NOT NULL DEFAULT 0 CHECK (pending >= 0),
  last_sent_at timestamptz,
  updated_at timestamptz
);
INSERT INTO platform_alert_delivery DEFAULT VALUES;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mengine_app') THEN
    GRANT SELECT, UPDATE ON platform_alert_delivery TO mengine_app;
  END IF;
END $$;
COMMIT;
