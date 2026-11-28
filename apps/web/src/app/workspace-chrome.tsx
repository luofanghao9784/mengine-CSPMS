import { useMemo, useState, type Dispatch, type SetStateAction } from "react"

import { useShellSidebarCollapsed } from "@/components/shell/shell-sidebar-context"
import { usePathname } from "@/components/shell/shell-state"

import type { AccessSource } from "./access-source"
import type { WorkspaceSwitchData } from "./workspace-data"
import { WorkspaceSidebarActions } from "./workspace-sidebar-actions"
import {
  WorkspaceSwitcher,
  type WorkspaceSurfaceMode,
  type WorkspaceSwitcherLayer,
} from "./workspace-switcher"
import { resolveStaffTenantIdForReturn } from "./workspace-data"
import { navigateToCompanyOverview } from "./project-navigation"

export type WorkspaceChromeMode = WorkspaceSurfaceMode | "none"

type OpenRequestState = {
  layer: WorkspaceSwitcherLayer
  nonce: number
} | null

function WorkspaceSwitcherInShell({
  data,
  surfaceMode,
  openRequest,
  onOpenRequestConsumed,
}: {
  readonly data: WorkspaceSwitchData
  readonly surfaceMode: WorkspaceSurfaceMode
  readonly openRequest: OpenRequestState
  readonly onOpenRequestConsumed: () => void
}) {
  const pathname = usePathname()
  const collapsed = useShellSidebarCollapsed()
  return (
    <WorkspaceSwitcher
      data={data}
      pathname={pathname}
      collapsed={collapsed}
      surfaceMode={surfaceMode}
      openRequest={openRequest}
      onOpenRequestConsumed={onOpenRequestConsumed}
    />
  )
}

function WorkspaceSidebarActionsInShell({
  data,
  mode,
  setOpenRequest,
}: {
  readonly data: WorkspaceSwitchData
  readonly mode: WorkspaceChromeMode
  readonly setOpenRequest: Dispatch<SetStateAction<OpenRequestState>>
}) {
  const collapsed = useShellSidebarCollapsed()
  const pathname = usePathname()

  if (mode === "none" || mode === "projects-list") {
    return null
  }

  const returnToCompany = () => {
    const tenantId = resolveStaffTenantIdForReturn(data, pathname)
    if (tenantId !== null) {
      data.setCurrentTenantId?.(tenantId)
    }
    navigateToCompanyOverview()
  }

  return (
    <WorkspaceSidebarActions
      mode={mode === "project" ? "project" : "company"}
      hasCompanyRole={data.hasCompanyRole}
      collapsed={collapsed}
      onEnterProjects={() => {
        setOpenRequest({ layer: "project", nonce: Date.now() })
      }}
      onReturnCompany={returnToCompany}
    />
  )
}

/** 为 AppShell 生成侧栏顶部的切换器与底部的往返按钮（F-30b）。 */
export function useWorkspaceChromeParts(
  accessSource: AccessSource,
  mode: WorkspaceChromeMode,
): { readonly sidebarHeader?: React.ReactNode; readonly sidebarFooter?: React.ReactNode } {
  const workspace = accessSource.workspace
  const [openRequest, setOpenRequest] = useState<OpenRequestState>(null)

  const surfaceMode: WorkspaceSurfaceMode | null =
    mode === "company" || mode === "project" || mode === "projects-list" ? mode : null

  return useMemo(() => {
    if (workspace === null || workspace === undefined || surfaceMode === null) {
      return {}
    }

    const consumeOpenRequest = () => {
      setOpenRequest(null)
    }

    const sidebarHeader = (
      <WorkspaceSwitcherInShell
        data={workspace}
        surfaceMode={surfaceMode}
        openRequest={openRequest}
        onOpenRequestConsumed={consumeOpenRequest}
      />
    )

    const sidebarFooter = (
      <WorkspaceSidebarActionsInShell
        data={workspace}
        mode={mode}
        setOpenRequest={setOpenRequest}
      />
    )

    return { sidebarHeader, sidebarFooter }
  }, [mode, openRequest, surfaceMode, workspace])
}