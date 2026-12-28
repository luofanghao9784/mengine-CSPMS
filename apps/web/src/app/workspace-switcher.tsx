import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from "react"
import { BrandLogo, IconButton, ProjectSwitcher, SideBrand, type ProjectRef } from "@lanyun/ui"
import { Building2, Check, FolderSync, LayoutDashboard } from "lucide-react"
import { Popover, PopoverContent, PopoverPortal, PopoverPositioner, PopoverTrigger } from "@/components/ui/popover"
import { navigateTo } from "@/components/shell/shell-state"
import { COMPANY_PROJECT_STATUS_LABELS, type CompanyProjectStatus } from "@/lib/api/company-projects"
import { canEnterCompany } from "@/lib/session/workspace-preference"
import { BRAND_EN, BRAND_ZH } from "@/lib/brand"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { logWorkspaceNavigationFailure } from "./workspace-log"
import { navigateToCompanyOverview, navigateToProjectHome, projectEntryNotice } from "./project-navigation"
import { useShellSidebar } from "@/components/shell/shell-sidebar-context"
import {
  currentProjectIdFromPath,
  listWorkspaceProjects,
  matchesWorkspaceSearch,
  staffTenants,
  tenantIdForProject,
  type WorkspaceSwitchData,
} from "./workspace-data"

export type WorkspaceSwitcherLayer = "company" | "project"

export type WorkspaceSurfaceMode = "platform" | "company" | "project" | "projects-list"

export interface WorkspaceSwitcherProps {
  readonly data: WorkspaceSwitchData
  readonly pathname: string
  readonly collapsed: boolean
  readonly surfaceMode: WorkspaceSurfaceMode
  readonly recentIds: string[]
  readonly canCreate: boolean
  readonly openRequest?: { readonly layer: WorkspaceSwitcherLayer; readonly nonce: number } | null
  readonly onOpenRequestConsumed?: () => void
}

// 切换器用方向键和回车选项目，操作区只隔离这些键，保留 Esc 和全局快捷键。
function isolateProjectSelection(event: KeyboardEvent) {
  if (event.key === "Enter" || event.key === "ArrowUp" || event.key === "ArrowDown") {
    event.stopPropagation()
  }
}

