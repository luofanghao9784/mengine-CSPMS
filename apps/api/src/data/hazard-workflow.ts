import { dailyRecordVisibility, type RecordReader } from './daily-record-visibility.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { saveDocument, type DocumentSettings } from './approval-documents.ts';
import { dailyRecordSubTypeLabel } from './daily-records-catalog.ts';
import { findHazardUploadItem } from './hazard-upload-items.ts';
import { findHazardType } from './hazard-catalog.ts';
import { type HazardProjectSummary, HazardError, HAZARD_ERROR_CODES, lockWritableProject, logHazardAction, readHazard } from './hazard-projects.ts';
import { findLedgerProjectName } from './ledger-table.ts';

interface RecordRow {
  kind: string;
  day: string;
  status: string;
  result: string | null;
  author: string;
  summary: string;
  approver: string | null;
  approvedAt: string | null;
  part: string | null;
}

export type HazardConditions = Pick<HazardProjectSummary,
  'category' | 'content' | 'isSuperDanger' | 'constructionPlanName' | 'isPass' | 'reviewer' | 'auditConclusion' | 'passingTime'>;

/** 首页批量汇总与正式销项共用同一份检查清单。 */
export function hazardSteps(hazard: HazardConditions, files: ReadonlySet<string>, checks: {
  inspected: boolean;
  supervised: boolean;
  accepted: boolean;
  recordsDone: boolean;
  eventsDone: boolean;
}) {
  const category = findHazardType(hazard.category);
  const expert = hazard.isSuperDanger || category?.children.some((c) => c.name === hazard.content && c.is_super_danger);
  return [
    { label: '专项施工方案', done: files.has('construction_plan') && !!hazard.constructionPlanName },
    { label: '监理审核通过（审核人、结论、通过时间）', done: hazard.isPass === true && !!hazard.reviewer && !!hazard.auditConclusion && !!hazard.passingTime },
    ...(expert ? [{ label: '超危大专家论证及审查结论', done: files.has('expert_review') && files.has('super_danger_review_conclusion') }] : []),
    { label: '施工单位两级交底记录', done: files.has('briefing') },
    { label: '危大巡视已审批', done: checks.inspected },
    { label: '危大旁站已审批', done: checks.supervised },
    { label: '最近一次已审批的危大验收结果为通过', done: checks.accepted },
    { label: '相关记录和单据均已办结', done: checks.recordsDone },
    { label: '关联事件全部复查通过', done: checks.eventsDone },
    { label: '危大工程结论已上传', done: files.has('conclusion_of_the_critical_review') },
  ];
}

/** 施工状态可单独维护。正式销项必须重新核对本工程的材料、审批结果与未闭环通知。 */
export async function hazardWorkflow(db: Db, scope: ProjectScope, id: string, reader?: RecordReader) {
  const hazard = await readHazard(db, scope, id);
  if (!hazard) throw new HazardError(HAZARD_ERROR_CODES.notFound, '危大工程不存在');
  const args = [scope.tenantId, scope.projectId, id];
  const visibility = reader
    ? dailyRecordVisibility('$4', reader.permissions.includes('project.approval.view')) : 'TRUE';
  const records = await db.query<RecordRow & { visible: boolean }>(
    `SELECT ${visibility} AS visible, d.group_code AS kind, d.record_date AS day, d.status, d.content->>'acceptanceResult' AS result,
            u.display_name AS author, d.summary, d.content->>'part' AS part, a.display_name AS approver,
            to_char(d.decided_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI') AS "approvedAt"
     FROM daily_records d JOIN users u ON u.id=d.created_by_user_id
     LEFT JOIN users a ON a.id=d.decided_by_user_id
     WHERE d.tenant_id=$1 AND d.project_id=$2 AND d.content->>'hazardId'=$3 AND d.sub_type='hazard'
     ORDER BY d.record_date DESC, d.decided_at DESC, d.created_at DESC, d.id`, reader ? [...args, reader.userId] : args);
  const actions = await db.query<{ actor: string; at: Date; description: string }>(
    `SELECT u.display_name AS actor, a.created_at AS at, a.description
     FROM hazard_actions a JOIN users u ON u.id=a.actor_id
     WHERE a.tenant_id=$1 AND a.project_id=$2 AND a.hazard_id=$3
     ORDER BY a.created_at DESC, a.id`, args);
  const events = await db.query<{ id: string; reason: string; done: boolean; overdue: boolean;
    contractor: string | null; reviewer: string | null; conclusion: string | null; completed: string | null }>(
    `SELECT e.id, e.content AS reason, e.status=1 AS done, e.status<>1 AND e.due_at<now() AND e.assigned_at IS NOT NULL AS overdue,
            p.name AS contractor, u.display_name AS reviewer, v.conclusion,
            to_char(e.completed_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI') AS completed
     FROM project_events e LEFT JOIN parties p ON p.tenant_id=e.tenant_id AND p.id=e.contractor_id
     LEFT JOIN project_event_records v ON v.tenant_id=e.tenant_id AND v.project_id=e.project_id
       AND v.event_id=e.id AND v.passed
     LEFT JOIN users u ON u.id=v.handled_by_user_id
     WHERE NOT e.ledger_void AND e.tenant_id=$1 AND e.project_id=$2 AND e.hazard_id=$3 ORDER BY e.created_at DESC`, args);
  const pending = await db.query(
    `SELECT 1 FROM notice_contact_forms f
     JOIN daily_records d ON d.tenant_id=f.tenant_id AND d.project_id=f.project_id AND d.id=f.daily_record_id
     WHERE d.status <> 'voided' AND d.tenant_id=$1 AND d.project_id=$2 AND d.sub_type='hazard' AND d.content->>'hazardId'=$3
       AND f.approval_status='pending' LIMIT 1`, args);
  const files = new Set(hazard.attachments.map((a) => a.uploadItem));
  const approved = records.rows.filter((r) => r.status === 'approved');
  const acceptance = approved.find((r) => r.kind === 'acceptance');
  const steps = hazardSteps(hazard, files, {
    inspected: approved.some((r) => r.kind === 'inspection'),
    supervised: approved.some((r) => r.kind === 'side_station'),
    accepted: acceptance?.result === 'pass',
    recordsDone: pending.rows.length === 0 && approved.length === records.rows.length,
    eventsDone: events.rows.every((e) => e.done),
  });
  const closed = await db.query<{ document: string | null; note: string | null }>(
    `SELECT close_document_id AS document, close_note AS note FROM hazard_projects
     WHERE tenant_id=$1 AND project_id=$2 AND id=$3`, args);
  return {
    steps, records: records.rows.filter(row => row.visible).map(({ visible: _visible, ...row }) => row), events: events.rows, actions: actions.rows,
    closedAt: hazard.closedAt, document: closed.rows[0]?.document, note: closed.rows[0]?.note,
    part: hazard.part, content: hazard.content, attachments: hazard.attachments,
    plan: hazard.constructionPlanName, reviewer: hazard.reviewer, audit: hazard.auditConclusion, passedOn: hazard.passingTime,
  };
}

