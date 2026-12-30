import { createHash } from 'node:crypto';

import { addProjectStaffInTransaction, resolveDefaultRoleId } from './project-members.ts';
import { tenantScopeOf, type ProjectScope, type TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import {
  TeamError, teamSummary, validateTeamChange,
  type TeamArea, type TeamChange, type TeamContent, type TeamMember,
} from './project-team-rules.ts';
import type { ProjectStatus } from './types.ts';

interface Viewer {
  memberId: string;
  sessionId: string;
  userId: string;
}

interface AccessRow {
  name: string;
  status: ProjectStatus;
  stamp: string;
  role: string;
  project_member: string | null;
  is_chief: boolean;
}

// 与公司成员停用的锁顺序一致，先锁公司任职，再锁项目任职。
const rosterFrom = `FROM tenant_members tm
  JOIN project_members pm ON tm.tenant_id=pm.tenant_id AND tm.id=pm.tenant_member_id
  JOIN users u ON u.id=tm.user_id
  WHERE pm.tenant_id=$1 AND pm.project_id=$2 AND pm.is_active
    AND tm.kind='staff' AND tm.is_active AND tm.deleted_at IS NULL AND u.is_active
    AND pm.position IN ('chief_supervisor','prof_supervisor','safety_supervisor','inspector')`;

interface DutyRow {
  area_id: string;
  area_name: string;
  scope_id: string | null;
  specialty: string | null;
  assignment_id: string | null;
  project_member_id: string | null;
  duty: 'lead' | 'assist' | null;
  position_at_start: string | null;
}

async function readCurrent(db: Db, tenantId: string, projectId: string, lock: boolean) {
  const args = [tenantId, projectId];
  const people = await db.query<TeamMember & { stamp: string }>(
    `SELECT pm.id, u.display_name AS name, pm.position, pm.updated_at::text AS stamp
     ${rosterFrom}
     ORDER BY (pm.position='chief_supervisor') DESC, pm.created_at, pm.id
     ${lock ? 'FOR SHARE OF tm, pm, u' : ''}`, args);
  const catalog = await db.query<{ id: string; name: string }>(
    `SELECT id,name FROM project_team_specialties
      WHERE tenant_id=$1 AND project_id=$2 AND ended_at IS NULL ORDER BY created_at,id`, args);
  const rows = await db.query<DutyRow>(
    `SELECT a.id AS area_id, a.name AS area_name, s.id AS scope_id, s.specialty,
            d.id AS assignment_id, d.project_member_id, d.duty, d.position_at_start
       FROM project_team_areas a
       LEFT JOIN project_team_scopes s ON s.ended_at IS NULL AND (s.tenant_id,s.project_id,s.area_id)=(a.tenant_id,a.project_id,a.id)
       LEFT JOIN project_team_assignments d ON (d.tenant_id,d.project_id,d.scope_id)=(s.tenant_id,s.project_id,s.id)
         AND d.ended_at IS NULL
      WHERE a.tenant_id=$1 AND a.project_id=$2 AND a.ended_at IS NULL
      ORDER BY a.created_at,a.id,s.created_at,s.id,d.started_at,d.id`, args);
  const members = people.rows.map(({ id, name, position }) => ({ id, name, position }));
  const byId = new Map(members.map((m) => [m.id, m]));
  const areas = new Map<string, TeamArea>();
  for (const row of rows.rows) {
    let area = areas.get(row.area_id);
    if (!area) {
      area = { id: row.area_id, name: row.area_name, scopes: [] };
      areas.set(area.id, area);
    }
    if (!row.scope_id || !row.specialty) continue;
    let item = area.scopes.at(-1);
    if (item?.id !== row.scope_id) {
      item = { id: row.scope_id, specialty: row.specialty, leadId: null, assistantIds: [], needsReview: false };
      area.scopes.push(item);
    }
    const member = row.project_member_id && byId.get(row.project_member_id);
    if (!member) continue;
    if (row.duty === 'lead') item.leadId = member.id;
    else item.assistantIds.push(member.id);
    if (member.position !== row.position_at_start) item.needsReview = true;
  }
  return {
    content: { members, catalog: catalog.rows, areas: [...areas.values()] },
    // 在任职表复用同一 ID 时，任职更新时间也参与版本计算。
    stamps: [people.rows.map((m) => m.stamp), rows.rows.map((r) => r.assignment_id)],
  };
}

/** 与项目结束共用锁定项目行的事务，只留存团队可见的业务字段。 */
export async function freezeProjectTeam(db: Db, scope: TenantScope, projectId: string) {
  // 升级前的演示种子也会逐步结束项目。旧结构没有团队数据，不推测当时的分工。
  // 已有团队表时仍执行完整写入，缺表、权限或写入失败必须回滚项目结束。
  const schema = await db.query<{ legacy: boolean }>(
    `SELECT to_regclass('project_team_areas') IS NULL
        AND to_regclass('project_team_snapshots') IS NULL AS legacy`,
  );
  if (schema.rows[0]?.legacy) return;
  const { content } = await readCurrent(db, scope.tenantId, projectId, true);
  await db.query(
    'INSERT INTO project_team_snapshots (tenant_id, project_id, content) VALUES ($1,$2,$3)',
    [scope.tenantId, projectId, content],
  );
}

async function getAccess(tx: Db, scope: ProjectScope, viewer: Viewer, edit: boolean) {
  const { tenantId, projectId } = scope;
  if (edit) {
    // 和公司派驻、调动、总监更换、项目状态转换保持相同的加锁顺序。
    await tx.query('SELECT id FROM projects WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [tenantId, projectId]);
  }
  const result = await tx.query<AccessRow>(
    `SELECT p.name, p.status, p.updated_at::text AS stamp, r.code AS role, pm.id AS project_member,
            pm.position='chief_supervisor' AND pr.code='chief' AS is_chief
       FROM projects p
       JOIN tenants t ON t.id=p.tenant_id AND t.is_active
       JOIN tenant_members tm ON tm.tenant_id=t.id AND tm.id=$3 AND tm.user_id=$4
         AND tm.kind='staff' AND tm.is_active AND tm.deleted_at IS NULL
       JOIN users u ON u.id=tm.user_id AND u.is_active
       JOIN auth_sessions auth ON auth.id=$5 AND auth.user_id=u.id AND auth.revoked_at IS NULL AND auth.expires_at>now()
       JOIN roles r ON r.id=tm.role_id
       LEFT JOIN project_members pm ON pm.tenant_id=p.tenant_id AND pm.project_id=p.id
         AND pm.tenant_member_id=tm.id AND pm.is_active AND pm.position<>'external'
       LEFT JOIN roles pr ON pr.id=pm.role_id
      WHERE p.tenant_id=$1 AND p.id=$2 ${edit ? 'FOR SHARE OF tm, u' : ''}`,
    [tenantId, projectId, viewer.memberId, viewer.userId, viewer.sessionId],
  );
  const actor = result.rows[0];
  if (!actor || (!actor.project_member && actor.role !== 'company_admin')) {
    throw new TeamError(403, '无权查看项目团队');
  }
  const writable = actor.status === 'in_progress' || actor.status === 'closing';
  const manager = actor.is_chief === true &&
    ['company_admin', 'company_user', 'company_special'].includes(actor.role);
  if (edit && !manager) throw new TeamError(403, '仅在任且有写权限的总监可管理项目团队');
  if (edit && !writable) throw new TeamError(409, '当前项目只读，请刷新页面');
  return { actor, canManage: manager && writable };
}

const availableStaff = `FROM tenant_members tm JOIN users u ON u.id=tm.user_id
  WHERE tm.tenant_id=$1 AND tm.kind='staff' AND tm.is_active AND tm.deleted_at IS NULL AND u.is_active
    AND NOT EXISTS (SELECT 1 FROM project_members pm WHERE pm.tenant_id=$1 AND pm.project_id=$2
      AND pm.tenant_member_id=tm.id AND pm.is_active)`;

async function teamView(db: Db, scope: ProjectScope, viewer: Viewer, edit: boolean) {
  const { actor, canManage } = await getAccess(db, scope, viewer, edit);
  const { tenantId, projectId } = scope;
  const frozen = actor.status === 'closed' ? await snapshot(db, scope) : undefined;
  const { content, stamps } = frozen ? { content: frozen.content, stamps: [] }
    : await readCurrent(db, tenantId, projectId, edit);
  const candidates = canManage && !edit ? (await db.query<{id:string;name:string}>(
    `SELECT tm.id, u.display_name AS name ${availableStaff} ORDER BY u.display_name,tm.id`,
    [tenantId, projectId])).rows : undefined;
  const version = createHash('sha256').update(JSON.stringify([projectId, actor.project_member, actor.stamp, stamps, content])).digest('hex');
  return {
    project: { id: projectId, name: actor.name, status: actor.status },
    ...content, candidates, version, canManage, snapshot: !!frozen,
    meId: actor.project_member, summary: teamSummary(content),
  };
}

export function readProjectTeam(db: Db, scope: ProjectScope, viewer: Viewer) {
  return db.transaction(async (tx) => {
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    return teamView(tx, scope, viewer, false);
  });
}

async function snapshot(db: Db, scope: ProjectScope) {
  const result = await db.query<{ content: TeamContent }>(
    `SELECT content FROM project_team_snapshots WHERE tenant_id=$1 AND project_id=$2
     ORDER BY captured_at DESC LIMIT 1`, [scope.tenantId, scope.projectId]);
  return result.rows[0];
}

/** 首页只读取人数与缺口，不拉取整张分工表。 */
export async function readTeamSummary(db: Db, scope: ProjectScope, closed: boolean) {
  if (closed) {
    const frozen = await snapshot(db, scope);
    if (frozen) return teamSummary(frozen.content);
  }
  const result = await db.query<ReturnType<typeof teamSummary>>(
    `WITH staff AS (SELECT pm.id,pm.position ${rosterFrom}),
     duties AS (
       SELECT s.id, bool_or(d.duty='lead' AND m.id IS NOT NULL) AS covered,
              bool_or(m.position<>d.position_at_start) AS review
       FROM project_team_scopes s
       LEFT JOIN project_team_assignments d ON (d.tenant_id,d.project_id,d.scope_id)=(s.tenant_id,s.project_id,s.id)
            AND d.ended_at IS NULL
       LEFT JOIN staff m ON m.id=d.project_member_id
       WHERE s.tenant_id=$1 AND s.project_id=$2 AND s.ended_at IS NULL GROUP BY s.id
     )
     SELECT (SELECT count(*)::int FROM staff) AS "memberCount", count(*)::int AS "requiredCount",
            count(*) FILTER (WHERE covered IS NOT TRUE)::int AS "vacantCount",
            count(*) FILTER (WHERE review)::int AS "reviewCount"
       FROM duties`, [scope.tenantId, scope.projectId]);
  return result.rows[0];
}

async function endScopes(tx: Db, scope: ProjectScope, ids: string[]) {
  if (!ids.length) return;
  const args = [scope.tenantId, scope.projectId, ids];
  await tx.query(
    `UPDATE project_team_assignments SET ended_at=clock_timestamp()
      WHERE tenant_id=$1 AND project_id=$2 AND scope_id=ANY($3::uuid[]) AND ended_at IS NULL`, args);
  await tx.query(
    `UPDATE project_team_scopes SET ended_at=clock_timestamp()
      WHERE tenant_id=$1 AND project_id=$2 AND id=ANY($3::uuid[]) AND ended_at IS NULL`, args);
}

async function changeSpecialty(
  tx: Db, scope: ProjectScope, current: TeamContent, change: Extract<TeamChange, { action: 'specialty' | 'removeSpecialty' }>,
) {
  const args = [scope.tenantId, scope.projectId];
  const old = current.catalog?.find((item) => item.id === change.specialtyId);
  const selected = new Set(change.action === 'specialty' ? change.areaIds : []);
  const removed: string[] = [];
  for (const area of current.areas) {
    const item = area.scopes.find((entry) => entry.specialty === old?.name);
    if (item && !selected.delete(area.id)) removed.push(item.id);
  }
  await endScopes(tx, scope, removed);
  if (change.action === 'removeSpecialty') {
    await tx.query(
      `UPDATE project_team_specialties SET ended_at=clock_timestamp()
       WHERE tenant_id=$1 AND project_id=$2 AND id=$3 AND ended_at IS NULL`, [...args, change.specialtyId]);
    return;
  }
  if (!old) {
    await tx.query('INSERT INTO project_team_specialties (tenant_id,project_id,name) VALUES ($1,$2,$3)',
      [...args, change.name]);
  } else if (old.name !== change.name) {
    await tx.query('UPDATE project_team_specialties SET name=$4 WHERE tenant_id=$1 AND project_id=$2 AND id=$3',
      [...args, old.id, change.name]);
    await tx.query(
      `UPDATE project_team_scopes SET specialty=$4
       WHERE tenant_id=$1 AND project_id=$2 AND specialty=$3 AND ended_at IS NULL`,
      [...args, old.name, change.name]);
  }
  if (selected.size) {
    await tx.query(
      `INSERT INTO project_team_scopes (tenant_id,project_id,area_id,specialty)
       SELECT $1,$2,a,$4 FROM unnest($3::uuid[]) AS a`, [...args, [...selected], change.name]);
  }
}

async function changeMember(
  tx: Db, scope: ProjectScope, change: Extract<TeamChange, { action: 'addMember' | 'position' | 'removeMember' }>,
) {
  const tenant = tenantScopeOf(scope);
  if (change.action === 'addMember') {
    const candidate = await tx.query(`SELECT tm.id ${availableStaff} AND tm.id=$3 FOR SHARE OF tm,u`,
      [scope.tenantId, scope.projectId, change.tenantMemberId]);
    if (!candidate.rows.length) throw new TeamError(400, '请选择尚未加入本项目的公司在册员工');
    await addProjectStaffInTransaction(tx, tenant, scope.projectId, change);
    return;
  }
  const args = [scope.tenantId, scope.projectId, change.memberId];
  const target = `WHERE tenant_id=$1 AND project_id=$2 AND id=$3 AND is_active
    AND position IN ('prof_supervisor','safety_supervisor','inspector') RETURNING id`;
  const updated = change.action === 'removeMember'
    ? await tx.query(`UPDATE project_members SET is_active=FALSE ${target}`, args)
    : await tx.query(`UPDATE project_members SET position=$4, role_id=$5 ${target}`,
      [...args, change.position, await resolveDefaultRoleId(tx, tenant, change.position, null)]);
  if (!updated.rows.length) throw new TeamError(409, '项目成员已变化，请刷新');
}

async function changeArea(
  tx: Db, scope: ProjectScope, current: TeamContent, change: Extract<TeamChange, { action: 'area' | 'retire' }>,
) {
  const args = [scope.tenantId, scope.projectId];
  let areaId = change.areaId;
  const area = current.areas.find((item) => item.id === areaId);
  if (area) {
    const removed = area.scopes.filter((item) =>
      change.action === 'retire' || !change.specialties.includes(item.specialty)).map((item) => item.id);
    await endScopes(tx, scope, removed);
  }
  if (change.action === 'retire') {
    await tx.query(
      `UPDATE project_team_areas SET ended_at=clock_timestamp()
        WHERE tenant_id=$1 AND project_id=$2 AND id=$3 AND ended_at IS NULL`, [...args, areaId]);
    return;
  }
  if (areaId === null) {
    const saved = await tx.query<{id:string}>(
      'INSERT INTO project_team_areas (tenant_id,project_id,name) VALUES ($1,$2,$3) RETURNING id',
      [...args, change.name]);
    areaId = saved.rows[0]!.id;
  } else if (area?.name !== change.name) {
    await tx.query(
      'UPDATE project_team_areas SET name=$4 WHERE tenant_id=$1 AND project_id=$2 AND id=$3',
      [...args, areaId, change.name]);
  }
  const added = change.specialties.filter((value) => !area?.scopes.some((item) => item.specialty === value));
  if (added.length) {
    await tx.query(
      `INSERT INTO project_team_specialties (tenant_id,project_id,name)
       SELECT $1,$2,s FROM unnest($3::text[]) AS s ON CONFLICT DO NOTHING`, [...args, added]);
    await tx.query(
      `INSERT INTO project_team_scopes (tenant_id,project_id,area_id,specialty)
       SELECT $1,$2,$3,s FROM unnest($4::text[]) AS s`, [...args, areaId, added]);
  }
}

async function assign(
  tx: Db, scope: ProjectScope, actor: string, change: Extract<TeamChange, {action: 'assign'}>,
) {
  const { scopeId, leadId, assistantIds } = change;
  const args = [scope.tenantId, scope.projectId, scopeId, leadId];
  // 保留未变的关系及其生效时间。复核改岗时，按当前正式岗位开启新关系。
  await tx.query(
    `UPDATE project_team_assignments d SET ended_at=clock_timestamp()
       FROM project_members pm
      WHERE d.tenant_id=$1 AND d.project_id=$2 AND d.scope_id=$3 AND d.ended_at IS NULL
        AND (pm.tenant_id,pm.project_id,pm.id)=(d.tenant_id,d.project_id,d.project_member_id)
        AND (pm.position<>d.position_at_start
          OR (d.duty='lead' AND d.project_member_id IS DISTINCT FROM $4::uuid)
          OR (d.duty='assist' AND d.project_member_id<>ALL($5::uuid[])))`,
    [...args, assistantIds]);
  const selected = leadId ? [leadId, ...assistantIds] : assistantIds;
  if (!selected.length) return;
  await tx.query(
    `INSERT INTO project_team_assignments
       (tenant_id,project_id,scope_id,project_member_id,duty,name_at_start,position_at_start,assigned_by)
     SELECT $1,$2,$3,pm.id,CASE WHEN pm.id=$4::uuid THEN 'lead' ELSE 'assist' END,
            u.display_name,pm.position,$6
     ${rosterFrom} AND pm.id=ANY($5::uuid[])
       AND NOT EXISTS (SELECT 1 FROM project_team_assignments d WHERE d.tenant_id=$1 AND d.project_id=$2
         AND d.scope_id=$3 AND d.project_member_id=pm.id AND d.ended_at IS NULL)`,
    [...args, selected, actor]);
}

export function updateProjectTeam(db: Db, scope: ProjectScope, viewer: Viewer, change: TeamChange) {
  return db.transaction(async (tx) => {
    const current = await teamView(tx, scope, viewer, true);
    if (change.version !== current.version) throw new TeamError(409, '名单或分工已经变化，请刷新后重新确认');
    validateTeamChange(current, change);
    if (change.action === 'assign') await assign(tx, scope, viewer.memberId, change);
    else if (change.action === 'area' || change.action === 'retire') await changeArea(tx, scope, current, change);
    else if (change.action === 'specialty' || change.action === 'removeSpecialty') await changeSpecialty(tx, scope, current, change);
    else await changeMember(tx, scope, change);
    return teamView(tx, scope, viewer, false);
  });
}
