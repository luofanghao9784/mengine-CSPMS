/**
 * F-59 事件提醒仓储；F-61 扩展为每日记录审批通过时也生成事件。
 *
 * 事件由总监通过通知单/联系单或 5 类每日记录时生成；列表可按事件生成日与处理状态筛选，
 * 类别可在列表直接勾改，处理记录只追加。所有查询同时带 `tenant_id` 与
 * `project_id` 条件，跨项目、跨公司一律查不到。
 */

import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import {
  listEventAttachmentsOfEvent,
  listEventReplyFiles,
  type EventImageItem,
  type EventReplyFileItem,
} from './event-attachments.ts';
import type { NoticeContactFormKind } from './notice-contact-forms.ts';

/** 立达口径：0 未处理、1 已完成、2 未通过。 */
export const PROJECT_EVENT_STATUS = {
  pending: 0,
  completed: 1,
  failed: 2,
} as const;

export type ProjectEventStatus =
  (typeof PROJECT_EVENT_STATUS)[keyof typeof PROJECT_EVENT_STATUS];

export const PROJECT_EVENT_FILTERS = ['all', 'pending', 'handled'] as const;
export type ProjectEventFilter = (typeof PROJECT_EVENT_FILTERS)[number];

export const EVENT_ERROR_CODES = {
  notFound: 'EVENT_NOT_FOUND',
  alreadyCompleted: 'EVENT_ALREADY_COMPLETED',
} as const;

export type EventErrorCode = (typeof EVENT_ERROR_CODES)[keyof typeof EVENT_ERROR_CODES];

export class EventError extends Error {
  readonly code: EventErrorCode;

  constructor(code: EventErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'EventError';
    this.code = code;
  }
}

export const PROJECT_EVENT_SOURCE_KINDS = [
  'notice',
  'contact_form',
  'inspection_quality',
  'inspection_safety',
  'acceptance_inspection_lot',
  'acceptance_safety',
  'check_external',
] as const;

export type ProjectEventSourceKind = (typeof PROJECT_EVENT_SOURCE_KINDS)[number];

export interface ProjectEventSourceForm {
  readonly kind: NoticeContactFormKind;
  readonly processingTime: string;
  readonly recipient: string | null;
  readonly cc: string | null;
  readonly reason: string;
  readonly content: string | null;
  readonly archive: boolean;
  readonly isQuality: boolean;
  readonly isSafety: boolean;
}

/** 记录来源只回基本定位信息，不返回整条记录内容（立达口径）。 */
export interface ProjectEventSourceRecord {
  readonly kind: 'record';
  readonly groupCode: string;
  readonly subType: string;
  readonly recordDate: string;
}

export type ProjectEventSource = ProjectEventSourceForm | ProjectEventSourceRecord;

export interface ProjectEventListItem {
  readonly id: string;
  readonly name: string;
  readonly content: string | null;
  readonly isQuality: boolean;
  readonly isSafety: boolean;
  readonly status: ProjectEventStatus;
  readonly sourceKind: ProjectEventSourceKind;
  readonly sourceId: string;
  readonly draftConclusion: string | null;
  readonly completedAt: Date | null;
  readonly createdAt: Date;
  readonly submittedAt: Date;
  readonly dueAt: Date;
  readonly projectName: string;
  readonly source: ProjectEventSource;
  /** F-63 列表「回复文件」列：只回 id 与文件名。 */
  readonly replyFiles: readonly EventReplyFileItem[];
}

interface ProjectEventRow {
  id: string;
  name: string;
  content: string | null;
  is_quality: boolean;
  is_safety: boolean;
  status: ProjectEventStatus;
  source_type: ProjectEventSourceKind;
  source_id: string | null;
  source_record_id: string | null;
  draft_conclusion: string | null;
  completed_at: Date | null;
  created_at: Date;
  submitted_at: Date;
  due_at: Date;
  project_name: string;
  processing_time: string | null;
  recipient: string | null;
  cc: string | null;
  reason: string | null;
  form_content: string | null;
  archive: boolean;
  form_is_quality: boolean;
  form_is_safety: boolean;
  record_group_code: string | null;
  record_sub_type: string | null;
  record_date: string | null;
}

