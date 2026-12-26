import type { Db } from './db.ts';
import { audit, lockPlatformWriter, transferCustomers, type PlatformWriteScope } from './platform-system.ts';

export const AVAILABLE_MEMBER = `t.is_active AND tm.is_active AND tm.deleted_at IS NULL
    AND (tm.kind = 'staff' OR (party.is_active AND party.deleted_at IS NULL))`;

// 首页传入启用客户，详情和写入复核只传入指定公司。均按北京时间的自然日计算。
export const CUSTOMER_ANALYSIS = `
  days AS (
    SELECT today, (today-6)::timestamp AT TIME ZONE 'Asia/Shanghai' AS start7,
           (today-29)::timestamp AT TIME ZONE 'Asia/Shanghai' AS start30
    FROM (SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date AS today) d
  ), activity AS (
    SELECT e.*, (e.at AT TIME ZONE 'Asia/Shanghai')::date AS day
    FROM platform_activity_events e JOIN target t ON t.id=e.tenant_id
  ), usage AS (
    SELECT tenant_id, min(at) AS first_use, max(at) AS latest,
           count(DISTINCT user_id) FILTER (WHERE at>=start7)::int AS users7,
           count(DISTINCT user_id) FILTER (WHERE at>=start30)::int AS users30,
           count(DISTINCT day) FILTER (WHERE at>=start7)::int AS days7,
           count(DISTINCT day) FILTER (WHERE day BETWEEN today-13 AND today-7)::int AS previous_days,
           min(user_id::text) FILTER (WHERE at>=start7) AS first_user,
           count(DISTINCT day) FILTER (WHERE at>=start30)::int AS days30,
           array_agg(DISTINCT feature ORDER BY feature) FILTER (WHERE at>=start7) AS features7,
           array_agg(DISTINCT feature ORDER BY feature) FILTER (WHERE at>=start30) AS features30
    FROM activity CROSS JOIN days GROUP BY tenant_id
  ), projects_used AS (
    SELECT tenant_id,project_id,max(at) AS latest FROM activity GROUP BY tenant_id,project_id
  ), customer_projects AS (
    SELECT p.tenant_id, min(p.created_at) AS first_project,
           count(*) FILTER (WHERE serving)::int AS serving,
           count(*) FILTER (WHERE serving AND a.latest>=start7)::int AS projects7,
           count(*) FILTER (WHERE serving AND a.latest>=start30)::int AS projects30,
           array_agg(p.id) FILTER (WHERE serving AND a.latest IS NULL AND since<start7) AS unused_ids,
           min(since) FILTER (WHERE serving) AS first_serving
    FROM projects p JOIN target t ON t.id=p.tenant_id CROSS JOIN days
    LEFT JOIN projects_used a ON a.tenant_id=p.tenant_id AND a.project_id=p.id
    CROSS JOIN LATERAL (
      SELECT t.is_active AND p.status IN ('in_progress','closing') AS serving,
             greatest(p.created_at, (SELECT max(e.at) FROM project_status_events e
               WHERE e.tenant_id=p.tenant_id AND e.project_id=p.id AND e.to_status='in_progress'
                 AND e.from_status<>'closing')) AS since
    ) project_state
    GROUP BY p.tenant_id
  ), accounts AS (
    SELECT t.id,count(*) FILTER (WHERE u.is_active AND ${AVAILABLE_MEMBER})::int AS available
    FROM target t JOIN tenant_members tm ON tm.tenant_id=t.id AND tm.deleted_at IS NULL
    JOIN users u ON u.id=tm.user_id AND NOT u.is_platform_admin
    LEFT JOIN parties party ON party.tenant_id=t.id AND party.id=tm.party_id GROUP BY t.id
  ), facts AS (
    SELECT t.id,t.name,t.is_active,t.service_ended_at,t.created_at,days.*,a.first_use,a.latest,
           t.followup_owner_id, t.followup_revision, responsible.display_name AS responsible,
           i.id AS incident_id, i.handler, i.resolved_at, i.verification, report.technical_summary,
           f.incident_id IS NULL AND f.callback_incident_id IS NOT NULL AS rebooked,
           coalesce(a.previous_days,0) AS previous_days,
           a.first_user=owner.user_id::text AS owner_only,
           coalesce(p.serving>0 AND greatest(p.first_serving,service.resumed)<start30 AND
             (a.latest IS NULL OR a.latest<start30),false) AS long_idle,
           today-(a.latest AT TIME ZONE 'Asia/Shanghai')::date AS idle,
           coalesce(a.users7,0) AS users7,coalesce(a.users30,0) AS users30,
           coalesce(a.days7,0) AS days7,coalesce(a.days30,0) AS days30,
           coalesce(a.features7,'{}') AS features7,coalesce(a.features30,'{}') AS features30,
           coalesce(m.available,0) AS available,p.first_project,p.first_serving,
           coalesce(p.serving,0) AS serving,coalesce(p.unused_ids,'{}') AS unused_ids,
           coalesce(p.projects7,0) AS projects7,coalesce(p.projects30,0) AS projects30,
           owner.first_login,owner.shared,service.resumed,
           f.id AS revision,f.created_at AS followed_at,f.outcome,f.review_on,f.cause,f.note,
           array_remove(f.signals, 'stalled') AS previous_signals,f.last_activity AS previous_activity,actor.display_name AS actor
    FROM target t CROSS JOIN days
    LEFT JOIN users responsible ON responsible.id=t.followup_owner_id
    LEFT JOIN usage a ON a.tenant_id=t.id LEFT JOIN accounts m ON m.id=t.id
    LEFT JOIN customer_projects p ON p.tenant_id=t.id
    LEFT JOIN LATERAL (
      SELECT max(created_at) AS resumed, max(created_at) FILTER (WHERE action='restore') AS restored
      FROM tenant_service_events WHERE tenant_id=t.id AND action IN ('activate','restore')
    ) service ON true
    LEFT JOIN LATERAL (
      SELECT tm.user_id, EXISTS (SELECT 1 FROM tenant_members other WHERE other.user_id=tm.user_id
                     AND other.tenant_id<>t.id AND other.deleted_at IS NULL) AS shared,
             (SELECT min(s.created_at) FROM auth_sessions s WHERE s.user_id=tm.user_id
               AND s.created_at>=greatest(tm.created_at,t.created_at,
                 (SELECT max(h.created_at) FROM tenant_owner_transfers h
                  WHERE h.tenant_id=t.id AND h.to_member_id=tm.id))) AS first_login
      FROM tenant_members tm WHERE tm.tenant_id=t.id AND tm.is_owner AND tm.deleted_at IS NULL
    ) owner ON true
    LEFT JOIN LATERAL (
      SELECT * FROM tenant_followups WHERE tenant_id=t.id
        AND (service.restored IS NULL OR created_at>service.restored)
      ORDER BY created_at DESC,id DESC LIMIT 1
    ) f ON true
    LEFT JOIN users actor ON actor.id=f.actor_user_id
    LEFT JOIN platform_incidents i ON i.tenant_id=t.id AND i.id=coalesce(f.incident_id,
      CASE WHEN f.outcome='scheduled' THEN f.callback_incident_id END)
    LEFT JOIN tenant_followups report ON report.incident_id=i.id AND report.tenant_id=t.id
  ), detected AS (
    SELECT facts.*, CASE WHEN is_active AND greatest(created_at,resumed)<start7 THEN
      array_remove(ARRAY[
        CASE WHEN first_project IS NULL AND first_login IS NULL AND NOT shared THEN 'login'
             WHEN first_project IS NULL THEN 'project' END,
        CASE WHEN cardinality(unused_ids)>0 THEN 'unused' END,
        CASE WHEN long_idle THEN 'longIdle' WHEN serving>0 AND first_serving<start7 AND idle>=7 THEN 'inactive' END,
        CASE WHEN serving>0 AND users7>0 AND available>=10 AND users7*5<available THEN 'low'
             WHEN serving>0 AND users7=1 AND owner_only AND available>1 THEN 'solo' END,
        CASE WHEN serving>0 AND previous_days>=4 AND days7>0 AND days7*2<=previous_days THEN 'decline' END,
        CASE WHEN serving>0 AND created_at<start30 AND days30>=7 AND cardinality(features30)=1
                  AND users7>0 THEN 'limited' END
      ],NULL)
    ELSE '{}'::text[] END AS signals
    FROM facts
  ), analysis AS (
    SELECT detected.*, CASE
      WHEN service_ended_at IS NOT NULL THEN 'ended'
      WHEN NOT is_active THEN 'paused'
      WHEN (incident_id IS NOT NULL AND resolved_at IS NULL) OR long_idle THEN 'risk'
      WHEN first_use IS NULL THEN 'activation'
      WHEN cardinality(signals)>0 THEN 'watch'
      WHEN serving=0 THEN 'idle'
      ELSE 'normal'
    END AS health,
    CASE
      WHEN NOT is_active THEN NULL
      WHEN incident_id IS NOT NULL AND resolved_at IS NULL THEN 'technical'
      WHEN resolved_at IS NOT NULL AND rebooked AND review_on>today THEN 'scheduled'
      WHEN resolved_at IS NOT NULL THEN 'callback'
      WHEN outcome='scheduled' AND review_on<=today THEN 'review'
      WHEN outcome='scheduled' THEN 'scheduled'
      WHEN outcome='confirmed' AND signals<@previous_signals
        AND today-(followed_at AT TIME ZONE 'Asia/Shanghai')::date<30 THEN 'closed'
      WHEN cardinality(signals)>0 THEN 'open'
      WHEN outcome IS NOT NULL THEN 'closed'
    END AS work
    FROM detected
  )`;

