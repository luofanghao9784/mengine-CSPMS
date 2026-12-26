import type { PartyType } from '@mengine/shared';

import type { Db } from './db.ts';
import {
  EFFECTIVE_MEMBER_PARTY_JOIN,
  EFFECTIVE_MEMBER_PARTY_PREDICATE,
} from './tenant-access.ts';
import type { ProjectMemberRecord, ProjectRecord } from './types.ts';

interface ProjectMemberRow {
  id: string;
  tenant_id: string;
  project_id: string;
  tenant_member_id: string;
  position: ProjectMemberRecord['position'];
  role_id: string;
  role_code: string;
  party_id: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
  party_access: number | null;
  member_kind: 'staff' | 'external';
  party_type: PartyType | null;
}

/** 成员行 JOIN 项目行；项目列必须使用别名，避免与 `pm.id` 冲突。 */
interface ProjectMemberWithProjectRow extends ProjectMemberRow {
  readonly p_id: string;
  readonly p_tenant_id: string;
  readonly p_code: string;
  readonly p_name: string;
  readonly p_status: ProjectRecord['status'];
  readonly p_start_date: string;
  readonly p_end_date: string | null;
  readonly p_created_at: Date;
  readonly p_updated_at: Date;
}

const PROJECT_COLUMNS = `p.id AS p_id, p.tenant_id AS p_tenant_id, p.code AS p_code, p.name AS p_name,
                         p.status AS p_status, p.start_date AS p_start_date, p.end_date AS p_end_date,
                         p.created_at AS p_created_at, p.updated_at AS p_updated_at`;

const MEMBER_SELECT = `SELECT pm.id, pm.tenant_id, pm.project_id, pm.tenant_member_id, pm.position,
                              pm.role_id, r.code AS role_code, pm.party_id, pm.is_active,
                              pm.created_at, pm.updated_at, m.party_access,
                              m.kind AS member_kind, pt.type AS party_type
                       FROM project_members pm
                       INNER JOIN roles r ON r.id = pm.role_id`;

const MEMBER_WITH_PROJECT_SELECT = `SELECT pm.id, pm.tenant_id, pm.project_id, pm.tenant_member_id, pm.position,
                                           pm.role_id, r.code AS role_code, pm.party_id, pm.is_active,
                                           pm.created_at, pm.updated_at, m.party_access,
                                           m.kind AS member_kind, pt.type AS party_type,
                                           ${PROJECT_COLUMNS}
                                    FROM project_members pm
                                    INNER JOIN roles r ON r.id = pm.role_id`;

/** F-97-4：带外部访问位与单位类型的外部成员记录。 */
export interface ProjectMemberAccessRecord extends ProjectMemberRecord {
  readonly partyAccess: number | null;
  readonly memberKind: 'staff' | 'external';
  readonly partyType: PartyType | null;
}

function toProjectMemberRecord(row: ProjectMemberRow): ProjectMemberAccessRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    projectId: row.project_id,
    tenantMemberId: row.tenant_member_id,
    position: row.position,
    roleId: row.role_id,
    roleCode: row.role_code,
    partyId: row.party_id,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    partyAccess: row.party_access,
    memberKind: row.member_kind,
    partyType: row.party_type,
  };
}

function toProjectRecordFromJoin(row: ProjectMemberWithProjectRow): ProjectRecord {
  return {
    id: row.p_id,
    tenantId: row.p_tenant_id,
    code: row.p_code,
    name: row.p_name,
    status: row.p_status,
    startDate: row.p_start_date,
    endDate: row.p_end_date,
    createdAt: row.p_created_at,
    updatedAt: row.p_updated_at,
  };
}

export interface ProjectMemberWithProject {
  readonly member: ProjectMemberAccessRecord;
  readonly project: ProjectRecord;
}

/** 用户在某项目上的活跃成员行；项目成员、公司成员、用户、单位或所属公司停用则 null。 */
export async function findActiveProjectMemberForUser(
  db: Db,
  userId: string,
  projectId: string,
): Promise<ProjectMemberAccessRecord | null> {
  const result = await db.query<ProjectMemberRow>(
    `${MEMBER_SELECT}
     INNER JOIN tenant_members m ON m.tenant_id = pm.tenant_id AND m.id = pm.tenant_member_id
     INNER JOIN users u ON u.id = m.user_id
     INNER JOIN tenants t ON t.id = pm.tenant_id AND t.is_active = TRUE
     ${EFFECTIVE_MEMBER_PARTY_JOIN}
     WHERE m.user_id = $1 AND pm.project_id = $2
       AND pm.is_active = TRUE
       AND ${EFFECTIVE_MEMBER_PARTY_PREDICATE}`,
    [userId, projectId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toProjectMemberRecord(row);
}

/** 用户作为活跃项目成员的全部项目（含项目字段）；停用公司或失效单位/关系不计入。 */
export async function listActiveProjectMembershipsForUser(
  db: Db,
  userId: string,
): Promise<readonly ProjectMemberWithProject[]> {
  const result = await db.query<ProjectMemberWithProjectRow>(
    `${MEMBER_WITH_PROJECT_SELECT}
     INNER JOIN tenant_members m ON m.tenant_id = pm.tenant_id AND m.id = pm.tenant_member_id
     INNER JOIN users u ON u.id = m.user_id
     INNER JOIN projects p ON p.tenant_id = pm.tenant_id AND p.id = pm.project_id
     INNER JOIN tenants t ON t.id = pm.tenant_id AND t.is_active = TRUE
     ${EFFECTIVE_MEMBER_PARTY_JOIN}
     WHERE m.user_id = $1
       AND pm.is_active = TRUE
       AND ${EFFECTIVE_MEMBER_PARTY_PREDICATE}
     ORDER BY p.created_at`,
    [userId],
  );
  return result.rows.map((row) => ({
    member: toProjectMemberRecord(row),
    project: toProjectRecordFromJoin(row),
  }));
}

/**
 * 小程序中，在某公司担任总监时只进入该公司本人负责的项目。
 * 公司管理员、外部联系人、未任总监的员工和电脑端沿用原始授权。
 */
export async function wechatChiefProjectsByTenant(
  db: Db,
  sessionId: string,
  userId: string,
): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
  const result = await db.query<{ tenantId: string; projectId: string }>(
    `SELECT pm.tenant_id AS "tenantId", pm.project_id AS "projectId"
     FROM auth_sessions s
     JOIN tenant_members m ON m.user_id = s.user_id
     JOIN roles r ON r.id = m.role_id
     JOIN project_members pm ON pm.tenant_id = m.tenant_id AND pm.tenant_member_id = m.id
     WHERE s.id = $1 AND s.user_id = $2 AND s.is_wechat
       AND m.is_active AND m.kind = 'staff' AND r.code <> 'company_admin'
       AND pm.is_active AND pm.position = 'chief_supervisor'`,
    [sessionId, userId],
  );
  const projects = new Map<string, Set<string>>();
  for (const { tenantId, projectId } of result.rows) {
    const ids = projects.get(tenantId) ?? new Set<string>();
    ids.add(projectId);
    projects.set(tenantId, ids);
  }
  return projects;
}
