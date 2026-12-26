import { findAuthSessionForUser } from './auth-sessions.ts';
import type { Db } from './db.ts';
import { findUserById } from './users.ts';
import { EventAttachmentError, lockEventForWrite } from './event-attachments.ts';
import { lockOpenProject, RectificationError } from './rectifications.ts';
import { decideWeeklyReportEdit, type WeeklyReportStatus } from './weekly-reports.ts';
import { decideMonthlyReportEdit } from './monthly-reports.ts';
import { resolveProjectAccess, resolveTenantAccess } from '../permissions/resolve.ts';
import { scopeFromAccess, type ProjectScope } from '../permissions/scope.ts';
import { isOfficeDocument } from '../files/office-preview.ts';
import { KNOWLEDGE_EXTENSION_MIME, normalizeKnowledgeExtension, type KnowledgeFileExtension } from '../files/file-types.ts';
import type { StagedArchiveFile } from '../files/storage.ts';

export interface EditTarget {
  kind: 'platform' | 'knowledge' | 'record' | 'event' | 'hazard';
  fileId: string;
  tenantId: string | null;
  projectId: string | null;
  eventId: string | null;
}

export interface Editor {
  userId: string;
  sessionId: string;
  tokenVersion: number;
  // 同一知识文件可分别从公司和项目进入，回写时仍须逐人复核原入口。
  projectId: string | null;
}

interface Source {
  name: string;
  sizeBytes: number;
  storageKey: string;
  parentVersion: string;
}

export interface EditableFile extends Source {
  extension: KnowledgeFileExtension;
  displayName: string;
}

async function recordSource(tx: Db, scope: ProjectScope, fileId: string, userId: string, permissions: readonly string[]) {
  if (!permissions.includes('project.record.view')) return null;
  await lockOpenProject(tx, scope);
  const row = (await tx.query<Source & {
    owner: string; daily: string | null; weekly: string | null; monthly: string | null;
  }>(`SELECT a.file_name AS name, a.size_bytes::int AS "sizeBytes", a.storage_key AS "storageKey", a.uploaded_by_user_id AS owner,
            a.daily_record_id AS daily, a.weekly_report_id AS weekly, a.monthly_report_id AS monthly
       FROM record_attachments a
      WHERE a.tenant_id=$1 AND a.project_id=$2 AND a.id=$3 AND a.payment_inactive IS NULL
        AND a.slot IN ('record_file','form_file')
        AND NOT EXISTS (SELECT 1 FROM document_files f WHERE f.source_record_attachment_id=a.id)
      FOR UPDATE`, [scope.tenantId, scope.projectId, fileId])).rows[0];
  if (!row) return null;
  const parent = row.daily ?? row.weekly ?? row.monthly;
  if (!parent) {
    return row.owner === userId && permissions.includes('project.record.create')
      ? { ...row, parentVersion: 'staged' } : null;
  }
  if (!permissions.includes('project.record.update_own')) return null;
  const table = row.daily ? 'daily_records' : row.weekly ? 'weekly_reports' : 'monthly_reports';
  const report = (await tx.query<{ status: WeeklyReportStatus; createdByUserId: string; version: string }>(
    `SELECT status, created_by_user_id AS "createdByUserId", updated_at::text AS version
       FROM ${table} WHERE tenant_id=$1 AND project_id=$2 AND id=$3 FOR UPDATE`,
    [scope.tenantId, scope.projectId, parent],
  )).rows[0];
  if (!report || !['draft', 'returned', 'submitted'].includes(report.status)) return null;
  if (row.daily && report.status === 'draft' && report.createdByUserId !== userId) return null;
  const own = report.createdByUserId === userId && report.status !== 'submitted';
  const canEdit = row.daily
    ? own || permissions.includes('project.record.update_any')
    : (row.weekly ? decideWeeklyReportEdit : decideMonthlyReportEdit)(report, { userId, permissions }).kind === 'allowed';
  if (!canEdit) return null;
  return { ...row, parentVersion: [parent, report.status, report.version].join(':') };
}

