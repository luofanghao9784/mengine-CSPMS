/**
 * F-59 事件提醒仓储；F-61 扩展为每日记录审批通过时也生成事件。
 *
 * 事件由总监通过通知单/联系单或 5 类每日记录时生成；列表可按事件生成日与处理状态筛选，
 * 类别可在列表直接勾改，处理记录只追加。所有查询同时带 `tenant_id` 与
 * `project_id` 条件，跨项目、跨公司一律查不到。
 */

import type { ProjectScope } from '../permissions/scope.ts';
import { eventReplies, lockOpenProject, RectificationError, type Reply } from './rectifications.ts';
import { noticeDocuments } from './notice-documents.ts';
import type { DocumentSettings } from './approval-documents.ts';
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

export const PROJECT_EVENT_FILTERS = ['all', 'pending', 'handled', 'open', 'overdue', 'waiting', 'review', 'direct', 'dispatch', 'monitor',
  'notices', 'completed_notices'] as const;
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
  readonly contractor: string | null;
  readonly assignedBy: string | null;
  readonly assignedAt: Date | null;
  readonly awaitingReview: boolean;
  readonly overdue: boolean;
  readonly hazardPart: string | null;
  readonly originator: string | null;
  readonly approvedBy: string | null;
  readonly approvedAt: Date | null;
  readonly recordId: string | null;
  readonly supervisor: string | null;
  readonly completedBy: string | null;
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
  originator: string | null;
  approved_by: string | null;
  approved_at: Date | null;
  record_id: string | null;
  supervisor: string | null;
  completed_by: string | null;
  source_type: ProjectEventSourceKind;
  source_id: string | null;
  source_record_id: string | null;
  draft_conclusion: string | null;
  completed_at: Date | null;
  created_at: Date;
  submitted_at: Date;
  due_at: Date;
  contractor: string | null;
  assigned_by: string | null;
  assigned_at: Date | null;
  awaiting_review: boolean;
  overdue: boolean;
  hazard_part: string | null;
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

const PENDING_REPLY = `EXISTS (SELECT 1 FROM rectification_replies rr
  WHERE rr.tenant_id=e.tenant_id AND rr.project_id=e.project_id AND rr.event_id=e.id AND rr.review_id IS NULL)`;
const OVERDUE = `(e.contractor_id IS NOT NULL OR e.source_record_id IS NOT NULL)
  AND e.status<>1 AND e.due_at<now()`;
// 待办汇总和事件列表必须按同一规则划分处理阶段。
const EVENT_STAGE = `CASE WHEN ${PENDING_REPLY} THEN 'review'
  WHEN e.contractor_id IS NOT NULL THEN 'waiting'
  WHEN e.source_type='notice' THEN 'dispatch'
  ELSE 'monitor' END`;
const EVENT_FILTER = `NOT e.ledger_void AND e.tenant_id = $1 AND e.project_id = $2
  AND ($3::date IS NULL OR (e.created_at AT TIME ZONE 'Asia/Shanghai')::date = $3::date)
  AND ($5::uuid IS NULL OR (e.source_type='notice' AND e.source_id=$5))
  AND ($4 = 'all'
    OR ($4 = 'notices' AND e.source_type='notice')
    OR ($4 = 'completed_notices' AND e.source_type='notice' AND e.status=1)
    OR ($4 = 'pending' AND e.status = 0)
    OR ($4 = 'handled' AND e.status IN (1, 2))
    OR ($4 = 'open' AND e.status<>1)
    OR ($4 = 'overdue' AND ${OVERDUE})
    OR ($4 = 'direct' AND e.status<>1 AND e.contractor_id IS NULL)
    OR ($4 IN ('waiting', 'dispatch', 'monitor', 'review') AND e.status<>1 AND ${EVENT_STAGE} = $4))`;

