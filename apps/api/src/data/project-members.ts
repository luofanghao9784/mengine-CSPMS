import {
  PARTY_TYPE_EXTERNAL_ROLE,
  STAFF_POSITION_DEFAULT_ROLE,
  type PartyType,
  type ProjectPositionCode,
  type ProjectRoleCode,
} from '@mengine/shared';

import type { Db } from './db.ts';
import { findRoleIdByCode } from './tenant-members.ts';
import type { ProjectMemberRecord, ProjectPosition } from './types.ts';
import { findPartyById } from './parties.ts';

interface ProjectMemberRow {
  id: string;
  tenant_id: string;
  project_id: string;
  tenant_member_id: string;
  position: ProjectPosition;
  role_id: string;
  role_code: string;
  party_id: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

const MEMBER_SELECT = `SELECT pm.id, pm.tenant_id, pm.project_id, pm.tenant_member_id, pm.position,
                              pm.role_id, r.code AS role_code, pm.party_id, pm.is_active,
                              pm.created_at, pm.updated_at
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

export interface AddProjectMemberInput {
  readonly tenantId: string;
  readonly projectId: string;
  readonly tenantMemberId: string;
  readonly position: ProjectPosition;
  readonly roleId?: string;
  readonly partyId?: string | null;
}

async function resolveDefaultRoleId(
  db: Db,
  tenantId: string,
  position: ProjectPosition,
  partyId: string | null,
): Promise<string> {
  if (position === 'external') {
    if (partyId === null) {
      throw new Error('外部成员缺少 party_id，无法解析默认角色');
    }
    const party = await findPartyById(db, tenantId, partyId);
    if (party === null) {
      throw new Error('参建单位不存在');
    }
    const roleCode: ProjectRoleCode = PARTY_TYPE_EXTERNAL_ROLE[party.type as PartyType];
    return findRoleIdByCode(db, roleCode);
  }
  const staffPosition = position as Exclude<ProjectPositionCode, 'external'>;
  const roleCode = STAFF_POSITION_DEFAULT_ROLE[staffPosition];
  return findRoleIdByCode(db, roleCode);
}

export async function addProjectMember(db: Db, input: AddProjectMemberInput): Promise<ProjectMemberRecord> {
  const partyId = input.partyId ?? null;
  const roleId =
    input.roleId ?? (await resolveDefaultRoleId(db, input.tenantId, input.position, partyId));

  const result = await db.query<ProjectMemberRow>(
    `INSERT INTO project_members (
       tenant_id, project_id, tenant_member_id, position, role_id, party_id
     ) VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, tenant_id, project_id, tenant_member_id, position, role_id,
               NULL::text AS role_code, party_id, is_active, created_at, updated_at`,
    [input.tenantId, input.projectId, input.tenantMemberId, input.position, roleId, partyId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('添加项目成员失败：没有返回行');
  }
  const enriched = await db.query<ProjectMemberRow>(
    `${MEMBER_SELECT} WHERE pm.tenant_id = $1 AND pm.id = $2`,
    [input.tenantId, row.id],
  );
  const full = enriched.rows[0];
  if (full === undefined) {
    throw new Error('添加项目成员失败：查询不到新行');
  }
  return toProjectMemberRecord(full);
}

export async function listProjectMembershipsForUser(
  db: Db,
  userId: string,
): Promise<readonly ProjectMemberRecord[]> {
  const result = await db.query<ProjectMemberRow>(
    `${MEMBER_SELECT}
     INNER JOIN tenant_members tm ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
     WHERE tm.user_id = $1
     ORDER BY pm.created_at`,
    [userId],
  );
  return result.rows.map(toProjectMemberRecord);
}