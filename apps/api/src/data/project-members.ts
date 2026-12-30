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
import type {
  ProjectMemberRecord,
  ProjectPosition,
  ProjectStatus,
  TenantMemberRecord,
} from './types.ts';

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

/** 普通人员岗位：专业监理工程师、安全监理工程师、监理员（总监与外部单位不在本接口范围）。 */
export const PROJECT_STAFF_POSITIONS = [
  'prof_supervisor',
  'safety_supervisor',
  'inspector',
] as const satisfies readonly ProjectPositionCode[];

export type ProjectStaffPosition = (typeof PROJECT_STAFF_POSITIONS)[number];

export interface ProjectStaffMember {
  /** `project_members.id`。 */
  readonly id: string;
  readonly tenantMemberId: string;
  readonly name: string;
  readonly position: ProjectStaffPosition;
  readonly createdAt: Date;
  readonly teamImpact?: { readonly lead: number; readonly assist: number };
}

export interface AddProjectStaffInput {
  readonly tenantMemberId: string;
  readonly position: ProjectStaffPosition;
}

async function findRoleCodeById(db: Db, roleId: string): Promise<string | null> {
  const result = await db.query<{ code: string }>(`SELECT code FROM roles WHERE id = $1`, [roleId]);
  return result.rows[0]?.code ?? null;
}

