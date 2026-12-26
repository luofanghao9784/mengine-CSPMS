BEGIN;
SET LOCAL lock_timeout = '5s';

-- 每项保留最近一次结果，故障历史由异常处理和原有待办共用。
CREATE TABLE platform_monitors (
  target text PRIMARY KEY CHECK (target IN ('web','api','database','backup')),
  checked_at timestamptz,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','ok','failed','recovering')),
  latency_ms integer CHECK (latency_ms >= 0),
  backup_at timestamptz,
  backup_bytes bigint CHECK (backup_bytes >= 0)
);
INSERT INTO platform_monitors(target) VALUES ('web'),('api'),('database'),('backup');

ALTER TABLE platform_incidents ADD COLUMN monitor_failure text;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mengine_app') THEN
    GRANT SELECT, UPDATE ON platform_monitors TO mengine_app;
  END IF;
END $$;
COMMIT;
