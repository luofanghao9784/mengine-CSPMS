import type { Db } from '../data/db.ts';
import { DataError, DATA_ERROR_CODES } from '../data/errors.ts';
import { listProjectsForMember, listProjectsForTenant } from '../data/projects.ts';
import type { ProjectRecord } from '../data/types.ts';
import type { RequestAccess } from './request-access.ts';

declare const scopeBrand: unique symbol;

interface ScopeBase {
  readonly [scopeBrand]: unknown;
  readonly tenantId: string;
}

/** 本公司（租户）范围；业务查询须带 `tenant_id = tenantId`。 */
export type TenantScope = ScopeBase & { readonly kind: 'tenant' };

/** 本项目范围；业务查询须带 `tenant_id` 与 `project_id`。 */
export type ProjectScope = ScopeBase & { readonly kind: 'project'; readonly projectId: string };

/** 本人范围；更新记录时须校验 `created_by_member_id`。 */
export type SelfScope = ScopeBase & { readonly kind: 'self'; readonly memberId: string };

export type DataScope = TenantScope | ProjectScope | SelfScope;

function tenantScope(tenantId: string): TenantScope {
  return { kind: 'tenant', tenantId } as TenantScope;
}

function projectScope(tenantId: string, projectId: string): ProjectScope {
  return { kind: 'project', tenantId, projectId } as ProjectScope;
}

function selfScope(tenantId: string, memberId: string): SelfScope {
  return { kind: 'self', tenantId, memberId } as SelfScope;
}

/**
 * 从已通过守卫的 `request.access` 构造租户或项目范围对象。
 * 有 `projectId` 时返回项目范围，否则需有 `tenantId` 返回租户范围。
 */
export function scopeFromAccess(access: RequestAccess): TenantScope | ProjectScope {
  if (access.projectId !== undefined) {
    const tenantId = access.tenantId;
    if (tenantId === undefined) {
      throw new Error('项目范围缺少 tenantId');
    }
    return projectScope(tenantId, access.projectId);
  }
  if (access.tenantId !== undefined) {
    return tenantScope(access.tenantId);
  }
  throw new Error('无法从 access 推导范围：缺少 tenantId 或 projectId');
}

/** 构造本人范围；调用方须已确认 `memberId` 属于当前租户成员。 */
export function scopeSelfFromAccess(access: RequestAccess, memberId: string): SelfScope {
  const tenantId = access.tenantId;
  if (tenantId === undefined) {
    throw new Error('本人范围缺少 tenantId');
  }
  return selfScope(tenantId, memberId);
}

/** 测试与种子数据用：在类型层面仍不可由业务模块伪造品牌类型。 */
export function tenantScopeForProvisioning(tenantId: string): TenantScope {
  return tenantScope(tenantId);
}

export function projectScopeForProvisioning(tenantId: string, projectId: string): ProjectScope {
  return projectScope(tenantId, projectId);
}

export function selfScopeForProvisioning(tenantId: string, memberId: string): SelfScope {
  return selfScope(tenantId, memberId);
}

export function tenantIdOf(scope: DataScope): string {
  return scope.tenantId;
}

/** 项目范围入参上的 `projectId` 必须与范围一致。 */
export function assertProjectIdInScope(scope: ProjectScope, projectId: string): void {
  if (scope.projectId !== projectId) {
    throw new DataError(DATA_ERROR_CODES.wrongTenant, '项目 ID 与范围不一致');
  }
}

export interface OwnRecord {
  readonly createdByMemberId: string;
}

/**
 * 本人范围下记录的 `created_by_member_id` 必须等于范围中的成员 ID。
 */
export function assertOwnRecord(scope: SelfScope, record: OwnRecord): void {
  if (record.createdByMemberId !== scope.memberId) {
    throw new DataError(DATA_ERROR_CODES.permissionDenied, '只能操作本人创建的记录');
  }
}

export interface VisibleProjectsAccess {
  readonly userId: string;
  readonly kind: 'staff' | 'external';
  readonly roleCode: string | null;
}

/**
 * 公司管理员见本租户全部项目；其他公司角色与外部联系人仅见自己为成员的项目。
 */
export async function listVisibleProjects(
  db: Db,
  scope: TenantScope,
  access: VisibleProjectsAccess,
): Promise<readonly ProjectRecord[]> {
  const isCompanyAdmin =
    access.kind === 'staff' && access.roleCode === 'company_admin';
  if (isCompanyAdmin) {
    return listProjectsForTenant(db, scope);
  }
  return listProjectsForMember(db, scope, access.userId);
}