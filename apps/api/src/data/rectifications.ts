import type { Db } from './db.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import type { DocumentSettings } from './approval-documents.ts';
import { noticeDocuments } from './notice-documents.ts';

export class RectificationError extends Error {
  readonly status: 403 | 409;
  constructor(status: 403 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

// 只允许有本项目首页权限的在用施工单位账号收件。名称和发文对象文本不作为授权依据。
const CONTRACTORS = `FROM project_parties pp
  JOIN parties p ON p.tenant_id=pp.tenant_id AND p.id=pp.party_id
  JOIN project_members pm ON pm.tenant_id=pp.tenant_id AND pm.project_id=pp.project_id AND pm.party_id=p.id
  JOIN tenant_members tm ON tm.tenant_id=pm.tenant_id AND tm.id=pm.tenant_member_id AND tm.party_id=p.id
  JOIN users u ON u.id=tm.user_id
  WHERE pp.tenant_id=$1 AND pp.project_id=$2 AND p.type='contractor' AND p.is_active AND p.deleted_at IS NULL
    AND pm.is_active AND pm.position='external' AND tm.kind='external' AND tm.is_active AND tm.deleted_at IS NULL
    AND (tm.party_access IS NULL OR (tm.party_access & 1)=1) AND u.is_active`;

export async function listRecipients(db: Db, scope: ProjectScope) {
  const result = await db.query<{ id: string; name: string }>(
    `SELECT DISTINCT p.id, p.name ${CONTRACTORS} ORDER BY p.name, p.id`, [scope.tenantId, scope.projectId]);
  return result.rows;
}

export async function lockOpenProject(tx: Db, scope: ProjectScope): Promise<void> {
  const result = await tx.query(
    `SELECT 1 FROM projects WHERE tenant_id=$1 AND id=$2 AND status IN ('in_progress','closing') FOR UPDATE`,
    [scope.tenantId, scope.projectId]);
  if (!result.rows.length) throw new RectificationError(409, '当前项目状态不允许处理整改');
}

export async function assignNotice(
  db: Db, scope: ProjectScope, id: string, actor: string, contractorId: string, dueDate: string,
) {
  return db.transaction(async (tx) => {
    await lockOpenProject(tx, scope);
    const target = await tx.query(`SELECT p.id ${CONTRACTORS} AND p.id=$3 FOR SHARE`,
      [scope.tenantId, scope.projectId, contractorId]);
    if (!target.rows.length) throw new RectificationError(403, '请选择本项目有有效账号的施工单位');
    const result = await tx.query(
      `UPDATE project_events e SET contractor_id=$4, assigned_by=$5, assigned_at=now(),
          due_at=(($6::date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai') - interval '1 millisecond',
          draft_conclusion=NULL
       WHERE NOT e.ledger_void AND e.tenant_id=$1 AND e.project_id=$2 AND e.id=$3 AND e.source_type='notice'
         AND e.status<>1 AND e.contractor_id IS NULL
         AND $6::date >= (now() AT TIME ZONE 'Asia/Shanghai')::date
       RETURNING id`, [scope.tenantId, scope.projectId, id, contractorId, actor, dueDate]);
    if (!result.rows.length) throw new RectificationError(409, '请检查通知单是否已下发、已完成，截止日不能早于今天');
    return { id };
  });
}

export interface Reply {
  id: string;
  content: string;
  author: string;
  at: string;
  review: string | null;
  passed: boolean | null;
  reviewer: string | null;
  reviewedAt: string | null;
}

const REPLIES = `(SELECT COALESCE(json_agg(json_build_object(
  'id',r.id,'content',r.content,'author',u.display_name,'at',r.replied_at,
  'review',v.conclusion,'passed',v.passed,'reviewer',reviewer.display_name,'reviewedAt',v.handled_at
  ) ORDER BY r.replied_at DESC, r.id), '[]'::json)
  FROM rectification_replies r JOIN users u ON r.replied_by=u.id
  LEFT JOIN project_event_records v ON v.id=r.review_id AND v.event_id=r.event_id
    AND v.project_id=r.project_id AND v.tenant_id=r.tenant_id
  LEFT JOIN users reviewer ON reviewer.id=v.handled_by_user_id
  WHERE r.tenant_id=e.tenant_id AND r.project_id=e.project_id AND r.event_id=e.id
    AND r.contractor_id=e.contractor_id)`;

export async function eventReplies(db: Db, scope: ProjectScope, eventId: string): Promise<Reply[]> {
  const result = await db.query<{ replies: Reply[] }>(
    `SELECT ${REPLIES} AS replies FROM project_events e
     WHERE NOT e.ledger_void AND e.tenant_id=$1 AND e.project_id=$2 AND e.id=$3`, [scope.tenantId, scope.projectId, eventId]);
  return result.rows[0]?.replies ?? [];
}

/** 施工单位首页不返回监理草稿、内部文件、抄送单位和其他事件。 */
/** 已经提交回复、等待监理复查的事件不再占用施工单位的待回复数。 */
export async function contractorReplyTasks(db: Db, scope: ProjectScope, actor: string) {
  const result = await db.query<{ total: number; overdue: number }>(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE e.due_at < now())::int AS overdue
     FROM project_events e
     WHERE NOT e.ledger_void AND e.tenant_id=$1 AND e.project_id=$2 AND e.source_type='notice' AND e.status<>1
       AND e.contractor_id IN (SELECT p.id ${CONTRACTORS} AND tm.user_id=$3)
       AND NOT EXISTS (SELECT 1 FROM rectification_replies r
         WHERE r.tenant_id=e.tenant_id AND r.project_id=e.project_id AND r.event_id=e.id AND r.review_id IS NULL)`,
    [scope.tenantId, scope.projectId, actor]);
  return result.rows[0];
}

export async function contractorInbox(db: Db, scope: ProjectScope, actor: string) {
  const result = await db.query(
    `SELECT e.id, f.reason, f.content, e.status, e.due_at AS "dueAt", e.assigned_at AS "assignedAt",
            issuer.display_name AS "assignedBy", e.status<>1 AND e.due_at<now() AS overdue, ${REPLIES} AS replies
     FROM project_events e JOIN notice_contact_forms f
       ON f.tenant_id=e.tenant_id AND f.project_id=e.project_id AND f.id=e.source_id
     LEFT JOIN users issuer ON issuer.id=e.assigned_by
     WHERE NOT e.ledger_void AND e.tenant_id=$1 AND e.project_id=$2 AND e.source_type='notice'
       AND e.contractor_id IN (SELECT p.id ${CONTRACTORS} AND tm.user_id=$3)
     ORDER BY (e.status=1),e.due_at,e.id`, [scope.tenantId, scope.projectId, actor]);
  return result.rows;
}

export async function submitRectification(
  db: Db, scope: ProjectScope, eventId: string, content: string, settings: DocumentSettings,
) {
  return db.transaction(async (tx) => {
    await lockOpenProject(tx, scope);
    const args = [scope.tenantId, scope.projectId, eventId, settings.actorUserId];
    const result = await tx.query<{ source_id: string; status: number; contractor_id: string }>(
      `SELECT e.source_id,e.status,e.contractor_id FROM project_events e
       WHERE NOT e.ledger_void AND e.tenant_id=$1 AND e.project_id=$2 AND e.id=$3 AND e.source_type='notice'
         AND e.contractor_id IN (SELECT p.id ${CONTRACTORS} AND tm.user_id=$4)
       FOR UPDATE OF e`, args);
    const event = result.rows[0];
    if (!event) throw new RectificationError(403, '无权回复该通知单');
    if (event.status === 1) throw new RectificationError(409, '整改已完成');
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO rectification_replies(tenant_id,project_id,event_id,replied_by,contractor_id,content)
       VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (event_id) WHERE review_id IS NULL DO NOTHING RETURNING id`,
      [...args, event.contractor_id, content]);
    const reply = inserted.rows[0];
    if (!reply) throw new RectificationError(409, '已有回复待复查，请勿重复提交');
    await tx.query(
      `UPDATE project_events SET status=0 WHERE tenant_id=$1 AND project_id=$2 AND id=$3`,
      [scope.tenantId, scope.projectId, eventId]);
    await noticeDocuments(tx, scope, event.source_id, settings, true, { eventId, replyId: reply.id, content });
    return { id: reply.id };
  });
}
