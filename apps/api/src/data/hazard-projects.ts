/**
 * 危大工程仓储（F-50）。
 *
 * 全部查询带 `tenant_id` 与 `project_id`；新建/修改记录与附件关联在同一个事务里，
 * 中途失败整体回滚。附件必须是本项目资料域里、归档到对应目录且公开方式为「内部」的可见文件。
 */

import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { findHazardUploadItem } from './hazard-upload-items.ts';
import { promoteHazardUploads } from './hazard-upload-staging.ts';

export const HAZARD_ERROR_CODES = {
  notFound: 'HAZARD_NOT_FOUND',
  projectNotFound: 'HAZARD_PROJECT_NOT_FOUND',
  projectNotWritable: 'HAZARD_PROJECT_NOT_WRITABLE',
  invalidAttachment: 'HAZARD_INVALID_ATTACHMENT',
  workflow: 'HAZARD_WORKFLOW',
  attachmentConflict: 'HAZARD_ATTACHMENT_CONFLICT',
} as const;

export type HazardErrorCode = (typeof HAZARD_ERROR_CODES)[keyof typeof HAZARD_ERROR_CODES];

export class HazardError extends Error {
  readonly code: HazardErrorCode;

  constructor(code: HazardErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'HazardError';
    this.code = code;
  }
}

export type HazardStatus = 0 | 1 | 2;

export interface HazardAttachmentRecord {
  readonly uploadItem: string;
  readonly fileId: string;
  readonly fileName: string;
  readonly originalName: string;
  readonly extension: string;
  readonly sizeBytes: number;
  readonly uploadedAt: Date;
}

export interface HazardProjectRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly projectId: string;
  readonly category: number;
  readonly content: string;
  readonly part: string;
  readonly isSuperDanger: boolean;
  readonly description: string | null;
  readonly constructionPlanName: string | null;
  readonly approvalUnit: string | null;
  readonly approvalTime: string | null;
  readonly reviewer: string | null;
  readonly auditConclusion: string | null;
  readonly argumentSituation: string | null;
  readonly reviewStatus: string | null;
  readonly declarationDate: string;
  readonly isPass: boolean | null;
  readonly passingTime: string | null;
  readonly status: HazardStatus;
  readonly closedAt: Date | null;
  readonly createdByUserId: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly attachments: readonly HazardAttachmentRecord[];
}

export type HazardProjectSummary = Omit<HazardProjectRecord, 'attachments' | 'createdByUserId'>;

export interface HazardAttachmentInput {
  readonly uploadItem: string;
  readonly documentFileId: string;
}

export interface HazardProjectInput {
  readonly category: number;
  readonly content: string;
  readonly part: string;
  readonly isSuperDanger: boolean;
  readonly description: string | null;
  readonly constructionPlanName: string | null;
  readonly approvalUnit: string | null;
  readonly approvalTime: string | null;
  readonly reviewer: string | null;
  readonly auditConclusion: string | null;
  readonly argumentSituation: string | null;
  readonly reviewStatus: string | null;
  readonly declarationDate: string;
  readonly isPass: boolean | null;
  readonly passingTime: string | null;
  readonly status: HazardStatus;
  readonly attachments: readonly HazardAttachmentInput[];
}

interface HazardRow {
  id: string;
  tenant_id: string;
  project_id: string;
  category: number;
  content: string;
  part: string;
  is_super_danger: boolean;
  description: string | null;
  construction_plan_name: string | null;
  approval_unit: string | null;
  approval_time: string | null;
  reviewer: string | null;
  audit_conclusion: string | null;
  argument_situation: string | null;
  review_status: string | null;
  declaration_date: string;
  is_pass: boolean | null;
  passing_time: string | null;
  closed_at: Date | null;
  status: number;
  created_by_user_id: string;
  created_at: Date;
  updated_at: Date;
}