const DETAIL = `WITH target AS (SELECT * FROM tenants WHERE id=$1), ${CUSTOMER_ANALYSIS}
  SELECT first_use AS "firstUse",first_project AS "firstProject",first_serving AS "firstServing",
         followup_owner_id AS "responsibleId",followup_revision AS "assignmentRevision",responsible,
         health,previous_days AS "previousDays",incident_id AS "incidentId",handler,
         technical_summary AS "technicalSummary",resolved_at AS "restoredAt",verification,
         CASE WHEN NOT shared THEN first_login END AS "firstLogin", shared,
         CASE WHEN outcome='confirmed' AND work='closed'
              AND today-(followed_at AT TIME ZONE 'Asia/Shanghai')::date<30 THEN (followed_at AT TIME ZONE 'Asia/Shanghai')::date+30 END AS "checkAfter",
         latest,idle,users7,users30,days7,days30,features7,features30,projects7,projects30,serving,unused_ids AS "unusedProjectIds",
         signals,work,revision,outcome,cause,note,actor,followed_at AS "followedAt",review_on AS "reviewOn",
         previous_signals AS "previousSignals",previous_activity AS "previousActivity",today
  FROM analysis`;

export async function customerActivity(db: Db, tenantId: string) {
  const result = await db.query(DETAIL, [tenantId]);
  return result.rows[0]!;
}