export async function closeHazard(
  db: Db, scope: ProjectScope, id: string, note: string, settings: DocumentSettings,
) {
  return db.transaction(async (tx) => {
    await lockWritableProject(tx, scope);
    const flow = await hazardWorkflow(tx, scope, id);
    if (flow.closedAt) throw new HazardError(HAZARD_ERROR_CODES.workflow, '该工程已销项');
    const missing = flow.steps.filter((s) => !s.done);
    if (missing.length) {
      throw new HazardError(HAZARD_ERROR_CODES.workflow, '暂不能销项，请核对' + missing.map((s) => s.label).join('、'));
    }
    const actor = await tx.query<{ name: string; at: string }>(
      `SELECT display_name AS name, to_char(now() AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI') AS at
       FROM users WHERE id=$1`, [settings.actorUserId]);
    const person = actor.rows[0];
    if (!person) throw new Error('销项人不存在');
    const project = await findLedgerProjectName(tx, scope);
    const document = await saveDocument(tx, scope, settings, project, 'f129', '危大工程销项记录',
      person.at.replace(':', '时') + '分', `close/${id}`, [{
        title: flow.part, byline: `销项人　${person.name}　${person.at}`,
        fields: [
          ['危大工程', flow.content], ['销项意见', note],
          ['专项方案', flow.plan ?? ''],
          ['方案审核', [flow.reviewer, flow.passedOn, flow.audit].join('　')],
          ['归档材料', flow.attachments.map((f) =>
            `${findHazardUploadItem(f.uploadItem)?.label}　${f.originalName}`).join('\n')],
          ['巡视、旁站和验收', flow.records.map((r) => {
            const label = dailyRecordSubTypeLabel(r.kind, 'hazard');
            const result = r.result === 'pass' ? '验收通过' : r.result === 'fail' ? '验收未通过' : '';
            return [r.day, label, r.part, result, '填写人 ' + r.author, '审批人 ' + (r.approver ?? '未记录'), r.approvedAt]
              .filter(Boolean).join('　');
          }).join('\n')],
          ['复查通过事项', flow.events.map((e) =>
            [e.reason, e.contractor, e.reviewer, e.completed, e.conclusion].filter(Boolean).join('　')).join('\n') || '无'],
        ],
      }]);
    await tx.query(
      `UPDATE hazard_projects SET status=2, closed_at=now(), closed_by=$4, close_note=$5, close_document_id=$6
       WHERE tenant_id=$1 AND project_id=$2 AND id=$3`,
      [scope.tenantId, scope.projectId, id, settings.actorUserId, note, document]);
    await logHazardAction(tx, scope, id, settings.actorUserId, '销项 · ' + note);
    return hazardWorkflow(tx, scope, id);
  });
}
