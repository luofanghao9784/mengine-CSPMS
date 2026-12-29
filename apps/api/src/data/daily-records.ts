import { documentFormatting, type Formatting } from './formatting.ts';
/**
 * F-37 每日记录仓储。
 *
 * 所有导出函数第一个参数之后的 `scope` 均为 `ProjectScope`，
 * SQL 同时带 `tenant_id` 与 `project_id` 条件，跨项目/跨公司数据一律查不到。
 */

import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import {
  DAILY_RECORD_WRITABLE_PROJECT_STATUSES,
  buildDailyRecordSummary,
  type DailyRecordStatus,
} from './daily-records-catalog.ts';
import { resolveHazardSnapshot } from './daily-record-hazard.ts';
import { preservePersonnelIdCards, syncQualificationPersonnelFromReview } from './qualification-personnel.ts';
import {
  findNoticeContactForms,
  saveNoticeContactForms,
  type NoticeContactFormWriteInput,
} from './notice-contact-forms.ts';
import {
  listRecordFormUploads,
  listRecordTailAttachments,
  syncRecordFormUploads,
  syncRecordTailAttachments,
  type RecordFormUploadChanges,
  type RecordFormUploadWriteInput,
  type RecordTailAttachmentChanges,
} from './record-attachments.ts';
import {
  archiveRecordFormUploads,
  archiveRecordTailAttachments,
  type RecordTailArchiveOptions,
} from './record-tail-archive.ts';
import { approveInTransaction } from './approvals.ts';
import { dailyRecordVisibility } from './daily-record-visibility.ts';
import type { DailyRecordRecord as BaseRecord, ProjectStatus } from './types.ts';

export type DailyRecordRecord = Omit<BaseRecord, 'status'> & {
  readonly status: DailyRecordStatus;
  readonly hasApprovedForm: boolean;
  readonly pendingChange: 'correct' | 'void' | null;
  readonly voidApplication: { id: string; reason: string; applicant: string } | null;
};

interface DailyRecordRow {
  readonly formatting?: Formatting;
  id: string;
  tenant_id: string;
  project_id: string;
  project_name: string;
  group_code: string;
  sub_type: string;
  record_date: string;
  content: unknown;
  summary: string;
  status: DailyRecordStatus;
  has_approved_form: boolean;
  pending_change: DailyRecordRecord['pendingChange'];
  void_application: DailyRecordRecord['voidApplication'];
  created_by_user_id: string;
  created_by_name: string;
  created_at: Date;
  updated_at: Date;
  submitted_at: Date | null;
  decided_at: Date | null;
  decided_by_user_id: string | null;
  return_reason: string | null;
  watermark: string | null;
}

interface LockedRecordRow {
  updated_at: Date;
  id: string;
  status: DailyRecordStatus;
  group_code: string;
  sub_type: string;
  created_by_user_id: string;
}

// 单据独立审批。删除主记录会级联删除单据和整改事件，列表和删除事务使用同一保护条件。
const HAS_APPROVED_FORM = `EXISTS (
  SELECT 1 FROM notice_contact_forms f
  WHERE f.tenant_id = d.tenant_id AND f.project_id = d.project_id
    AND f.daily_record_id = d.id AND f.approval_status = 'approved'
)`;

const RECORD_SELECT = `SELECT d.id, d.tenant_id, d.project_id, p.name AS project_name,
                              ${HAS_APPROVED_FORM} AS has_approved_form, c.kind AS pending_change,
                              CASE WHEN c.kind = 'void' THEN jsonb_build_object(
                                'id', c.id, 'reason', c.reason, 'applicant', applicant.display_name
                              ) END AS void_application,
                              d.group_code, d.sub_type,
                              d.record_date, d.formatting, d.content, d.summary, d.status,
                              d.created_by_user_id, u.display_name AS created_by_name,
                              d.created_at, d.updated_at, d.submitted_at, d.decided_at,
                              d.decided_by_user_id, d.return_reason, d.watermark
                       FROM daily_records d
                       INNER JOIN users u ON u.id = d.created_by_user_id
                       INNER JOIN projects p ON p.tenant_id = d.tenant_id AND p.id = d.project_id
                       LEFT JOIN payment_changes c ON c.tenant_id = d.tenant_id AND c.project_id = d.project_id
                         AND c.record_id = d.id AND c.status = 'pending'
                       LEFT JOIN users applicant ON applicant.id = c.requested_by`;

const WRITABLE_PROJECT_STATUSES: ReadonlySet<ProjectStatus> = new Set(
  DAILY_RECORD_WRITABLE_PROJECT_STATUSES,
);

