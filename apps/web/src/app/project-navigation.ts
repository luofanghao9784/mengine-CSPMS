import { navigateTo, normalizePath } from "@/components/shell/shell-state"
import { clearProjectCache } from "@/lib/api/project-access-cache"

import { invokeBeforeLeaveProject } from "./before-leave-project"
import { matchRoute } from "./routes"

/** 应用内跳转到项目首页，必要时清理离开的项目的 access 缓存（F-30b）。 */
export async function navigateToProjectHome(
  targetProjectId: string,
  currentPathname: string,
): Promise<void> {
  const match = matchRoute(normalizePath(currentPathname))
  const fromProjectId = match.kind === "project" ? match.pid : null
  if (fromProjectId !== null && fromProjectId !== targetProjectId) {
    const allowed = await invokeBeforeLeaveProject(fromProjectId)
    if (!allowed) {
      return
    }
    clearProjectCache(fromProjectId)
  }
  navigateTo(`/projects/${targetProjectId}/home`)
}

export function navigateToCompanyOverview(): void {
  navigateTo("/company/overview")
}