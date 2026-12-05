import { useCallback, useEffect, useId, useMemo, useState, type KeyboardEvent } from "react"
import { Building2, Check, ChevronsUpDown, FolderKanban, Search } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import {
  Popover,
  PopoverContent,
  PopoverPortal,
  PopoverPositioner,
  PopoverTrigger,
} from "@/components/ui/popover"

import { logWorkspaceNavigationFailure } from "./workspace-log"
import { navigateToCompanyOverview, navigateToProjectHome, projectEntryNotice } from "./project-navigation"
import { useShellSidebarRespondsToOpenRequest } from "@/components/shell/shell-sidebar-context"
import {
  currentProjectIdFromPath,
  listWorkspaceProjects,
  matchesWorkspaceSearch,
  staffTenants,
  tenantIdForProject,
  type WorkspaceSwitchData,
} from "./workspace-data"

export type WorkspaceSwitcherLayer = "company" | "project"

export type WorkspaceSurfaceMode = "company" | "project" | "projects-list"

export interface WorkspaceSwitcherProps {
  readonly data: WorkspaceSwitchData
  readonly pathname: string
  readonly collapsed: boolean
  readonly surfaceMode: WorkspaceSurfaceMode
  readonly openRequest?: { readonly layer: WorkspaceSwitcherLayer; readonly nonce: number } | null
  readonly onOpenRequestConsumed?: () => void
}

