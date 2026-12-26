import { dailyRecordVisibility, type RecordReader } from './daily-record-visibility.ts';
/**
 * F-45 台账查询数据层。
 *
 * 台账 =「从每日记录实时汇总的明细表（有数据来源的台账）」+「该台账目录里上传的文件（F-44 资料域）」，
 * 不另建业务表复制每日记录内容（只新建 ledger_exports 记导出次数）。
 *
 * 来源只写在本文件的 `LEDGER_SOURCES` 一处；台账代码与名称直接引用 F-48 的
 * `LIDA_LEDGER_CARDS`（立达台账查询页 33 张卡片），目录代码为 `f<立达目录id>`。
 */

import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { archiveFolderCodeOfId } from './archive-catalog.ts';
import { archiveVisibilitySql, type ArchiveViewer } from './archive-files.ts';
import { LIDA_LEDGER_CARDS } from './archive-tree.ts';
import { dailyRecordSubTypeLabel } from './daily-records-catalog.ts';
import { aggregateNonconformityLedger } from './ledger-nonconformity.ts';
import { aggregateNoticeLedger } from './ledger-notices.ts';
import { aggregatePersonnelLedger } from './ledger-personnel.ts';

/** 台账纳入的记录状态：暂存是未完成的草稿，不纳入台账。 */
export const LEDGER_RECORD_STATUSES = ['submitted', 'approved', 'returned'] as const;
export type LedgerRecordStatus = (typeof LEDGER_RECORD_STATUSES)[number];

/** 台账查询页与三个台账接口共用的项目级权限点。 */
export const LEDGER_VIEW_PERMISSION = 'project.ledger.view';

/**
 * 立达台账目录 id → 我方台账代码。
 * 立达只有一张「不合格项（质量/安全）处理台账」，我方合并为 `nonconformity`；
 * 立达把「检验批、分项」「分部」「单位」做成三张，我方按立达拆成三个代码。
 */
const LEDGER_CODE_BY_FOLDER_ID = {
  236: 'hazard_inspection',
  237: 'hazard_side_station',
  238: 'hazard_acceptance',
  245: 'quality_notice',
  246: 'safety_notice',
  248: 'contact_sheet',
  121: 'nonconformity',
  249: 'side_station',
  255: 'check',
  257: 'meeting',
  119: 'material_entry',
  120: 'witness_sampling',
  262: 'safety_acceptance',
  263: 'inspection_lot_acceptance',
  264: 'division_acceptance',
  265: 'unit_acceptance',
  124: 'contractor_qualification',
  125: 'personnel_qualification',
  126: 'equipment',
  268: 'contractor_personnel',
  127: 'technical_documents',
  128: 'contract',
  243: 'construction_plan_review',
  244: 'supervision_plans',
  122: 'progress_payment',
  247: 'investment_advice',
  258: 'site_visa',
  259: 'price_inquiry',
  123: 'design_change',
  260: 'schedule_claim',
  261: 'cost_claim',
  256: 'migrant_worker_check',
  269: 'weather',
} as const satisfies Record<(typeof LIDA_LEDGER_CARDS)[number]['folderId'], string>;

type LedgerCode = (typeof LEDGER_CODE_BY_FOLDER_ID)[keyof typeof LEDGER_CODE_BY_FOLDER_ID];

export interface LedgerRecordsSource {
  readonly kind: 'records';
  readonly groupCode: string;
  readonly subTypes: readonly string[];
}

export interface LedgerFilesSource {
  readonly kind: 'files';
}

export interface LedgerPendingSource {
  readonly kind: 'pending';
  readonly reason: string;
}

/** F-62 通知单台账：已被总监即时审批通过的通知单，按质量/安全勾选分表。 */
export interface LedgerNoticesSource {
  readonly kind: 'notices';
  readonly category: 'quality' | 'safety';
}

/** F-62 施工单位人员台账：本项目施工人员花名册。 */
export interface LedgerPersonnelSource {
  readonly kind: 'personnel';
}

/** F-66 不合格项台账：由每日记录提醒时间生成的 5 类事件。 */
export interface LedgerReminderEventsSource {
  readonly kind: 'reminder_events';
}

export type LedgerSource =
  | LedgerRecordsSource
  | LedgerFilesSource
  | LedgerPendingSource
  | LedgerNoticesSource
  | LedgerPersonnelSource
  | LedgerReminderEventsSource;

/**
 * 33 个台账的数据来源（规格 §2.10 + 任务说明 1.1）。
 * 用 `satisfies Record<LedgerCode, …>` 让 TypeScript 在少写或多写台账代码时直接报错。
 */
