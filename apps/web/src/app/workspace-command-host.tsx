import { useCallback, useMemo, useState } from "react"
import { Search } from "lucide-react"

import {
  CommandPalette,
  useCommandPaletteHotkey,
  type CommandPaletteItem,
} from "@/components/command-palette"
import { Button } from "@/components/ui/button"

import type { AccessSource } from "./access-source"
import {
  buildWorkspaceCommandGroups,
  isWorkspaceSwitchItemId,
  projectIdFromWorkspaceSwitchItem,
  WORKSPACE_RETURN_COMPANY_ITEM_ID,
} from "./workspace-command-groups"
import { navigateToCompanyOverview, navigateToProjectHome } from "./project-navigation"
import { usePathname } from "@/components/shell/shell-state"

export interface WorkspaceCommandHostProps {
  readonly accessSource: AccessSource
}

/** 顶栏命令面板触发器 + ⌘K 工作区切换命令（F-30b）。 */
export function WorkspaceCommandHost({ accessSource }: WorkspaceCommandHostProps) {
  const pathname = usePathname()
  const [open, setOpen] = useState(false)
  const workspace = accessSource.workspace

  const groups = useMemo(() => {
    if (workspace === null || workspace === undefined) {
      return []
    }
    return buildWorkspaceCommandGroups({
      projects: workspace.projects,
      hasCompanyRole: workspace.hasCompanyRole,
    })
  }, [workspace])

  const hotkeyEnabled = accessSource.status === "authenticated" && groups.length > 0
  useCommandPaletteHotkey(hotkeyEnabled, () => setOpen((value) => !value))

  const handleSelect = useCallback(
    async (item: CommandPaletteItem) => {
      setOpen(false)
      try {
        if (item.id === WORKSPACE_RETURN_COMPANY_ITEM_ID) {
          if (workspace?.primaryStaffTenantId !== null && workspace?.primaryStaffTenantId !== undefined) {
            workspace.setCurrentTenantId?.(workspace.primaryStaffTenantId)
          }
          navigateToCompanyOverview()
          return
        }
        if (isWorkspaceSwitchItemId(item.id)) {
          const projectId = projectIdFromWorkspaceSwitchItem(item.id)
          await navigateToProjectHome(projectId, pathname)
        }
      } catch (cause: unknown) {
        const error = cause instanceof Error ? cause : new Error("命令切换失败", { cause })
        console.error(error)
        throw error
      }
    },
    [pathname, workspace],
  )

  if (!hotkeyEnabled) {
    return null
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="hidden gap-2 sm:inline-flex"
        aria-keyshortcuts="Control+K Meta+K"
        onClick={() => setOpen(true)}
      >
        <Search aria-hidden="true" className="size-3.5" />
        <span className="text-xs">搜索与切换</span>
      </Button>
      <CommandPalette
        open={open}
        onOpenChange={setOpen}
        groups={groups}
        onSelect={(item) => {
          handleSelect(item).catch((cause: unknown) => {
            const error = cause instanceof Error ? cause : new Error("命令切换失败", { cause })
            console.error(error)
          })
        }}
        placeholder="切换到项目…"
      />
    </>
  )
}