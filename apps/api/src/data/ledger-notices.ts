/**
 * F-62 质量通知单台账 / 安全通知单台账。
 *
 * 立达口径（台账目录 245/246 系统生成的 xlsx 表头与取值规律）：纳入
 * 「通知单」（不含联系单）且已即时审批通过的单据，按单据自身的质量/安全
 * 勾选分到两张台账；「复查人/复查结论」取对应事件最近一条处理记录。
 * 单据文件按已生成的归档和事件实际上传情况显示。
 */

import type { LedgerFile, LedgerLinks } from './ledger-fields.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import type { LedgerNoticesSource } from './ledgers.ts';
import {
  findLedgerProjectName,
  formatDotDate,
  latestDate,
  type LedgerTableFilter,
  type LedgerTableResult,
} from './ledger-table.ts';

export const NOTICE_LEDGER_COLUMNS = [
  '序号',
  '事由',
  '签发日期',
  '发文对象',
  '抄送单位',
  '监理复查人',
  '复查结论',
  '通知单及回复单',
] as const;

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
  author: string | null;
  archive: boolean;
  issued: boolean;
  reviewed: boolean;
  reply_count: number;
  linked_files: LedgerFile[] | null;
  rounds: number;
  contractor: string | null;
  overdue: boolean;
  id: string;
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
       AND NOT f.ledger_void AND f.kind = 'notice' AND f.approval_status = 'approved'`,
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
  includeFiles = false,
): Promise<LedgerTableResult & { links?: LedgerLinks[] }> {
  const params: unknown[] = [scope.tenantId, scope.projectId, source.category === 'quality'];
  const conditions = [
    'f.tenant_id = $1',
    'f.project_id = $2',
    `(($3::boolean AND f.is_quality) OR (NOT $3::boolean AND f.is_safety))`,
    `NOT f.ledger_void AND f.kind = 'notice'`,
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
    `SELECT f.id, f.created_by_user_id AS author, f.processing_time, f.reason, f.recipient, f.cc,
            ${includeFiles ? `(SELECT json_agg(json_build_object('name',doc.name,'id',doc.id,
                'kind',doc.kind,'event',doc.event_id,'imageKey',doc.image_key) ORDER BY doc.created_at, doc.id)
              FROM (
                SELECT df.original_name AS name, df.created_at, df.id, 'archive' AS kind, NULL::uuid AS event_id, NULL::text AS image_key
                FROM document_files df
                WHERE df.tenant_id=f.tenant_id AND df.project_id=f.project_id
                  AND df.publication IN ('internal','public')
                  AND df.folder_code = ANY(CASE WHEN $3::boolean THEN ARRAY['f49','f50'] ELSE ARRAY['f51','f52'] END)
                  AND (df.generated_key IN ('issue/' || f.id::text, 'review/' || f.id::text)
                    OR df.generated_key LIKE 'reply/' || f.id::text || '/%')
                UNION ALL
                SELECT a.file_name, a.created_at, a.id, 'event', a.event_id,
                  CASE WHEN a.mime_type IN ('image/jpeg','image/png') THEN a.storage_key END
                FROM project_event_attachments a
                JOIN project_events e ON e.id=a.event_id AND e.tenant_id=a.tenant_id AND e.project_id=a.project_id
                WHERE e.tenant_id=f.tenant_id AND e.project_id=f.project_id AND e.source_type='notice' AND e.source_id=f.id
                UNION ALL
                SELECT ra.file_name, ra.created_at, ra.id, 'record', NULL::uuid,
                  CASE WHEN ra.mime_type IN ('image/jpeg','image/png') THEN ra.storage_key END
                FROM record_attachments ra
                WHERE ra.tenant_id=f.tenant_id AND ra.project_id=f.project_id
                  AND ra.notice_contact_form_id=f.id AND ra.claimed_at IS NOT NULL AND ra.payment_inactive IS NULL
              ) doc)` : 'NULL'} AS linked_files,
            handled.handled_by_name, handled.conclusion, p.name AS project_name, f.archive,
            contractor.name AS contractor, assigned.status<>1 AND assigned.due_at<now() AND assigned.contractor_id IS NOT NULL AS overdue,
            (SELECT count(*)::int FROM rectification_replies r
             WHERE r.tenant_id=f.tenant_id AND r.project_id=f.project_id AND r.event_id=assigned.id) AS rounds,
            EXISTS (SELECT 1 FROM document_files df
              WHERE df.tenant_id = f.tenant_id AND df.project_id = f.project_id
                AND df.folder_code = CASE WHEN $3::boolean THEN 'f49' ELSE 'f51' END
                AND df.generated_key = 'issue/' || f.id::text) AS issued,
            EXISTS (SELECT 1 FROM document_files df
              WHERE df.tenant_id = f.tenant_id AND df.project_id = f.project_id
                AND df.folder_code = CASE WHEN $3::boolean THEN 'f50' ELSE 'f52' END
                AND df.generated_key = 'review/' || f.id::text) AS reviewed,
            (SELECT count(*)::int FROM project_event_attachments a
             JOIN project_events e ON e.tenant_id = a.tenant_id AND e.project_id = a.project_id AND e.id = a.event_id
             WHERE e.tenant_id = f.tenant_id AND e.project_id = f.project_id AND e.source_type = 'notice'
               AND e.source_id = f.id AND a.kind = 'reply_file') AS reply_count
     FROM notice_contact_forms f
     INNER JOIN projects p ON p.tenant_id = f.tenant_id AND p.id = f.project_id
     LEFT JOIN project_events assigned ON assigned.tenant_id=f.tenant_id AND assigned.project_id=f.project_id AND assigned.source_id=f.id
     LEFT JOIN parties contractor ON contractor.tenant_id=f.tenant_id AND contractor.id=assigned.contractor_id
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
    row.reason ?? '',
    formatDotDate(row.processing_time),
    row.recipient ?? '',
    row.cc ?? '',
    row.handled_by_name ?? '',
    row.conclusion ?? '',
    row.linked_files?.filter(file => !file.imageKey).map((file) => file.name).join('\n') ?? [
      row.issued ? '通知单已归档' : row.archive ? '未生成通知单' : '未选择归档',
      row.reviewed ? '复查记录已归档' : '',
      row.contractor ? `${row.contractor}已回复 ${row.rounds} 次` : '',
      row.overdue ? '已逾期' : '',
      row.reply_count ? `回复文件 ${row.reply_count} 份` : '',
    ].filter(Boolean).join('，'),
  ]);

  return {
    ...(includeFiles ? { links: result.rows.map((row) => ({ H: row.linked_files ?? [] })) } : {}),
    columns: [...NOTICE_LEDGER_COLUMNS],
    changeTargets: result.rows.map(row => ({ id: row.id, author: row.author })),
    rows,
    total: counted.rows[0]?.total ?? 0,
    projectName: result.rows[0]?.project_name ?? (await findLedgerProjectName(db, scope)),
  };
}