const LEDGER_SOURCES = {
  hazard_inspection: { kind: 'records', groupCode: 'inspection', subTypes: ['hazard'] },
  hazard_side_station: { kind: 'records', groupCode: 'side_station', subTypes: ['hazard'] },
  hazard_acceptance: { kind: 'records', groupCode: 'acceptance', subTypes: ['hazard'] },
  quality_notice: { kind: 'notices', category: 'quality' },
  safety_notice: { kind: 'notices', category: 'safety' },
  contact_sheet: { kind: 'records', groupCode: 'document', subTypes: ['contact_sheet'] },
  nonconformity: { kind: 'reminder_events' },
  side_station: { kind: 'records', groupCode: 'side_station', subTypes: ['quality', 'safety'] },
  check: { kind: 'records', groupCode: 'check', subTypes: ['periodic', 'special', 'external'] },
  meeting: { kind: 'records', groupCode: 'meeting', subTypes: ['first_site', 'regular', 'topic'] },
  material_entry: { kind: 'records', groupCode: 'material_inspection', subTypes: ['entry'] },
  witness_sampling: { kind: 'records', groupCode: 'sampling', subTypes: ['witness'] },
  safety_acceptance: { kind: 'records', groupCode: 'acceptance', subTypes: ['safety'] },
  inspection_lot_acceptance: {
    kind: 'records',
    groupCode: 'acceptance',
    subTypes: ['inspection_lot'],
  },
  division_acceptance: {
    kind: 'records',
    groupCode: 'acceptance',
    subTypes: ['division'],
  },
  unit_acceptance: {
    kind: 'records',
    groupCode: 'acceptance',
    subTypes: ['unit'],
  },
  contractor_qualification: {
    kind: 'records',
    groupCode: 'review',
    subTypes: ['company_qualification'],
  },
  personnel_qualification: {
    kind: 'records',
    groupCode: 'review',
    subTypes: ['personnel_qualification'],
  },
  equipment: { kind: 'records', groupCode: 'acceptance', subTypes: ['equipment_entry'] },
  contractor_personnel: { kind: 'personnel' },
  technical_documents: { kind: 'files' },
  contract: { kind: 'files' },
  construction_plan_review: {
    kind: 'records',
    groupCode: 'review',
    subTypes: ['construction_plan'],
  },
  supervision_plans: { kind: 'files' },
  progress_payment: {
    kind: 'records',
    groupCode: 'payment_claim',
    subTypes: ['construction_payment'],
  },
  investment_advice: {
    kind: 'records',
    groupCode: 'payment_claim',
    subTypes: ['investment_advice'],
  },
  site_visa: { kind: 'records', groupCode: 'document', subTypes: ['site_visa'] },
  price_inquiry: { kind: 'records', groupCode: 'document', subTypes: ['price_inquiry'] },
  design_change: { kind: 'records', groupCode: 'document', subTypes: ['design_change'] },
  schedule_claim: {
    kind: 'records',
    groupCode: 'payment_claim',
    subTypes: ['schedule_claim'],
  },
  cost_claim: { kind: 'records', groupCode: 'payment_claim', subTypes: ['cost_claim'] },
  migrant_worker_check: {
    kind: 'records',
    groupCode: 'check',
    subTypes: ['migrant_worker'],
  },
  weather: { kind: 'records', groupCode: 'construction', subTypes: ['environment'] },
} as const satisfies Readonly<Record<LedgerCode, LedgerSource>>;

export interface LedgerSubType {
  readonly code: string;
  readonly label: string;
}

export interface LedgerDefinition {
  readonly code: LedgerCode;
  readonly name: string;
  /** F-48 资料归档目录代码，例如 `f255`。 */
  readonly folderCode: string;
  readonly source: LedgerSource;
  /** 记录类台账的来源子类型（含中文名）；其他类型为空数组。 */
  readonly subTypes: readonly LedgerSubType[];
}

export const LEDGER_DEFINITIONS: readonly LedgerDefinition[] = LIDA_LEDGER_CARDS.map((card) => {
  const code = LEDGER_CODE_BY_FOLDER_ID[card.folderId];
  const source = LEDGER_SOURCES[code];
  return {
    code,
    name: card.name,
    folderCode: archiveFolderCodeOfId(card.folderId),
    source,
    subTypes:
      source.kind === 'records'
        ? source.subTypes.map((subType) => ({
            code: subType,
            label: dailyRecordSubTypeLabel(source.groupCode, subType) ?? subType,
          }))
        : [],
  };
});

