import {
  PARTY_TYPE_EXTERNAL_ROLE,
  STAFF_POSITION_DEFAULT_ROLE,
  isProjectPositionRoleAllowed,
  type PartyType,
  type ProjectPositionCode,
  type ProjectRoleCode,
} from '@mengine/shared';

import type { ProjectScope, TenantScope } from '../permissions/scope.ts';
import { tenantScopeOf } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import { findPartyById } from './parties.ts';
import { findRoleIdByCode, findTenantMemberById } from './tenant-members.ts';
import { findUserById } from './users.ts';
import type { ProjectMemberRecord, ProjectPosition } from './types.ts';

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
  readonly tenantMemberId: string;
  readonly position: ProjectPosition;
  readonly roleId?: string;
}

async function findRoleCodeById(db: Db, roleId: string): Promise<string | null> {
  const result = await db.query<{ code: string }>(`SELECT code FROM roles WHERE id = $1`, [roleId]);
  return result.rows[0]?.code ?? null;
}

async function resolveDefaultRoleId(
  db: Db,
  scope: TenantScope,
  position: ProjectPosition,
  partyId: string | null,
): Promise<string> {
  if (position === 'external') {
    if (partyId === null) {
      throw new DataError(
        DATA_ERROR_CODES.memberKindPositionMismatch,
        '外部成员缺少公司成员 party_id',
      );
    }
    const party = await findPartyById(db, scope, partyId);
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

export async function addProjectMember(
  db: Db,
  scope: ProjectScope,
  input: AddProjectMemberInput,
): Promise<ProjectMemberRecord> {
  const tenantScope = tenantScopeOf(scope);
  const tenantMember = await findTenantMemberById(db, tenantScope, input.tenantMemberId);
  if (tenantMember === null) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
  }
  if (!tenantMember.isActive) {
    throw new DataError(DATA_ERROR_CODES.memberInactive, '公司成员已停用，不能加入项目');
  }
  const user = await findUserById(db, tenantMember.userId);
  if (user === null) {
    throw new DataError(DATA_ERROR_CODES.userNotFound, '用户不存在');
  }
  if (!user.isActive) {
    throw new DataError(DATA_ERROR_CODES.userInactive, '用户已停用，不能加入项目');
  }

  if (input.position === 'external') {
    if (tenantMember.kind !== 'external') {
      throw new DataError(
        DATA_ERROR_CODES.memberKindPositionMismatch,
        '内部员工不能使用 external 岗位',
      );
    }
    if (tenantMember.partyId === null) {
      throw new DataError(DATA_ERROR_CODES.memberKindPositionMismatch, '外部成员缺少 party_id');
    }
  } else if (tenantMember.kind !== 'staff') {
    throw new DataError(
      DATA_ERROR_CODES.memberKindPositionMismatch,
      '外部联系人只能使用 external 岗位',
    );
  }

  const partyId = tenantMember.kind === 'external' ? tenantMember.partyId : null;
  const roleId =
    input.roleId ?? (await resolveDefaultRoleId(db, tenantScope, input.position, partyId));

  const roleCode = await findRoleCodeById(db, roleId);
  if (roleCode === null) {
    throw new Error('角色不存在');
  }
  if (!isProjectPositionRoleAllowed(input.position, roleCode as ProjectRoleCode)) {
    throw new DataError(
      DATA_ERROR_CODES.invalidPositionRole,
      '岗位与项目角色组合不允许',
    );
  }

  const result = await db.query<ProjectMemberRow>(
    `INSERT INTO project_members (
       tenant_id, project_id, tenant_member_id, position, role_id, party_id
     ) VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, tenant_id, project_id, tenant_member_id, position, role_id,
               NULL::text AS role_code, party_id, is_active, created_at, updated_at`,
    [scope.tenantId, scope.projectId, input.tenantMemberId, input.position, roleId, partyId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('添加项目成员失败：没有返回行');
  }
  const enriched = await db.query<ProjectMemberRow>(
    `${MEMBER_SELECT} WHERE pm.tenant_id = $1 AND pm.project_id = $2 AND pm.id = $3`,
    [scope.tenantId, scope.projectId, row.id],
  );
  const full = enriched.rows[0];
  if (full === undefined) {
    throw new Error('添加项目成员失败：查询不到新行');
  }
  return toProjectMemberRecord(full);
}

export async function setProjectMemberActive(
  db: Db,
  scope: ProjectScope,
  projectMemberId: string,
  isActive: boolean,
): Promise<ProjectMemberRecord> {
  const result = await db.query<{ id: string }>(
    `UPDATE project_members SET is_active = $4
     WHERE tenant_id = $1 AND project_id = $2 AND id = $3
     RETURNING id`,
    [scope.tenantId, scope.projectId, projectMemberId, isActive],
  );
  if (result.rows[0] === undefined) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '项目成员不存在');
  }
  const enriched = await db.query<ProjectMemberRow>(
    `${MEMBER_SELECT} WHERE pm.tenant_id = $1 AND pm.project_id = $2 AND pm.id = $3`,
    [scope.tenantId, scope.projectId, projectMemberId],
  );
  const full = enriched.rows[0];
  if (full === undefined) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '项目成员不存在');
  }
  return toProjectMemberRecord(full);
}

/** 列出本项目内的全部项目成员（强制 `tenant_id` + `project_id` 范围）。 */
export async function listProjectMembers(
  db: Db,
  scope: ProjectScope,
): Promise<readonly ProjectMemberRecord[]> {
  const result = await db.query<ProjectMemberRow>(
    `${MEMBER_SELECT}
     WHERE pm.tenant_id = $1 AND pm.project_id = $2
     ORDER BY pm.created_at`,
    [scope.tenantId, scope.projectId],
  );
  return result.rows.map(toProjectMemberRecord);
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