export function WorkspaceSwitcher({
  data,
  pathname,
  collapsed,
  surfaceMode,
  openRequest,
  onOpenRequestConsumed,
}: WorkspaceSwitcherProps) {
  const panelId = useId()
  const respondsToOpenRequest = useShellSidebarRespondsToOpenRequest()
  const [open, setOpen] = useState(false)
  const [layer, setLayer] = useState<WorkspaceSwitcherLayer>("company")
  const [search, setSearch] = useState("")
  const [showClosed, setShowClosed] = useState(false)
  const [navigationNotice, setNavigationNotice] = useState<string | null>(null)

  const staff = useMemo(() => staffTenants(data.tenants), [data.tenants])
  const canShowCompanyLayer = staff.length > 0 && surfaceMode !== "projects-list"

  const currentProjectId = currentProjectIdFromPath(pathname)
  const pathTenantId =
    currentProjectId === null
      ? data.currentTenantId
      : (tenantIdForProject(data.projects, currentProjectId) ?? data.currentTenantId)

  const activeTenantId = pathTenantId ?? staff[0]?.tenantId ?? null

  const currentTenant = useMemo(
    () => staff.find((tenant) => tenant.tenantId === activeTenantId) ?? staff[0] ?? null,
    [activeTenantId, staff],
  )

  const restrictByTenant = staff.length > 0

  const visibleProjects = useMemo(
    () => listWorkspaceProjects(data.projects, activeTenantId, showClosed, restrictByTenant),
    [activeTenantId, data.projects, restrictByTenant, showClosed],
  )

  const filteredStaffTenants = useMemo(
    () =>
      staff.filter((tenant) =>
        matchesWorkspaceSearch(search, tenant.tenantName, tenant.tenantId),
      ),
    [search, staff],
  )

  const filteredProjects = useMemo(
    () =>
      visibleProjects.filter((project) =>
        matchesWorkspaceSearch(search, project.name, project.code, project.projectId),
      ),
    [search, visibleProjects],
  )

  useEffect(() => {
    if (!respondsToOpenRequest) return
    if (openRequest === null || openRequest === undefined) return
    setLayer(openRequest.layer)
    setOpen(true)
    setSearch("")
    setNavigationNotice(null)
    onOpenRequestConsumed?.()
  }, [onOpenRequestConsumed, openRequest, respondsToOpenRequest])

  useEffect(() => {
    setOpen(false)
  }, [pathname])

  const handleSelectTenant = useCallback(
    (tenantId: string) => {
      data.setCurrentTenantId?.(tenantId)
      setSearch("")
      navigateToCompanyOverview()
      setOpen(false)
    },
    [data],
  )

  const handleSelectProject = useCallback(
    async (projectId: string) => {
      setSearch("")
      setNavigationNotice(null)
      try {
        const outcome = await navigateToProjectHome(
          projectId,
          pathname,
          data.readProjectPermissions,
        )
        const notice = projectEntryNotice(outcome)
        if (outcome.kind === "ready" || outcome.kind === "blocked") {
          setOpen(false)
          return
        }
        // 不跳转时保留面板与明确提示，避免用户以为点击没生效。
        setOpen(true)
        setNavigationNotice(notice)
      } catch (cause: unknown) {
        setOpen(true)
        setNavigationNotice("项目切换失败，请稍后重试。")
        logWorkspaceNavigationFailure("切换项目失败", cause)
      }
    },
    [data.readProjectPermissions, pathname],
  )

  const defaultLayer = (): WorkspaceSwitcherLayer => {
    if (!canShowCompanyLayer || currentProjectId !== null) {
      return "project"
    }
    return "company"
  }

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (next) {
      setLayer(defaultLayer())
      setSearch("")
    }
  }

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation()
  }

  const triggerLabel =
    currentProjectId !== null
      ? (data.projects.find((project) => project.projectId === currentProjectId)?.name ??
        "未命名项目")
      : (currentTenant?.tenantName ?? "选择公司")

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={collapsed ? "打开工作区切换器" : triggerLabel}
            aria-expanded={open}
            aria-controls={panelId}
            aria-haspopup="listbox"
            data-slot="workspace-switcher-trigger"
            className={cn(
              // 设计稿 .tenant 无边框；Button 基类自带 1px 透明边框 + bg-clip-padding，
              // 会让整块下移 1px，这里显式去掉。
              "w-full justify-start gap-2 rounded-lg border-0 bg-ink-800 px-2.5 py-2 text-left text-sidebar-foreground transition-colors hover:bg-[#3d4858] hover:text-sidebar-foreground aria-expanded:bg-[#3d4858] aria-expanded:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring/50",
              collapsed ? "size-8 justify-center p-0" : "h-auto",
            )}
          />
        }
      >
        <span
          aria-hidden="true"
          className="flex size-[24px] shrink-0 items-center justify-center rounded-[6.4px] bg-brand-400/15 text-brand-400"
        >
          {currentProjectId !== null ? (
            <FolderKanban className="size-[14px]" />
          ) : (
            <Building2 className="size-[14px]" />
          )}
        </span>
        {!collapsed && (
          <>
            <span className="min-w-0 flex-1 truncate text-left text-[14px] leading-[1.5] font-medium">
              {triggerLabel}
            </span>
            <ChevronsUpDown aria-hidden="true" className="size-4 shrink-0 text-ink-400" />
          </>
        )}
        {collapsed && <span className="sr-only">打开工作区切换器</span>}
      </PopoverTrigger>

      <PopoverPortal>
        <PopoverPositioner side={collapsed ? "right" : "bottom"} align="start" sideOffset={4}>
          <PopoverContent id={panelId} className={cn(collapsed ? "w-72" : "w-full min-w-[14rem]")}>
            <div className="space-y-2 border-b p-2">
              <div className="relative">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  onKeyDown={onSearchKeyDown}
                  placeholder={layer === "company" ? "搜索公司" : "搜索项目"}
                  aria-label="搜索工作区"
                  className="h-8 pl-8 text-xs"
                  autoFocus
                />
              </div>
              {layer === "project" && (
                <div className="flex items-center justify-between gap-2 px-1">
                  <Label htmlFor={`${panelId}-show-closed`} className="text-xs text-muted-foreground">
                    显示已结束项目
                  </Label>
                  <Switch
                    id={`${panelId}-show-closed`}
                    checked={showClosed}
                    onCheckedChange={setShowClosed}
                  />
                </div>
              )}
            </div>

            <div
              className="max-h-64 overflow-y-auto p-1"
              role="listbox"
              aria-label="工作区切换"
              data-slot="workspace-switcher"
            >
              {layer === "company" &&
                canShowCompanyLayer &&
                filteredStaffTenants.map((tenant) => {
                  const active = tenant.tenantId === activeTenantId && currentProjectId === null
                  return (
                    <button
                      key={tenant.tenantId}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs",
                        active ? "bg-accent text-accent-foreground" : "hover:bg-muted",
                      )}
                      onClick={() => handleSelectTenant(tenant.tenantId)}
                    >
                      <Building2 aria-hidden="true" className="size-3.5 shrink-0" />
                      <span className="truncate">{tenant.tenantName}</span>
                      {active && <Check aria-hidden="true" className="ml-auto size-3.5" />}
                    </button>
                  )
                })}

              {layer === "project" &&
                filteredProjects.map((project) => {
                  const active = project.projectId === currentProjectId
                  const readonlyViaAdmin = project.via === "company_admin"
                  return (
                    <button
                      key={project.projectId}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs",
                        active ? "bg-accent text-accent-foreground" : "hover:bg-muted",
                      )}
                      onClick={() => {
                        void handleSelectProject(project.projectId)
                      }}
                    >
                      <FolderKanban aria-hidden="true" className="size-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{project.name}</span>
                      {readonlyViaAdmin && (
                        <Badge variant="secondary" className="shrink-0 text-[10px]">
                          只读进入
                        </Badge>
                      )}
                      {active && <Check aria-hidden="true" className="size-3.5 shrink-0" />}
                    </button>
                  )
                })}

              {layer === "company" && filteredStaffTenants.length === 0 && (
                <p className="px-2 py-3 text-xs text-muted-foreground">无匹配公司</p>
              )}
              {layer === "project" && filteredProjects.length === 0 && (
                <p className="px-2 py-3 text-xs text-muted-foreground">无匹配项目</p>
              )}
            </div>

            {layer === "project" && staff.length > 1 && (
              <div className="border-t p-1">
                <button
                  type="button"
                  className="w-full rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted"
                  onClick={() => {
                    setLayer("company")
                    setSearch("")
                  }}
                >
                  切换公司…
                </button>
              </div>
            )}

            {navigationNotice !== null && (
              <p
                role="status"
                className="border-t px-2 py-2 text-xs leading-5 text-muted-foreground"
              >
                {navigationNotice}
              </p>
            )}
          </PopoverContent>
        </PopoverPositioner>
      </PopoverPortal>
    </Popover>
  )
}