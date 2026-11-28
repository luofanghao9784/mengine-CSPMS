import type { ProjectSummary, TenantSummary } from "@/lib/api/types"

export interface WorkspaceSwitchData {
  readonly tenants: readonly TenantSummary[]
  readonly projects: readonly ProjectSummary[]
  readonly currentTenantId: string | null
  readonly hasCompanyRole: boolean
  readonly setCurrentTenantId?: (tenantId: string) => void
}

export function hasAnyCompanyRole(tenants: readonly TenantSummary[]): boolean {
  return tenants.some((tenant) => tenant.role !== null && tenant.role !== undefined)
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