function toDailyRecordRecord(
  row: DailyRecordRow,
  viewerUserId: string,
): DailyRecordRecord {
  const content =
    typeof row.content === 'object' && row.content !== null && !Array.isArray(row.content)
      ? (row.content as Record<string, unknown>)
      : {};
  return {
    id: row.id,
    ...(row.formatting ? { formatting: row.formatting } : {}),
    tenantId: row.tenant_id,
    projectId: row.project_id,
    projectName: row.project_name,
    groupCode: row.group_code,
    subType: row.sub_type,
    recordDate: row.record_date,
    content,
    summary: row.summary,
    status: row.status,
    hasApprovedForm: row.has_approved_form,
    pendingChange: row.pending_change,
    voidApplication: row.void_application,
    createdByUserId: row.created_by_user_id,
    createdByName: row.created_by_name,
    createdByMe: row.created_by_user_id === viewerUserId,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    submittedAt: row.submitted_at,
    decidedAt: row.decided_at,
    decidedByUserId: row.decided_by_user_id,
    returnReason: row.return_reason,
    watermark: row.watermark,
  };
}

/** 我方口径：水印内容最多 100 字（立达长度未获取）。 */
export const DAILY_RECORD_WATERMARK_MAX_LENGTH = 100;

/** 空串按「未填写」落库，与单据文本字段同一口径。 */
function normalizeWatermark(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if ([...trimmed].length > DAILY_RECORD_WATERMARK_MAX_LENGTH) {
    throw new DataError(
      DATA_ERROR_CODES.watermarkTooLong,
      `水印内容最多 ${DAILY_RECORD_WATERMARK_MAX_LENGTH} 个字`,
    );
  }
  return trimmed;
}

function hasPermission(permissions: readonly string[], code: string): boolean {
  return permissions.includes(code);
}

function assertWritableProjectStatus(status: ProjectStatus): void {
  if (!WRITABLE_PROJECT_STATUSES.has(status)) {
    throw new DataError(
      DATA_ERROR_CODES.projectNotWritable,
      '当前项目状态不允许写入每日记录',
    );
  }
}

/** 项目行加锁并校验可写状态；项目不存在或越权由范围条件统一返回 not found。 */
export async function lockWritableProject(tx: Db, scope: ProjectScope): Promise<void> {
  const result = await tx.query<{ status: ProjectStatus }>(
    `SELECT status FROM projects
     WHERE tenant_id = $1 AND id = $2
     FOR UPDATE`,
    [scope.tenantId, scope.projectId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new DataError(DATA_ERROR_CODES.projectNotFound, '项目不存在');
  }
  assertWritableProjectStatus(row.status);
}

export interface ListDailyRecordsFilter {
  readonly groupCode: string;
  readonly subType?: string;
  readonly from?: string;
  readonly to?: string;
  readonly status?: DailyRecordStatus;
  readonly view?: 'reported' | 'mineReturned';
  readonly page: number;
  readonly pageSize: number;
}

export interface ListDailyRecordsResult {
  readonly items: readonly DailyRecordRecord[];
  readonly total: number;
}

/** 项目内某分组的每日记录列表；按填写日期、创建时间倒序。 */
export async function listDailyRecords(
  db: Db,
  scope: ProjectScope,
  filter: ListDailyRecordsFilter,
  viewerUserId: string,
  canReview = false,
): Promise<ListDailyRecordsResult> {
  const params: unknown[] = [scope.tenantId, scope.projectId, filter.groupCode, viewerUserId];
  const conditions = [
    'd.tenant_id = $1',
    'd.project_id = $2',
    'd.group_code = $3',
    dailyRecordVisibility('$4', canReview),
  ];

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

  if (filter.view === 'reported') conditions.push("d.status NOT IN ('draft', 'voided')");
  if (filter.view === 'mineReturned') {
    params.push(viewerUserId);
    conditions.push(`d.status = 'returned' AND d.created_by_user_id = $${params.length}`);
  }

  const where = conditions.join(' AND ');
  const countResult = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM daily_records d WHERE ${where}`,
    params,
  );

  const offset = (filter.page - 1) * filter.pageSize;
  const listParams = [...params, filter.pageSize, offset];
  const result = await db.query<DailyRecordRow>(
    `${RECORD_SELECT}
     WHERE ${where}
     ORDER BY d.record_date DESC, d.created_at DESC, d.id DESC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );

  return {
    items: result.rows.map((row) => toDailyRecordRecord(row, viewerUserId)),
    total: countResult.rows[0]?.total ?? 0,
  };
}

