BEGIN;
SET LOCAL lock_timeout = '5s';

-- 一期金额是登记后的累计值，不推算历史流水。新流水另记本次变动及业务日期。
ALTER TABLE project_fee_records
  ADD COLUMN operation text CHECK (operation IN ('receipt','refund','adjustment','rate','schedule')),
  ADD COLUMN delta numeric(12,2),
  ADD COLUMN occurred_on date,
  ADD COLUMN refund_of uuid,
  ADD COLUMN schedule jsonb,
  ADD CONSTRAINT fee_record_project_key UNIQUE (tenant_id,project_id,id),
  ADD CONSTRAINT fee_refund_source FOREIGN KEY (tenant_id,project_id,refund_of)
    REFERENCES project_fee_records(tenant_id,project_id,id),
  DROP CONSTRAINT project_fee_records_check,
  ADD CONSTRAINT fee_record_value CHECK (
    kind='approved' OR amount IS NOT NULL OR
    (kind='billing' AND (fee_per_day IS NOT NULL OR operation IS NOT DISTINCT FROM 'schedule'))
  ),
  ADD CONSTRAINT fee_record_operation CHECK (
    (operation IS NULL AND delta IS NULL AND occurred_on IS NULL AND refund_of IS NULL AND schedule IS NULL)
    OR (kind='billing' AND operation IS NOT NULL AND occurred_on IS NOT NULL
      AND (refund_of IS NULL OR operation='refund')
      AND ((operation='schedule' AND schedule IS NOT NULL AND jsonb_typeof(schedule)='array' AND delta IS NULL)
        OR (operation='rate' AND schedule IS NULL AND delta IS NULL)
        OR (operation IN ('receipt','refund','adjustment') AND amount IS NOT NULL AND delta IS NOT NULL
          AND schedule IS NULL AND amount=coalesce(previous_amount,0)+delta
          AND (operation='adjustment' OR (operation='receipt' AND delta>0) OR (operation='refund' AND delta<0)))))
  );

CREATE INDEX project_fee_refunds ON project_fee_records(refund_of) WHERE refund_of IS NOT NULL;
CREATE INDEX project_fee_schedule_history ON project_fee_records(tenant_id,project_id,created_at DESC,id DESC)
  WHERE operation='schedule';

-- 账期变更仅追加快照。净实收先核销最早到期的款项，退款和更正自动反向恢复。
CREATE VIEW project_fee_settlements AS
WITH plans AS (
  SELECT DISTINCT ON (tenant_id,project_id) tenant_id, project_id, schedule
  FROM project_fee_records WHERE operation='schedule'
  ORDER BY tenant_id,project_id,created_at DESC,id DESC
), terms AS (
  SELECT s.tenant_id,s.project_id,d."dueDate" AS due_date,d.amount,
         sum(d.amount) OVER (PARTITION BY s.tenant_id,s.project_id ORDER BY d."dueDate") AS running_total
  FROM plans s
  CROSS JOIN LATERAL jsonb_to_recordset(s.schedule) AS d("dueDate" date,amount numeric(12,2))
)
SELECT t.tenant_id, t.project_id, t.due_date, t.amount,
       least(t.amount,greatest(0.00,t.running_total-coalesce(p.collected_fee,0))) AS remaining,
       t.due_date < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date AS past_due
FROM terms t JOIN projects p ON p.tenant_id=t.tenant_id AND p.id=t.project_id;

COMMIT;
