import { ArrowLeft, FolderKanban } from "lucide-react"

import type { CommandPaletteGroup, CommandPaletteItem } from "@/components/command-palette"
import type { ProjectSummary } from "@/lib/api/types"

const SWITCH_PREFIX = "workspace-switch:"

export function workspaceSwitchItemId(projectId: string): string {
  return `${SWITCH_PREFIX}${projectId}`
}

export function isWorkspaceSwitchItemId(id: string): boolean {
  return id.startsWith(SWITCH_PREFIX)
}

export function projectIdFromWorkspaceSwitchItem(id: string): string {
  return id.slice(SWITCH_PREFIX.length)
}

export const WORKSPACE_RETURN_COMPANY_ITEM_ID = "workspace-switch:return-company"

export interface BuildWorkspaceCommandGroupsInput {
  readonly projects: readonly ProjectSummary[]
  readonly hasCompanyRole: boolean
  readonly showClosed?: boolean
}

export function buildWorkspaceCommandGroups(
  input: BuildWorkspaceCommandGroupsInput,
): readonly CommandPaletteGroup[] {
  const showClosed = input.showClosed ?? false
  const items: CommandPaletteItem[] = input.projects
    .filter((project) => showClosed || project.status !== "closed")
    .map((project) => ({
      id: workspaceSwitchItemId(project.projectId),
      label: `切换到 ${project.name}（演示）`,
      keywords: [project.code, project.projectId],
      icon: FolderKanban,
    }))

  if (input.hasCompanyRole) {
    items.unshift({
      id: WORKSPACE_RETURN_COMPANY_ITEM_ID,
      label: "返回公司总览",
      keywords: ["company", "overview"],
      icon: ArrowLeft,
    })
  }

  if (items.length === 0) {
    return []
  }

  return [{ id: "workspace-switch", label: "切换到…", items }]
}