const eventSelect = (from: 'project_events e' | 'e') => `SELECT e.id, e.name, e.content, e.is_quality, e.is_safety, e.status,
                             e.source_type, e.source_id, e.source_record_id, e.draft_conclusion,
                             e.completed_at, e.created_at, e.submitted_at, e.due_at,
                             c.name AS contractor, u.display_name AS assigned_by, e.assigned_at,
                             ${PENDING_REPLY} AS awaiting_review, ${OVERDUE} AS overdue, h.part AS hazard_part,
                             p.name AS project_name, author.display_name AS originator,
                             COALESCE(e.source_record_id, f.daily_record_id) AS record_id,
                             approval.approved_by, approval.approved_at,
                             owner.display_name AS supervisor, completion.display_name AS completed_by,
                             f.processing_time, f.recipient, f.cc, f.reason,
                             f.content AS form_content, f.archive,
                             f.is_quality AS form_is_quality, f.is_safety AS form_is_safety,
                             d.group_code AS record_group_code, d.sub_type AS record_sub_type,
                             d.record_date::text AS record_date
                      FROM ${from}
                      INNER JOIN projects p ON p.tenant_id = e.tenant_id AND p.id = e.project_id
                      LEFT JOIN parties c ON c.tenant_id=e.tenant_id AND c.id=e.contractor_id
                      LEFT JOIN users u ON u.id=e.assigned_by
                      LEFT JOIN hazard_projects h ON h.tenant_id=e.tenant_id AND h.project_id=e.project_id AND h.id=e.hazard_id
                      LEFT JOIN notice_contact_forms f
                        ON f.tenant_id = e.tenant_id AND f.project_id = e.project_id
                       AND f.id = e.source_id
                      LEFT JOIN daily_records d
                        ON d.tenant_id = e.tenant_id AND d.project_id = e.project_id
                       AND d.id = e.source_record_id
                      LEFT JOIN users author ON author.id = COALESCE(f.created_by_user_id, d.created_by_user_id)
                      LEFT JOIN LATERAL (
                        SELECT au.display_name AS approved_by, al.decided_at AS approved_at
                        FROM approval_logs al JOIN users au ON au.id = al.decided_by_user_id
                        WHERE al.tenant_id=e.tenant_id AND al.project_id=e.project_id AND al.decision='approved'
                          AND ((al.target_type='daily_record' AND al.target_id=e.source_record_id)
                            OR (al.target_type='notice_contact_form' AND al.target_id=e.source_id))
                        ORDER BY al.decided_at DESC, al.id DESC LIMIT 1
                      ) approval ON true
                      -- 原发起人优先跟进，离岗或失去事件权限时由在岗总监接手。操作权限仍由路由独立校验。
                      LEFT JOIN LATERAL (
                        SELECT member.display_name FROM project_members pm
                        JOIN tenant_members tm ON tm.tenant_id=pm.tenant_id AND tm.id=pm.tenant_member_id
                        JOIN users member ON member.id=tm.user_id
                        WHERE pm.tenant_id=e.tenant_id AND pm.project_id=e.project_id
                          AND pm.is_active AND tm.is_active AND tm.deleted_at IS NULL AND member.is_active
                          AND (member.id=author.id OR pm.position='chief_supervisor')
                          AND EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id=pm.role_id
                            AND rp.scope='project' AND rp.permission_code='project.event.manage')
                          AND EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id=pm.role_id
                            AND rp.scope='project' AND rp.permission_code='project.event.view')
                        ORDER BY (member.id=author.id) DESC, pm.id LIMIT 1
                      ) owner ON true
                      LEFT JOIN LATERAL (
                        SELECT handler.display_name FROM project_event_records r
                        JOIN users handler ON handler.id=r.handled_by_user_id
                        WHERE e.status=1 AND r.tenant_id=e.tenant_id AND r.project_id=e.project_id
                          AND r.event_id=e.id AND r.passed
                        ORDER BY r.handled_at DESC, r.id DESC LIMIT 1
                      ) completion ON true`;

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
    originator: row.originator,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at,
    recordId: row.record_id,
    supervisor: row.supervisor,
    completedBy: row.completed_by,
    sourceKind: row.source_type,
    sourceId: row.source_id ?? row.source_record_id ?? '',
    draftConclusion: row.draft_conclusion,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    submittedAt: row.submitted_at,
    dueAt: row.due_at,
    contractor: row.contractor,
    assignedBy: row.assigned_by,
    assignedAt: row.assigned_at,
    awaitingReview: row.awaiting_review,
    overdue: row.overdue,
    hazardPart: row.hazard_part,
    projectName: row.project_name,
    source: eventSourceOf(row),
    replyFiles: [],
  };
}

export async function rectificationCounts(db: Db, scope: ProjectScope) {
  const result = await db.query<{
    open: number;
    overdue: number;
    review: number;
    waiting: number;
    reviewOverdue: number;
    waitingOverdue: number;
    dispatch: number;
    directOverdue: number;
  }>(
    `WITH tasks AS MATERIALIZED (
       SELECT ${OVERDUE} AS overdue, ${EVENT_STAGE} AS stage
       FROM project_events e WHERE NOT e.ledger_void AND e.tenant_id=$1 AND e.project_id=$2 AND e.status<>1
     )
     SELECT count(*)::int AS open, count(*) FILTER (WHERE overdue)::int AS overdue,
            count(*) FILTER (WHERE stage='review')::int AS review,
            count(*) FILTER (WHERE stage='waiting')::int AS waiting,
            count(*) FILTER (WHERE stage='review' AND overdue)::int AS "reviewOverdue",
            count(*) FILTER (WHERE stage='waiting' AND overdue)::int AS "waitingOverdue",
            count(*) FILTER (WHERE stage='dispatch')::int AS dispatch,
            count(*) FILTER (WHERE stage='monitor' AND overdue)::int AS "directOverdue"
     FROM tasks`,
    [scope.tenantId, scope.projectId]);
  return result.rows[0];
}

