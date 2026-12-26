export const RENEWAL_DUE = `t.is_active AND t.service_ended_at IS NULL AND t.service_until IS NOT NULL
  AND t.service_until <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date+30`;

// 仅跟踪当前服务周期的预约。续期、暂停或退出后不再沿用之前的复核时间。
export const LAST_RENEWAL = `
  SELECT e.review_on, e.reason
  FROM tenant_service_events e
  WHERE e.tenant_id=t.id AND e.action IN ('renewal_review','renew','deactivate','terminate','restore')
  ORDER BY e.id DESC LIMIT 1`;

// 保留已过期、尚未复核的保管约定。解除和重启后重新结项均终止旧约定。
export const LAST_RETENTION = `CASE WHEN p.status='closed' THEN (
  SELECT s.until_date FROM tenant_service_events s
  WHERE s.tenant_id=p.tenant_id AND s.project_id=p.id AND NOT EXISTS (
    SELECT 1 FROM project_status_events e WHERE e.tenant_id=p.tenant_id AND e.project_id=p.id
      AND e.to_status='closed' AND e.at>s.created_at
  ) AND NOT EXISTS (
    SELECT 1 FROM tenant_service_events ended
    WHERE ended.tenant_id=s.tenant_id AND ended.action='terminate' AND ended.id>s.id
  )
  ORDER BY s.id DESC LIMIT 1
) END`;

// 首页与明细使用同一批数据。续期按公司计数，资料保管按项目计数，独立于收费和使用异常。
export const SERVICE_DEADLINES = `
  SELECT t.id, t.name, t.service_until AS deadline, r.review_on AS "reviewOn",
         CASE WHEN r.review_on > c.today THEN 'appointments' ELSE 'renewals' END AS category,
         NULL::uuid AS "projectId", NULL::text AS "projectName"
  FROM tenants t CROSS JOIN calendar c
  LEFT JOIN LATERAL (${LAST_RENEWAL}) r ON true
  WHERE ${RENEWAL_DUE}
  UNION ALL
  SELECT t.id, t.name, s.deadline, NULL, 'retention', p.id, p.name
  FROM tenants t JOIN projects p ON p.tenant_id=t.id CROSS JOIN calendar c
  CROSS JOIN LATERAL (SELECT ${LAST_RETENTION} AS deadline) s
  WHERE t.service_ended_at IS NULL AND p.status='closed' AND s.deadline <= c.today+30`;
