import { dailyRecordVisibility, type RecordReader } from './daily-record-visibility.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { LEDGER_RECORD_STATUSES } from './ledgers.ts';

interface RecordDay {
  day: string;
  groups: Record<string, number>;
  approved: number;
  submitted: number;
  returned: number;
  passed: number;
  failed: number;
  parts: number;
  people: number | null;
  managers: number | null;
  machines: number | null;
}

// 按项目一次汇总 30 个自然日。仅返回按日计数，不把人员、部位、原始表单发到首页。
export async function homeRecordAnalysis(db: Db, scope: ProjectScope, today: string, reader: RecordReader) {
  const result = await db.query<RecordDay>(
    `WITH reported AS (
       SELECT d.record_date AS day, d.group_code AS kind, d.sub_type, d.status, d.id, d.updated_at,
              CASE WHEN d.group_code='acceptance' THEN d.content->>'result' END AS result,
              CASE WHEN d.group_code='construction' AND d.sub_type='progress' THEN d.content END AS progress
       FROM daily_records d
       WHERE d.tenant_id=$1 AND d.project_id=$2 AND d.record_date BETWEEN $3::date-29 AND $3::date
         AND d.status=ANY($4::text[]) AND ${dailyRecordVisibility('$5', reader.permissions.includes('project.approval.view'))}
     ), counts AS (
       SELECT day, kind, count(*) AS total,
              count(*) FILTER (WHERE status='approved') AS approved,
              count(*) FILTER (WHERE status='submitted') AS submitted,
              count(*) FILTER (WHERE status='returned') AS returned
       FROM reported GROUP BY day, kind
     ), composition AS (
       SELECT day, jsonb_object_agg(kind,total) AS groups,
              sum(approved)::int AS approved, sum(submitted)::int AS submitted, sum(returned)::int AS returned
       FROM counts GROUP BY day
     ), acceptance AS (
       SELECT day, count(*) FILTER (WHERE result='pass')::int AS passed,
              count(*) FILTER (WHERE result='fail')::int AS failed
       FROM reported WHERE kind='acceptance' AND sub_type IN ('inspection_lot','division','unit')
         AND status='approved' GROUP BY day
     ), work AS (
       SELECT day, trim(progress->>'constructionPart') AS part, trim(progress->>'workName') AS activity,
              progress, updated_at, id
       FROM reported WHERE progress IS NOT NULL AND status IN ('submitted','approved')
     ), latest AS (
       SELECT DISTINCT ON (day, part, activity) day, part, progress
       FROM work ORDER BY day, part, activity, updated_at DESC, id DESC
     ), resources AS (
       SELECT l.day, count(DISTINCT l.part)::int AS parts, sum(p.people)::int AS people,
              sum(p.managers)::int AS managers, sum(m.machines)::int AS machines
       FROM latest l
       CROSS JOIN LATERAL (
         SELECT sum(quantity) AS people, sum(quantity) FILTER (WHERE role IN
           ('管理','管理人员','管理人员合计','管理岗','管理人员数量','项目管理人员','现场管理人员','施工管理人员',
            '项目经理','项目负责人','技术负责人','施工员','安全员','质量员','质检员','资料员','材料员')) AS managers
         FROM (
           SELECT trim(item->>'type') AS role, (item->>'count')::int AS quantity
           FROM jsonb_array_elements(l.progress->'labor') item
         ) labor
       ) p
       CROSS JOIN LATERAL (
         SELECT sum((item->>'count')::int) AS machines FROM jsonb_array_elements(l.progress->'machines') item
       ) m
       GROUP BY l.day
     )
     SELECT c.day, c.groups, c.approved, c.submitted, c.returned,
            coalesce(a.passed,0) AS passed, coalesce(a.failed,0) AS failed,
            coalesce(r.parts,0) AS parts, r.people, r.managers, r.machines
     FROM composition c LEFT JOIN acceptance a USING(day) LEFT JOIN resources r USING(day)
     ORDER BY c.day`,
    [scope.tenantId, scope.projectId, today, LEDGER_RECORD_STATUSES, reader.userId],
  );
  return { today, days: result.rows };
}
