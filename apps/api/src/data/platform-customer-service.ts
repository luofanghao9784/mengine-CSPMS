import { LAST_RETENTION, LAST_RENEWAL, RENEWAL_DUE } from './platform-service-deadlines.ts';
import { audit, lockPlatformWriter, transferCustomers, type PlatformWriteScope } from './platform-system.ts';
import type { Db } from './db.ts';
import type { PlatformAdminScope } from './platform-scope.ts';
import { AVAILABLE_MEMBER, customerActivity } from './platform-customer-activity.ts';
import { getPlatformPriceStats } from './platform-home-stats.ts';
import { CUSTOMER_STAGE, findPlatformTenantById, revokeTenantMemberSessions } from './platform-tenants.ts';
import { LEDGER_RECORD_STATUSES } from './ledgers.ts';

const TODAY = "(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date";
// 只汇总非草稿记录。按用户去重，创建和审批同一条记录也只算一人。
const RECORD_ACTIVITY = `
  FROM daily_records d
  CROSS JOIN LATERAL (VALUES (d.created_by_user_id, d.submitted_at), (d.decided_by_user_id, d.decided_at)) AS participant(user_id, at)
  WHERE d.tenant_id=$1 AND d.status=ANY($2::text[])`;

const VERSION = `coalesce((SELECT id::text FROM tenant_service_events WHERE tenant_id=t.id ORDER BY id DESC LIMIT 1),'0')`;

// 项目重启后不继承上一次结项时的保管安排。服务时间只采用实际状态变更，不拿计划工期代替。
const PROJECT_SERVICE = `
  SELECT p.id,p.name,p.status,p.created_at,p.review_version AS "reviewVersion",
         dates.started AS "startedAt",dates.closed AS "closedAt",
         ${LAST_RETENTION} AS "retentionDeadline",
         (p.approved_cost IS NULL OR p.price_review_required OR
          coalesce(p.collected_fee,0)<>p.approved_cost OR EXISTS (
            SELECT 1 FROM project_fee_settlements x
            WHERE x.tenant_id=p.tenant_id AND x.project_id=p.id AND x.remaining>0
          )) AS unsettled
  FROM projects p
  LEFT JOIN LATERAL (
    SELECT max(at) FILTER (WHERE to_status='in_progress' AND from_status<>'closing') AS started,
           max(at) FILTER (WHERE to_status='closed') AS closed
    FROM project_status_events e WHERE e.tenant_id=p.tenant_id AND e.project_id=p.id
  ) dates ON TRUE
  WHERE p.tenant_id=$1`;

async function exitObstacle(db: Db, tenantId: string) {
  // 序号沿用客户项目列表的排序，便于定位跨页的退出阻塞项。
  const result = await db.query<{ id: string; name: string; position: number; unfinished: boolean; unsettled: boolean }>(
    `SELECT id,name,position,status<>'closed' AS unfinished,unsettled
     FROM (
       SELECT id,name,status,unsettled,"retentionDeadline",row_number() OVER (ORDER BY created_at,id)::int AS position
       FROM (${PROJECT_SERVICE}) service
     ) ordered
     WHERE status<>'closed' OR unsettled OR "retentionDeadline" >= ${TODAY}
     ORDER BY unfinished DESC,unsettled DESC,position LIMIT 1`, [tenantId],
  );
  const project = result.rows[0];
  if (!project) return null;
  const reason = project.unfinished ? '尚未结束，请先由公司完成项目收尾'
    : project.unsettled ? '待核价或未结清，请先核对收费' : '仍处于资料保管期';
  return {
    message: `「${project.name}」${reason}`, position: project.position,
    feeProject: !project.unfinished && project.unsettled ? { id: project.id, name: project.name } : null,
  };
}