type OverviewFilter = Omit<ListDailyRecordsFilter, 'groupCode' | 'view'> & {
  readonly groupCode?: string;
  readonly view?: 'reported' | 'mineReturned' | 'mineDraft' | 'mine' | 'acceptance';
  readonly q?: string;
};

interface DailyRecordOverview {
  items: Array<Pick<DailyRecordRecord,
    'id' | 'groupCode' | 'subType' | 'recordDate' | 'status' | 'summary' | 'createdByMe' | 'createdAt' | 'createdByName'
  > & { coverId: string | null; acceptanceResult: string | null }>;
  total: number;
  byDate: Record<string, number>;
  byStatus: Partial<Record<DailyRecordStatus, number>>;
  groupCount: number;
  typeCount: number;
}

/** 统计和分页读取同一个快照。状态栏保留切换前的各状态总数，列表与日历跟随当前状态。 */
export async function dailyRecordOverview(
  db: Db,
  scope: ProjectScope,
  filter: OverviewFilter,
  viewerUserId: string,
  canReview = false,
): Promise<DailyRecordOverview> {
  const params: unknown[] = [scope.tenantId, scope.projectId, viewerUserId];
  const conditions = [
    'd.tenant_id = $1',
    'd.project_id = $2',
    dailyRecordVisibility('$3', canReview),
  ];
  // 状态栏需要显示已作废数量，默认列表和日历仍只统计未作废的记录。
  if (filter.view === 'reported') conditions.push("d.status NOT IN ('draft', 'voided')");
  if (filter.view === 'acceptance') {
    // 与首页质量验收分母一致，排除报验、未决定和已作废记录。
    conditions.push("d.group_code = 'acceptance' AND d.sub_type IN ('inspection_lot', 'division', 'unit')",
      "d.status = 'approved' AND d.content->>'result' IN ('pass', 'fail')");
  }
  if (filter.view === 'mine') conditions.push('d.created_by_user_id = $3');
  if (filter.view === 'mineDraft') conditions.push("d.status = 'draft'");
  if (filter.view === 'mineReturned') conditions.push("d.status = 'returned' AND d.created_by_user_id = $3");
  if (filter.groupCode !== undefined) {
    params.push(filter.groupCode);
    conditions.push(`d.group_code = $${params.length}`);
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
  if (filter.q) {
    params.push(filter.q);
    const term = `$${params.length}`;
    conditions.push(`(strpos(lower(d.summary), lower(${term})) > 0
      OR strpos(d.record_date::text, ${term}) > 0 OR strpos(d.id::text, lower(${term})) > 0)`);
  }

  const status = params.push(filter.status ?? null);
  const limit = params.push(filter.pageSize);
  const offset = params.push((filter.page - 1) * filter.pageSize);
  const result = await db.query<DailyRecordOverview>(
    `WITH visible AS (
       SELECT d.id, d.group_code, d.sub_type, d.record_date, d.created_at, d.status, d.created_by_user_id
       FROM daily_records d WHERE ${conditions.join(' AND ')}
     ), matching AS (
       SELECT * FROM visible WHERE CASE WHEN $${status}::text IS NULL
         THEN status <> 'voided' ELSE status = $${status} END
     ), page AS (
       SELECT * FROM matching ORDER BY record_date DESC, created_at DESC, id DESC
       LIMIT $${limit} OFFSET $${offset}
     ), dates AS (
       SELECT record_date, count(*) AS n FROM matching GROUP BY record_date
     ), statuses AS (
       SELECT status, count(*) AS n FROM visible GROUP BY status
     )
     SELECT count(*)::int AS total,
       count(DISTINCT group_code)::int AS "groupCount",
       count(DISTINCT (group_code, sub_type))::int AS "typeCount",
       COALESCE((SELECT jsonb_object_agg(record_date, n) FROM dates), '{}') AS "byDate",
       COALESCE((SELECT jsonb_object_agg(status, n) FROM statuses), '{}') AS "byStatus",
       COALESCE((SELECT jsonb_agg(jsonb_build_object(
         'id', p.id, 'groupCode', p.group_code, 'subType', p.sub_type, 'recordDate', p.record_date,
         'createdAt', p.created_at, 'createdByName', u.display_name,
         'acceptanceResult', CASE WHEN p.group_code='acceptance' AND p.status='approved'
           AND p.sub_type IN ('inspection_lot', 'division', 'unit') THEN d.content->>'result' END,
         'coverId', (SELECT a.id FROM record_attachments a
           WHERE a.tenant_id=$1 AND a.project_id=$2 AND a.daily_record_id=p.id
             AND a.slot='record_image' AND a.claimed_at IS NOT NULL AND a.payment_inactive IS NULL
           ORDER BY a.created_at, a.id LIMIT 1),
         'status', p.status, 'summary', d.summary, 'createdByMe', p.created_by_user_id = $3
       ) ORDER BY p.record_date DESC, p.created_at DESC, p.id DESC)
       FROM page p JOIN daily_records d ON d.id = p.id AND d.tenant_id = $1 AND d.project_id = $2
       JOIN users u ON u.id = p.created_by_user_id), '[]') AS items
     FROM matching`,
    params,
  );
  return result.rows[0]!;
}

/** 项目内单条记录；跨项目、跨公司均返回 null（路由统一报 404）。 */
export async function findDailyRecordById(
  db: Db,
  scope: ProjectScope,
  recordId: string,
  viewerUserId: string,
  canReview = false,
): Promise<DailyRecordRecord | null> {
  const result = await db.query<DailyRecordRow>(
    `${RECORD_SELECT}
     WHERE d.tenant_id = $1 AND d.project_id = $2 AND d.id = $3 AND ${dailyRecordVisibility('$4', canReview)}`,
    [scope.tenantId, scope.projectId, recordId, viewerUserId],
  );
  const row = result.rows[0];
  if (row === undefined) return null;
  const forms = await findNoticeContactForms(db, scope, recordId);
  const tail = await listRecordTailAttachments(db, scope, recordId);
  const formUploads = await listRecordFormUploads(
    db,
    scope,
    recordId,
    row.group_code,
    row.sub_type,
  );
  return {
    ...toDailyRecordRecord(row, viewerUserId),
    ...forms,
    ...tail,
    formUploads,
  };
}

// 附件认领仍由原有逻辑核对上传人、项目和槽位。带指定用途的水印照片还须匹配记录类型和危大工程。
async function checkPhotoPurpose(db: Db, scope: ProjectScope, recordId: string): Promise<void> {
  const invalid = await db.query(
    `SELECT 1 FROM record_attachments a
       JOIN site_photos p ON p.attachment_id=a.id AND p.tenant_id=a.tenant_id AND p.project_id=a.project_id
       JOIN daily_records d ON d.id=a.daily_record_id AND d.tenant_id=a.tenant_id AND d.project_id=a.project_id
     WHERE a.tenant_id=$1 AND a.project_id=$2 AND a.daily_record_id=$3 AND a.payment_inactive IS NULL
       AND (p.category NOT IN ('photo', CASE WHEN d.group_code='material_inspection'
             THEN d.group_code || '.' || (d.content->>'category') ELSE d.group_code || '.' || d.sub_type END)
         OR (p.hazard_id IS NOT NULL AND p.hazard_id::text IS DISTINCT FROM d.content->>'hazardId')
         OR (p.field_code <> '' AND p.field_code IS DISTINCT FROM a.field_code))
     LIMIT 1`,
    [scope.tenantId, scope.projectId, recordId],
  );
  if (invalid.rows.length) {
    throw new DataError(DATA_ERROR_CODES.recordAttachmentInvalid, '所选水印照片与记录类型、附件栏或危大工程不匹配');
  }
}

export async function findRecordRequest(
  db: Db,
  scope: ProjectScope,
  actorId: string,
  requestId: string,
): Promise<{ id: string; hash: string } | null> {
  const result = await db.query<{ id: string; hash: string }>(
    `SELECT id, create_request_hash AS hash FROM daily_records
     WHERE tenant_id = $1 AND project_id = $2 AND created_by_user_id = $3 AND create_request_id = $4`,
    [scope.tenantId, scope.projectId, actorId, requestId],
  );
  return result.rows[0] ?? null;
}

export class RecordWriteConflict extends Error {}

export interface CreateDailyRecordInput {
  readonly actorPermissions?: readonly string[];
  readonly fileMaxBytes?: number;
  readonly createRequest?: { readonly id: string; readonly hash: string };
  readonly formatting?: Formatting;
  readonly groupCode: string;
  readonly subType: string;
  readonly recordDate: string;
  readonly content: Readonly<Record<string, unknown>>;
  readonly summary: string;
  readonly status: Extract<DailyRecordStatus, 'draft' | 'submitted'>;
  readonly createdByUserId: string;
  /** F-56 公共尾部；缺省或 null 表示不生成。F-64 支持 imageIds。 */
  readonly contactForm?: NoticeContactFormWriteInput | null;
  readonly notice?: NoticeContactFormWriteInput | null;
  /** F-65 记录尾部；缺省表示没有附件 / 水印。 */
  readonly fileIds?: readonly string[];
  readonly imageIds?: readonly string[];
  readonly watermark?: string | null;
  /** F-71 表单专用上传；缺省等于全空（新建记录本来没有附件）。 */
  readonly formUploads?: RecordFormUploadWriteInput;
  /**
   * F-68 提交时把记录尾部附件按立达目录归档；不传则只保存附件。
   * 路由传 FILE_STORAGE_DIR，测试可注入 copyFile 模拟复制失败。
   */
  readonly recordTailArchive?: Pick<RecordTailArchiveOptions, 'storageDir' | 'copyFile'>;
}

/**
 * F-68：记录已提交时归档尾部附件。
 * - 首次提交（新建即提交、暂存转提交、退回后重新提交）归档该记录全部未归档附件；
 * - 已提交记录再编辑只归档本次新转正的附件，避免手工删掉的副本被补回。
 * 在调用方事务内执行，归档失败会连同记录状态一起回滚。
 */
async function archiveSubmittedRecordTail(
  tx: Db,
  scope: ProjectScope,
  recordId: string,
  status: DailyRecordStatus,
  changes: RecordTailAttachmentChanges,
  options: Pick<RecordTailArchiveOptions, 'storageDir' | 'copyFile'> | undefined,
  archiveAll: boolean,
): Promise<void> {
  if (status !== 'submitted' || options === undefined) return;
  const attachmentIds = [...changes.claimedFileIds, ...changes.claimedImageIds];
  if (!archiveAll && attachmentIds.length === 0) return;
  await archiveRecordTailAttachments(tx, scope, recordId, {
    ...options,
    ...(archiveAll ? {} : { attachmentIds }),
  });
}

/**
 * F-71：记录已提交时按字段归档表单专用上传。
 * 与 F-68 同一口径：首次提交/退回重提归档全部未归档附件；已提交记录再编辑只归档本次
 * 新转正的附件，手工删掉副本后不会被补回。不归档字段（目录为 null）跳过。
 */
async function archiveSubmittedRecordFormUploads(
  tx: Db,
  scope: ProjectScope,
  recordId: string,
  status: DailyRecordStatus,
  changes: RecordFormUploadChanges,
  options: Pick<RecordTailArchiveOptions, 'storageDir' | 'copyFile'> | undefined,
  archiveAll: boolean,
): Promise<void> {
  if (status !== 'submitted' || options === undefined) return;
  if (!archiveAll && changes.claimedIds.length === 0) return;
  await archiveRecordFormUploads(tx, scope, recordId, {
    ...options,
    ...(archiveAll ? {} : { attachmentIds: changes.claimedIds }),
  });
}

export async function validatePaymentContract(db: Db, scope: ProjectScope, content: Readonly<Record<string, unknown>>) {
  const fileId = content['contractFileId'];
  if (!fileId) return;
  const contract = await db.query(
    `SELECT id FROM document_files WHERE tenant_id=$1 AND project_id=$2 AND id=$3
       AND scope_kind='project' AND folder_code='f17' AND publication IN ('internal','public')
       FOR SHARE`,
    [scope.tenantId, scope.projectId, fileId],
  );
  if (!contract.rows.length) {
    throw new DataError(DATA_ERROR_CODES.recordAttachmentInvalid, '请重新选择本项目合同目录中的内部或公开文件');
  }
}

/** 新建记录：「暂存」为 draft，「保存」为 submitted 并写 submitted_at。 */
export async function createDailyRecord(
  db: Db,
  scope: ProjectScope,
  input: CreateDailyRecordInput,
): Promise<DailyRecordRecord> {
  return db.transaction(async (tx) => {
    await lockWritableProject(tx, scope);
    // 复用项目写锁，让并发重发在检查请求号之前等待第一笔事务完成。
    if (input.createRequest) {
      const previous = await findRecordRequest(tx, scope, input.createdByUserId, input.createRequest.id);
      if (previous) {
        if (previous.hash !== input.createRequest.hash) {
          throw new RecordWriteConflict('同一请求已经保存了不同内容，请核对原记录');
        }
        const record = await findDailyRecordById(tx, scope, previous.id, input.createdByUserId);
        if (!record) throw new DataError(DATA_ERROR_CODES.recordNotFound, '每日记录不存在');
        return record;
      }
    }
    await validatePaymentContract(tx, scope, input.content);
    const resolved = await resolveHazardSnapshot(tx, scope, input.content);
    const summary = resolved === input.content
      ? input.summary
      : buildDailyRecordSummary(input.groupCode, input.subType, resolved);
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO daily_records
         (tenant_id, project_id, group_code, sub_type, record_date, content, summary,
          status, created_by_user_id, submitted_at, watermark, formatting, create_request_id, create_request_hash)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9,
               CASE WHEN $8 = 'submitted' THEN NOW() ELSE NULL END, $10, $11::jsonb, $12, $13)
       RETURNING id`,
      [
        scope.tenantId,
        scope.projectId,
        input.groupCode,
        input.subType,
        input.recordDate,
        JSON.stringify(resolved),
        summary,
        input.status,
        input.createdByUserId,
        normalizeWatermark(input.watermark ?? null),
        documentFormatting(input.formatting, resolved),
        input.createRequest?.id ?? null,
        input.createRequest?.hash ?? null,
      ],
    );
    const id = inserted.rows[0]?.id;
    if (id === undefined) {
      throw new Error('新建每日记录失败：没有返回行');
    }
    // 人员资格审查首次保存（直接提交）时同步到施工人员管理；暂存不同步。
    if (
      input.status === 'submitted'
      && input.groupCode === 'review'
      && input.subType === 'personnel_qualification'
    ) {
      await syncQualificationPersonnelFromReview(tx, scope, id, resolved);
    }
    await saveNoticeContactForms(tx, scope, id, input.createdByUserId, {
      contactForm: input.contactForm ?? null,
      notice: input.notice ?? null,
    });
    const tailChanges = await syncRecordTailAttachments(tx, scope, id, input.createdByUserId, {
      ...(input.fileIds === undefined ? {} : { fileIds: input.fileIds }),
      ...(input.imageIds === undefined ? {} : { imageIds: input.imageIds }),
    });
    const formUploadChanges = await syncRecordFormUploads(
      tx,
      scope,
      id,
      input.createdByUserId,
      input.groupCode,
      input.subType,
      input.formUploads,
    );
    await checkPhotoPurpose(tx, scope, id);
    await archiveSubmittedRecordTail(
      tx,
      scope,
      id,
      input.status,
      tailChanges,
      input.recordTailArchive,
      true,
    );
    await archiveSubmittedRecordFormUploads(
      tx,
      scope,
      id,
      input.status,
      formUploadChanges,
      input.recordTailArchive,
      true,
    );
    if (input.status === 'submitted' && input.actorPermissions?.includes('project.approval.decide')) {
      await approveInTransaction(tx, scope, {
        targetType: 'daily_record', ids: [id], expectedStatus: 'submitted', actorUserId: input.createdByUserId,
        fileStorageDir: input.recordTailArchive?.storageDir, fileMaxBytes: input.fileMaxBytes,
      });
    }
    const record = await findDailyRecordById(tx, scope, id, input.createdByUserId);
    if (record === null) {
      throw new Error('新建每日记录后未能读回');
    }
    return record;
  });
}

export interface UpdateDailyRecordInput {
  readonly fileMaxBytes?: number;
  readonly expectedUpdatedAt?: string;
  readonly formatting?: Formatting;
  readonly recordDate: string;
  readonly content: Readonly<Record<string, unknown>>;
  readonly summary: string;
  readonly action: 'draft' | 'submit';
  readonly actorUserId: string;
  readonly actorPermissions: readonly string[];
  /** F-56 公共尾部；缺省保持不变，null 删除，对象则新增或更新。F-64 支持 imageIds。 */
  readonly contactForm?: NoticeContactFormWriteInput | null;
  readonly notice?: NoticeContactFormWriteInput | null;
  /** F-65 记录尾部；字段缺省表示该类附件 / 水印保持不变。 */
  readonly fileIds?: readonly string[];
  readonly imageIds?: readonly string[];
  readonly watermark?: string | null;
  /** F-71 表单专用上传；缺省表示全部字段保持既有附件。 */
  readonly formUploads?: RecordFormUploadWriteInput;
  /** F-68 提交时归档记录尾部附件；已提交记录只归档本次新转正的附件。 */
  readonly recordTailArchive?: Pick<RecordTailArchiveOptions, 'storageDir' | 'copyFile'>;
}

/**
 * 修改记录。
 * - approved 一律 409 RECORD_LOCKED；
 * - 本人 draft/returned 需 update_own；本人 submitted 与他人记录需 update_any；
 * - 首次从 draft 提交、以及 returned 重新提交都写入当前 submitted_at；
 *   submitted 再保存保留原 submitted_at；returned 重新提交时清空 return_reason。
 */
export async function updateDailyRecord(
  db: Db,
  scope: ProjectScope,
  recordId: string,
  input: UpdateDailyRecordInput,
): Promise<DailyRecordRecord> {
  return db.transaction(async (tx) => {
    await lockWritableProject(tx, scope);

    const locked = await tx.query<LockedRecordRow & { personnel: unknown }>(
      `SELECT id, status, group_code, sub_type, created_by_user_id, updated_at,
              content->'personnel' AS personnel
       FROM daily_records
       WHERE tenant_id = $1 AND project_id = $2 AND id = $3
       FOR UPDATE`,
      [scope.tenantId, scope.projectId, recordId],
    );
    const current = locked.rows[0];
    if (current === undefined) {
      throw new DataError(DATA_ERROR_CODES.recordNotFound, '每日记录不存在');
    }
    if (current.status === 'approved' || current.status === 'voided') {
      throw new DataError(DATA_ERROR_CODES.recordLocked, '记录已审批通过，不能修改');
    }
    if (
      (current.status === 'submitted' || current.status === 'returned')
      && input.action === 'draft'
    ) {
      throw new DataError(
        DATA_ERROR_CODES.recordStatusConflict,
        '已提交或已退回的记录不能改回暂存',
      );
    }

    if (current.status === 'draft' && current.created_by_user_id !== input.actorUserId) {
      throw new DataError(DATA_ERROR_CODES.permissionDenied, '无权修改他人草稿');
    }
    const ownSimple = current.created_by_user_id === input.actorUserId
      && (current.status === 'draft' || current.status === 'returned');
    const required = ownSimple ? 'project.record.update_own' : 'project.record.update_any';
    if (!hasPermission(input.actorPermissions, required)) {
      throw new DataError(DATA_ERROR_CODES.permissionDenied, '无权修改该记录');
    }

    if (input.expectedUpdatedAt !== undefined && current.updated_at.getTime() !== Date.parse(input.expectedUpdatedAt)) {
      throw new RecordWriteConflict('记录已在其他端更新，请核对最新内容后再保存');
    }

    const nextStatus: DailyRecordStatus = input.action === 'submit' ? 'submitted' : 'draft';
    await validatePaymentContract(tx, scope, input.content);
    const resolved = current.group_code === 'review' && current.sub_type === 'personnel_qualification'
      ? preservePersonnelIdCards(current.personnel, input.content)
      : await resolveHazardSnapshot(tx, scope, input.content);
    const summary = resolved === input.content
      ? input.summary
      : buildDailyRecordSummary(current.group_code, current.sub_type, resolved);
    const updated = await tx.query(
      `UPDATE daily_records
       SET record_date = $4,
           content = $5::jsonb,
           formatting = $9::jsonb,
           summary = $6,
           status = $7,
           -- $8 是更新前状态：submitted 再保存保留原提交时间；
           -- draft 首次提交与 returned 重新提交都按一次新提交写入当前时间。
           submitted_at = CASE
             WHEN $7 = 'submitted' THEN
               CASE WHEN $8 = 'submitted' THEN submitted_at ELSE NOW() END
             ELSE NULL
           END,
           return_reason = CASE WHEN $7 = 'submitted' THEN NULL ELSE return_reason END
       WHERE tenant_id = $1 AND project_id = $2 AND id = $3 AND status = $8`,
      [
        scope.tenantId,
        scope.projectId,
        recordId,
        input.recordDate,
        JSON.stringify(resolved),
        summary,
        nextStatus,
        current.status,
        documentFormatting(input.formatting, resolved),
      ],
    );
    if (updated.rowCount !== 1) {
      throw new DataError(
        DATA_ERROR_CODES.recordStatusConflict,
        '记录状态已变化，请刷新后重试',
      );
    }

    if (input.watermark !== undefined) {
      await tx.query(
        `UPDATE daily_records
         SET watermark = $4
         WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
        [scope.tenantId, scope.projectId, recordId, normalizeWatermark(input.watermark)],
      );
    }

    // 仅首次从暂存变为已提交时同步人员；之后再修改该记录不再同步，避免覆盖管理页的修改。
    if (
      nextStatus === 'submitted'
      && current.status === 'draft'
      && current.group_code === 'review'
      && current.sub_type === 'personnel_qualification'
    ) {
      await syncQualificationPersonnelFromReview(tx, scope, recordId, resolved);
    }
    await saveNoticeContactForms(tx, scope, recordId, input.actorUserId, {
      contactForm: input.contactForm,
      notice: input.notice,
    });
    const tailChanges = await syncRecordTailAttachments(tx, scope, recordId, input.actorUserId, {
      ...(input.fileIds === undefined ? {} : { fileIds: input.fileIds }),
      ...(input.imageIds === undefined ? {} : { imageIds: input.imageIds }),
    });
    const formUploadChanges = await syncRecordFormUploads(
      tx,
      scope,
      recordId,
      input.actorUserId,
      current.group_code,
      current.sub_type,
      input.formUploads,
    );
    await checkPhotoPurpose(tx, scope, recordId);
    await archiveSubmittedRecordTail(
      tx,
      scope,
      recordId,
      nextStatus,
      tailChanges,
      input.recordTailArchive,
      current.status !== 'submitted',
    );
    await archiveSubmittedRecordFormUploads(
      tx,
      scope,
      recordId,
      nextStatus,
      formUploadChanges,
      input.recordTailArchive,
      current.status !== 'submitted',
    );

    if (nextStatus === 'submitted' && current.created_by_user_id === input.actorUserId
      && input.actorPermissions.includes('project.approval.decide')) {
      await approveInTransaction(tx, scope, {
        targetType: 'daily_record', ids: [recordId], expectedStatus: 'submitted', actorUserId: input.actorUserId,
        fileStorageDir: input.recordTailArchive?.storageDir, fileMaxBytes: input.fileMaxBytes,
      });
    }
    const record = await findDailyRecordById(tx, scope, recordId, input.actorUserId,
      input.actorPermissions.includes('project.approval.view'));
    if (record === null) {
      throw new DataError(DATA_ERROR_CODES.recordNotFound, '每日记录不存在');
    }
    return record;
  });
}

