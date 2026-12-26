import type { Formatting } from './formatting.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import { saveDocument, type DocumentSettings } from './approval-documents.ts';
import type { Db } from './db.ts';
import type { NoticeContactFormKind } from './notice-contact-forms.ts';

export interface NoticeSnapshot {
  readonly formatting?: Formatting;
  readonly id: string;
  readonly targetType: 'notice_contact_form';
  readonly typeLabel: string;
  readonly fields: [string, string][];
}

interface NoticeRow {
  readonly formatting?: Formatting;
  id: string;
  kind: NoticeContactFormKind;
  archive: boolean;
  is_quality: boolean;
  is_safety: boolean;
  name: string;
  reason: string;
  recipient: string | null;
  cc: string | null;
  content: string | null;
  processing_time: string;
  actor: string;
  decided_at: string;
}

/** 监理端开出的联系单存入监理单位下发目录。未分类通知单保留在签发类的其它目录。 */
function folders(form: NoticeRow, review: boolean): string[] {
  if (form.kind === 'contact_form') return [review ? 'f57' : 'f56'];
  const targets: string[] = [];
  if (form.is_quality) targets.push(review ? 'f50' : 'f49');
  if (form.is_safety) targets.push(review ? 'f52' : 'f51');
  return targets.length ? targets : ['f63'];
}

/** 只在单据勾选归档且审批通过时生成。复查记录只记实际结论，不代替外部单位签发回复单。 */
export async function noticeDocuments(
  db: Db,
  scope: ProjectScope,
  formId: string,
  settings: DocumentSettings,
  approved: boolean,
  review?: { eventId: string; conclusion: string } | { eventId: string; replyId: string; content: string },
): Promise<{ snapshot: NoticeSnapshot; documents: string[] }> {
  const result = await db.query<NoticeRow>(
    `SELECT f.id, f.kind, f.archive, f.is_quality, f.is_safety, f.formatting, f.reason, f.recipient, f.cc,
            f.content, f.processing_time, p.name, u.display_name AS actor,
            to_char(NOW() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI') AS decided_at
     FROM notice_contact_forms f
     JOIN projects p ON p.tenant_id = f.tenant_id AND p.id = f.project_id
     JOIN users u ON u.id = $4
     WHERE f.tenant_id = $1 AND f.project_id = $2 AND f.id = $3`,
    [scope.tenantId, scope.projectId, formId, settings.actorUserId],
  );
  const form = result.rows[0];
  if (!form) throw new Error('单据不存在');
  const title = form.kind === 'notice' ? '监理通知单' : '工作联系单';
  const snapshot: NoticeSnapshot = {
    id: formId,
    ...(form.formatting ? {
      formatting: { 事由: form.formatting.reason ?? [], 内容: form.formatting.content ?? [] },
    } : {}),
    targetType: 'notice_contact_form',
    typeLabel: title,
    fields: [
      ['处理时间', form.processing_time],
      ['发文对象', form.recipient ?? ''],
      ['抄送单位', form.cc ?? ''],
      ['事由', form.reason],
      ['内容', form.content ?? ''],
      ['类别', [form.is_quality && '质量', form.is_safety && '安全'].filter(Boolean).join('、') || '未分类'],
      ['是否归档', form.archive ? '是' : '否'],
    ],
  };
  const documents: string[] = [];
  if (!form.archive || !approved) return { snapshot, documents };
  let heading = title;
  let role = '审批人';
  let key = `issue/${form.id}`;
  let period = form.processing_time;
  if (review) {
    const assigned = await db.query<{ name: string; due: string; replies: number }>(
      `SELECT p.name, to_char(e.due_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') AS due,
              (SELECT count(*)::int FROM rectification_replies r
               WHERE r.tenant_id=e.tenant_id AND r.project_id=e.project_id AND r.event_id=e.id) AS replies
       FROM project_events e JOIN parties p ON p.tenant_id=e.tenant_id AND p.id=e.contractor_id
       WHERE e.tenant_id=$1 AND e.project_id=$2 AND e.id=$3`, [scope.tenantId, scope.projectId, review.eventId]);
    const target = assigned.rows[0];
    if (target) {
      snapshot.fields.push(['整改单位', target.name], ['整改期限', target.due]);
      if ('replyId' in review) period += ' 第' + target.replies + '次回复';
    }
  }
  if (review && 'replyId' in review) {
    heading = '施工单位整改回复';
    role = '回复人';
    key = `reply/${form.id}/${review.replyId}`;
    snapshot.fields.push(['整改回复', review.content]);
  } else if (review) {
    heading = `${title}复查记录`;
    role = '复查人';
    key = `review/${form.id}`;
    const rounds = await db.query<{ content: string; conclusion: string; author: string; reviewer: string; at: string }>(
      `SELECT r.content, v.conclusion, u.display_name AS author, m.display_name AS reviewer,
              to_char(r.replied_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI') AS at
       FROM rectification_replies r JOIN users u ON u.id=r.replied_by
       JOIN project_event_records v ON v.id=r.review_id AND v.event_id=r.event_id
       JOIN users m ON m.id=v.handled_by_user_id
       WHERE r.tenant_id=$1 AND r.project_id=$2 AND r.event_id=$3 ORDER BY r.replied_at`,
      [scope.tenantId, scope.projectId, review.eventId]);
    for (const round of rounds.rows) {
      snapshot.fields.push([round.at + ' ' + round.author, round.content], ['复查人 ' + round.reviewer, round.conclusion]);
    }
    snapshot.fields.push(['复查结论', review.conclusion]);
    const files = await db.query<{ file_name: string }>(
      `SELECT file_name FROM project_event_attachments
       WHERE tenant_id = $1 AND project_id = $2 AND event_id = $3
       ORDER BY created_at, id`, [scope.tenantId, scope.projectId, review.eventId],
    );
    if (files.rows.length > 0) snapshot.fields.push(['事件附件', files.rows.map((f) => f.file_name).join('\n')]);
  }
  const byline = `${role}　${form.actor}　　${form.decided_at}`;
  for (const folder of folders(form, !!review)) {
    documents.push(await saveDocument(db, scope, settings, form.name, folder, heading, period, key,
      [{ title: form.reason, byline, fields: snapshot.fields, formatting: snapshot.formatting }]));
  }
  return { snapshot, documents };
}
