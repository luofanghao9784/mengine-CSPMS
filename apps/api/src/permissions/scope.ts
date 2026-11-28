import type { TenantMemberWithName } from '../data/tenant-access.ts';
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

/**
 * 从守卫解析后的 access 构造本人范围；`memberId` 仅来自守卫，不接受调用方传入。
 */
export function scopeSelfFromAccess(access: RequestAccess): SelfScope {
  const tenantId = access.tenantId;
  if (tenantId === undefined) {
    throw new Error('本人范围缺少 tenantId');
  }
  if (access.memberId === undefined) {
    throw new Error('本人范围缺少 memberId');
  }
  return selfScope(tenantId, access.memberId);
}

/**
 * 从已校验的活跃公司成员记录派生租户范围。
 * 入参类型限定为 `listActiveTenantMembershipsForUser` 的返回元素，避免业务层手拼 tenantId 字符串。
 */
export function scopeFromActiveMembership(membership: Pick<TenantMemberWithName, 'tenantId'>): TenantScope {
  return tenantScope(membership.tenantId);
}

/** 从已有项目范围派生同租户的租户范围（不接收裸 tenantId 字符串）。 */
export function tenantScopeOf(scope: ProjectScope): TenantScope {
  return tenantScope(scope.tenantId);
}

/** 仅测试、种子与 test-scope 重导出允许使用；生产代码由 check-rules 禁止直接引用。 */
export function tenantScopeForProvisioning(tenantId: string): TenantScope {
  return tenantScope(tenantId);
}

/** 仅测试、种子与 test-scope 重导出允许使用。 */
export function projectScopeForProvisioning(tenantId: string, projectId: string): ProjectScope {
  return projectScope(tenantId, projectId);
}

/** 仅测试、种子与 test-scope 重导出允许使用。 */
export function selfScopeForProvisioning(tenantId: string, memberId: string): SelfScope {
  return selfScope(tenantId, memberId);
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