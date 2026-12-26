BEGIN;
SET LOCAL lock_timeout = '5s';

-- 每次跟进保留原始约定。对账、普通跟进和历史记录均不会产生承诺。
ALTER TABLE project_fee_contacts
  ADD COLUMN promise_on date,
  ADD COLUMN promise_amount numeric(12,2),
  ADD COLUMN retained boolean NOT NULL DEFAULT false,
  ADD COLUMN withdraw_promise boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT fee_contact_promise CHECK (
    (NOT retained OR (promise_on IS NULL AND review_on IS NOT NULL AND NOT withdraw_promise)) AND (
    (promise_on IS NULL AND promise_amount IS NULL AND (NOT withdraw_promise OR review_on IS NOT NULL))
    OR (promise_on IS NOT NULL AND promise_amount IS NOT NULL AND NOT withdraw_promise
        AND review_on IS NOT NULL AND promise_amount>0 AND remaining IS NOT NULL AND promise_amount<=remaining))
  );
CREATE INDEX project_fee_promise_changes ON project_fee_contacts(tenant_id,project_id,created_at,id)
  WHERE promise_on IS NOT NULL OR withdraw_promise;

-- 同一项目只跟踪一份承诺。跟进间隔与付款期限独立，换约和撤销保留原进度。
CREATE VIEW platform_fee_promises AS
WITH changes AS (
  SELECT c.*,lead(created_at) OVER w AS changed_at,lead(withdraw_promise) OVER w AS withdrawn
  FROM project_fee_contacts c WHERE promise_on IS NOT NULL OR withdraw_promise
  WINDOW w AS (PARTITION BY tenant_id,project_id ORDER BY created_at,id)
)
SELECT c.id,c.tenant_id,c.project_id,c.promise_on,c.promise_amount,c.created_at,
       least(c.promise_amount,coalesce(progress.paid,0.00)) AS paid,
       CASE WHEN progress.paid>=c.promise_amount THEN
              CASE WHEN progress.paid_on>c.promise_on THEN 'paidLate' ELSE 'paid' END
            WHEN progress.reset THEN 'changed'
            WHEN c.changed_at IS NOT NULL THEN CASE WHEN c.withdrawn THEN 'withdrawn' ELSE 'replaced' END
            WHEN c.promise_on < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date THEN 'broken'
            WHEN progress.paid>0 THEN 'partial' ELSE 'pending' END AS state
FROM changes c
LEFT JOIN LATERAL (
  -- 只有承诺后登记且业务日期不早于承诺日的真实收款及对应退款参与核销。
  -- 首次足额或账目变更时封存，之后的退款重新形成应收，不复活旧承诺。
  SELECT paid,paid_on,reset FROM (
    SELECT r.created_at,r.id,
           r.kind='approved' OR r.operation='schedule' OR r.amount>=c.approved
             OR (r.operation='adjustment' AND r.delta<>0) AS reset,
           sum(CASE
             WHEN r.operation='receipt' AND r.occurred_on >= (c.created_at AT TIME ZONE 'Asia/Shanghai')::date THEN r.delta
             WHEN r.operation='refund' AND source.created_at>c.created_at
               AND source.occurred_on >= (c.created_at AT TIME ZONE 'Asia/Shanghai')::date THEN r.delta
             ELSE 0.00 END) OVER w AS paid,
           max(r.occurred_on) FILTER (WHERE r.operation='receipt') OVER w AS paid_on
    FROM project_fee_records r
    LEFT JOIN project_fee_records source ON source.id=r.refund_of
    WHERE r.tenant_id=c.tenant_id AND r.project_id=c.project_id AND r.created_at>c.created_at
      AND (c.changed_at IS NULL OR r.created_at<c.changed_at)
      AND (r.kind='approved' OR r.operation IN ('receipt','refund','schedule','adjustment'))
    WINDOW w AS (ORDER BY r.created_at,r.id ROWS UNBOUNDED PRECEDING)
  ) ledger
  ORDER BY CASE WHEN paid>=c.promise_amount OR reset THEN created_at END ASC NULLS LAST,created_at DESC,id DESC
  LIMIT 1
) progress ON true
WHERE c.promise_on IS NOT NULL;

-- 各入口共用同一份有效承诺、实际未兑现金额和最近经办人。对账不会覆盖跟进。
CREATE VIEW platform_fee_collection AS
SELECT a.*, b.promise_on,b.promise_amount,b.state AS promise_state,
       CASE WHEN b.id IS NOT NULL THEN least(a.remaining,b.promise_amount-b.paid) END AS promise_left,
       u.display_name AS follow_actor,
       CASE WHEN b.id IS NOT NULL THEN f.review_on
            WHEN f.promise_on IS NULL AND NOT f.retained THEN a.review_on END AS follow_on
FROM platform_fee_positions a
LEFT JOIN platform_fee_promises b ON b.tenant_id=a.tenant_id AND b.project_id=a.project_id
  AND b.state IN ('pending','partial','broken')
LEFT JOIN LATERAL (
  SELECT actor_user_id,review_on,promise_on,retained FROM project_fee_contacts c
  WHERE c.tenant_id=a.tenant_id AND c.project_id=a.project_id AND c.review_on IS NOT NULL
  ORDER BY created_at DESC,id DESC LIMIT 1
) f ON true
LEFT JOIN users u ON u.id=f.actor_user_id;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='mengine_app') THEN
    GRANT SELECT ON platform_fee_promises,platform_fee_collection TO mengine_app;
  END IF;
END $$;
COMMIT;
