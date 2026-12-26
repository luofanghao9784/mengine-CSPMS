import { createContext, useContext } from "react"

export interface ShellSidebarContextValue {
  readonly collapsed: boolean
  readonly beforeLeave: (action: () => void) => void
  readonly drawer?: boolean
  readonly roleName?: string | null
  /** 仅当前可见的侧栏实例应响应「进入项目」等 openRequest。 */
  readonly respondsToOpenRequest: boolean
}

const ShellSidebarContext = createContext<ShellSidebarContextValue>({
  collapsed: false,
  beforeLeave: (action) => action(),
  respondsToOpenRequest: true,
})

export const ShellSidebarProvider = ShellSidebarContext.Provider

export function useShellSidebarCollapsed(): boolean {
  return useContext(ShellSidebarContext).collapsed
}

export function useShellSidebarRespondsToOpenRequest(): boolean {
  return useContext(ShellSidebarContext).respondsToOpenRequest
}

export function useShellSidebar() {
  return useContext(ShellSidebarContext)
}