const EVENT_SELECT = `SELECT e.id, e.name, e.content, e.is_quality, e.is_safety, e.status,
                             e.source_type, e.source_id, e.source_record_id, e.draft_conclusion,
                             e.completed_at, e.created_at, e.submitted_at, e.due_at,
                             p.name AS project_name,
                             f.processing_time, f.recipient, f.cc, f.reason,
                             f.content AS form_content, f.archive,
                             f.is_quality AS form_is_quality, f.is_safety AS form_is_safety,
                             d.group_code AS record_group_code, d.sub_type AS record_sub_type,
                             d.record_date::text AS record_date
                      FROM project_events e
                      INNER JOIN projects p ON p.tenant_id = e.tenant_id AND p.id = e.project_id
                      LEFT JOIN notice_contact_forms f
                        ON f.tenant_id = e.tenant_id AND f.project_id = e.project_id
                       AND f.id = e.source_id
                      LEFT JOIN daily_records d
                        ON d.tenant_id = e.tenant_id AND d.project_id = e.project_id
                       AND d.id = e.source_record_id`;

function sourceFormOf(row: ProjectEventRow): ProjectEventSourceForm {
  return {
    kind: row.source_type === 'contact_form' ? 'contact_form' : 'notice',
    processingTime: row.processing_time ?? '',
    recipient: row.recipient,
    cc: row.cc,
    reason: row.reason ?? '',
    content: row.form_content,
    archive: row.archive,
    isQuality: row.form_is_quality,
    isSafety: row.form_is_safety,
  };
}

function sourceRecordOf(row: ProjectEventRow): ProjectEventSourceRecord {
  return {
    kind: 'record',
    groupCode: row.record_group_code ?? '',
    subType: row.record_sub_type ?? '',
    recordDate: row.record_date ?? '',
  };
}

function eventSourceOf(row: ProjectEventRow): ProjectEventSource {
  return row.source_type === 'notice' || row.source_type === 'contact_form'
    ? sourceFormOf(row)
    : sourceRecordOf(row);
}

function toEventListItem(row: ProjectEventRow): ProjectEventListItem {
  return {
    id: row.id,
    name: row.name,
    content: row.content,
    isQuality: row.is_quality,
    isSafety: row.is_safety,
    status: row.status,
    sourceKind: row.source_type,
    sourceId: row.source_id ?? row.source_record_id ?? '',
    draftConclusion: row.draft_conclusion,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    submittedAt: row.submitted_at,
    dueAt: row.due_at,
    projectName: row.project_name,
    source: eventSourceOf(row),
    replyFiles: [],
  };
}

export interface ListProjectEventsInput {
  /** 事件生成日（Asia/Shanghai，YYYY-MM-DD）。 */
  readonly date?: string;
  readonly filter: ProjectEventFilter;
  readonly page: number;
  readonly pageSize: number;
}

export interface ListProjectEventsResult {
  readonly items: readonly ProjectEventListItem[];
  readonly total: number;
}

