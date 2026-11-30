/**
 * F-62 质量通知单台账 / 安全通知单台账。
 *
 * 立达口径（台账目录 245/246 系统生成的 xlsx 表头与取值规律）：纳入
 * 「通知单」（不含联系单）且已即时审批通过的单据，按单据自身的质量/安全
 * 勾选分到两张台账；「复查人/复查结论」取对应事件最近一条处理记录。
 * 「通知单及回复单」立达是系统生成的单据文件，我方不生成单据文件，
 * 立达口径未接入，显示「待接入」。
 */

import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import type { LedgerNoticesSource } from './ledgers.ts';
import {
  findLedgerProjectName,
  formatDotDate,
  formatNoticeNumber,
  latestDate,
  type LedgerTableFilter,
  type LedgerTableResult,
} from './ledger-table.ts';

export const NOTICE_LEDGER_COLUMNS = [
  '序号',
  '通知单编号',
  '事由',
  '签发日期',
  '发文对象',
  '抄送单位',
  '监理复查人',
  '复查结论',
  '通知单及回复单',
] as const;

/** 立达口径未接入：通知单及回复单是立达系统生成的文件，我方不生成。 */
export const NOTICE_LEDGER_ATTACHMENT_PENDING = '待接入';

export interface NoticeLedgerCategoryAggregate {
  readonly count: number;
  readonly latestUpdatedAt: Date | null;
}

export interface NoticeLedgerAggregate {
  readonly quality: NoticeLedgerCategoryAggregate;
  readonly safety: NoticeLedgerCategoryAggregate;
}

interface NoticeAggregateRow {
  is_quality: boolean;
  is_safety: boolean;
  latest: Date;
}

interface NoticeLedgerRow {
  id: string;
  created_at: Date;
  processing_time: string | null;
  reason: string | null;
  recipient: string | null;
  cc: string | null;
  handled_by_name: string | null;
  conclusion: string | null;
  project_name: string;
}

/** 卡片「纳入条数」「最近更新」：审批通过时间与最近处理时间取较晚者。 */
export async function aggregateNoticeLedger(
  db: Db,
  scope: ProjectScope,
): Promise<NoticeLedgerAggregate> {
  const result = await db.query<NoticeAggregateRow>(
    `SELECT f.is_quality, f.is_safety,
            GREATEST(
              COALESCE(approved.last_decided_at, f.created_at),
              COALESCE(handled.last_handled_at, f.created_at)
            ) AS latest
     FROM notice_contact_forms f
     LEFT JOIN LATERAL (
       SELECT max(a.decided_at) AS last_decided_at
       FROM approval_logs a
       WHERE a.tenant_id = f.tenant_id AND a.project_id = f.project_id
         AND a.target_type = 'notice_contact_form' AND a.target_id = f.id
         AND a.decision = 'approved'
     ) approved ON TRUE
     LEFT JOIN LATERAL (
       SELECT max(r.handled_at) AS last_handled_at
       FROM project_events e
       INNER JOIN project_event_records r
         ON r.tenant_id = e.tenant_id AND r.project_id = e.project_id AND r.event_id = e.id
       WHERE e.tenant_id = f.tenant_id AND e.project_id = f.project_id
         AND e.source_type = 'notice' AND e.source_id = f.id
     ) handled ON TRUE
     WHERE f.tenant_id = $1 AND f.project_id = $2
       AND f.kind = 'notice' AND f.approval_status = 'approved'`,
    [scope.tenantId, scope.projectId],
  );

  let qualityCount = 0;
  let safetyCount = 0;
  let qualityLatest: Date | null = null;
  let safetyLatest: Date | null = null;
  for (const row of result.rows) {
    if (row.is_quality) {
      qualityCount += 1;
      qualityLatest = latestDate(qualityLatest, row.latest);
    }
    if (row.is_safety) {
      safetyCount += 1;
      safetyLatest = latestDate(safetyLatest, row.latest);
    }
  }
  return {
    quality: { count: qualityCount, latestUpdatedAt: qualityLatest },
    safety: { count: safetyCount, latestUpdatedAt: safetyLatest },
  };
}

/** 按通知单创建时间正序；序号在分页范围内连续，取全表序号。 */
export async function listNoticeLedgerRows(
  db: Db,
  scope: ProjectScope,
  source: LedgerNoticesSource,
  filter: LedgerTableFilter,
): Promise<LedgerTableResult> {
  const params: unknown[] = [scope.tenantId, scope.projectId, source.category === 'quality'];
  const conditions = [
    'f.tenant_id = $1',
    'f.project_id = $2',
    `(($3::boolean AND f.is_quality) OR (NOT $3::boolean AND f.is_safety))`,
    `f.kind = 'notice'`,
    `f.approval_status = 'approved'`,
  ];
  if (filter.from !== undefined) {
    params.push(filter.from);
    conditions.push(`f.processing_time >= $${params.length}::date`);
  }
  if (filter.to !== undefined) {
    params.push(filter.to);
    conditions.push(`f.processing_time <= $${params.length}::date`);
  }
  const where = conditions.join(' AND ');

  const counted = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM notice_contact_forms f WHERE ${where}`,
    params,
  );

  const offset = (filter.page - 1) * filter.pageSize;
  const listParams = [...params, filter.pageSize, offset];
  const result = await db.query<NoticeLedgerRow>(
    `SELECT f.id, f.created_at, f.processing_time, f.reason, f.recipient, f.cc,
            handled.handled_by_name, handled.conclusion, p.name AS project_name
     FROM notice_contact_forms f
     INNER JOIN projects p ON p.tenant_id = f.tenant_id AND p.id = f.project_id
     LEFT JOIN LATERAL (
       SELECT u.display_name AS handled_by_name, r.conclusion
       FROM project_events e
       INNER JOIN project_event_records r
         ON r.tenant_id = e.tenant_id AND r.project_id = e.project_id AND r.event_id = e.id
       INNER JOIN users u ON u.id = r.handled_by_user_id
       WHERE e.tenant_id = f.tenant_id AND e.project_id = f.project_id
         AND e.source_type = 'notice' AND e.source_id = f.id
       ORDER BY r.handled_at DESC, r.id DESC
       LIMIT 1
     ) handled ON TRUE
     WHERE ${where}
     ORDER BY f.created_at ASC, f.id ASC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );

  const rows = result.rows.map((row, index) => [
    String(offset + index + 1),
    formatNoticeNumber(row.created_at),
    row.reason ?? '',
    formatDotDate(row.processing_time),
    row.recipient ?? '',
    row.cc ?? '',
    row.handled_by_name ?? '',
    row.conclusion ?? '',
    NOTICE_LEDGER_ATTACHMENT_PENDING,
  ]);

  return {
    columns: [...NOTICE_LEDGER_COLUMNS],
    rows,
    total: counted.rows[0]?.total ?? 0,
    projectName: result.rows[0]?.project_name ?? (await findLedgerProjectName(db, scope)),
  };
}