interface AttachmentRow {
  upload_item: string;
  file_id: string;
  file_name: string;
  original_name: string;
  extension: string;
  size_bytes: string;
  uploaded_at: Date;
}

const HAZARD_SELECT = `
  SELECT h.id, h.tenant_id, h.project_id, h.category, h.content, h.part, h.is_super_danger,
         h.description, h.construction_plan_name, h.approval_unit, h.approval_time, h.reviewer,
         h.audit_conclusion, h.argument_situation, h.review_status, h.declaration_date,
         h.is_pass, h.passing_time, h.status, h.closed_at, h.created_by_user_id, h.created_at, h.updated_at
  FROM hazard_projects h`;

function toHazardRecord(row: HazardRow, attachments: readonly HazardAttachmentRecord[]): HazardProjectRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    projectId: row.project_id,
    category: row.category,
    content: row.content,
    part: row.part,
    isSuperDanger: row.is_super_danger,
    description: row.description,
    constructionPlanName: row.construction_plan_name,
    approvalUnit: row.approval_unit,
    approvalTime: row.approval_time,
    reviewer: row.reviewer,
    auditConclusion: row.audit_conclusion,
    argumentSituation: row.argument_situation,
    reviewStatus: row.review_status,
    declarationDate: row.declaration_date,
    isPass: row.is_pass,
    passingTime: row.passing_time,
    status: row.status as HazardStatus,
    closedAt: row.closed_at,
    createdByUserId: row.created_by_user_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    attachments,
  };
}