const HISTORY = `
  SELECT e.created_at AS at, e.action, e.reason, coalesce(e.review_on,e.until_date) AS "untilDate",
         e.project_name AS "projectName", u.display_name AS actor, NULL::text AS cause, NULL::text[] AS signals
  FROM tenant_service_events e JOIN users u ON u.id=e.actor_user_id WHERE e.tenant_id=$1
  UNION ALL
  SELECT h.created_at,CASE WHEN h.authorization_basis IS NULL THEN 'transfer' ELSE 'takeover' END,h.reason,NULL,h.from_name || ' → ' || h.to_name,u.display_name,NULL,NULL
  FROM tenant_owner_transfers h JOIN users u ON u.id=h.actor_user_id WHERE h.tenant_id=$1
  UNION ALL
  SELECT f.created_at,CASE WHEN f.callback_incident_id IS NULL THEN f.outcome
           WHEN f.incident_id IS NOT NULL THEN 'returned'
           WHEN f.outcome='scheduled' THEN 'rebooked' ELSE 'verified' END,
         concat_ws(' · ',f.note,'转运维 ' || f.technical_summary,'恢复验证 ' || i.verification),
         f.review_on,NULL,u.display_name,f.cause,f.signals
  FROM tenant_followups f JOIN users u ON u.id=f.actor_user_id
  LEFT JOIN platform_incidents i ON i.id=f.incident_id AND i.tenant_id=f.tenant_id WHERE f.tenant_id=$1
  UNION ALL
  SELECT e.created_at,CASE WHEN e.previous_id IS NULL THEN 'assign' ELSE 'handover' END,e.reason,NULL,
         coalesce(before.display_name || ' → ','') || successor.display_name,actor.display_name,NULL,NULL
  FROM tenant_followup_transfers e JOIN users actor ON actor.id=e.actor_id
  LEFT JOIN users before ON before.id=e.previous_id JOIN users successor ON successor.id=e.successor_id WHERE e.tenant_id=$1
  UNION ALL
  SELECT t.created_at,'open',NULL,NULL,NULL,NULL,NULL,NULL FROM tenants t
  WHERE t.id=$1 AND NOT EXISTS (SELECT 1 FROM tenant_service_events WHERE tenant_id=t.id AND action='open')`;