/** 事件列表：按生成时间倒序；筛选「已处理」= 已完成 + 未通过。 */
export async function listProjectEvents(
  db: Db,
  scope: ProjectScope,
  input: ListProjectEventsInput,
): Promise<ListProjectEventsResult> {
  const date = input.date ?? null;
  const count = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total
     FROM project_events e
     WHERE e.tenant_id = $1 AND e.project_id = $2
       AND ($3::date IS NULL OR (e.created_at AT TIME ZONE 'Asia/Shanghai')::date = $3::date)
       AND (
         $4 = 'all'
         OR ($4 = 'pending' AND e.status = 0)
         OR ($4 = 'handled' AND e.status IN (1, 2))
       )`,
    [scope.tenantId, scope.projectId, date, input.filter],
  );
  const result = await db.query<ProjectEventRow>(
    `${EVENT_SELECT}
     WHERE e.tenant_id = $1 AND e.project_id = $2
       AND ($3::date IS NULL OR (e.created_at AT TIME ZONE 'Asia/Shanghai')::date = $3::date)
       AND (
         $4 = 'all'
         OR ($4 = 'pending' AND e.status = 0)
         OR ($4 = 'handled' AND e.status IN (1, 2))
       )
     ORDER BY e.created_at DESC, e.id DESC
     LIMIT $5 OFFSET $6`,
    [
      scope.tenantId,
      scope.projectId,
      date,
      input.filter,
      input.pageSize,
      (input.page - 1) * input.pageSize,
    ],
  );
  const replyFiles = await listEventReplyFiles(
    db,
    scope,
    result.rows.map((row) => row.id),
  );
  return {
    items: result.rows.map((row) => ({
      ...toEventListItem(row),
      replyFiles: replyFiles.get(row.id) ?? [],
    })),
    total: count.rows[0]?.total ?? 0,
  };
}

export interface ProjectEventRecordItem {
  readonly id: string;
  readonly conclusion: string;
  readonly passed: boolean;
  readonly handledByUserId: string;
  readonly handledByName: string;
  readonly handledAt: Date;
}

interface ProjectEventRecordRow {
  id: string;
  conclusion: string;
  passed: boolean;
  handled_by_user_id: string;
  handled_by_name: string;
  handled_at: Date;
}

export interface ProjectEventDetail extends ProjectEventListItem {
  readonly records: readonly ProjectEventRecordItem[];
  /** F-63 图片卡片墙：带 id、文件名、大小、上传时间。 */
  readonly images: readonly EventImageItem[];
}

/** 事件详情 + 处理记录（时间倒序）+ 原单据只读内容（供「原文件」预览）。 */
export async function findProjectEventById(
  db: Db,
  scope: ProjectScope,
  eventId: string,
): Promise<ProjectEventDetail | null> {
  const result = await db.query<ProjectEventRow>(
    `${EVENT_SELECT}
     WHERE e.tenant_id = $1 AND e.project_id = $2 AND e.id = $3`,
    [scope.tenantId, scope.projectId, eventId],
  );
  const row = result.rows[0];
  if (row === undefined) return null;

  const records = await db.query<ProjectEventRecordRow>(
    `SELECT r.id, r.conclusion, r.passed, r.handled_by_user_id,
            u.display_name AS handled_by_name, r.handled_at
     FROM project_event_records r
     INNER JOIN users u ON u.id = r.handled_by_user_id
     WHERE r.tenant_id = $1 AND r.project_id = $2 AND r.event_id = $3
     ORDER BY r.handled_at DESC, r.id DESC`,
    [scope.tenantId, scope.projectId, eventId],
  );
  const attachments = await listEventAttachmentsOfEvent(db, scope, eventId);

  return {
    ...toEventListItem(row),
    replyFiles: attachments.replyFiles,
    images: attachments.images,
    records: records.rows.map((record) => ({
      id: record.id,
      conclusion: record.conclusion,
      passed: record.passed,
      handledByUserId: record.handled_by_user_id,
      handledByName: record.handled_by_name,
      handledAt: record.handled_at,
    })),
  };
}

export interface UpdateProjectEventTypeInput {
  readonly isQuality: boolean;
  readonly isSafety: boolean;
}

/** 列表里直接改事件类别；只改事件，不回写单据。 */
export async function updateProjectEventType(
  db: Db,
  scope: ProjectScope,
  eventId: string,
  input: UpdateProjectEventTypeInput,
): Promise<ProjectEventListItem | null> {
  const result = await db.query<ProjectEventRow>(
    `WITH e AS (
       UPDATE project_events
       SET is_quality = $4, is_safety = $5
       WHERE tenant_id = $1 AND project_id = $2 AND id = $3
       RETURNING id, name, content, is_quality, is_safety, status, source_type, source_id,
                 source_record_id, draft_conclusion, completed_at, created_at, submitted_at,
                 due_at
     )
     SELECT e.id, e.name, e.content, e.is_quality, e.is_safety, e.status,
            e.source_type, e.source_id, e.source_record_id, e.draft_conclusion,
            e.completed_at, e.created_at, e.submitted_at, e.due_at,
            p.name AS project_name, f.processing_time, f.recipient, f.cc, f.reason,
            f.content AS form_content, f.archive,
            f.is_quality AS form_is_quality, f.is_safety AS form_is_safety,
            d.group_code AS record_group_code, d.sub_type AS record_sub_type,
            d.record_date::text AS record_date
     FROM e
     INNER JOIN projects p ON p.tenant_id = $1 AND p.id = $2
     LEFT JOIN notice_contact_forms f
       ON f.tenant_id = $1 AND f.project_id = $2 AND f.id = e.source_id
     LEFT JOIN daily_records d
       ON d.tenant_id = $1 AND d.project_id = $2 AND d.id = e.source_record_id`,
    [scope.tenantId, scope.projectId, eventId, input.isQuality, input.isSafety],
  );
  const row = result.rows[0];
  if (row === undefined) return null;
  const replyFiles = await listEventReplyFiles(db, scope, [eventId]);
  return { ...toEventListItem(row), replyFiles: replyFiles.get(eventId) ?? [] };
}

export interface HandleProjectEventInput {
  readonly conclusion: string;
  readonly passed?: boolean;
  readonly draft: boolean;
  readonly actorUserId: string;
}

export interface HandleProjectEventResult {
  readonly id: string;
  readonly status: ProjectEventStatus;
  readonly draftConclusion: string | null;
  readonly completedAt: Date | null;
}

interface LockedEventRow {
  id: string;
  status: ProjectEventStatus;
  completed_at: Date | null;
}

/**
 * 处理事件：暂存只写 draft_conclusion，不改状态；
 * 保存必须带 passed，追加一条处理记录，pass=true → 已完成，false → 未通过；
 * 已完成的事件再次处理返回 EVENT_ALREADY_COMPLETED。
 */
export async function handleProjectEvent(
  db: Db,
  scope: ProjectScope,
  eventId: string,
  input: HandleProjectEventInput,
): Promise<HandleProjectEventResult> {
  const conclusion = input.conclusion.trim();
  return db.transaction(async (tx) => {
    const locked = await tx.query<LockedEventRow>(
      `SELECT id, status, completed_at FROM project_events
       WHERE tenant_id = $1 AND project_id = $2 AND id = $3
       FOR UPDATE`,
      [scope.tenantId, scope.projectId, eventId],
    );
    const event = locked.rows[0];
    if (event === undefined) {
      throw new EventError(EVENT_ERROR_CODES.notFound, '事件不存在');
    }
    if (event.status === PROJECT_EVENT_STATUS.completed) {
      throw new EventError(
        EVENT_ERROR_CODES.alreadyCompleted,
        '事件已完成，不能再处理',
      );
    }

    if (input.draft) {
      await tx.query(
        `UPDATE project_events
         SET draft_conclusion = $4
         WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
        [scope.tenantId, scope.projectId, eventId, conclusion.length === 0 ? null : conclusion],
      );
      return {
        id: eventId,
        status: event.status,
        draftConclusion: conclusion.length === 0 ? null : conclusion,
        completedAt: event.completed_at,
      };
    }
    if (input.passed === undefined) {
      throw new EventError(EVENT_ERROR_CODES.notFound, '缺少处理结论');
    }

    await tx.query(
      `INSERT INTO project_event_records
         (tenant_id, project_id, event_id, conclusion, passed, handled_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [scope.tenantId, scope.projectId, eventId, conclusion, input.passed, input.actorUserId],
    );
    const updated = await tx.query<{
      id: string;
      status: ProjectEventStatus;
      draft_conclusion: string | null;
      completed_at: Date | null;
    }>(
      `UPDATE project_events
       SET status = $4::smallint,
           draft_conclusion = NULL,
           completed_at = CASE WHEN $4::int = 1 THEN NOW() ELSE NULL END
       WHERE tenant_id = $1 AND project_id = $2 AND id = $3
       RETURNING id, status, draft_conclusion, completed_at`,
      [
        scope.tenantId,
        scope.projectId,
        eventId,
        input.passed ? PROJECT_EVENT_STATUS.completed : PROJECT_EVENT_STATUS.failed,
      ],
    );
    const row = updated.rows[0];
    if (row === undefined) {
      throw new EventError(EVENT_ERROR_CODES.notFound, '事件不存在');
    }
    return {
      id: row.id,
      status: row.status,
      draftConclusion: row.draft_conclusion,
      completedAt: row.completed_at,
    };
  });
}