function toSummary(row: HazardRow): HazardProjectSummary {
  const record = toHazardRecord(row, []);
  return {
    id: record.id,
    tenantId: record.tenantId,
    projectId: record.projectId,
    category: record.category,
    content: record.content,
    part: record.part,
    isSuperDanger: record.isSuperDanger,
    description: record.description,
    constructionPlanName: record.constructionPlanName,
    approvalUnit: record.approvalUnit,
    approvalTime: record.approvalTime,
    reviewer: record.reviewer,
    auditConclusion: record.auditConclusion,
    argumentSituation: record.argumentSituation,
    reviewStatus: record.reviewStatus,
    declarationDate: record.declarationDate,
    isPass: record.isPass,
    passingTime: record.passingTime,
    status: record.status,
    closedAt: record.closedAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function toAttachmentRecord(row: AttachmentRow): HazardAttachmentRecord {
  return {
    uploadItem: row.upload_item,
    fileId: row.file_id,
    fileName: row.file_name,
    originalName: row.original_name,
    extension: row.extension,
    sizeBytes: Number(row.size_bytes),
    uploadedAt: row.uploaded_at,
  };
}

const WRITABLE_PROJECT_STATUSES = new Set(['in_progress', 'closing']);

export async function lockWritableProject(tx: Db, scope: ProjectScope): Promise<void> {
  const result = await tx.query<{ status: string }>(
    `SELECT status FROM projects
     WHERE tenant_id = $1 AND id = $2
     FOR UPDATE`,
    [scope.tenantId, scope.projectId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new HazardError(HAZARD_ERROR_CODES.projectNotFound, '项目不存在');
  }
  if (!WRITABLE_PROJECT_STATUSES.has(row.status)) {
    throw new HazardError(
      HAZARD_ERROR_CODES.projectNotWritable,
      '当前项目状态不允许编辑危大工程记录',
    );
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

async function readHazardRow(
  db: Db,
  scope: ProjectScope,
  id: string,
  lock = false,
): Promise<HazardRow | null> {
  const result = await db.query<HazardRow>(
    `${HAZARD_SELECT}
     WHERE h.tenant_id = $1 AND h.project_id = $2 AND h.id = $3
     ${lock ? 'FOR UPDATE OF h' : ''}`,
    [scope.tenantId, scope.projectId, id],
  );
  return result.rows[0] ?? null;
}

async function listAttachments(
  db: Db,
  scope: ProjectScope,
  hazardId: string,
): Promise<readonly HazardAttachmentRecord[]> {
  const result = await db.query<AttachmentRow>(
    `SELECT a.upload_item, df.id AS file_id, df.file_name, df.original_name, df.extension,
            df.size_bytes, df.created_at AS uploaded_at
     FROM hazard_attachments a
     INNER JOIN document_files df
       ON df.id = a.document_file_id
      AND df.tenant_id = a.tenant_id
      AND df.project_id = a.project_id
     WHERE a.tenant_id = $1 AND a.project_id = $2 AND a.hazard_id = $3
     ORDER BY a.created_at, a.id`,
    [scope.tenantId, scope.projectId, hazardId],
  );
  return result.rows.map(toAttachmentRecord);
}

export async function readHazard(
  db: Db,
  scope: ProjectScope,
  id: string,
  lock = false,
): Promise<HazardProjectRecord | null> {
  const row = await readHazardRow(db, scope, id, lock);
  if (row === null) return null;
  return toHazardRecord(row, await listAttachments(db, scope, id));
}

export interface ListHazardProjectsFilter {
  readonly category?: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface ListHazardProjectsResult {
  readonly items: readonly HazardProjectSummary[];
  readonly total: number;
}

/** 项目危大工程列表；按创建时间倒序（立达排序口径未获取，我方口径）。 */
export async function listHazardProjects(
  db: Db,
  scope: ProjectScope,
  filter: ListHazardProjectsFilter,
): Promise<ListHazardProjectsResult> {
  const category = filter.category ?? null;
  const countResult = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total
     FROM hazard_projects
     WHERE tenant_id = $1 AND project_id = $2
       AND ($3::int IS NULL OR category = $3::int)`,
    [scope.tenantId, scope.projectId, category],
  );
  const result = await db.query<HazardRow>(
    `${HAZARD_SELECT}
     WHERE h.tenant_id = $1 AND h.project_id = $2
       AND ($3::int IS NULL OR h.category = $3::int)
     ORDER BY h.created_at DESC, h.id
     LIMIT $4 OFFSET $5`,
    [
      scope.tenantId,
      scope.projectId,
      category,
      filter.pageSize,
      (filter.page - 1) * filter.pageSize,
    ],
  );
  return {
    items: result.rows.map(toSummary),
    total: countResult.rows[0]?.total ?? 0,
  };
}

/** 单个危大工程；跨项目/跨公司或不存在一律 null。 */
export async function findHazardProjectById(
  db: Db,
  scope: ProjectScope,
  id: string,
): Promise<HazardProjectRecord | null> {
  return readHazard(db, scope, id);
}

interface AttachmentFileRow {
  id: string;
  folder_code: string;
  publication: string;
}

/** 校验附件都是本项目里归档到对应目录、公开方式为「内部」的文件。 */
async function assertAttachmentFiles(
  tx: Db,
  scope: ProjectScope,
  attachments: readonly HazardAttachmentInput[],
): Promise<void> {
  if (attachments.length === 0) return;
  const uploadItems = new Set<string>();
  for (const attachment of attachments) {
    const uploadItem = findHazardUploadItem(attachment.uploadItem);
    if (uploadItem === undefined) {
      throw new HazardError(HAZARD_ERROR_CODES.invalidAttachment, '附件上传项不合法');
    }
    if (uploadItems.has(attachment.uploadItem)) {
      throw new HazardError(HAZARD_ERROR_CODES.invalidAttachment, '同一上传项只能有一个附件');
    }
    uploadItems.add(attachment.uploadItem);
  }

  const files = await tx.query<AttachmentFileRow>(
    `SELECT id, folder_code, publication
     FROM document_files
     WHERE tenant_id = $1 AND project_id = $2 AND id = ANY($3::uuid[])
     FOR SHARE`,
    [scope.tenantId, scope.projectId, attachments.map((item) => item.documentFileId)],
  );
  if (files.rows.length !== attachments.length) {
    throw new HazardError(HAZARD_ERROR_CODES.invalidAttachment, '附件文件不存在或不属于本项目');
  }
  const fileById = new Map(files.rows.map((row) => [row.id, row] as const));
  for (const attachment of attachments) {
    const file = fileById.get(attachment.documentFileId);
    const uploadItem = findHazardUploadItem(attachment.uploadItem);
    if (
      file === undefined ||
      uploadItem === undefined ||
      file.folder_code !== uploadItem.folderCode ||
      file.publication !== 'internal'
    ) {
      throw new HazardError(HAZARD_ERROR_CODES.invalidAttachment, '附件文件与上传项不匹配');
    }
  }
}

async function replaceAttachments(
  tx: Db,
  scope: ProjectScope,
  hazardId: string,
  attachments: readonly HazardAttachmentInput[],
): Promise<void> {
  if (attachments.length === 0) return;
  try {
    await tx.query(
      `INSERT INTO hazard_attachments
         (tenant_id, project_id, hazard_id, document_file_id, upload_item)
       SELECT $1, $2, $3, item.file_id, item.upload_item
       FROM unnest($4::uuid[], $5::text[]) AS item(file_id, upload_item)`,
      [
        scope.tenantId,
        scope.projectId,
        hazardId,
        attachments.map((item) => item.documentFileId),
        attachments.map((item) => item.uploadItem),
      ],
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new HazardError(HAZARD_ERROR_CODES.attachmentConflict, '同一上传项只能有一个附件');
    }
    throw error;
  }
}

export async function logHazardAction(
  tx: Db, scope: ProjectScope, id: string, actor: string, description: string,
): Promise<void> {
  await tx.query(
    `INSERT INTO hazard_actions (tenant_id, project_id, hazard_id, actor_id, description)
     VALUES ($1, $2, $3, $4, $5)`,
    [scope.tenantId, scope.projectId, id, actor, description],
  );
}

function describeHazard(action: string, record: HazardProjectRecord): string {
  const labels = [action, ['未进行', '进行中', '已完成'][record.status]];
  if (record.isPass !== null) labels.push(record.isPass ? '审核通过' : '审核未通过');
  if (record.reviewer) labels.push(record.reviewer);
  if (record.auditConclusion) labels.push(record.auditConclusion);
  for (const file of record.attachments) {
    labels.push(`${findHazardUploadItem(file.uploadItem)?.label}（${file.originalName}）`);
  }
  return labels.join(' · ');
}

/** 新建危大工程记录与附件关联；整体在一个事务里，失败全部回滚。 */
export async function createHazardProject(
  db: Db,
  scope: ProjectScope,
  input: HazardProjectInput,
  createdByUserId: string,
): Promise<HazardProjectRecord> {
  return db.transaction(async (tx) => {
    await lockWritableProject(tx, scope);
    await assertAttachmentFiles(tx, scope, input.attachments);
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO hazard_projects
         (tenant_id, project_id, category, content, part, is_super_danger, description,
          construction_plan_name, approval_unit, approval_time, reviewer, audit_conclusion,
          argument_situation, review_status, declaration_date, is_pass, passing_time, status,
          created_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
       RETURNING id`,
      [
        scope.tenantId,
        scope.projectId,
        input.category,
        input.content,
        input.part,
        input.isSuperDanger,
        input.description,
        input.constructionPlanName,
        input.approvalUnit,
        input.approvalTime,
        input.reviewer,
        input.auditConclusion,
        input.argumentSituation,
        input.reviewStatus,
        input.declarationDate,
        input.isPass,
        input.passingTime,
        input.status,
        createdByUserId,
      ],
    );
    const id = inserted.rows[0]?.id;
    if (id === undefined) {
      throw new Error('创建危大工程失败：没有返回 id');
    }
    await replaceAttachments(tx, scope, id, input.attachments);
    await promoteHazardUploads(
      tx,
      scope,
      input.attachments.map((item) => item.documentFileId),
    );
    const created = await readHazard(tx, scope, id);
    if (created === null) {
      throw new Error('创建危大工程后未能读回');
    }
    await logHazardAction(tx, scope, id, createdByUserId, describeHazard('建档', created));
    return created;
  });
}

/** 修改危大工程记录与附件关联；先删旧关联再写新关联，同一事务内完成。 */
export async function updateHazardProject(
  db: Db,
  scope: ProjectScope,
  id: string,
  input: HazardProjectInput,
  actor: string,
): Promise<HazardProjectRecord> {
  return db.transaction(async (tx) => {
    await lockWritableProject(tx, scope);
    const existing = await readHazardRow(tx, scope, id, true);
    if (existing === null) {
      throw new HazardError(HAZARD_ERROR_CODES.notFound, '危大工程记录不存在');
    }
    if (existing.closed_at) throw new HazardError(HAZARD_ERROR_CODES.workflow, '危大工程已销项，不可再修改');
    await assertAttachmentFiles(tx, scope, input.attachments);
    await tx.query(
      `UPDATE hazard_projects
       SET category = $4, content = $5, part = $6, is_super_danger = $7, description = $8,
           construction_plan_name = $9, approval_unit = $10, approval_time = $11, reviewer = $12,
           audit_conclusion = $13, argument_situation = $14, review_status = $15,
           declaration_date = $16, is_pass = $17, passing_time = $18, status = $19
       WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
      [
        scope.tenantId,
        scope.projectId,
        id,
        input.category,
        input.content,
        input.part,
        input.isSuperDanger,
        input.description,
        input.constructionPlanName,
        input.approvalUnit,
        input.approvalTime,
        input.reviewer,
        input.auditConclusion,
        input.argumentSituation,
        input.reviewStatus,
        input.declarationDate,
        input.isPass,
        input.passingTime,
        input.status,
      ],
    );
    await tx.query(
      `DELETE FROM hazard_attachments
       WHERE tenant_id = $1 AND project_id = $2 AND hazard_id = $3`,
      [scope.tenantId, scope.projectId, id],
    );
    await replaceAttachments(tx, scope, id, input.attachments);
    await promoteHazardUploads(
      tx,
      scope,
      input.attachments.map((item) => item.documentFileId),
    );
    const updated = await readHazard(tx, scope, id);
    if (updated === null) {
      throw new Error('修改危大工程后未能读回');
    }
    await logHazardAction(tx, scope, id, actor, describeHazard('修改档案', updated));
    return updated;
  });
}

/** 状态切换（未进行 0 / 进行中 1 / 已完成 2）。 */
export async function updateHazardProjectStatus(
  db: Db,
  scope: ProjectScope,
  id: string,
  status: HazardStatus,
  actor: string,
): Promise<HazardProjectRecord> {
  return db.transaction(async (tx) => {
    await lockWritableProject(tx, scope);
    const existing = await readHazardRow(tx, scope, id, true);
    if (existing?.closed_at) throw new HazardError(HAZARD_ERROR_CODES.workflow, '危大工程已销项，不可再修改');
    const result = await tx.query<{ id: string }>(
      `UPDATE hazard_projects
       SET status = $4
       WHERE tenant_id = $1 AND project_id = $2 AND id = $3
       RETURNING id`,
      [scope.tenantId, scope.projectId, id, status],
    );
    if (result.rows.length === 0) {
      throw new HazardError(HAZARD_ERROR_CODES.notFound, '危大工程记录不存在');
    }
    const updated = await readHazard(tx, scope, id);
    if (updated === null) {
      throw new Error('切换危大工程状态后未能读回');
    }
    await logHazardAction(tx, scope, id, actor, `施工状态改为${['未进行', '进行中', '已完成'][status]}`);
    return updated;
  });
}