export async function readCustomerService(
  db: Db, scope: PlatformAdminScope, tenantId: string, page: number, historyPage: number, focusProject?: string, operations = false,
) {
  return db.transaction(async (tx) => {
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const tenant = await findPlatformTenantById(tx, scope, tenantId);
    if (!tenant) return null;
    const info = await tx.query(
      `SELECT ${CUSTOMER_STAGE} AS stage, ${VERSION} AS version, ${TODAY} AS today,
              t.service_until AS "serviceUntil", t.service_ended_at AS "endedAt",
              r.review_on AS "renewalReviewOn", CASE WHEN r.review_on IS NOT NULL THEN r.reason END AS "renewalNote",
              ${RENEWAL_DUE} AS "renewalDue",
              u.display_name AS owner, u.phone AS phone,
              CASE WHEN u.id IS NULL OR NOT u.is_active OR NOT m.is_active THEN 'unavailable'
                   WHEN u.must_change_password THEN 'password' ELSE 'ready' END AS "ownerState"
       FROM tenants t LEFT JOIN LATERAL (${LAST_RENEWAL}) r ON true
       LEFT JOIN tenant_members m ON m.tenant_id=t.id AND m.is_owner AND m.deleted_at IS NULL
       LEFT JOIN users u ON u.id=m.user_id WHERE t.id=$1`, [tenantId],
    );
    const people = await tx.query(
      `SELECT count(*) FILTER (WHERE tm.kind='staff')::int AS staff,
              count(*) FILTER (WHERE tm.kind='external')::int AS external,
              count(*) FILTER (WHERE u.is_active AND ${AVAILABLE_MEMBER})::int AS available
       FROM tenants t JOIN tenant_members tm ON tm.tenant_id=t.id AND tm.deleted_at IS NULL
       JOIN users u ON u.id=tm.user_id AND NOT u.is_platform_admin
       LEFT JOIN parties party ON party.tenant_id=t.id AND party.id=tm.party_id
       WHERE t.id=$1`, [tenantId],
    );
    const weekStart = `(${TODAY}-6)::timestamp AT TIME ZONE 'Asia/Shanghai'`;
    const usage = await tx.query(
      `SELECT max(d.updated_at) AS latest, min(d.submitted_at) AS first,
              count(DISTINCT d.project_id) FILTER (WHERE participant.at >= ${weekStart})::int AS recent,
              count(DISTINCT participant.user_id) FILTER (WHERE participant.at >= ${weekStart})::int AS participants
       ${RECORD_ACTIVITY}`,
      [tenantId, LEDGER_RECORD_STATUSES],
    );
    const pageSize = 8;
    if (focusProject) {
      const target = await tx.query<{ position: number }>(
        `SELECT position FROM (
           SELECT id,row_number() OVER (ORDER BY created_at,id)::int AS position FROM projects WHERE tenant_id=$1
         ) ordered WHERE id=$2`, [tenantId, focusProject],
      );
      if (target.rows[0]) page = Math.ceil(target.rows[0].position / pageSize);
    }
    const prices = await getPlatformPriceStats(tx, scope, { tenantId, page, pageSize });
    const services = await tx.query(
      `SELECT service.*, activity.latest, activity.participants,
              CASE WHEN "retentionDeadline">=${TODAY} THEN "retentionDeadline" END AS "retainUntil"
       FROM (${PROJECT_SERVICE} AND p.id=ANY($2::uuid[])) service
       CROSS JOIN LATERAL (
         SELECT max(at) AS latest, count(DISTINCT user_id)::int AS participants
         FROM platform_activity_events WHERE tenant_id=$1 AND project_id=service.id
       ) activity`,
      [tenantId, prices.items.map((item) => item.id)],
    );
    const history = await tx.query(
      `WITH events AS (
         SELECT * FROM (${HISTORY}) h
         WHERE NOT $4::boolean OR action IN ('scheduled','confirmed','resolved','returned','rebooked','verified','assign','handover','renewal_review','renew')
       ), slice AS (
         SELECT * FROM events ORDER BY at DESC, action LIMIT $2 OFFSET $3
       ) SELECT (SELECT count(*)::int FROM events) AS total,
                coalesce(json_agg(slice ORDER BY at DESC, action),'[]') AS items FROM slice`,
      [tenantId, pageSize, (historyPage - 1) * pageSize, operations],
    );
    const { totalCost, totalAllCost, remaining, overdueAmount, review, missing } = prices.summary;
    const obstacle = info.rows[0]!.endedAt ? null : await exitObstacle(tx, tenantId);
    const activity = await customerActivity(tx, tenantId);
    return {
      activity: { ...activity, responsibleId: activity.responsibleId, mine: activity.responsibleId === scope.userId },
      tenant, info: info.rows[0]!, people: people.rows[0], usage: usage.rows[0],
      fees: { totalCost, totalAllCost, remaining, overdueAmount, review, missing },
      exitObstacle: obstacle?.message ?? null,
      exitProjectPage: obstacle ? Math.ceil(obstacle.position / pageSize) : null,
      exitFeeProject: obstacle?.feeProject ?? null,
      page, pageSize, history: history.rows[0],
      projects: prices.items.map((project) => ({
        ...project, ...services.rows.find((service) => service.id === project.id),
      })),
    };
  });
}

export type ServiceChange = {
  version: string;
  reason: string;
} & (
  | { action: 'renew'; until: string }
  | { action: 'renewal_review'; reviewOn: string }
  | { action: 'restore' | 'terminate' }
  | { action: 'retain'; projectId: string; reviewVersion: string; until: string }
  | { action: 'release'; projectId: string; reviewVersion: string }
);