export interface FollowupInput {
  revision: string | null;
  signals: string[];
  cause: string;
  note: string;
  outcome: 'scheduled' | 'resolved' | 'confirmed';
  reviewOn?: string;
  assignmentRevision?: string | null;
  technicalSummary?: string;
}

export async function saveFollowup(db: Db, scope: PlatformWriteScope, tenantId: string, input: FollowupInput, operations: boolean) {
  return db.transaction(async (tx) => {
    if (!await lockPlatformWriter(tx, scope, operations ? 'operations' : 'admin')) return 'forbidden';
    const locked = await tx.query('SELECT id,name FROM tenants WHERE id=$1 AND is_active FOR UPDATE', [tenantId]);
    if (!locked.rows.length) return 'unavailable';
    // 先锁公司，再读取最新跟进及业务数据，两个窗口不能同时写入同一次复核。
    const current = await customerActivity(tx, tenantId);
    if (operations && current.responsibleId && current.responsibleId !== scope.userId) return 'forbidden';
    if (input.assignmentRevision !== undefined && current.assignmentRevision !== input.assignmentRevision) return 'stale';
    if (current.work === 'technical') return 'technical';
    if (current.revision !== input.revision || current.signals.join(',') !== input.signals.join(',')) return 'stale';
    // 回访延期沿用原问题。确认恢复只结束该问题，其他使用异常仍由原规则判断。
    const callback = current.restoredAt ? current.incidentId : null;
    if (callback && input.cause !== 'technical') return 'stale';
    if (input.outcome === 'scheduled') {
      if (!input.reviewOn || input.reviewOn <= current.today) return 'date';
    } else if (input.outcome === 'resolved') {
      if (current.outcome !== 'scheduled' || (!callback && current.signals.length)) return 'unresolved';
    } else if (!current.signals.length) {
      return 'stale';
    }
    if (!current.responsibleId) {
      await transferCustomers(tx, scope.userId, null, scope.userId, '首次跟进接手', tenantId);
    }
    let incidentId: string | null = null;
    if (input.technicalSummary) {
      const issue = await tx.query<{ id: string }>(
        `INSERT INTO platform_incidents(source,area,tenant_id,customer)
         SELECT 'followup:' || gen_random_uuid()::text,$2,id,name FROM tenants WHERE id=$1 RETURNING id`,
        [tenantId,callback ? '回访未恢复' : '客户反馈'],
      );
      incidentId = issue.rows[0]!.id;
    }
    await tx.query(
      `INSERT INTO tenant_followups (tenant_id,actor_user_id,cause,note,outcome,review_on,signals,last_activity,incident_id,technical_summary,callback_incident_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [tenantId, scope.userId, input.cause, input.note, input.outcome, input.reviewOn ?? null, current.signals,
       current.latest, incidentId, input.technicalSummary ?? null, callback],
    );
    const event = callback
      ? incidentId ? '回访未恢复转运维' : input.reviewOn ? '预约回访' : '回访确认恢复'
      : incidentId ? '转交技术运维' : '服务跟进';
    await audit(tx,scope.userId,{
      action: event, target: locked.rows[0]!.name, targetId: tenantId,
      detail: input.reviewOn ? input.reviewOn + ' 复核' : input.outcome === 'confirmed' ? '核实正常' : '复核解决',
    });
    return 'saved';
  });
}
