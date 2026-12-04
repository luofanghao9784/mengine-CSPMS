import type { TenantPermissionCode } from '@mengine/shared';

import type { ProjectScope, TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import type { PlatformAdminScope } from './platform-scope.ts';
import { findProjectById, findProjectByIdGlobal } from './projects.ts';
import { lockTenantMemberForUpdate } from './tenant-members.ts';
import type { ProjectRecord, ProjectStatus } from './types.ts';

/** 状态事件操作者范围：公司成员或平台管理员。 */
export type ProjectStatusActorScope = 'tenant' | 'platform';

export const PROJECT_STATUS_ERROR_CODES = {
  projectNotFound: 'PROJECT_NOT_FOUND',
  transitionNotAllowed: 'TRANSITION_NOT_ALLOWED',
  permissionDenied: 'PERMISSION_DENIED',
  staleStatus: 'STALE_STATUS',
  alreadyClosed: 'ALREADY_CLOSED',
  deleteNotAllowed: 'PROJECT_DELETE_NOT_ALLOWED',
} as const;

export type ProjectStatusErrorCode =
  (typeof PROJECT_STATUS_ERROR_CODES)[keyof typeof PROJECT_STATUS_ERROR_CODES];

export class ProjectStatusError extends Error {
  readonly code: ProjectStatusErrorCode;

  constructor(code: ProjectStatusErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ProjectStatusError';
    this.code = code;
  }
}

export interface TransitionProjectStatusInput {
  readonly projectId: string;
  readonly toStatus: ProjectStatus;
  readonly actorMemberId: string;
  readonly reason?: string | null;
  /** 调用方已算好的公司级权限点集合（scope=tenant）。 */
  readonly actorPermissions: ReadonlySet<string> | readonly string[];
  readonly expectedFromStatus?: ProjectStatus;
}

export interface ProjectStatusEventRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly projectId: string;
  readonly fromStatus: ProjectStatus;
  readonly toStatus: ProjectStatus;
  /** 公司侧操作者：公司成员 id；平台侧为 null。 */
  readonly actorMemberId: string | null;
  /** 平台侧操作者：平台管理员用户 id；公司侧为 null。 */
  readonly actorUserId: string | null;
  readonly actorScope: ProjectStatusActorScope;
  readonly reason: string | null;
  readonly at: Date;
}

interface LockedProjectRow {
  tenant_id: string;
  status: ProjectStatus;
}

interface TransitionRow {
  permission_code: string;
}

interface EventRow {
  id: string;
  tenant_id: string;
  project_id: string;
  from_status: ProjectStatus;
  to_status: ProjectStatus;
  actor_member_id: string | null;
  actor_user_id: string | null;
  actor_scope: ProjectStatusActorScope;
  reason: string | null;
  at: Date;
}

function permissionSet(
  actorPermissions: ReadonlySet<string> | readonly string[],
): ReadonlySet<string> {
  return actorPermissions instanceof Set ? actorPermissions : new Set(actorPermissions);
}

function toEventRecord(row: EventRow): ProjectStatusEventRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    projectId: row.project_id,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    actorMemberId: row.actor_member_id,
    actorUserId: row.actor_user_id,
    actorScope: row.actor_scope,
    reason: row.reason,
    at: row.at,
  };
}

