BEGIN;
SET LOCAL lock_timeout = '5s';

-- 平台内部跟进与对账只追加快照，不写入收退流水，也不变更项目状态。
CREATE TABLE project_fee_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  actor_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  project_version uuid NOT NULL,
  note text NOT NULL CHECK (char_length(trim(note)) BETWEEN 1 AND 300),
  approved numeric(12,2) NOT NULL,
  collected numeric(12,2),
  remaining numeric(12,2),
  overdue numeric(12,2) NOT NULL,
  due_date date,
  review_on date,
  target numeric(12,2),
  CHECK ((review_on IS NULL AND target IS NULL) OR
         (review_on IS NOT NULL AND target IS NOT NULL AND target>coalesce(collected,0))),
  FOREIGN KEY (tenant_id,project_id) REFERENCES projects(tenant_id,id) ON DELETE CASCADE
);
CREATE INDEX project_fee_contacts_latest ON project_fee_contacts (tenant_id,project_id,created_at DESC,id DESC);

-- 沿用原账期核销，按北京时间拆分未收。没有账期且未登记实收的项目保留未知余额。
CREATE VIEW platform_fee_positions AS
WITH calendar AS (
  SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date AS today
), terms AS (
  SELECT tenant_id, project_id, sum(remaining) AS unsettled,
         min(due_date) FILTER (WHERE remaining>0) AS next_due_date,
         (array_agg(remaining ORDER BY due_date) FILTER (WHERE remaining>0))[1] AS next_amount,
         sum(amount) FILTER (WHERE date_trunc('month',due_date::timestamp)=date_trunc('month',today::timestamp)) AS month_due,
         sum(remaining) FILTER (WHERE past_due) AS overdue,
         sum(remaining) FILTER (WHERE due_date=today) AS due_today,
         sum(remaining) FILTER (WHERE due_date>today AND due_date<=today+7) AS upcoming
  FROM project_fee_settlements CROSS JOIN calendar GROUP BY tenant_id,project_id
)
SELECT p.id AS project_id,p.tenant_id,calendar.today,t.next_due_date,t.next_amount,
       t.month_due,t.overdue,t.due_today,t.upcoming,
       coalesce(t.unsettled, CASE WHEN p.collected_fee IS NOT NULL OR p.approved_cost=0
         THEN greatest(p.approved_cost-coalesce(p.collected_fee,0),0.00) END) AS remaining,
       (t.unsettled IS NULL AND p.approved_cost>coalesce(p.collected_fee,0)) AS unplanned,
       (NOT p.price_review_required AND p.approved_cost=coalesce(p.collected_fee,0)
          AND coalesce(t.unsettled,0)=0) AS settled,
       CASE WHEN t.next_due_date IS NULL THEN p.approved_cost
            ELSE coalesce(p.collected_fee,0) +
              greatest(t.next_amount,coalesce(t.overdue,0)+coalesce(t.due_today,0)) END AS target,
       f.review_on,
       EXISTS (SELECT 1 FROM project_fee_contacts c
               WHERE c.tenant_id=p.tenant_id AND c.project_id=p.id AND c.review_on IS NULL
                 AND c.project_version=p.review_version) AS checked
FROM projects p CROSS JOIN calendar
LEFT JOIN terms t ON t.tenant_id=p.tenant_id AND t.project_id=p.id
-- 部分回款沿用原约定。跟进目标收齐、调价或重排账期后终止原提醒；退款不能复活旧约定。
LEFT JOIN LATERAL (
  SELECT review_on,created_at,target FROM project_fee_contacts c
  WHERE c.tenant_id=p.tenant_id AND c.project_id=p.id AND review_on IS NOT NULL
  ORDER BY c.created_at DESC,c.id DESC LIMIT 1
) f ON coalesce(p.collected_fee,0)<f.target AND NOT EXISTS (
  SELECT 1 FROM project_fee_records r
  WHERE r.tenant_id=p.tenant_id AND r.project_id=p.id AND r.created_at>f.created_at
    AND (r.kind='approved' OR r.operation='schedule' OR (r.kind='billing' AND r.amount>=f.target))
)
WHERE p.status IN ('in_progress','closing','closed') AND p.approved_cost IS NOT NULL;

COMMIT;
