import { useMemo, useState, type Dispatch, type SetStateAction } from "react"

import { useShellSidebarCollapsed } from "@/components/shell/shell-sidebar-context"
import { usePathname } from "@/components/shell/shell-state"

import type { AccessSource } from "./access-source"
import type { WorkspaceSwitchData } from "./workspace-data"
import { WorkspaceSidebarActions } from "./workspace-sidebar-actions"
import { WorkspaceSwitcher, type WorkspaceSwitcherLayer } from "./workspace-switcher"
import { navigateToCompanyOverview } from "./project-navigation"

export type WorkspaceChromeMode = "company" | "project" | "none"

type OpenRequestState = {
  layer: WorkspaceSwitcherLayer
  nonce: number
} | null

function WorkspaceSwitcherInShell({
  data,
  openRequest,
}: {
  readonly data: WorkspaceSwitchData
  readonly openRequest: OpenRequestState
}) {
  const pathname = usePathname()
  const collapsed = useShellSidebarCollapsed()
  return (
    <WorkspaceSwitcher
      data={data}
      pathname={pathname}
      collapsed={collapsed}
      openRequest={openRequest}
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
  return (
    <WorkspaceSidebarActions
      mode={mode === "project" ? "project" : "company"}
      hasCompanyRole={data.hasCompanyRole}
      collapsed={collapsed}
      onEnterProjects={() => {
        setOpenRequest({ layer: "project", nonce: Date.now() })
      }}
      onReturnCompany={navigateToCompanyOverview}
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

  return useMemo(() => {
    if (workspace === null || workspace === undefined || mode === "none") {
      return {}
    }

    const sidebarHeader = (
      <WorkspaceSwitcherInShell data={workspace} openRequest={openRequest} />
    )

    const sidebarFooter = (
      <WorkspaceSidebarActionsInShell
        data={workspace}
        mode={mode}
        setOpenRequest={setOpenRequest}
      />
    )

    return { sidebarHeader, sidebarFooter }
  }, [mode, openRequest, workspace])
}