async function source(tx: Db, target: EditTarget, actor: Editor, platformAdmin: boolean): Promise<Source | null> {
  const { kind, fileId, tenantId, projectId, eventId } = target;
  if (kind === 'platform') {
    if (!platformAdmin || tenantId || actor.projectId) return null;
    return (await tx.query<Source>(
      `SELECT file_name || '.' || extension AS name, size_bytes::int AS "sizeBytes", storage_key AS "storageKey", 'platform' AS "parentVersion"
         FROM platform_knowledge_files WHERE id=$1 FOR UPDATE`, [fileId],
    )).rows[0] ?? null;
  }
  if (!tenantId) return null;
  const project = actor.projectId ? await resolveProjectAccess(tx, actor.userId, actor.projectId) : null;
  if (actor.projectId && project?.tenantId !== tenantId) return null;
  if (kind === 'knowledge') {
    const company = await resolveTenantAccess(tx, actor.userId, tenantId);
    if (!company || (project && !project.permissions.includes('project.standard.view'))) return null;
    const manage = company.permissions.includes('company.knowledge.manage');
    const own = project?.permissions.includes('project.archive.upload') ?? false;
    if (!manage && !own) return null;
    if (!project && !company.permissions.includes('company.knowledge.view')) return null;
    const file = (await tx.query<Source & { owner: string }>(
      `SELECT file_name || '.' || extension AS name, size_bytes::int AS "sizeBytes", storage_key AS "storageKey",
              uploaded_by_user_id AS owner, 'knowledge' AS "parentVersion"
         FROM document_files WHERE id=$1 AND tenant_id=$2 AND scope_kind='tenant'
          AND project_id IS NULL AND generated_key IS NULL AND source_record_attachment_id IS NULL
          AND NOT ledger_void FOR UPDATE`, [fileId, tenantId],
    )).rows[0];
    if (!file || (!manage && file.owner !== actor.userId)) return null;
    if (project) {
      const state = await tx.query("SELECT 1 FROM projects WHERE id=$1 AND tenant_id=$2 AND status IN ('in_progress','closing') FOR SHARE",
        [project.projectId, tenantId]);
      if (!state.rows.length) return null;
    }
    return file;
  }
  if (!project || project.projectId !== projectId) return null;
  const scope = scopeFromAccess({ ...project, userId: actor.userId });
  if (scope.kind !== 'project') return null;
  if (kind === 'record') return recordSource(tx, scope, fileId, actor.userId, project.permissions);
  if (kind === 'hazard') {
    if (!project.permissions.includes('project.hazard.manage') ||
        !project.permissions.includes('project.hazard.view') ||
        !project.permissions.includes('project.archive.view')) return null;
    await lockOpenProject(tx, scope);
    // 表单一经保存就会移除暂存标记。即使仍持有原编辑窗口也不能再修改转正的文件。
    return (await tx.query<Source>(
      `SELECT f.file_name || '.' || f.extension AS name, f.size_bytes::int AS "sizeBytes",
              f.storage_key AS "storageKey", s.created_at::text AS "parentVersion"
         FROM document_files f JOIN hazard_upload_staging s ON s.document_file_id=f.id
        WHERE f.tenant_id=$1 AND f.project_id=$2 AND f.id=$3 AND f.scope_kind='project'
          AND s.tenant_id=f.tenant_id AND s.project_id=f.project_id
          AND s.uploaded_by_user_id=$4 AND f.uploaded_by_user_id=$4
          AND f.generated_key IS NULL AND f.source_record_attachment_id IS NULL AND NOT f.ledger_void
          AND NOT EXISTS (SELECT 1 FROM hazard_attachments a WHERE a.document_file_id=f.id)
        FOR UPDATE OF f,s`, [tenantId, projectId, fileId, actor.userId],
    )).rows[0] ?? null;
  }
  if (!eventId || !project.permissions.includes('project.event.manage') || !project.permissions.includes('project.event.view')) return null;
  await lockEventForWrite(tx, scope, eventId);
  return (await tx.query<Source>(
    `SELECT a.file_name AS name, a.size_bytes::int AS "sizeBytes", a.storage_key AS "storageKey", e.updated_at::text AS "parentVersion"
       FROM project_event_attachments a JOIN project_events e ON e.id=a.event_id
      WHERE a.tenant_id=$1 AND a.project_id=$2 AND a.event_id=$3 AND a.id=$4
        AND a.kind='reply_file' FOR UPDATE OF a`, [tenantId, projectId, eventId, fileId],
  )).rows[0] ?? null;
}

