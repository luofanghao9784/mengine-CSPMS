BEGIN;

ALTER TABLE daily_records DROP CONSTRAINT daily_records_status_check;
ALTER TABLE daily_records ADD CONSTRAINT daily_records_status_check CHECK (
  status IN ('draft','submitted','approved','returned') OR
  (status = 'voided' AND group_code = 'payment_claim' AND sub_type = 'construction_payment')
);

CREATE TABLE payment_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  record_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('correct','void')),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  previous jsonb NOT NULL,
  proposed jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  requested_by uuid NOT NULL REFERENCES users(id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  decision_note text,
  versions jsonb NOT NULL DEFAULT '[]',
  FOREIGN KEY (tenant_id,project_id) REFERENCES projects(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,record_id) REFERENCES daily_records(tenant_id,id) ON DELETE CASCADE,
  CHECK ((kind = 'void') = (proposed IS NULL))
);
CREATE UNIQUE INDEX payment_changes_pending ON payment_changes(record_id) WHERE status='pending';
CREATE INDEX payment_changes_project ON payment_changes(tenant_id,project_id,requested_at DESC);

-- 待批附件和被替换的旧附件保留下载标识，不参与当前记录和台账汇总。
ALTER TABLE record_attachments ADD COLUMN payment_inactive uuid REFERENCES payment_changes(id) ON DELETE CASCADE;
COMMIT;