async function lockProjectForUpdate(
  tx: Db,
  scope: TenantScope,
  projectId: string,
): Promise<LockedProjectRow | null> {
  const result = await tx.query<LockedProjectRow>(
    `SELECT tenant_id, status FROM projects WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
    [scope.tenantId, projectId],
  );
  return result.rows[0] ?? null;
}

/**
 * 在事务内按转换表流转项目状态并写入事件。
 * 权限点由调用方传入，本函数不算角色。
 */
export async function transitionProjectStatus(
  db: Db,
  scope: TenantScope,
  input: TransitionProjectStatusInput,
): Promise<{ readonly project: ProjectRecord; readonly event: ProjectStatusEventRecord }> {
  return db.transaction(async (tx) => {
    const locked = await lockProjectForUpdate(tx, scope, input.projectId);
    if (locked === null) {
      throw new ProjectStatusError(PROJECT_STATUS_ERROR_CODES.projectNotFound, '项目不存在');
    }

    const fromStatus = locked.status;
    if (input.expectedFromStatus !== undefined && input.expectedFromStatus !== fromStatus) {
      throw new ProjectStatusError(
        PROJECT_STATUS_ERROR_CODES.staleStatus,
        '项目当前状态与期望不一致',
      );
    }

    if (
      fromStatus === 'closed' &&
      (input.toStatus === 'closed' || input.toStatus === 'closing')
    ) {
      throw new ProjectStatusError(PROJECT_STATUS_ERROR_CODES.alreadyClosed, '项目已结束');
    }

    const actor = await lockTenantMemberForUpdate(tx, scope, input.actorMemberId);
    if (actor === null || !actor.isActive) {
      throw new ProjectStatusError(PROJECT_STATUS_ERROR_CODES.permissionDenied, '操作者不是本租户有效成员');
    }

    const transition = await tx.query<TransitionRow>(
      `SELECT permission_code FROM project_status_transitions
       WHERE from_status = $1 AND to_status = $2`,
      [fromStatus, input.toStatus],
    );
    const rule = transition.rows[0];
    if (rule === undefined) {
      throw new ProjectStatusError(
        PROJECT_STATUS_ERROR_CODES.transitionNotAllowed,
        '不允许的状态转换',
      );
    }

    const perms = permissionSet(input.actorPermissions);
    const required = rule.permission_code as TenantPermissionCode;
    if (!perms.has(required)) {
      throw new ProjectStatusError(PROJECT_STATUS_ERROR_CODES.permissionDenied, `缺少权限点 ${required}`);
    }

    await tx.query(
      `UPDATE projects SET status = $3 WHERE tenant_id = $1 AND id = $2`,
      [scope.tenantId, input.projectId, input.toStatus],
    );

    const eventResult = await tx.query<EventRow>(
      `INSERT INTO project_status_events
         (tenant_id, project_id, from_status, to_status, actor_member_id, actor_scope, reason)
       VALUES ($1, $2, $3, $4, $5, 'tenant', $6)
       RETURNING id, tenant_id, project_id, from_status, to_status, actor_member_id,
                 actor_user_id, actor_scope, reason, at`,
      [
        scope.tenantId,
        input.projectId,
        fromStatus,
        input.toStatus,
        input.actorMemberId,
        input.reason ?? null,
      ],
    );
    const eventRow = eventResult.rows[0];
    if (eventRow === undefined) {
      throw new Error('写入状态事件失败：没有返回行');
    }

    const project = await findProjectById(tx, scope, input.projectId);
    if (project === null) {
      throw new ProjectStatusError(PROJECT_STATUS_ERROR_CODES.projectNotFound, '项目不存在');
    }

    return { project, event: toEventRecord(eventRow) };
  });
}

export interface DeleteProjectInput {
  readonly projectId: string;
  readonly actorMemberId: string;
  readonly actorPermissions: ReadonlySet<string> | readonly string[];
}

/** 主管理员硬删除已结束项目；级联成员、参建关系与状态事件（库外键 ON DELETE CASCADE）。 */
export async function deleteProject(
  db: Db,
  scope: TenantScope,
  input: DeleteProjectInput,
): Promise<void> {
  return db.transaction(async (tx) => {
    const locked = await lockProjectForUpdate(tx, scope, input.projectId);
    if (locked === null) {
      throw new ProjectStatusError(PROJECT_STATUS_ERROR_CODES.projectNotFound, '项目不存在');
    }

    const actor = await lockTenantMemberForUpdate(tx, scope, input.actorMemberId);
    if (actor === null || !actor.isActive) {
      throw new ProjectStatusError(PROJECT_STATUS_ERROR_CODES.permissionDenied, '操作者不是本租户有效成员');
    }

    const perms = permissionSet(input.actorPermissions);
    if (!perms.has('company.project.delete')) {
      throw new ProjectStatusError(
        PROJECT_STATUS_ERROR_CODES.permissionDenied,
        '缺少权限点 company.project.delete',
      );
    }

    // PC-1：删除仅限本租户主管理员，与成员模块的 is_owner 口径一致；
    // company_admin 角色名本身不再构成删除资格。
    if (actor.isOwner !== true) {
      throw new ProjectStatusError(
        PROJECT_STATUS_ERROR_CODES.permissionDenied,
        '仅公司主管理员可删除项目',
      );
    }

    if (locked.status !== 'closed') {
      throw new ProjectStatusError(
        PROJECT_STATUS_ERROR_CODES.deleteNotAllowed,
        '仅已结束的项目可删除',
      );
    }

    const deleted = await tx.query<{ id: string }>(
      `DELETE FROM projects WHERE tenant_id = $1 AND id = $2 AND status = 'closed' RETURNING id`,
      [scope.tenantId, input.projectId],
    );
    if (deleted.rows[0] === undefined) {
      throw new ProjectStatusError(
        PROJECT_STATUS_ERROR_CODES.deleteNotAllowed,
        '无法删除：项目不是已结束状态',
      );
    }
  });
}

export async function listProjectStatusEvents(
  db: Db,
  scope: ProjectScope,
): Promise<readonly ProjectStatusEventRecord[]> {
  const result = await db.query<EventRow>(
    `SELECT id, tenant_id, project_id, from_status, to_status, actor_member_id,
            actor_user_id, actor_scope, reason, at
     FROM project_status_events
     WHERE tenant_id = $1 AND project_id = $2
     ORDER BY at, id`,
    [scope.tenantId, scope.projectId],
  );
  return result.rows.map(toEventRecord);
}

export interface TransitionProjectStatusAsPlatformInput {
  readonly projectId: string;
  readonly toStatus: ProjectStatus;
  /** 平台审批必须带上期望的当前状态，状态已变时返回 STALE_STATUS。 */
  readonly expectedFromStatus: ProjectStatus;
  readonly reason?: string | null;
}

/**
 * 平台管理员执行项目状态流转（F-89）。
 *
 * 与公司侧 `transitionProjectStatus` 共用同一张 `project_status_transitions` 转换表：
 * 仅允许转换表里存在的 from → to，写入同样的状态事件（`actor_scope = 'platform'`），
 * 不绕过转换表硬改 `projects.status`。平台管理员通常不属于任何租户，因此不校验
 * 公司成员权限点，改由路由层强制 `is_platform_admin`，这里再复核一次用户在职且是平台号。
 */
export async function transitionProjectStatusAsPlatform(
  db: Db,
  scope: PlatformAdminScope,
  input: TransitionProjectStatusAsPlatformInput,
): Promise<{ readonly project: ProjectRecord; readonly event: ProjectStatusEventRecord }> {
  return db.transaction(async (tx) => {
    const actor = await tx.query<{ id: string }>(
      `SELECT id FROM users
       WHERE id = $1 AND is_active = TRUE AND is_platform_admin = TRUE
       FOR SHARE`,
      [scope.userId],
    );
    if (actor.rows[0] === undefined) {
      throw new ProjectStatusError(PROJECT_STATUS_ERROR_CODES.permissionDenied, '操作者不是有效的平台管理员');
    }

    const locked = await tx.query<LockedProjectRow>(
      `SELECT tenant_id, status FROM projects WHERE id = $1 FOR UPDATE`,
      [input.projectId],
    );
    const projectRow = locked.rows[0];
    if (projectRow === undefined) {
      throw new ProjectStatusError(PROJECT_STATUS_ERROR_CODES.projectNotFound, '项目不存在');
    }

    if (projectRow.status !== input.expectedFromStatus) {
      throw new ProjectStatusError(
        PROJECT_STATUS_ERROR_CODES.staleStatus,
        '项目当前状态与期望不一致',
      );
    }

    const transition = await tx.query<TransitionRow>(
      `SELECT permission_code FROM project_status_transitions
       WHERE from_status = $1 AND to_status = $2`,
      [projectRow.status, input.toStatus],
    );
    if (transition.rows[0] === undefined) {
      throw new ProjectStatusError(
        PROJECT_STATUS_ERROR_CODES.transitionNotAllowed,
        '不允许的状态转换',
      );
    }

    await tx.query(
      `UPDATE projects SET status = $2 WHERE tenant_id = $1 AND id = $3`,
      [projectRow.tenant_id, input.toStatus, input.projectId],
    );

    const eventResult = await tx.query<EventRow>(
      `INSERT INTO project_status_events
         (tenant_id, project_id, from_status, to_status, actor_member_id, actor_user_id, actor_scope, reason)
       VALUES ($1, $2, $3, $4, NULL, $5, 'platform', $6)
       RETURNING id, tenant_id, project_id, from_status, to_status, actor_member_id,
                 actor_user_id, actor_scope, reason, at`,
      [
        projectRow.tenant_id,
        input.projectId,
        projectRow.status,
        input.toStatus,
        scope.userId,
        input.reason ?? null,
      ],
    );
    const eventRow = eventResult.rows[0];
    if (eventRow === undefined) {
      throw new Error('写入状态事件失败：没有返回行');
    }

    const project = await findProjectByIdGlobal(tx, input.projectId);
    if (project === null) {
      throw new ProjectStatusError(PROJECT_STATUS_ERROR_CODES.projectNotFound, '项目不存在');
    }

    return { project, event: toEventRecord(eventRow) };
  });
}