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
import { resolveStaffTenantIdForReturn } from "./workspace-data"
import { logWorkspaceNavigationFailure } from "./workspace-log"
import {
  navigateToCompanyOverview,
  navigateToProjectHome,
  projectEntryNotice,
} from "./project-navigation"
import { useShellSidebar } from "@/components/shell/shell-sidebar-context"
import { usePathname } from "@/components/shell/shell-state"

export interface WorkspaceCommandHostProps {
  readonly accessSource: AccessSource
}

/** 顶栏命令面板触发器 + ⌘K 工作区切换命令（F-30b）。 */
export function WorkspaceCommandHost({ accessSource }: WorkspaceCommandHostProps) {
  const pathname = usePathname()
  const { beforeLeave } = useShellSidebar()
  const [open, setOpen] = useState(false)
  const [navigationNotice, setNavigationNotice] = useState<string | null>(null)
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
      setNavigationNotice(null)
      try {
        if (item.id === WORKSPACE_RETURN_COMPANY_ITEM_ID) {
          if (workspace !== null && workspace !== undefined) {
            const tenantId = resolveStaffTenantIdForReturn(workspace, pathname)
            if (tenantId !== null) {
              workspace.setCurrentTenantId?.(tenantId)
            }
          }
          navigateToCompanyOverview()
          return
        }
        if (isWorkspaceSwitchItemId(item.id)) {
          const projectId = projectIdFromWorkspaceSwitchItem(item.id)
          const outcome = await navigateToProjectHome(projectId, pathname, (pid) =>
            accessSource.projectPermissions(pid),
          )
          const notice = projectEntryNotice(outcome)
          setNavigationNotice(notice)
        }
      } catch (cause: unknown) {
        setNavigationNotice("项目切换失败，请稍后重试。")
        logWorkspaceNavigationFailure("命令切换失败", cause)
      }
    },
    [accessSource, pathname, workspace],
  )

  if (!hotkeyEnabled) {
    return null
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        aria-label="搜索与切换"
        aria-keyshortcuts="Control+K Meta+K"
        onClick={() => setOpen(true)}
        className="hidden h-9 w-[320px] justify-start gap-2 rounded-md border-border bg-card px-2 text-muted-foreground shadow-none hover:border-ink-300 hover:bg-card hover:text-foreground focus-visible:border-brand-500 focus-visible:ring-2 focus-visible:ring-brand-500/25 lg:inline-flex dark:bg-ink-900/40"
      >
        <Search aria-hidden="true" className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-left ly-body font-normal text-muted-foreground">
          搜索项目、切换项目…
        </span>
        <kbd
          aria-hidden="true"
          className="rounded-sm border border-border bg-muted px-1 py-px font-sans ly-caption leading-[1.5] font-normal text-muted-foreground"
        >
          ⌘K
        </kbd>
      </Button>
      <CommandPalette
        open={open}
        onOpenChange={setOpen}
        groups={groups}
        onSelect={(item) => {
          setOpen(false)
          beforeLeave(() => void handleSelect(item))
        }}
        placeholder="切换到项目…"
      />
      {navigationNotice !== null && (
        <p role="status" className="ml-2 max-w-[260px] ly-footnote leading-5 text-muted-foreground">
          {navigationNotice}
        </p>
      )}
    </>
  )
}