export function findLedgerDefinition(code: string): LedgerDefinition | undefined {
  return LEDGER_DEFINITIONS.find((definition) => definition.code === code);
}

export interface LedgerSummary {
  readonly code: string;
  readonly name: string;
  readonly folderCode: string;
  readonly source: LedgerSource['kind'];
  readonly pendingReason?: string;
  /** 记录类台账的每日记录分组；其他类型为空。 */
  readonly groupCode?: string;
  readonly subTypes: readonly LedgerSubType[];
  readonly recordCount: number;
  readonly approvedCount?: number;
  readonly fileCount: number;
  readonly latestUpdatedAt: Date | null;
  readonly downloadCount: number;
}

interface RecordAggregateRow {
  approved: number;
  group_code: string;
  sub_type: string;
  count: number;
  latest: Date | null;
}

interface FileAggregateRow {
  folder_code: string;
  count: number;
  downloads: string | number;
  latest: Date | null;
}

interface ExportAggregateRow {
  ledger_code: string;
  count: number;
}

function latestOf(left: Date | null, right: Date | null): Date | null {
  if (left === null) return right;
  if (right === null) return left;
  return left.getTime() >= right.getTime() ? left : right;
}

function toNumber(value: string | number): number {
  return typeof value === 'number' ? value : Number(value);
}

/**
 * 33 张台账卡片：纳入记录数、当前用户可见文件数、最近更新、下载量。
 * 与资料库共用项目内部和指定单位的文件可见范围。
 */
export async function listLedgerSummaries(
  db: Db,
  scope: ProjectScope,
  viewer: ArchiveViewer,
  reader?: RecordReader,
): Promise<readonly LedgerSummary[]> {
  const recordsResult = await db.query<RecordAggregateRow>(
    `SELECT d.group_code, d.sub_type, count(*)::int AS count,
            COUNT(*) FILTER (WHERE d.status = 'approved')::int AS approved, max(d.updated_at) AS latest
     FROM daily_records d
     WHERE d.tenant_id = $1 AND d.project_id = $2
       AND d.status = ANY($3::text[]) AND ${dailyRecordVisibility('$4', reader?.permissions.includes('project.approval.view') === true)}
     GROUP BY d.group_code, d.sub_type`,
    [scope.tenantId, scope.projectId, LEDGER_RECORD_STATUSES, reader?.userId ?? null],
  );

  const ledgerFolderCodes = LEDGER_DEFINITIONS.map((definition) => definition.folderCode);
  const visibility = archiveVisibilitySql('df', scope, '$4', viewer);
  const filesResult = await db.query<FileAggregateRow>(
    `SELECT df.folder_code, count(*)::int AS count,
            COALESCE(sum(df.download_count), 0)::bigint AS downloads,
            max(df.created_at) AS latest
     FROM document_files df
     WHERE df.tenant_id = $1 AND df.project_id = $2
       AND df.folder_code = ANY($3::text[])
       AND ${visibility.sql}
     GROUP BY df.folder_code`,
    [scope.tenantId, scope.projectId, ledgerFolderCodes, visibility.value],
  );

  const exportsResult = await db.query<ExportAggregateRow>(
    `SELECT ledger_code, count(*)::int AS count
     FROM ledger_exports
     WHERE tenant_id = $1 AND project_id = $2
     GROUP BY ledger_code`,
    [scope.tenantId, scope.projectId],
  );

  // F-62：通知单两张台账与施工单位人员台账的纳入条数与最近更新。
  const noticeAggregate = await aggregateNoticeLedger(db, scope);
  const personnelAggregate = await aggregatePersonnelLedger(db, scope);
  // F-66：不合格项台账纳入的提醒事件条数与最近更新。
  const nonconformityAggregate = await aggregateNonconformityLedger(db, scope);

  return LEDGER_DEFINITIONS.map((definition) => {
    const source = definition.source;
    const recordRows =
      source.kind === 'records'
        ? recordsResult.rows.filter(
            (row) =>
              row.group_code === source.groupCode &&
              source.subTypes.includes(row.sub_type),
          )
        : [];
    const recordCount =
      source.kind === 'notices'
        ? noticeAggregate[source.category].count
        : source.kind === 'personnel'
          ? personnelAggregate.count
          : source.kind === 'reminder_events'
            ? nonconformityAggregate.count
            : recordRows.reduce((sum, row) => sum + row.count, 0);
    const recordLatest =
      source.kind === 'notices'
        ? noticeAggregate[source.category].latestUpdatedAt
        : source.kind === 'personnel'
          ? personnelAggregate.latestUpdatedAt
          : source.kind === 'reminder_events'
            ? nonconformityAggregate.latestUpdatedAt
            : recordRows.reduce<Date | null>(
                (latest, row) => latestOf(latest, row.latest),
                null,
              );

    const fileRow = filesResult.rows.find((row) => row.folder_code === definition.folderCode);
    const exportRow = exportsResult.rows.find((row) => row.ledger_code === definition.code);

    return {
      code: definition.code,
      name: definition.name,
      folderCode: definition.folderCode,
      source: definition.source.kind,
      ...(definition.source.kind === 'pending'
        ? { pendingReason: definition.source.reason }
        : {}),
      ...(definition.source.kind === 'records'
        ? { groupCode: definition.source.groupCode }
        : {}),
      subTypes: definition.subTypes,
      recordCount,
      ...(source.kind === 'records'
        ? { approvedCount: recordRows.reduce((sum, row) => sum + row.approved, 0) }
        : {}),
      fileCount: fileRow?.count ?? 0,
      latestUpdatedAt: latestOf(recordLatest, fileRow?.latest ?? null),
      downloadCount: (exportRow?.count ?? 0) + toNumber(fileRow?.downloads ?? 0),
    };
  });
}