/** 按岗位与单位类型推导默认项目角色 ID；F-97-8 联系人授权复用同一规则。 */
export async function resolveDefaultRoleId(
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

/**
 * 待加入项目的公司成员：必须是本租户、在册的内部员工或外部联系人，且账号在职。
 * `addProjectMember` 与新增加普通人员接口共用同一套校验与错误码。
 */
async function loadProjectMemberCandidate(
  db: Db,
  scope: TenantScope,
  tenantMemberId: string,
): Promise<TenantMemberRecord> {
  const tenantMember = await findTenantMemberById(db, scope, tenantMemberId);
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
  if (tenantMember.kind === 'external' && tenantMember.partyId !== null) {
    // 已软删单位不可再作为项目外部成员的单位；findPartyById 默认排除 deleted_at。
    const party = await findPartyById(db, scope, tenantMember.partyId);
    if (party === null) {
      throw new DataError(DATA_ERROR_CODES.memberInactive, '所属单位已删除，不能加入项目');
    }
  }
  return tenantMember;
}

export async function addProjectMember(
  db: Db,
  scope: ProjectScope,
  input: AddProjectMemberInput,
): Promise<ProjectMemberRecord> {
  const tenantScope = tenantScopeOf(scope);
  const tenantMember = await loadProjectMemberCandidate(db, tenantScope, input.tenantMemberId);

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

// ---------------------------------------------------------------------------
// 项目普通人员（专业监理工程师 / 安全监理工程师 / 监理员）
// ---------------------------------------------------------------------------

interface ProjectStaffRow {
  lead_count: number;
  assist_count: number;
  id: string;
  tenant_member_id: string;
  name: string;
  position: ProjectStaffPosition;
  created_at: Date;
}

/** 只取展示所需字段：不含手机号、口令、摘要。 */
const PROJECT_STAFF_SELECT = `
  SELECT pm.id, pm.tenant_member_id, u.display_name AS name, pm.position, pm.created_at,
    impact.lead_count, impact.assist_count
  FROM project_members pm
  CROSS JOIN LATERAL (
    SELECT COUNT(*) FILTER (WHERE a.duty='lead')::int AS lead_count,
      COUNT(*) FILTER (WHERE a.duty='assist')::int AS assist_count
    FROM project_team_assignments a
    WHERE a.tenant_id=pm.tenant_id AND a.project_id=pm.project_id
      AND a.project_member_id=pm.id AND a.ended_at IS NULL
  ) impact
  INNER JOIN tenant_members tm
    ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
  INNER JOIN users u ON u.id = tm.user_id
  WHERE pm.tenant_id = $1 AND pm.project_id = $2
    AND pm.is_active = TRUE
    AND pm.position IN ('prof_supervisor', 'safety_supervisor', 'inspector')
`;

function toProjectStaffMember(row: ProjectStaffRow): ProjectStaffMember {
  return {
    ...(row.lead_count || row.assist_count
      ? { teamImpact: { lead: row.lead_count, assist: row.assist_count } } : {}),
    id: row.id,
    tenantMemberId: row.tenant_member_id,
    name: row.name,
    position: row.position,
    createdAt: row.created_at,
  };
}

function isProjectStaffPosition(position: ProjectPosition): position is ProjectStaffPosition {
  return (PROJECT_STAFF_POSITIONS as readonly string[]).includes(position);
}

/**
 * 公司端调整岗位、施工人员归属和费用的统一前置：先锁项目行（串行化写操作），
 * 项目不存在按 404 处理，已结束项目按 409 处理。
 */
export async function lockEditableProject(
  db: Db,
  scope: TenantScope,
  projectId: string,
): Promise<void> {
  const result = await db.query<{ status: ProjectStatus }>(
    `SELECT status FROM projects
     WHERE tenant_id = $1 AND id = $2
     FOR UPDATE`,
    [scope.tenantId, projectId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new DataError(DATA_ERROR_CODES.projectNotFound, '项目不存在');
  }
  if (row.status === 'closed') {
    throw new DataError(DATA_ERROR_CODES.projectClosed, '已结束项目不可编辑');
  }
}

interface ProjectStaffTargetRow {
  id: string;
  tenant_member_id: string;
  position: ProjectPosition;
  is_active: boolean;
}

async function lockProjectStaffTarget(
  db: Db,
  scope: TenantScope,
  projectId: string,
  projectMemberId: string,
): Promise<ProjectStaffTargetRow> {
  const result = await db.query<ProjectStaffTargetRow>(
    `SELECT id, tenant_member_id, position, is_active
     FROM project_members
     WHERE tenant_id = $1 AND project_id = $2 AND id = $3
     FOR UPDATE`,
    [scope.tenantId, projectId, projectMemberId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new DataError(DATA_ERROR_CODES.staffMemberNotFound, '项目成员不存在');
  }
  return row;
}

async function findProjectStaffRecord(
  db: Db,
  scope: TenantScope,
  projectId: string,
  projectMemberId: string,
): Promise<ProjectStaffMember> {
  const result = await db.query<ProjectStaffRow>(
    `${PROJECT_STAFF_SELECT} AND pm.id = $3`,
    [scope.tenantId, projectId, projectMemberId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new DataError(DATA_ERROR_CODES.staffMemberNotFound, '项目成员不存在');
  }
  return toProjectStaffMember(row);
}

function isProjectMemberUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  if (code !== '23505') return false;
  const constraint = (error as { constraint?: unknown }).constraint;
  return (
    constraint === undefined ||
    constraint === 'project_members_project_member_key' ||
    constraint === 'project_members_one_chief_per_project'
  );
}

/** 列出本项目在册普通人员；项目不存在或不属于本公司时抛 `projectNotFound`。 */
export async function listProjectStaff(
  db: Db,
  scope: TenantScope,
  projectId: string,
): Promise<readonly ProjectStaffMember[]> {
  const project = await db.query<{ id: string }>(
    `SELECT id FROM projects WHERE tenant_id = $1 AND id = $2`,
    [scope.tenantId, projectId],
  );
  if (project.rows[0] === undefined) {
    throw new DataError(DATA_ERROR_CODES.projectNotFound, '项目不存在');
  }
  const result = await db.query<ProjectStaffRow>(
    `${PROJECT_STAFF_SELECT}
     ORDER BY pm.created_at, pm.id`,
    [scope.tenantId, projectId],
  );
  return result.rows.map(toProjectStaffMember);
}

/**
 * 加入普通人员：同一成员此前在本项目被停用（`is_active=false`）时重新启用并改成新岗位。
 * 项目行与成员行都在本事务内加锁，写操作之间不会被并发请求交错。
 */
export async function addProjectStaffMember(
  db: Db,
  scope: TenantScope,
  projectId: string,
  input: AddProjectStaffInput,
): Promise<ProjectStaffMember> {
  return db.transaction(async (tx) => {
    await lockEditableProject(tx, scope, projectId);

    return addProjectStaffInTransaction(tx, scope, projectId, input);
  });
}

/** 调用方须在同一事务内新建项目或锁定项目行。 */
export async function addProjectStaffInTransaction(
  tx: Db,
  scope: TenantScope,
  projectId: string,
  input: AddProjectStaffInput,
): Promise<ProjectStaffMember> {
  const tenantMember = await loadProjectMemberCandidate(tx, scope, input.tenantMemberId);
  if (tenantMember.kind !== 'staff') {
    throw new DataError(
      DATA_ERROR_CODES.memberKindPositionMismatch,
      '外部联系人不能作为普通人员加入项目',
    );
  }

  const existing = await tx.query<{ id: string; is_active: boolean }>(
    `SELECT id, is_active
     FROM project_members
     WHERE tenant_id = $1 AND project_id = $2 AND tenant_member_id = $3
     FOR UPDATE`,
    [scope.tenantId, projectId, input.tenantMemberId],
  );
  const current = existing.rows[0];
  if (current !== undefined && current.is_active) {
    throw new DataError(DATA_ERROR_CODES.staffAlreadyActive, '该成员已在本项目在册');
  }

  const roleId = await resolveDefaultRoleId(tx, scope, input.position, null);

  let projectMemberId: string;
  try {
    if (current === undefined) {
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO project_members (
           tenant_id, project_id, tenant_member_id, position, role_id, party_id, is_active
         ) VALUES ($1, $2, $3, $4, $5, NULL, TRUE)
         RETURNING id`,
        [scope.tenantId, projectId, input.tenantMemberId, input.position, roleId],
      );
      const row = inserted.rows[0];
      if (row === undefined) {
        throw new Error('添加普通人员失败：没有返回行');
      }
      projectMemberId = row.id;
    } else {
      // 重新启用：唯一约束是 project_id+tenant_member_id，复用原行并改为新岗位。
      const updated = await tx.query<{ id: string }>(
        `UPDATE project_members
         SET position = $4, role_id = $5, party_id = NULL, is_active = TRUE
         WHERE tenant_id = $1 AND project_id = $2 AND id = $3
         RETURNING id`,
        [scope.tenantId, projectId, current.id, input.position, roleId],
      );
      const row = updated.rows[0];
      if (row === undefined) {
        throw new DataError(DATA_ERROR_CODES.staffMemberNotFound, '项目成员不存在');
      }
      projectMemberId = row.id;
    }
  } catch (error) {
    // 兼容历史数据层 `addProjectMember` 并发写入同一成员（唯一约束兜底）。
    if (isProjectMemberUniqueViolation(error)) {
      throw new DataError(DATA_ERROR_CODES.staffAlreadyActive, '该成员已在本项目在册');
    }
    throw error;
  }

  return findProjectStaffRecord(tx, scope, projectId, projectMemberId);
}

/** 调整普通人员岗位；目标行必须是本项目的在册普通人员。 */
export async function updateProjectStaffPosition(
  db: Db,
  scope: TenantScope,
  projectId: string,
  projectMemberId: string,
  position: ProjectStaffPosition,
  destinationProjectId?: string,
): Promise<ProjectStaffMember> {
  return db.transaction(async (tx) => {
    const destination = destinationProjectId?.toLowerCase();
    const transfer = destination && destination !== projectId.toLowerCase();
    // 两个项目按同一顺序加锁，避免相向调动时互相等待。
    const projects = transfer ? [projectId.toLowerCase(), destination].sort() : [projectId];
    for (const id of projects) {
      await lockEditableProject(tx, scope, id);
    }

    const target = await lockProjectStaffTarget(tx, scope, projectId, projectMemberId);
    if (!isProjectStaffPosition(target.position)) {
      throw new DataError(
        DATA_ERROR_CODES.staffTargetNotAllowed,
        '总监与外部单位成员不能经普通人员接口调整',
      );
    }
    if (!target.is_active) {
      throw new DataError(DATA_ERROR_CODES.staffTargetNotAllowed, '该成员已不在本项目在册');
    }

    if (transfer) {
      const member = await addProjectStaffInTransaction(tx, scope, destination, {
        tenantMemberId: target.tenant_member_id,
        position,
      });
      await tx.query(
        `UPDATE project_members SET is_active = FALSE
         WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
        [scope.tenantId, projectId, projectMemberId],
      );
      return member;
    }

    const roleId = await resolveDefaultRoleId(tx, scope, position, null);
    const updated = await tx.query<{ id: string }>(
      `UPDATE project_members
       SET position = $4, role_id = $5
       WHERE tenant_id = $1 AND project_id = $2 AND id = $3
       RETURNING id`,
      [scope.tenantId, projectId, projectMemberId, position, roleId],
    );
    if (updated.rows[0] === undefined) {
      throw new DataError(DATA_ERROR_CODES.staffMemberNotFound, '项目成员不存在');
    }

    return findProjectStaffRecord(tx, scope, projectId, projectMemberId);
  });
}

/**
 * 移出普通人员：置 `is_active=false`，保留历史行不物理删除；
 * 已移出的普通人员重复移出按幂等处理（204）。
 */
export async function removeProjectStaffMember(
  db: Db,
  scope: TenantScope,
  projectId: string,
  projectMemberId: string,
): Promise<void> {
  return db.transaction(async (tx) => {
    await lockEditableProject(tx, scope, projectId);

    const target = await lockProjectStaffTarget(tx, scope, projectId, projectMemberId);
    if (!isProjectStaffPosition(target.position)) {
      throw new DataError(
        DATA_ERROR_CODES.staffTargetNotAllowed,
        '总监与外部单位成员不能经普通人员接口调整',
      );
    }
    if (!target.is_active) return;

    await tx.query(
      `UPDATE project_members
       SET is_active = FALSE
       WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
      [scope.tenantId, projectId, projectMemberId],
    );
  });
}
