/**
 * F-62 施工单位人员台账。
 *
 * 人员 = 本项目 `qualification_personnel` 全部行；所属单位与报审时间取来源
 * 「人员资格审查」每日记录，来源记录删除后两列为空。累计在场时间为
 * 我方口径（立达该台账当前 0 行，算法未获取），见 `inclusiveDays`。
 * 电话号码内部成员看完整值、外部成员看打码值，导出沿用同一口径。
 */

import { redactPhone } from '@mengine/shared';

import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import {
  findLedgerProjectName,
  formatDotDate,
  inclusiveDays,
  shanghaiToday,
  type LedgerTableFilter,
  type LedgerTableResult,
} from './ledger-table.ts';

export const PERSONNEL_LEDGER_COLUMNS = [
  '序号',
  '所属单位',
  '岗位名称',
  '姓名',
  '电话号码',
  '证书名称',
  '证书编号',
  '有效期至',
  '报审时间',
  '离场时间',
  '累计在场时间（天）',
] as const;

export interface PersonnelLedgerAggregate {
  readonly count: number;
  readonly latestUpdatedAt: Date | null;
}

interface PersonnelLedgerRow {
  author: string | null;
  change_id: string | null;
  id: string;
  name: string;
  position: string | null;
  phone: string | null;
  cert_name: string | null;
  cert_no: string | null;
  valid_until: string | null;
  leave_time: string | null;
  record_date: string | null;
  unit: string | null;
  project_name: string;
}

/** 卡片「纳入条数」「最近更新」：人员表 `updated_at` 最大值。 */
export async function aggregatePersonnelLedger(
  db: Db,
  scope: ProjectScope,
): Promise<PersonnelLedgerAggregate> {
  const result = await db.query<{ count: number; latest: Date | null }>(
    `SELECT count(*)::int AS count, max(updated_at) AS latest
     FROM qualification_personnel
     WHERE NOT ledger_void AND tenant_id = $1 AND project_id = $2`,
    [scope.tenantId, scope.projectId],
  );
  return {
    count: result.rows[0]?.count ?? 0,
    latestUpdatedAt: result.rows[0]?.latest ?? null,
  };
}

/** 按报审时间正序，再按姓名；报审时间为空的行排最后。 */
export async function listPersonnelLedgerRows(
  db: Db,
  scope: ProjectScope,
  filter: LedgerTableFilter,
  canSeeInternal: boolean,
): Promise<LedgerTableResult> {
  const params: unknown[] = [scope.tenantId, scope.projectId];
  const conditions = ['NOT p.ledger_void', 'p.tenant_id = $1', 'p.project_id = $2'];
  if (filter.from !== undefined) {
    params.push(filter.from);
    conditions.push(`d.record_date >= $${params.length}::date`);
  }
  if (filter.to !== undefined) {
    params.push(filter.to);
    conditions.push(`d.record_date <= $${params.length}::date`);
  }
  const where = conditions.join(' AND ');

  const counted = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total
     FROM qualification_personnel p
     LEFT JOIN daily_records d
       ON d.tenant_id = p.tenant_id AND d.project_id = p.project_id
      AND d.id = p.source_record_id
     WHERE ${where}`,
    params,
  );

  const offset = (filter.page - 1) * filter.pageSize;
  const listParams = [...params, filter.pageSize, offset];
  const result = await db.query<PersonnelLedgerRow>(
    `SELECT CASE WHEN d.id IS NULL OR d.status='approved' THEN p.id END AS change_id,
            d.created_by_user_id AS author, p.id, p.name, p.position, p.phone, p.cert_name, p.cert_no,
            p.valid_until, p.leave_time, d.record_date, d.content->>'unit' AS unit,
            pr.name AS project_name
     FROM qualification_personnel p
     LEFT JOIN daily_records d
       ON d.tenant_id = p.tenant_id AND d.project_id = p.project_id
      AND d.id = p.source_record_id
     INNER JOIN projects pr ON pr.tenant_id = p.tenant_id AND pr.id = p.project_id
     WHERE ${where}
     ORDER BY d.record_date ASC NULLS LAST, p.name ASC, p.id ASC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );

  const today = filter.today ?? shanghaiToday();
  const rows = result.rows.map((row, index) => {
    const phone =
      row.phone === null ? '' : canSeeInternal ? row.phone : redactPhone(row.phone) ?? '';
    const reportDate = row.record_date;
    const presentDays =
      reportDate === null ? '' : String(inclusiveDays(reportDate, row.leave_time ?? today));
    return [
      String(offset + index + 1),
      row.unit ?? '',
      row.position ?? '',
      row.name,
      phone,
      row.cert_name ?? '',
      row.cert_no ?? '',
      formatDotDate(row.valid_until),
      formatDotDate(reportDate),
      formatDotDate(row.leave_time),
      presentDays,
    ];
  });

  return {
    columns: [...PERSONNEL_LEDGER_COLUMNS],
    changeTargets: result.rows.map(row => ({ id: row.change_id, author: row.author })),
    rows,
    total: counted.rows[0]?.total ?? 0,
    projectName: result.rows[0]?.project_name ?? (await findLedgerProjectName(db, scope)),
  };
}