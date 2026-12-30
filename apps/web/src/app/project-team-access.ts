import type { WorkspaceSwitchData } from "./workspace-data"

export function canViewTeam(workspace: Pick<WorkspaceSwitchData, "tenants" | "projects"> | null | undefined, pid: string) {
  const project = workspace?.projects.find((item) => item.projectId === pid)
  if (!project) return false
  const tenant = workspace?.tenants.find((item) => item.tenantId === project.tenantId)
  if (tenant?.kind !== "staff") return false
  if (project.via === "company_admin") return tenant.role === "company_admin"
  return project.via === "member" &&
    ["chief_supervisor", "prof_supervisor", "safety_supervisor", "inspector"].includes(project.position ?? "")
}
