import type { ProjectScope } from '../permissions/scope.ts';
import { dailyRecordSubTypeLabel } from './daily-records-catalog.ts';
import type { Db } from './db.ts';

interface SourceRow {
  record_date: string;
  group_code: string;
  sub_type: string;
  summary: string;
  category: string | null;
}

/** 仅从已通过记录提取本期工作摘要，不推断下期计划、评价或审批意见。 */
export async function reportSource(
  db: Db,
  scope: ProjectScope,
  period: { kind: 'weekly' | 'monthly' | 'periodic'; from: string; to: string },
) {
  const result = await db.query<SourceRow>(
    `SELECT record_date, group_code, sub_type, summary, content->>'category' AS category
     FROM daily_records
     WHERE tenant_id = $1 AND project_id = $2 AND status = 'approved'
       AND record_date BETWEEN $3::date AND $4::date
       AND group_code IN ('construction', 'inspection', 'side_station', 'acceptance', 'sampling',
                          'material_inspection', 'check')
     ORDER BY record_date, created_at, id`,
    [scope.tenantId, scope.projectId, period.from, period.to],
  );
  const fields: Record<string, string> = {};
  const weekly = period.kind === 'weekly';
  let omitted = 0;
  for (const row of result.rows) {
    let key: string;
    if (row.group_code === 'construction' && row.sub_type === 'progress') {
      key = weekly ? 'progressCompleted' : 'finishedProgress';
      if (period.kind === 'periodic') key = 'periodProgress';
    } else if (row.sub_type === 'safety' || row.sub_type === 'hazard' || row.category === 'safety') {
      key = weekly ? 'safetySupervision' : 'safetySupervisionWork';
    } else if (['inspection', 'side_station', 'acceptance', 'sampling', 'material_inspection'].includes(row.group_code)
        || row.category === 'quality') {
      key = weekly ? 'progressQualityControl' : 'qualityControlWork';
    } else {
      continue;
    }
    if (!row.summary.trim()) continue;
    const line = `${row.record_date} ${dailyRecordSubTypeLabel(row.group_code, row.sub_type)}　${row.summary}`;
    const next = fields[key] ? `${fields[key]}\n${line}` : line;
    if (next.length > 2000) {
      omitted += 1;
      continue;
    }
    fields[key] = next;
  }
  return { fields, omitted };
}