export interface ListProjectEventsInput {
  /** 事件生成日（Asia/Shanghai，YYYY-MM-DD）。 */
  readonly date?: string;
  readonly filter: ProjectEventFilter;
  readonly noticeId?: string;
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
  const filters = [scope.tenantId, scope.projectId, input.date ?? null, input.filter, input.noticeId ?? null];
  const count = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total
     FROM project_events e
     WHERE ${EVENT_FILTER}`,
    filters,
  );
  const result = await db.query<ProjectEventRow>(
    `${eventSelect('project_events e')}
     WHERE ${EVENT_FILTER}
     ORDER BY e.created_at DESC, e.id DESC
     LIMIT $6 OFFSET $7`,
    [...filters, input.pageSize, (input.page - 1) * input.pageSize],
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
  readonly replies: Reply[];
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
    `${eventSelect('project_events e')}
     WHERE NOT e.ledger_void AND e.tenant_id = $1 AND e.project_id = $2 AND e.id = $3`,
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
    replies: await eventReplies(db, scope, eventId),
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
  return db.transaction(async (tx) => {
    await lockOpenProject(tx, scope);
    const result = await tx.query<ProjectEventRow>(
      `WITH e AS (
         UPDATE project_events
         SET is_quality = $4, is_safety = $5
         WHERE NOT ledger_void AND tenant_id = $1 AND project_id = $2 AND id = $3
         RETURNING *
       )
       ${eventSelect('e')}`,
      [scope.tenantId, scope.projectId, eventId, input.isQuality, input.isSafety],
    );
    const row = result.rows[0];
    if (row === undefined) return null;
    const replyFiles = await listEventReplyFiles(tx, scope, [eventId]);
    return { ...toEventListItem(row), replyFiles: replyFiles.get(eventId) ?? [] };
  });
}

export interface HandleProjectEventInput extends DocumentSettings {
  readonly conclusion: string;
  readonly replyId?: string;
  readonly passed?: boolean;
  readonly draft: boolean;
}

export interface HandleProjectEventResult {
  readonly id: string;
  readonly status: ProjectEventStatus;
  readonly draftConclusion: string | null;
  readonly completedAt: Date | null;
}

interface LockedEventRow {
  contractor_id: string | null;
  hazard_id: string | null;
  source_type: string;
  source_id: string | null;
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
    await lockOpenProject(tx, scope);
    const locked = await tx.query<LockedEventRow>(
      `SELECT id, status, completed_at, source_type, source_id, contractor_id, hazard_id FROM project_events
       WHERE NOT ledger_void AND tenant_id = $1 AND project_id = $2 AND id = $3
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

    if (event.source_type === 'notice' && event.hazard_id && !event.contractor_id) {
      throw new RectificationError(409, '危大工程通知单须先下发施工单位并收到回复');
    }
    if (event.contractor_id) {
      const pending = await tx.query<{ id: string }>(
        `SELECT id FROM rectification_replies WHERE tenant_id=$1 AND project_id=$2
         AND event_id=$3 AND review_id IS NULL FOR UPDATE`, [scope.tenantId, scope.projectId, eventId]);
      if (!input.replyId || pending.rows[0]?.id !== input.replyId) {
        throw new RectificationError(409, '请等待施工单位回复，或刷新后复查最新一轮回复');
      }
    } else if (input.replyId) {
      throw new RectificationError(409, '当前事件没有待复查回复');
    }

    if (input.draft) {
      await tx.query(
        `UPDATE project_events
         SET draft_conclusion = $4
         WHERE NOT ledger_void AND tenant_id = $1 AND project_id = $2 AND id = $3`,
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

    const review = await tx.query<{ id: string }>(
      `INSERT INTO project_event_records
         (tenant_id, project_id, event_id, conclusion, passed, handled_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [scope.tenantId, scope.projectId, eventId, conclusion, input.passed, input.actorUserId],
    );
    if (input.replyId) {
      await tx.query(
        `UPDATE rectification_replies SET review_id=$5 WHERE tenant_id=$1 AND project_id=$2 AND event_id=$3 AND id=$4`,
        [scope.tenantId, scope.projectId, eventId, input.replyId, review.rows[0]?.id],
      );
    }
    if (input.passed && event.source_id && (event.source_type === 'notice' || event.source_type === 'contact_form')) {
      await noticeDocuments(tx, scope, event.source_id, input, true, { eventId, conclusion });
    }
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
       WHERE NOT ledger_void AND tenant_id = $1 AND project_id = $2 AND id = $3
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