export function WorkspaceSwitcher({
  data,
  pathname,
  collapsed,
  surfaceMode,
  recentIds,
  canCreate,
  openRequest,
  onOpenRequestConsumed,
}: WorkspaceSwitcherProps) {
  const { respondsToOpenRequest, drawer, beforeLeave } = useShellSidebar()
  const [open, setOpen] = useState(false)
  const [layer, setLayer] = useState<WorkspaceSwitcherLayer>("company")
  const [search, setSearch] = useState("")
  const [showClosed, setShowClosed] = useState(false)
  const [navigationNotice, setNavigationNotice] = useState<string | null>(null)

  const { platformPath } = data
  const onPlatform = surfaceMode === "platform"
  const staff = useMemo(
    () => platformPath ? data.tenants.filter(canEnterCompany) : staffTenants(data.tenants),
    [data.tenants, platformPath],
  )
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

  const companyProjects = useMemo(
    () => listWorkspaceProjects(data.projects, activeTenantId, true, restrictByTenant),
    [activeTenantId, data.projects, restrictByTenant],
  )
  const closedCount = companyProjects.filter((project) => project.status === "closed").length
  const visibleProjects = showClosed ? companyProjects : companyProjects.filter((project) => project.status !== "closed")

  useEffect(() => {
    if (open && layer === "project") void data.refreshProjects?.()
  }, [open, layer, data.refreshProjects])

  const filteredStaffTenants = useMemo(
    () =>
      staff.filter((tenant) =>
        matchesWorkspaceSearch(search, tenant.tenantName, tenant.tenantId),
      ),
    [search, staff],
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
    if (platformPath && (onPlatform || surfaceMode === "company")) return "company"
    if (!canShowCompanyLayer || currentProjectId !== null || staff.length === 1) {
      return "project"
    }
    return "company"
  }

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (next) {
      setNavigationNotice(null)
      setLayer(defaultLayer())
      setSearch("")
    }
  }

  const workspaceLabel = onPlatform ? "平台端" : (currentTenant?.tenantName ?? "选择项目")
  const triggerLabel = currentProjectId === null
    ? workspaceLabel
    : (data.projects.find((project) => project.projectId === currentProjectId)?.name ?? "未命名项目")

  const projects: ProjectRef[] = visibleProjects.map((project): ProjectRef => {
    const status = project.status as CompanyProjectStatus
    const readOnly = project.via === "company_admin"
    return {
      id: project.projectId,
      name: project.name,
      meta: readOnly ? "只读进入" : undefined,
      status: {
        tone: status === "closed" ? "neutral" : status === "in_progress" ? "blue" : "amber",
        label: COMPANY_PROJECT_STATUS_LABELS[status] ?? "未设置",
      },
      group: status === "closed" ? "已结束" : readOnly ? "公司项目" : "参与的项目",
    }
  }).sort((a, b) => (a.group ?? "").localeCompare(b.group ?? "", "zh-CN"))
  const selected = projects.find((item) => item.id === currentProjectId)
  const currentReadOnly = data.projects.some((project) => project.projectId === currentProjectId && project.via === "company_admin")

  function openCreateProject() {
    beforeLeave(() => {
      setOpen(false)
      navigateTo("/company/projects?create=1")
    })
  }
  const companyPanel = (
    <div role="dialog" aria-label={platformPath ? "切换工作区" : "切换公司"} className="ly-switcher ly-glass gap-2 p-3">
      {platformPath && (
        <>
          <button type="button" aria-current={onPlatform} disabled={onPlatform}
            aria-label={onPlatform ? "当前平台端" : "切换到平台端"}
            className="flex w-full items-center gap-2 rounded-lg p-2 hover:bg-muted disabled:bg-muted"
            onClick={() => beforeLeave(() => {
              setOpen(false)
              navigateTo(platformPath)
            })}>
            <LayoutDashboard aria-hidden className="size-4" />
            平台端
            {onPlatform && <Check aria-hidden className="ml-auto size-4" />}
          </button>
          <div className="border-t px-2 pt-2 text-xs text-muted-foreground">公司端</div>
        </>
      )}
      {(!platformPath || staff.length > 1) && (
        <Input autoFocus aria-label="搜索公司" placeholder="搜索公司" value={search}
          onChange={(event) => setSearch(event.target.value)} />
      )}
      <div role="listbox" aria-label="公司" className="ly-switcher__list">
        {filteredStaffTenants.map((tenant) => (
          <button key={tenant.tenantId} type="button" role="option"
            aria-selected={!onPlatform && activeTenantId === tenant.tenantId}
            className="flex w-full items-center gap-2 rounded-lg p-2 hover:bg-muted aria-selected:bg-muted"
            onClick={() => beforeLeave(() => handleSelectTenant(tenant.tenantId))}>
            {platformPath && <Building2 aria-hidden className="size-4 shrink-0" />}
            <span className="truncate">{tenant.tenantName}</span>
            {!onPlatform && activeTenantId === tenant.tenantId && <Check aria-hidden className="ml-auto size-4" />}
          </button>
        ))}
        {!filteredStaffTenants.length && <p className="ly-switcher__empty">无匹配公司</p>}
      </div>
    </div>
  )

  const companyLabel = platformPath ? "工作区" : "公司"
  const projectLabel = defaultLayer() === "company" ? companyLabel : "项目"
  const org = {
    name: currentTenant?.tenantName ?? BRAND_ZH,
    logo: "/logo.png",
    meta: closedCount
      ? `共 ${companyProjects.length} 个项目 · ${closedCount} 个已结束`
      : `共 ${companyProjects.length} 个项目`,
  }
  const orgAction = (platformPath || staff.length > 1) && (
    <Button variant="outline" size="sm" onKeyDown={isolateProjectSelection}
      onClick={() => { setLayer("company"); setSearch("") }}>切换{companyLabel}…</Button>
  )
  const canCreateHere = canCreate && pathTenantId === data.currentTenantId
  const projectActions = closedCount > 0 || canCreateHere || navigationNotice ? (
    <div className="grid w-full gap-2" onKeyDown={isolateProjectSelection}>
      {closedCount > 0 && (
        <label className="flex items-center justify-between gap-3 ly-footnote">
          显示已结束项目
          <Switch checked={showClosed} onCheckedChange={setShowClosed} />
        </label>
      )}
      {canCreateHere && <Button size="sm" onClick={openCreateProject}>新建项目</Button>}
      {navigationNotice && <p role="status" className="mt-2 ly-footnote">{navigationNotice}</p>}
    </div>
  ) : null
  const projectPanel = projects.length ? (
    <ProjectSwitcher
      className="ly-glass [&>label]:shrink-0"
      org={org}
      orgAction={orgAction}
      projects={projects}
      searchable
      currentId={currentProjectId ?? undefined}
      recentIds={recentIds.filter((id) => projects.some((item) => item.id === id))}
      onSelect={(id) => beforeLeave(() => void handleSelectProject(id))}
      footer={projectActions}
    />
  ) : (
    <div role="dialog" aria-label="切换项目" className="ly-switcher ly-glass">
      <header className="ly-switcher__org">
        <BrandLogo src={org.logo} />
        <span className="ly-switcher__orgtext"><b>{org.name}</b><small>{org.meta}</small></span>
        {orgAction}
      </header>
      <p className="ly-switcher__empty">{closedCount ? "项目均已结束" : "暂无可进入的项目"}</p>
      {projectActions && <footer className="ly-switcher__foot">{projectActions}</footer>}
    </div>
  )
  const switcher = (
    <div
      data-ly-transparency="off"
      onKeyDownCapture={(event) => {
        if (event.nativeEvent.isComposing && event.key === "Enter") event.stopPropagation()
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") setOpen(false)
      }}
    >
      {layer === "company" ? companyPanel : projectPanel}
    </div>
  )

  if (collapsed) {
    const Icon = defaultLayer() === "company" ? Building2 : FolderSync
    const label = `当前${projectLabel}：${triggerLabel}，切换${projectLabel}`
    return (
      <div className="flex flex-col items-center gap-3" data-ly-mode="dark">
        <BrandLogo src={<img src="/logo.png" alt={BRAND_ZH} />} />
        <Popover open={open} onOpenChange={handleOpenChange}>
          <PopoverTrigger render={<IconButton label={label} />} data-hint={`切换${projectLabel} · ${triggerLabel}`}>
            <Icon aria-hidden />
          </PopoverTrigger>
          <PopoverPortal>
            <PopoverPositioner side="right" align="start" sideOffset={16}>
              <PopoverContent role="presentation" className="w-auto" initialFocus={false}>
                {switcher}
              </PopoverContent>
            </PopoverPositioner>
          </PopoverPortal>
        </Popover>
      </div>
    )
  }

  return (
    <SideBrand
      scene={currentProjectId ? "architecture" : "none"}
      logo={<img src="/logo.png" alt="" />}
      name={BRAND_ZH}
      caption={BRAND_EN}
      projectLabel={projectLabel}
      project={{
        id: onPlatform ? "platform" : currentProjectId ?? activeTenantId ?? "",
        name: triggerLabel,
        status: selected?.status,
        meta: currentReadOnly ? "只读进入" : currentProjectId ? currentTenant?.tenantName : undefined,
      }}
      open={open}
      inline={drawer}
      onOpenChange={handleOpenChange}
      switcher={switcher}
    />
  )
}
