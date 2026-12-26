import { dailyRecordVisibility, type RecordReader } from './daily-record-visibility.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import { dailyRecordSubTypeLabel } from './daily-records-catalog.ts';
import type { Db } from './db.ts';
import { LEDGER_RECORD_STATUSES } from './ledgers.ts';

// 台账与履职均不统计草稿、作废记录，已退回的记录只按当前状态计一次。
function staffWork(reader: RecordReader) {
  return `WITH staff AS (
    SELECT DISTINCT tm.id, tm.user_id, u.display_name
    FROM project_members pm
    JOIN tenant_members tm ON tm.tenant_id=pm.tenant_id AND tm.id=pm.tenant_member_id
    JOIN users u ON u.id=tm.user_id
    WHERE pm.tenant_id=$1 AND pm.project_id=$2 AND pm.is_active
      AND tm.kind='staff' AND tm.is_active AND tm.deleted_at IS NULL AND u.is_active
  )
  SELECT s.id, s.display_name AS name, d.id AS record, d.record_date AS day,
         d.group_code AS kind, d.sub_type AS subtype, d.status, d.summary
  FROM staff s LEFT JOIN daily_records d ON d.tenant_id=$1 AND d.project_id=$2
    AND ${dailyRecordVisibility('$6', reader.permissions.includes('project.approval.view'))}
    AND d.created_by_user_id=s.user_id AND d.status = ANY($5::text[])
    AND d.record_date BETWEEN date_trunc($4::text, $3::date::timestamp)::date AND $3::date`;
}

interface StaffRow {
  id: string;
  name: string;
  inspections: number;
  stations: number;
  acceptances: number;
  samples: number;
  total: number;
  returned: number;
}

export async function homeStaff(db: Db, scope: ProjectScope, today: string, period: string, reader: RecordReader) {
  const result = await db.query<StaffRow>(
    `SELECT id, name, count(record)::int AS total,
            count(*) FILTER (WHERE kind='inspection')::int AS inspections,
            count(*) FILTER (WHERE kind='side_station')::int AS stations,
            count(*) FILTER (WHERE kind='acceptance')::int AS acceptances,
            count(*) FILTER (WHERE kind='sampling' AND subtype='witness')::int AS samples,
            count(*) FILTER (WHERE status='returned')::int AS returned
     FROM (${staffWork(reader)}) work GROUP BY id, name ORDER BY total DESC, name, id`,
    [scope.tenantId, scope.projectId, today, period, LEDGER_RECORD_STATUSES, reader.userId],
  );
  return result.rows;
}

interface WorkRow {
  record: string;
  day: string;
  kind: string;
  subtype: string;
  summary: string;
  status: string;
  total: number;
}

export async function homeStaffRecords(
  db: Db, scope: ProjectScope, today: string, period: string, member: string, page: number, reader: RecordReader,
) {
  const result = await db.query<WorkRow>(
    `SELECT record, day, kind, subtype, summary, status, (count(*) OVER ())::int AS total
     FROM (${staffWork(reader)}) work WHERE id=$7 AND record IS NOT NULL
     ORDER BY day DESC, record LIMIT 10 OFFSET $8`,
    [scope.tenantId, scope.projectId, today, period, LEDGER_RECORD_STATUSES, reader.userId, member, (page - 1) * 10],
  );
  return {
    total: result.rows[0]?.total ?? 0,
    items: result.rows.map(({ record, day, kind, subtype, summary, status }) => ({
      record, day, label: dailyRecordSubTypeLabel(kind, subtype) ?? '每日记录', summary, status,
    })),
  };
}

interface ExpiryRow {
  kind: 'person' | 'equipment';
  id: string;
  name: string;
  detail: string | null;
  deadline: string;
  days: number;
}

// 仅返回在场且有到期日的台账条目，不读取证件号码、联系方式或附件。
export async function homeExpiry(db: Db, scope: ProjectScope, today: string, reader: RecordReader) {
  const result = await db.query<ExpiryRow>(
    `WITH deadlines AS (
       SELECT 'person' AS kind, p.id, p.name, p.cert_name AS detail, p.valid_until AS deadline
       FROM qualification_personnel p
       LEFT JOIN daily_records d ON d.tenant_id=p.tenant_id AND d.project_id=p.project_id AND d.id=p.source_record_id
       WHERE p.tenant_id=$1 AND p.project_id=$2 AND NOT p.ledger_void
         AND (p.leave_time IS NULL OR p.leave_time>$3::date)
         AND (d.id IS NULL OR (d.status=ANY($4::text[]) AND ${dailyRecordVisibility('$5', reader.permissions.includes('project.approval.view'))} AND d.record_date<=$3::date))
       UNION ALL
       SELECT 'equipment', d.id, d.content->>'equipmentName', d.content->>'usagePart',
              nullif(d.content->>'annualInspectionUntil','')::date
       FROM daily_records d
       WHERE d.tenant_id=$1 AND d.project_id=$2 AND d.group_code='acceptance' AND d.sub_type='equipment_entry'
         AND d.status=ANY($4::text[]) AND ${dailyRecordVisibility('$5', reader.permissions.includes('project.approval.view'))} AND nullif(d.content->>'entryDate','')::date<=$3::date
         AND (nullif(d.content->>'exitDate','') IS NULL OR nullif(d.content->>'exitDate','')::date>$3::date)
     )
     SELECT kind, id, name, detail, deadline, deadline-$3::date AS days
     FROM deadlines WHERE deadline <= $3::date+30 ORDER BY deadline, kind, id`,
    [scope.tenantId, scope.projectId, today, LEDGER_RECORD_STATUSES, reader.userId],
  );
  return result.rows;
}