// 入口、文档下载和保存共用此判定。不能用打开编辑器时的身份替代回调时的权限。
export async function editableFile(tx: Db, target: EditTarget, actor: Editor): Promise<EditableFile | null> {
  const session = await findAuthSessionForUser(tx, actor.sessionId, actor.userId);
  if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) return null;
  const user = await findUserById(tx, actor.userId);
  if (!user?.isActive || user.mustChangePassword || user.tokenVersion !== actor.tokenVersion) return null;
  try {
    const file = await source(tx, target, actor, user.isPlatformAdmin);
    if (!file) return null;
    const extension = normalizeKnowledgeExtension(file.name);
    if (!extension || !isOfficeDocument(extension)) return null;
    return { ...file, extension, displayName: user.displayName };
  } catch (error) {
    if (error instanceof EventAttachmentError || error instanceof RectificationError) return null;
    throw error;
  }
}

// 每次保存使用新存储键，旧审批快照引用的物理文件永不被覆盖。
export async function replaceOfficeFile(tx: Db, target: EditTarget, oldKey: string, file: StagedArchiveFile,
  extension: KnowledgeFileExtension, contentText?: string) {
  const { kind, tenantId, projectId, fileId } = target;
  const values = [file.storageKey, file.sizeBytes, file.sha256, KNOWLEDGE_EXTENSION_MIME[extension], extension, fileId, oldKey];
  const columns = 'storage_key=$1, size_bytes=$2, sha256=$3, mime_type=$4';
  if (kind === 'hazard') {
    const result = await tx.query(
      `UPDATE document_files SET ${columns}, extension=$5, content_text=$10, updated_at=now(),
              original_name=regexp_replace(original_name, '[.][^.]+$', '.' || $5::text)
        WHERE id=$6 AND storage_key=$7 AND tenant_id=$8 AND project_id=$9 AND scope_kind='project'
          AND EXISTS (SELECT 1 FROM hazard_upload_staging WHERE document_file_id=$6)`,
      [...values, tenantId, projectId, contentText]);
    if (result.rowCount !== 1) throw new Error('危大材料已转正或版本已变化');
    return;
  }
  const result = kind === 'record' || kind === 'event'
    ? await tx.query(
      `UPDATE ${kind === 'record' ? 'record_attachments' : 'project_event_attachments'}
          SET ${columns}, file_name=regexp_replace(file_name, '[.][^.]+$', '.' || $5::text)
        WHERE id=$6 AND storage_key=$7 AND tenant_id=$8 AND project_id=$9`, [...values, tenantId, projectId])
    : await tx.query(
      `UPDATE ${kind === 'knowledge' ? 'document_files' : 'platform_knowledge_files'}
          SET ${columns}, extension=$5, original_name=regexp_replace(original_name, '[.][^.]+$', '.' || $5::text), updated_at=now()
        WHERE id=$6 AND storage_key=$7 ${kind === 'knowledge' ? "AND tenant_id=$8 AND scope_kind='tenant'" : ''}`,
      kind === 'knowledge' ? [...values, tenantId] : values);
  if (result.rowCount !== 1) throw new Error('文档版本已变化');
}
