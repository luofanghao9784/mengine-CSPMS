BEGIN;
SET LOCAL lock_timeout = '5s';

-- 按接收公司保存送达时间和期限，补发不会改变原有公司的期限和回执。
ALTER TABLE platform_knowledge_recipients
  ADD COLUMN due_on date,
  ADD COLUMN added_at timestamptz,
  ADD COLUMN added_by uuid,
  ADD COLUMN sender_name text,
  ADD CONSTRAINT knowledge_supplement CHECK (num_nonnulls(added_at,added_by,sender_name) IN (0,3));

CREATE TABLE platform_knowledge_followups (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  recipient_id uuid NOT NULL REFERENCES platform_knowledge_recipients(id),
  actor_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  note text NOT NULL CHECK (char_length(trim(note)) BETWEEN 1 AND 300),
  review_on date NOT NULL
);
CREATE INDEX knowledge_followups_latest ON platform_knowledge_followups(recipient_id,id DESC);

-- 超期当天首次提醒，跟进后按新预约提醒。截止前的预约不能掩盖后来的逾期。
CREATE VIEW platform_knowledge_delivery AS
SELECT i.file_id,r.issue_id,r.tenant_id,r.id AS recipient_id,r.read_at,r.due_on,f.review_on,
       coalesce(r.added_at,i.issued_at) AS sent_at,
       t.is_active AND r.read_at IS NULL AS pending,
       t.is_active AND r.read_at IS NULL AND (f.review_on<=today OR
         (r.due_on<today AND (f.id IS NULL OR (f.created_at AT TIME ZONE 'Asia/Shanghai')::date<=r.due_on))
       ) IS TRUE AS needs_followup
FROM platform_knowledge_issues i JOIN platform_knowledge_recipients r ON r.issue_id=i.id
JOIN tenants t ON t.id=r.tenant_id
CROSS JOIN (SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date AS today) calendar
LEFT JOIN LATERAL (
  SELECT id,created_at,review_on FROM platform_knowledge_followups
  WHERE recipient_id=r.id ORDER BY id DESC LIMIT 1
) f ON true WHERE i.ended_at IS NULL;

-- 回访关联已验证的原问题。未恢复时另建处理记录，保留上次验证结果。
ALTER TABLE tenant_followups
  ADD COLUMN callback_incident_id uuid REFERENCES platform_incidents(id),
  ADD CONSTRAINT callback_technical CHECK (callback_incident_id IS NULL OR
    (cause='technical' AND callback_incident_id IS DISTINCT FROM incident_id));
CREATE INDEX tenant_callback_history ON tenant_followups(callback_incident_id,created_at DESC)
  WHERE callback_incident_id IS NOT NULL;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='mengine_app') THEN
    GRANT SELECT ON platform_knowledge_delivery TO mengine_app;
    GRANT SELECT,INSERT ON platform_knowledge_followups TO mengine_app;
    GRANT USAGE ON SEQUENCE platform_knowledge_followups_id_seq TO mengine_app;
  END IF;
END $$;
COMMIT;
