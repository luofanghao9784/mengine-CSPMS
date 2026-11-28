import { createContext, useContext } from "react"

export interface ShellSidebarContextValue {
  readonly collapsed: boolean
}

const ShellSidebarContext = createContext<ShellSidebarContextValue>({ collapsed: false })

export const ShellSidebarProvider = ShellSidebarContext.Provider

export function useShellSidebarCollapsed(): boolean {
  return useContext(ShellSidebarContext).collapsed
}