export async function changeCustomerService(db: Db, scope: PlatformWriteScope, tenantId: string, input: ServiceChange, operations = false) {
  return db.transaction(async (tx) => {
    if (operations && input.action !== 'renewal_review' && input.action !== 'renew') return { kind: 'forbidden' } as const;
    if (!await lockPlatformWriter(tx, scope, operations ? 'operations' : 'admin')) return { kind: 'forbidden' } as const;
    const locked = await tx.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE', [tenantId]);
    if (!locked.rows.length) return { kind: 'notFound' } as const;
    // 等待上一笔事务提交后再读版本，避免两个页面重复办理。
    const result = await tx.query(
      `SELECT t.name,t.is_active,t.service_ended_at,t.service_until,t.followup_owner_id,${TODAY} AS today,${VERSION} AS version,
              ${RENEWAL_DUE} AS due
       FROM tenants t WHERE t.id=$1`, [tenantId],
    );
    const tenant = result.rows[0]!;
    const conflict = (message: string) => ({ kind: 'conflict', message } as const);
    if (operations && tenant.followup_owner_id && tenant.followup_owner_id !== scope.userId) return { kind: 'forbidden' } as const;
    if (operations && !tenant.due) return { kind: 'forbidden' } as const;
    if (input.version !== tenant.version) return conflict('服务记录已更新，请重新打开后办理');
    if (input.action === 'restore') {
      if (!tenant.service_ended_at) return conflict('当前公司未终止合作');
      await tx.query('UPDATE tenants SET service_ended_at=NULL,is_active=true,service_until=NULL WHERE id=$1', [tenantId]);
    } else if (tenant.service_ended_at || (!tenant.is_active && input.action !== 'terminate' && !('projectId' in input))) {
      return conflict('请先恢复公司服务');
    }
    const until = 'until' in input ? input.until : null;
    if (until && until < tenant.today) return conflict('截止日期不能早于今天');
    let projectName: string | null = null;
    if (input.action === 'renewal_review') {
      if (!tenant.due) return conflict('当前服务未进入续期跟进期');
      if (input.reviewOn <= tenant.today) return conflict('复核日期须晚于今天');
      if (!tenant.followup_owner_id) {
        await transferCustomers(tx,scope.userId,null,scope.userId,'预约续期复核接手',tenantId);
      }
    } else if (input.action === 'renew') {
      if (tenant.service_until && input.until <= tenant.service_until) return conflict('新期限须晚于当前服务期限');
      await tx.query('UPDATE tenants SET service_until=$2 WHERE id=$1', [tenantId, input.until]);
    } else if (input.action === 'terminate') {
      await tx.query('SELECT id FROM projects WHERE tenant_id=$1 ORDER BY id FOR UPDATE NOWAIT', [tenantId]);
      const obstacle = await exitObstacle(tx, tenantId);
      if (obstacle) return conflict(obstacle.message);
      if (tenant.is_active) await revokeTenantMemberSessions(tx, tenantId);
      await tx.query('UPDATE tenants SET is_active=false, service_ended_at=clock_timestamp(), followup_owner_id=NULL,followup_revision=gen_random_uuid() WHERE id=$1', [tenantId]);
    } else if ('projectId' in input) {
      await tx.query('SELECT id FROM projects WHERE tenant_id=$1 AND id=$2 FOR UPDATE NOWAIT', [tenantId, input.projectId]);
      const projects = await tx.query(`${PROJECT_SERVICE} AND p.id=$2`, [tenantId, input.projectId]);
      const project = projects.rows[0];
      if (!project || project.status !== 'closed' || project.reviewVersion !== input.reviewVersion) {
        return conflict('项目不属于当前公司、尚未结束或已变更');
      }
      if (!project.retentionDeadline && (input.action === 'release' || !tenant.is_active)) {
        return conflict('当前没有可处理的保管安排');
      }
      if (input.action === 'retain' && project.retentionDeadline && input.until <= project.retentionDeadline) {
        return conflict('新期限须晚于原保管期限');
      }
      projectName = project.name;
    }
    await tx.query(
      `INSERT INTO tenant_service_events (tenant_id,actor_user_id,action,reason,until_date,project_id,project_name,review_on)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [tenantId, scope.userId, input.action, input.reason, until, 'projectId' in input ? input.projectId : null, projectName,
       input.action === 'renewal_review' ? input.reviewOn : null],
    );
    const actions = { renewal_review: '预约续期复核', renew: '续期', terminate: '终止合作', restore: '恢复合作', retain: '保管资料', release: '解除保管' };
    const change = {
      renewal_review: input.action === 'renewal_review' ? input.reviewOn + ' 复核' : '',
      terminate: tenant.is_active ? '启用 → 已终止' : '暂停 → 已终止',
      restore: '已终止 → 启用',
      renew: `${tenant.service_until ?? '未设期限'} → ${until}`,
      retain: '保管至 ' + until,
      release: '结束保管',
    };
    await audit(tx, scope.userId, {
      action: actions[input.action], target: tenant.name, targetId: tenantId,
      detail: [projectName, change[input.action]].filter(Boolean).join(' · '),
    });
    return { kind: 'saved' } as const;
  });
}
