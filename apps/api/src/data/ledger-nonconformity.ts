/**
 * F-66 不合格项（质量/安全）处理台账（事件提醒）。
 *
 * 立达口径（目录 121 系统生成的 xlsx + 事件接口 + 审批记录，逐行核对）：
 * 只纳入由每日记录「提醒时间」生成的 5 类事件（通知单/联系单来源不进），
 * 全部状态都进，按事件生成时间倒序，序号从 1 连续编号。
 *
 * 监理复查人取来源记录最近一条审批通过的审批人；整改日期、结论、是否通过
 * 取事件最近一条处理记录。立达该台账「监理复查结论」恒为空（立达未写入），
 * 我方口径按 F-62 通知单台账的「复查结论」取最近处理记录结论，不照搬空列。
 */

import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import {
  findLedgerProjectName,
  type LedgerTableFilter,
  type LedgerTableResult,
} from './ledger-table.ts';

/** 由每日记录提醒时间生成的 5 类事件来源；通知单/联系单来源不纳入。 */
export const NONCONFORMITY_EVENT_SOURCE_TYPES = [
  'inspection_quality',
  'inspection_safety',
  'acceptance_inspection_lot',
  'acceptance_safety',
  'check_external',
] as const;

export const NONCONFORMITY_LEDGER_TITLE = '不合格项（质量/安全）处理台账（事件提醒）';

/** 立达该台账第二行为「项目名称」，与 F-62 的「工程名称」不同。 */
export const NONCONFORMITY_PROJECT_LABEL = '项目名称';

export const NONCONFORMITY_LEDGER_COLUMNS = [
  '序号',
  '不合格项类型',
  '不合格项',
  '检查日期',
  '整改日期',
  '监理复查人',
  '监理复查结论',
  '处理是否通过',
] as const;

export interface NonconformityLedgerAggregate {
  readonly count: number;
  readonly latestUpdatedAt: Date | null;
}

interface NonconformityAggregateRow {
  count: number;
  latest: Date | null;
}

interface NonconformityLedgerRow {
  author: string | null;
  change_id: string | null;
  id: string;
  name: string;
  content: string | null;
  check_date: string;
  rectify_date: string | null;
  reviewer_name: string | null;
  conclusion: string | null;
  passed: boolean | null;
  project_name: string;
}

/**
 * 卡片「纳入条数」「最近更新」：纳入事件条数，最近更新取
 * `max(事件生成时间, 最近处理时间)`。
 */
export async function aggregateNonconformityLedger(
  db: Db,
  scope: ProjectScope,
): Promise<NonconformityLedgerAggregate> {
  const result = await db.query<NonconformityAggregateRow>(
    `SELECT count(*)::int AS count,
            max(GREATEST(e.created_at, COALESCE(handled.last_handled_at, e.created_at))) AS latest
     FROM project_events e
     LEFT JOIN LATERAL (
       SELECT max(r.handled_at) AS last_handled_at
       FROM project_event_records r
       WHERE r.tenant_id = e.tenant_id AND r.project_id = e.project_id
         AND r.event_id = e.id
     ) handled ON TRUE
     WHERE NOT e.ledger_void AND e.tenant_id = $1 AND e.project_id = $2
       AND e.source_type = ANY($3::text[])`,
    [scope.tenantId, scope.projectId, NONCONFORMITY_EVENT_SOURCE_TYPES],
  );
  return {
    count: result.rows[0]?.count ?? 0,
    latestUpdatedAt: result.rows[0]?.latest ?? null,
  };
}

/**
 * 明细：按事件生成时间倒序；日期筛选按事件生成日（Asia/Shanghai）。
 * 序号在分页范围内连续，取全表序号。
 */
export async function listNonconformityLedgerRows(
  db: Db,
  scope: ProjectScope,
  filter: LedgerTableFilter,
): Promise<LedgerTableResult> {
  const params: unknown[] = [scope.tenantId, scope.projectId, NONCONFORMITY_EVENT_SOURCE_TYPES];
  const conditions = [
    'NOT e.ledger_void', 'e.tenant_id = $1',
    'e.project_id = $2',
    'e.source_type = ANY($3::text[])',
  ];
  if (filter.from !== undefined) {
    params.push(filter.from);
    conditions.push(
      `(e.created_at AT TIME ZONE 'Asia/Shanghai')::date >= $${params.length}::date`,
    );
  }
  if (filter.to !== undefined) {
    params.push(filter.to);
    conditions.push(
      `(e.created_at AT TIME ZONE 'Asia/Shanghai')::date <= $${params.length}::date`,
    );
  }
  const where = conditions.join(' AND ');

  const counted = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM project_events e WHERE ${where}`,
    params,
  );

  const offset = (filter.page - 1) * filter.pageSize;
  const listParams = [...params, filter.pageSize, offset];
  const result = await db.query<NonconformityLedgerRow>(
    `SELECT d.id AS change_id, d.created_by_user_id AS author, e.id, e.name, e.content,
            to_char(e.created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY.MM.DD') AS check_date,
            to_char(handled.handled_at AT TIME ZONE 'Asia/Shanghai', 'YYYY.MM.DD')
              AS rectify_date,
            approver.display_name AS reviewer_name,
            handled.conclusion, handled.passed,
            p.name AS project_name
     FROM project_events e
     LEFT JOIN daily_records d ON d.tenant_id=e.tenant_id AND d.project_id=e.project_id
       AND d.id=e.source_record_id AND d.status='approved'
     INNER JOIN projects p ON p.tenant_id = e.tenant_id AND p.id = e.project_id
     LEFT JOIN LATERAL (
       SELECT r.conclusion, r.passed, r.handled_at
       FROM project_event_records r
       WHERE r.tenant_id = e.tenant_id AND r.project_id = e.project_id
         AND r.event_id = e.id
       ORDER BY r.handled_at DESC, r.id DESC
       LIMIT 1
     ) handled ON TRUE
     LEFT JOIN LATERAL (
       SELECT u.display_name
       FROM approval_logs a
       INNER JOIN users u ON u.id = a.decided_by_user_id
       WHERE a.tenant_id = e.tenant_id AND a.project_id = e.project_id
         AND a.target_type = 'daily_record' AND a.target_id = e.source_record_id
         AND a.decision = 'approved'
       ORDER BY a.decided_at DESC, a.id DESC
       LIMIT 1
     ) approver ON TRUE
     WHERE ${where}
     ORDER BY e.created_at DESC, e.id DESC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );

  const rows = result.rows.map((row, index) => [
    String(offset + index + 1),
    row.name,
    row.content ?? '',
    row.check_date,
    row.rectify_date ?? '',
    row.reviewer_name ?? '',
    row.conclusion ?? '',
    row.passed === null ? '' : row.passed ? '是' : '否',
  ]);

  return {
    columns: [...NONCONFORMITY_LEDGER_COLUMNS],
    changeTargets: result.rows.map(row => ({ id: row.change_id, author: row.author })),
    rows,
    total: counted.rows[0]?.total ?? 0,
    projectName: result.rows[0]?.project_name ?? (await findLedgerProjectName(db, scope)),
  };
}