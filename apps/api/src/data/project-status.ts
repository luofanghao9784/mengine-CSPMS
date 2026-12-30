import type { TenantPermissionCode } from '@mengine/shared';

import type { ProjectScope, TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { ACTIVE_RETENTION_UNTIL, findProjectById } from './projects.ts';
import { freezeProjectTeam } from './project-team.ts';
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
        '项目当前状态已变化，请刷新后重试',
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

    if (input.toStatus === 'closed') await freezeProjectTeam(tx, scope, input.projectId);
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

export const BILLED_PROJECT_DELETE_MESSAGE = '项目已有平台收费登记，不能删除';

export const RETAINED_PROJECT_DELETE_MESSAGE = '项目仍在资料保管期内，不能删除';

/** 主管理员仅可删除已结束、没有平台收费登记且不在保管期的项目。 */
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

    // 收费登记和删除都先锁项目。拿到锁后再读取流水，覆盖等待期间刚提交的登记。
    const billing = await tx.query(
      `SELECT 1 FROM project_fee_records
       WHERE tenant_id = $1 AND project_id = $2 AND kind IN ('billing', 'approved') LIMIT 1`,
      [scope.tenantId, input.projectId],
    );
    if (billing.rows.length > 0) {
      throw new ProjectStatusError(PROJECT_STATUS_ERROR_CODES.deleteNotAllowed, BILLED_PROJECT_DELETE_MESSAGE);
    }

    const retention = await tx.query(
      `SELECT 1 FROM projects p WHERE p.tenant_id=$1 AND p.id=$2 AND ${ACTIVE_RETENTION_UNTIL} IS NOT NULL`,
      [scope.tenantId, input.projectId],
    );
    if (retention.rows.length) {
      throw new ProjectStatusError(PROJECT_STATUS_ERROR_CODES.deleteNotAllowed, RETAINED_PROJECT_DELETE_MESSAGE);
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
     FROM project_lifecycle_events
     WHERE tenant_id = $1 AND project_id = $2
     ORDER BY at, id`,
    [scope.tenantId, scope.projectId],
  );
  return result.rows.map(toEventRecord);
}