export interface DeleteDailyRecordsInput {
  readonly ids: readonly string[];
  readonly actorUserId: string;
  readonly actorPermissions: readonly string[];
}

/**
 * 批量删除：同一事务内先锁行并逐条校验，全部通过后才删除。
 * 仅允许删除尚未通过审批、且不含已通过单据的记录。任一条不符则整批回滚。
 */
export async function deleteDailyRecords(
  db: Db,
  scope: ProjectScope,
  input: DeleteDailyRecordsInput,
): Promise<void> {
  const uniqueIds = [...new Set(input.ids)];
  if (uniqueIds.length === 0) {
    return;
  }

  await db.transaction(async (tx) => {
    await lockWritableProject(tx, scope);

    const locked = await tx.query<LockedRecordRow & { has_approved_form: boolean }>(
      `SELECT d.id, d.status, d.created_by_user_id, ${HAS_APPROVED_FORM} AS has_approved_form
       FROM daily_records d
       WHERE d.tenant_id = $1 AND d.project_id = $2 AND d.id = ANY($3::uuid[])
       FOR UPDATE`,
      [scope.tenantId, scope.projectId, uniqueIds],
    );
    if (locked.rows.length !== uniqueIds.length) {
      throw new DataError(DATA_ERROR_CODES.recordNotFound, '每日记录不存在');
    }

    for (const row of locked.rows) {
      if (row.status === 'draft' && row.created_by_user_id !== input.actorUserId) {
        throw new DataError(DATA_ERROR_CODES.permissionDenied, '无权删除他人草稿');
      }
      const required = row.created_by_user_id === input.actorUserId
        ? 'project.record.update_own'
        : 'project.record.update_any';
      if (!hasPermission(input.actorPermissions, required)) {
        throw new DataError(DATA_ERROR_CODES.permissionDenied, '无权删除该记录');
      }
      if (row.status === 'voided') {
        throw new DataError(DATA_ERROR_CODES.recordLocked, '已作废记录需保留，不能删除');
      }
      if (!['draft', 'submitted', 'returned'].includes(row.status)) {
        throw new DataError(DATA_ERROR_CODES.recordLocked, '记录已审批通过，不能删除，请申请作废');
      }
      if (row.has_approved_form) {
        throw new DataError(DATA_ERROR_CODES.recordLocked, '关联单据已审批通过，不能连同记录删除');
      }
    }

    for (const id of uniqueIds) {
      await tx.query(
        `DELETE FROM daily_records
         WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
        [scope.tenantId, scope.projectId, id],
      );
    }
  });
}
