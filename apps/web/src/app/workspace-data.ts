import type { ProjectSummary, TenantSummary } from "@/lib/api/types"

import type { ProjectPermissionState } from "./access-source"

export interface WorkspaceSwitchData {
  readonly tenants: readonly TenantSummary[]
  readonly projects: readonly ProjectSummary[]
  readonly currentTenantId: string | null
  readonly primaryStaffTenantId: string | null
  readonly hasCompanyRole: boolean
  /** 仅双身份账号拥有，始终使用服务端按平台角色返回的入口。 */
  readonly platformPath?: string
  readonly setCurrentTenantId?: (tenantId: string) => void
  readonly refreshProjects?: () => Promise<void>
  /** 切换项目时按有效权限选可读入口；演示数据未注入时保留历史 `/home` 行为。 */
  readonly readProjectPermissions?: (projectId: string) => ProjectPermissionState
}

export function isStaffTenant(tenant: TenantSummary): boolean {
  return tenant.role !== null && tenant.role !== undefined
}

export function canCreateCompanyProject(
  workspace: WorkspaceSwitchData | null | undefined,
  permissions: ReadonlySet<string>,
): boolean {
  const company = workspace?.tenants.find((tenant) => tenant.tenantId === workspace.currentTenantId)
  return company?.kind === "staff" && company.role === "company_admin" &&
    permissions.has("company.project.view") && permissions.has("company.project.manage")
}

export function staffTenants(tenants: readonly TenantSummary[]): readonly TenantSummary[] {
  return tenants.filter(isStaffTenant)
}

export function hasAnyCompanyRole(tenants: readonly TenantSummary[]): boolean {
  return staffTenants(tenants).length > 0
}

export function pickPrimaryStaffTenantId(tenants: readonly TenantSummary[]): string | null {
  return staffTenants(tenants)[0]?.tenantId ?? null
}

export function matchesWorkspaceSearch(query: string, ...parts: readonly string[]): boolean {
  const normalized = query.trim().toLowerCase()
  if (normalized.length === 0) return true
  return parts.some((part) => part.toLowerCase().includes(normalized))
}

export function projectsForTenant(
  projects: readonly ProjectSummary[],
  tenantId: string,
  showClosed: boolean,
): readonly ProjectSummary[] {
  return projects.filter((project) => {
    if (project.tenantId !== tenantId) return false
    if (!showClosed && project.status === "closed") return false
    return true
  })
}

export function listWorkspaceProjects(
  projects: readonly ProjectSummary[],
  activeTenantId: string | null,
  showClosed: boolean,
  restrictByTenant: boolean,
): readonly ProjectSummary[] {
  const scoped = restrictByTenant && activeTenantId !== null
    ? projectsForTenant(projects, activeTenantId, showClosed)
    : projects.filter((project) => showClosed || project.status !== "closed")
  return scoped
}

export function currentProjectIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/projects\/([^/]+)/u)
  return match?.[1] ?? null
}

export function tenantIdForProject(
  projects: readonly ProjectSummary[],
  projectId: string,
): string | null {
  return projects.find((project) => project.projectId === projectId)?.tenantId ?? null
}

/**
 * 「返回公司」应落到当前项目所属的员工公司；否则退回首个员工公司。
 */
export function resolveStaffTenantIdForReturn(
  data: WorkspaceSwitchData,
  pathname: string,
): string | null {
  const projectId = currentProjectIdFromPath(pathname)
  if (projectId !== null) {
    const tenantId = tenantIdForProject(data.projects, projectId)
    if (tenantId !== null) {
      const tenant = data.tenants.find((row) => row.tenantId === tenantId)
      if (tenant !== undefined && isStaffTenant(tenant)) {
        return tenantId
      }
    }
  }
  return data.primaryStaffTenantId
}
