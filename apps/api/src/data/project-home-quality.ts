import { dailyRecordVisibility, type RecordReader } from './daily-record-visibility.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { hazardSteps, type HazardConditions } from './hazard-workflow.ts';

interface RiskSummary {
  kind: 'all' | 'quality' | 'safety';
  open: number;
  overdue: number;
  soon: number;
  short: number;
  medium: number;
  long: number;
  repeated: number;
  averageDays: number | null;
  added: Record<string, number>;
  closed: Record<string, number>;
}

// 双标签事件在全部中只计一次。存量包含历史未闭环事件，趋势和平均用时只看近 30 个自然日。
export async function homeRisks(db: Db, scope: ProjectScope, today: string) {
  const result = await db.query<RiskSummary>(
    `WITH base AS (
       SELECT e.id, e.is_quality, e.is_safety, e.status<>1 AS active,
              (e.created_at AT TIME ZONE 'Asia/Shanghai')::date AS created,
              CASE WHEN e.status=1 THEN (e.completed_at AT TIME ZONE 'Asia/Shanghai')::date END AS completed,
              extract(epoch FROM e.completed_at - e.created_at) / 86400 AS days,
              CASE WHEN e.status<>1 AND (e.contractor_id IS NOT NULL OR e.source_record_id IS NOT NULL)
                   THEN now() - e.due_at END AS late
       FROM project_events e
       WHERE e.tenant_id=$1 AND e.project_id=$2 AND NOT e.ledger_void
         AND (e.status<>1 OR e.completed_at >= (($3::date-29)::timestamp AT TIME ZONE 'Asia/Shanghai')
                          OR e.created_at >= (($3::date-29)::timestamp AT TIME ZONE 'Asia/Shanghai'))
     ), repeated AS (
       SELECT r.event_id FROM project_event_records r JOIN base b ON r.event_id=b.id
       WHERE r.tenant_id=$1 AND r.project_id=$2 AND NOT r.passed AND b.active
       GROUP BY r.event_id HAVING count(*) >= 2
     ), groups(kind) AS (VALUES ('all'), ('quality'), ('safety')),
     events AS (
       SELECT g.kind, b.*, r.event_id IS NOT NULL AS repeated
       FROM groups g JOIN base b ON g.kind='all' OR (g.kind='quality' AND b.is_quality)
                                               OR (g.kind='safety' AND b.is_safety)
       LEFT JOIN repeated r ON r.event_id=b.id
     ), counts AS (
       SELECT e.kind, t.day, count(*) FILTER (WHERE t.added) AS added,
              count(*) FILTER (WHERE NOT t.added) AS closed
       FROM events e CROSS JOIN LATERAL (VALUES (e.created,true),(e.completed,false)) AS t(day,added)
       WHERE t.day BETWEEN $3::date-29 AND $3::date GROUP BY e.kind, t.day
     )
     SELECT g.kind, count(*) FILTER (WHERE active)::int AS open,
            count(*) FILTER (WHERE late > interval '0')::int AS overdue,
            count(*) FILTER (WHERE late BETWEEN interval '-72 hours' AND interval '0')::int AS soon,
            count(*) FILTER (WHERE late > interval '0' AND late <= interval '3 days')::int AS short,
            count(*) FILTER (WHERE late > interval '3 days' AND late <= interval '7 days')::int AS medium,
            count(*) FILTER (WHERE late > interval '7 days')::int AS long,
            count(*) FILTER (WHERE repeated)::int AS repeated,
            round(avg(days) FILTER (WHERE completed BETWEEN $3::date-29 AND $3::date), 1)::float8 AS "averageDays",
            coalesce((SELECT jsonb_object_agg(day,added) FROM counts c WHERE c.kind=g.kind),'{}') AS added,
            coalesce((SELECT jsonb_object_agg(day,closed) FROM counts c WHERE c.kind=g.kind),'{}') AS closed
     FROM groups g LEFT JOIN events e USING (kind) GROUP BY g.kind`,
    [scope.tenantId, scope.projectId, today],
  );
  return result.rows;
}

interface HazardRow extends HazardConditions {
  id: string;
  part: string;
  status: number;
  files: string[];
  inspected: boolean;
  supervised: boolean;
  accepted: boolean;
  recordsDone: boolean;
  eventsDone: boolean;
}

// 同一个项目只查一次。最近一次已审批验收的排序与危大工程详情一致。
export async function homeHazards(db: Db, scope: ProjectScope, reader: RecordReader) {
  const result = await db.query<HazardRow>(
    `WITH records AS (
       SELECT d.content->>'hazardId' AS hazard, d.group_code, d.status,
              d.content->>'acceptanceResult' AS result, d.record_date, d.decided_at, d.created_at, d.id,
              f.daily_record_id IS NOT NULL AS pending
       FROM daily_records d
       LEFT JOIN notice_contact_forms f ON f.tenant_id=d.tenant_id AND f.project_id=d.project_id
         AND f.daily_record_id=d.id AND f.approval_status='pending' AND d.status<>'voided'
       WHERE d.tenant_id=$1 AND d.project_id=$2 AND d.sub_type='hazard' AND ${dailyRecordVisibility('$3', reader.permissions.includes('project.approval.view'))}
     ), work AS (
       SELECT hazard, bool_or(group_code='inspection' AND status='approved') AS inspected,
              bool_or(group_code='side_station' AND status='approved') AS supervised,
              (array_agg(result ORDER BY record_date DESC, decided_at DESC, created_at DESC, id)
                 FILTER (WHERE group_code='acceptance' AND status='approved'))[1]='pass' AS accepted,
              bool_and(status='approved' AND NOT pending) AS done
       FROM records GROUP BY hazard
     ), files AS (
       SELECT a.hazard_id, array_agg(DISTINCT a.upload_item) AS items
       FROM hazard_attachments a JOIN document_files df ON df.id=a.document_file_id
         AND df.tenant_id=a.tenant_id AND df.project_id=a.project_id
       WHERE a.tenant_id=$1 AND a.project_id=$2 GROUP BY a.hazard_id
     )
     SELECT h.id, h.status, h.part, h.category, h.content, h.is_super_danger AS "isSuperDanger",
            h.construction_plan_name AS "constructionPlanName", h.is_pass AS "isPass",
            h.reviewer, h.audit_conclusion AS "auditConclusion", h.passing_time AS "passingTime",
            coalesce(f.items,'{}') AS files, coalesce(w.inspected,false) AS inspected,
            coalesce(w.supervised,false) AS supervised, coalesce(w.accepted,false) AS accepted,
            coalesce(w.done,true) AS "recordsDone",
            NOT EXISTS (SELECT 1 FROM project_events e WHERE e.tenant_id=h.tenant_id
              AND e.project_id=h.project_id AND e.hazard_id=h.id AND e.status<>1 AND NOT e.ledger_void) AS "eventsDone"
     FROM hazard_projects h LEFT JOIN files f ON f.hazard_id=h.id LEFT JOIN work w ON w.hazard=h.id::text
     WHERE h.tenant_id=$1 AND h.project_id=$2 AND h.closed_at IS NULL
     ORDER BY h.status DESC, h.declaration_date, h.id`,
    [scope.tenantId, scope.projectId, reader.userId],
  );
  return result.rows.map((row) => {
    const steps = hazardSteps(row, new Set(row.files), row);
    const missing = steps.filter((step) => !step.done).map((step) => step.label);
    return { id: row.id, part: row.part, content: row.content, status: row.status, total: steps.length, missing };
  });
}