export interface LedgerPhoto {
  id: string;
  field: string | null;
  eventId: string | null;
}

/** 仅在台账当前页取预览标识。读取图片仍走记录或事件本身的鉴权接口。 */
export async function listLedgerPhotos(
  db: Db, scope: ProjectScope, ids: string[], permissions: readonly string[],
) {
  const photos = new Map<string, LedgerPhoto[]>();
  const records = permissions.includes('project.record.view');
  const events = permissions.includes('project.event.view');
  if (!ids.length || (!records && !events)) return photos;
  const result = await db.query<LedgerPhoto & { record_id: string }>(
    `SELECT daily_record_id AS record_id, id, field_code AS field, NULL::uuid AS "eventId", created_at
       FROM record_attachments
      WHERE $4::boolean AND tenant_id=$1 AND project_id=$2 AND daily_record_id=ANY($3::uuid[])
        AND notice_contact_form_id IS NULL AND claimed_at IS NOT NULL AND payment_inactive IS NULL
        AND mime_type IN ('image/jpeg','image/png')
      UNION ALL
     SELECT e.source_record_id, a.id, NULL, e.id, a.created_at
       FROM project_events e JOIN project_event_attachments a
         ON a.tenant_id=e.tenant_id AND a.project_id=e.project_id AND a.event_id=e.id
      WHERE $5::boolean AND e.tenant_id=$1 AND e.project_id=$2 AND e.source_record_id=ANY($3::uuid[])
        AND NOT e.ledger_void AND a.mime_type IN ('image/jpeg','image/png')
      ORDER BY created_at, id`,
    [scope.tenantId, scope.projectId, ids, records, events],
  );
  for (const { record_id, id, field, eventId } of result.rows) {
    const group = photos.get(record_id) ?? [];
    group.push({ id, field, eventId });
    photos.set(record_id, group);
  }
  return photos;
}

export interface LedgerRecord {
  readonly contractName?: string;
  readonly id: string;
  readonly groupCode: string;
  readonly subType: string;
  readonly recordDate: string;
  readonly content: Readonly<Record<string, unknown>>;
  readonly summary: string;
  readonly status: LedgerRecordStatus;
  readonly createdByUserId: string;
  readonly createdByName: string;
  readonly submittedAt: Date | null;
  readonly decidedAt: Date | null;
}

interface LedgerRecordRow {
  contract_name: string | null;
  id: string;
  group_code: string;
  sub_type: string;
  record_date: string;
  content: unknown;
  summary: string;
  status: LedgerRecordStatus;
  created_by_user_id: string;
  created_by_name: string;
  submitted_at: Date | null;
  decided_at: Date | null;
}

export interface ListLedgerRecordsFilter {
  readonly includeContractName?: boolean;
  readonly subType?: string;
  readonly from?: string;
  readonly to?: string;
  readonly status?: LedgerRecordStatus;
  readonly page: number;
  readonly pageSize: number;
}

export interface ListLedgerRecordsResult {
  readonly items: readonly LedgerRecord[];
  readonly total: number;
}

