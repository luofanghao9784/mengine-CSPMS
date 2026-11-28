import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react"
import { Building2, Check, ChevronsUpDown, FolderKanban, Search } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"

import { navigateToCompanyOverview, navigateToProjectHome } from "./project-navigation"
import {
  currentProjectIdFromPath,
  projectsForTenant,
  tenantIdForProject,
  type WorkspaceSwitchData,
} from "./workspace-data"

export type WorkspaceSwitcherLayer = "company" | "project"

export interface WorkspaceSwitcherProps {
  readonly data: WorkspaceSwitchData
  readonly pathname: string
  readonly collapsed: boolean
  /** 由侧栏底部「进入项目」触发：打开面板并切到项目层。 */
  readonly openRequest?: { readonly layer: WorkspaceSwitcherLayer; readonly nonce: number } | null
}

function matchesSearch(query: string, ...parts: readonly string[]): boolean {
  const normalized = query.trim().toLowerCase()
  if (normalized.length === 0) return true
  return parts.some((part) => part.toLowerCase().includes(normalized))
}

export function WorkspaceSwitcher({
  data,
  pathname,
  collapsed,
  openRequest,
}: WorkspaceSwitcherProps) {
  const panelId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [layer, setLayer] = useState<WorkspaceSwitcherLayer>("company")
  const [search, setSearch] = useState("")
  const [showClosed, setShowClosed] = useState(false)

  const currentProjectId = currentProjectIdFromPath(pathname)
  const pathTenantId =
    currentProjectId === null
      ? data.currentTenantId
      : (tenantIdForProject(data.projects, currentProjectId) ?? data.currentTenantId)

  const activeTenantId = pathTenantId ?? data.tenants[0]?.tenantId ?? null

  const currentTenant = useMemo(
    () => data.tenants.find((tenant) => tenant.tenantId === activeTenantId) ?? null,
    [activeTenantId, data.tenants],
  )

  const visibleProjects = useMemo(() => {
    if (activeTenantId === null) return []
    return projectsForTenant(data.projects, activeTenantId, showClosed)
  }, [activeTenantId, data.projects, showClosed])

  const filteredTenants = useMemo(
    () =>
      data.tenants.filter((tenant) => matchesSearch(search, tenant.tenantName, tenant.tenantId)),
    [data.tenants, search],
  )

  const filteredProjects = useMemo(
    () =>
      visibleProjects.filter((project) =>
        matchesSearch(search, project.name, project.code, project.projectId),
      ),
    [search, visibleProjects],
  )

  useEffect(() => {
    if (openRequest === null || openRequest === undefined) return
    setLayer(openRequest.layer)
    setOpen(true)
    setSearch("")
  }, [openRequest])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (!rootRef.current?.contains(target)) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false)
      }
    }
    document.addEventListener("mousedown", onPointerDown)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("mousedown", onPointerDown)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [open])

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
      setOpen(false)
      setSearch("")
      await navigateToProjectHome(projectId, pathname)
    },
    [pathname],
  )

  const handleToggle = () => {
    setOpen((value) => {
      const next = !value
      if (next) {
        setLayer(currentProjectId === null ? "company" : "project")
        setSearch("")
      }
      return next
    })
  }

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation()
  }

  const triggerLabel =
    currentProjectId !== null
      ? (data.projects.find((project) => project.projectId === currentProjectId)?.name ??
        "测试-项目（演示）")
      : (currentTenant?.tenantName ?? "选择公司（演示）")

  return (
    <div ref={rootRef} className="relative" data-slot="workspace-switcher">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={collapsed ? "打开工作区切换器" : triggerLabel}
        aria-expanded={open}
        aria-controls={panelId}
        aria-haspopup="listbox"
        className={cn(
          "w-full gap-2 text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
          collapsed ? "size-8 justify-center px-0" : "justify-start px-2",
        )}
        onClick={handleToggle}
      >
        {currentProjectId !== null ? (
          <FolderKanban aria-hidden="true" className="size-4 shrink-0" />
        ) : (
          <Building2 aria-hidden="true" className="size-4 shrink-0" />
        )}
        {!collapsed && (
          <>
            <span className="truncate text-left text-xs font-medium">{triggerLabel}</span>
            <ChevronsUpDown aria-hidden="true" className="ml-auto size-3.5 shrink-0 opacity-60" />
          </>
        )}
        {collapsed && <span className="sr-only">打开工作区切换器</span>}
      </Button>

      {open && (
        <div
          id={panelId}
          role="listbox"
          aria-label="工作区切换"
          className={cn(
            "absolute z-50 rounded-lg border bg-popover text-popover-foreground shadow-md",
            collapsed ? "left-full top-0 ml-2 w-72" : "left-0 right-0 top-full mt-1",
          )}
        >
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
                placeholder={layer === "company" ? "搜索公司（演示）" : "搜索项目（演示）"}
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

          <div className="max-h-64 overflow-y-auto p-1">
            {layer === "company" &&
              filteredTenants.map((tenant) => {
                const active = tenant.tenantId === activeTenantId && currentProjectId === null
                return (
                  <button
                    key={tenant.tenantId}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs",
                      active
                        ? "bg-accent text-accent-foreground"
                        : "hover:bg-muted",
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
                    onClick={() => void handleSelectProject(project.projectId)}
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

            {layer === "company" && filteredTenants.length === 0 && (
              <p className="px-2 py-3 text-xs text-muted-foreground">无匹配公司（演示）</p>
            )}
            {layer === "project" && filteredProjects.length === 0 && (
              <p className="px-2 py-3 text-xs text-muted-foreground">无匹配项目（演示）</p>
            )}
          </div>

          {layer === "project" && data.tenants.length > 1 && (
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
        </div>
      )}
    </div>
  )
}