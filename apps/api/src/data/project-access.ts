import type { Db } from './db.ts';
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
                              pm.created_at, pm.updated_at
                       FROM project_members pm
                       INNER JOIN roles r ON r.id = pm.role_id`;

const MEMBER_WITH_PROJECT_SELECT = `SELECT pm.id, pm.tenant_id, pm.project_id, pm.tenant_member_id, pm.position,
                                           pm.role_id, r.code AS role_code, pm.party_id, pm.is_active,
                                           pm.created_at, pm.updated_at,
                                           ${PROJECT_COLUMNS}
                                    FROM project_members pm
                                    INNER JOIN roles r ON r.id = pm.role_id`;

function toProjectMemberRecord(row: ProjectMemberRow): ProjectMemberRecord {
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
  readonly member: ProjectMemberRecord;
  readonly project: ProjectRecord;
}

/** 用户在某项目上的活跃成员行；项目成员、公司成员、用户或所属公司停用则 null。 */
export async function findActiveProjectMemberForUser(
  db: Db,
  userId: string,
  projectId: string,
): Promise<ProjectMemberRecord | null> {
  const result = await db.query<ProjectMemberRow>(
    `${MEMBER_SELECT}
     INNER JOIN tenant_members tm ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
     INNER JOIN users u ON u.id = tm.user_id
     INNER JOIN tenants t ON t.id = pm.tenant_id AND t.is_active = TRUE
     WHERE tm.user_id = $1 AND pm.project_id = $2
       AND pm.is_active = TRUE AND tm.is_active = TRUE AND u.is_active = TRUE`,
    [userId, projectId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toProjectMemberRecord(row);
}

/** 用户作为活跃项目成员的全部项目（含项目字段）；停用公司不计入。 */
export async function listActiveProjectMembershipsForUser(
  db: Db,
  userId: string,
): Promise<readonly ProjectMemberWithProject[]> {
  const result = await db.query<ProjectMemberWithProjectRow>(
    `${MEMBER_WITH_PROJECT_SELECT}
     INNER JOIN tenant_members tm ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
     INNER JOIN users u ON u.id = tm.user_id
     INNER JOIN projects p ON p.tenant_id = pm.tenant_id AND p.id = pm.project_id
     INNER JOIN tenants t ON t.id = pm.tenant_id AND t.is_active = TRUE
     WHERE tm.user_id = $1
       AND pm.is_active = TRUE AND tm.is_active = TRUE AND u.is_active = TRUE
     ORDER BY p.created_at`,
    [userId],
  );
  return result.rows.map((row) => ({
    member: toProjectMemberRecord(row),
    project: toProjectRecordFromJoin(row),
  }));
}