/** 记录类台账的明细；按填写日期、创建时间倒序。 */
export async function listLedgerRecords(
  db: Db,
  scope: ProjectScope,
  source: LedgerRecordsSource,
  filter: ListLedgerRecordsFilter,
  reader?: RecordReader,
): Promise<ListLedgerRecordsResult> {
  const params: unknown[] = [
    scope.tenantId,
    scope.projectId,
    source.groupCode,
    source.subTypes,
  ];
  const conditions = [
    'd.tenant_id = $1',
    'd.project_id = $2',
    'd.group_code = $3',
    'd.sub_type = ANY($4::text[])',
    'd.status = ANY($5::text[])',
  ];
  params.push(LEDGER_RECORD_STATUSES);
  if (reader) {
    params.push(reader.userId);
    conditions.push(dailyRecordVisibility('$6', reader.permissions.includes('project.approval.view')));
  } else {
    // 系统生成归档台账时只读已生效记录。
    conditions.push("d.status = 'approved'");
  }

  if (filter.subType !== undefined) {
    params.push(filter.subType);
    conditions.push(`d.sub_type = $${params.length}`);
  }
  if (filter.from !== undefined) {
    params.push(filter.from);
    conditions.push(`d.record_date >= $${params.length}::date`);
  }
  if (filter.to !== undefined) {
    params.push(filter.to);
    conditions.push(`d.record_date <= $${params.length}::date`);
  }
  if (filter.status !== undefined) {
    params.push(filter.status);
    conditions.push(`d.status = $${params.length}`);
  }

  const where = conditions.join(' AND ');
  const countResult = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM daily_records d WHERE ${where}`,
    params,
  );

  const offset = (filter.page - 1) * filter.pageSize;
  const listParams = [...params, filter.pageSize, offset];
  const contractName = filter.includeContractName && source.subTypes.includes('construction_payment')
    ? `(SELECT df.original_name FROM document_files df
         WHERE df.tenant_id=d.tenant_id AND df.project_id=d.project_id AND df.folder_code='f17'
           AND df.publication IN ('internal','public') AND df.id=CASE
             WHEN d.content->>'contractFileId' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
             THEN (d.content->>'contractFileId')::uuid END)`
    : 'NULL';
  const result = await db.query<LedgerRecordRow>(
    `SELECT ${contractName} AS contract_name, d.id, d.group_code, d.sub_type, d.record_date, d.content, d.summary, d.status,
            d.created_by_user_id, u.display_name AS created_by_name, d.submitted_at, d.decided_at
     FROM daily_records d
     INNER JOIN users u ON u.id = d.created_by_user_id
     WHERE ${where}
     ORDER BY d.record_date DESC, d.created_at DESC, d.id DESC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );

  return {
    items: result.rows.map((row) => ({
      id: row.id,
      ...(row.contract_name ? { contractName: row.contract_name } : {}),
      groupCode: row.group_code,
      subType: row.sub_type,
      recordDate: row.record_date,
      content:
        typeof row.content === 'object' && row.content !== null && !Array.isArray(row.content)
          ? (row.content as Record<string, unknown>)
          : {},
      summary: row.summary,
      status: row.status,
      createdByUserId: row.created_by_user_id,
      createdByName: row.created_by_name,
      submittedAt: row.submitted_at,
      decidedAt: row.decided_at,
    })),
    total: countResult.rows[0]?.total ?? 0,
  };
}

/** 记录一次导出并返回新的下载量（导出次数 + 当前用户可见文件下载量）。 */
export async function recordLedgerExport(
  db: Db,
  scope: ProjectScope,
  definition: LedgerDefinition,
  exportedByUserId: string,
  viewer: ArchiveViewer,
): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO ledger_exports (tenant_id, project_id, ledger_code, exported_by_user_id)
       VALUES ($1, $2, $3, $4)`,
      [scope.tenantId, scope.projectId, definition.code, exportedByUserId],
    );

    const exportCount = await tx.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM ledger_exports
       WHERE tenant_id = $1 AND project_id = $2 AND ledger_code = $3`,
      [scope.tenantId, scope.projectId, definition.code],
    );

    const visibility = archiveVisibilitySql('df', scope, '$4', viewer);
    const fileDownloads = await tx.query<{ downloads: string | number }>(
      `SELECT COALESCE(sum(df.download_count), 0)::bigint AS downloads
       FROM document_files df
       WHERE df.tenant_id = $1 AND df.project_id = $2 AND df.folder_code = $3
         AND ${visibility.sql}`,
      [scope.tenantId, scope.projectId, definition.folderCode, visibility.value],
    );

    return (
      (exportCount.rows[0]?.count ?? 0) + toNumber(fileDownloads.rows[0]?.downloads ?? 0)
    );
  });
}
