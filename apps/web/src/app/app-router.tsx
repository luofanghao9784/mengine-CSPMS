import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"

import { LoginPage, type LoginSubmitPayload } from "@/components/auth/login-page"
import { ForcedPasswordChangePage } from "@/components/auth/forced-password-change-page"
import type { ApprovalsApi } from "@/components/approvals/types"
import type { ArchiveApi } from "@/components/archive/types"
import type { DailyRecordsApi } from "@/components/daily-records/types"
import type { EventsApi } from "@/components/events/types"
import type { HazardsApi } from "@/components/hazards/types"
import type { LedgersApi } from "@/components/ledgers/types"
import { PlatformPlaceholderPage } from "@/components/platform/platform-placeholder-page"
import type { PlatformUsersApi } from "@/components/platform/platform-users-api"
import type { PlatformPriceStatsApi } from "@/components/platform/platform-price-stats-page"
import type { PlatformUserStatsApi } from "@/components/platform/platform-user-stats-page"
import { ProjectWeatherProvider } from "@/components/project-home/project-weather"
import { ProjectTaskBell, ProjectTasksProvider } from "@/components/project-home/project-tasks"
import type { ProjectHomeApi } from "@/components/project-home/types"
import type { NavAccessCheck } from "@/components/shell/nav-config"
import { AppShell } from "@/components/shell"
import { DashboardLoading } from "@/components/business/skeletons"
import { EmptyState } from "@/components/business/empty-state"
import { PlatformAlerts } from "@/components/platform/platform-alerts"
import { CompanyTaskBell } from "@/components/company/company-task-bell"
import type { CompanyOverviewPageApi } from "@/components/company/company-overview-page"
import type { CompanyMembersApi } from "@/components/company-members/types"
import type { MonthlyReportsApi } from "@/components/monthly-reports/types"
import type { WeeklyReportsApi } from "@/components/weekly-reports/types"
import { navigateTo, normalizePath, usePathname } from "@/components/shell/shell-state"
import { ApiError, NetworkError } from "@/lib/api/errors"

import {
  PROJECT_ROLE_DISPLAY_NAMES,
  TENANT_ROLE_DISPLAY_NAMES,
  type ProjectRoleCode,
  type TenantRoleCode,
} from "@mengine/shared"

import { anonymousAccessSource, type AccessSource } from "./access-source"
import { ForbiddenPage, NotFoundPage } from "./error-pages"
import { formatLoginErrorMessage } from "./login-errors"
import { buildLoginPathWithReturnTo, readReturnToFromSearch } from "./return-to"
import { buildProjectNav, COMPANY_NAV_CONFIG, buildPlatformNav } from "./nav"
import { canViewPlatform, platformRoles } from "./platform-roles"
import { ORGANIZATION_SECTIONS, PLATFORM_PAGES } from "./page-config"
import { COMPANY_PAGES, PROJECT_PAGES } from "./page-config"
import { canViewTeam } from "./project-team-access"
import { PlaceholderPage } from "./placeholder-page"
import { ProjectPicker } from "./project-picker"
import { consumeLoginNotice } from "./login-notice"
import { firstReadableProjectPath } from "./project-navigation"
import { isProtectedRoute, matchRoute, projectRootId, type RouteMatch } from "./routes"
import { useWorkspaceChromeParts, type WorkspaceChromeMode } from "./workspace-chrome"
import { WorkspaceCommandHost } from "./workspace-command-host"
import { canCreateCompanyProject, projectsForTenant } from "./workspace-data"

// 路由先校验权限，再加载对应页面。加载时保留外壳与当前导航。
const ApprovalsPage = lazy(async () => ({
  default: (await import("@/components/approvals/approvals-page")).ApprovalsPage,
}))
const ArchivePage = lazy(async () => ({
  default: (await import("@/components/archive/archive-page")).ArchivePage,
}))
const SearchPage = lazy(async () => ({
  default: (await import("@/components/search/search-page")).SearchPage,
}))
const DailyRecordsPage = lazy(async () => ({
  default: (await import("@/components/daily-records/daily-records-page")).DailyRecordsPage,
}))
const EventsPage = lazy(async () => ({
  default: (await import("@/components/events/events-page")).EventsPage,
}))
const HazardsPage = lazy(async () => ({
  default: (await import("@/components/hazards/hazards-page")).HazardsPage,
}))
const LedgerPage = lazy(async () => ({
  default: (await import("@/components/ledgers/ledger-page")).LedgerPage,
}))
const KnowledgePage = lazy(async () => ({
  default: (await import("@/components/knowledge/knowledge-page")).KnowledgePage,
}))
const ProjectHomePage = lazy(async () => ({
  default: (await import("@/components/project-home/project-home-page")).ProjectHomePage,
}))
const ProjectTeamPage = lazy(async () => ({
  default: (await import("@/components/project-team/project-team-page")).ProjectTeamPage,
}))
const MonthlyReportsPage = lazy(async () => ({
  default: (await import("@/components/monthly-reports/monthly-reports-page")).MonthlyReportsPage,
}))
const WeeklyReportsPage = lazy(async () => ({
  default: (await import("@/components/weekly-reports/weekly-reports-page")).WeeklyReportsPage,
}))

const PartiesPage = lazy(async () => ({
  default: (await import("@/components/company/parties-page")).PartiesPage,
}))
const CompanyOverviewPage = lazy(async () => ({
  default: (await import("@/components/company/company-overview-page")).CompanyOverviewPage,
}))
const CompanyProjectsPage = lazy(async () => ({
  default: (await import("@/components/company/company-projects-page")).CompanyProjectsPage,
}))
const CompanyMembersPage = lazy(async () => ({
  default: (await import("@/components/company-members/company-members-page")).CompanyMembersPage,
}))
const WorkersPage = lazy(async () => ({
  default: (await import("@/components/workers/workers-page")).WorkersPage,
}))

const PlatformSystemPage = lazy(async () => ({
  default: (await import("@/components/platform/platform-system-page")).PlatformSystemPage,
}))
const PlatformOverviewPage = lazy(async () => ({
  default: (await import("@/components/platform/platform-overview-page")).PlatformOverviewPage,
}))
const PlatformOrganization = lazy(async () => ({
  default: (await import("@/components/platform/platform-organization")).PlatformOrganization,
}))
const PlatformKnowledgePage = lazy(async () => ({
  default: (await import("@/components/platform/platform-knowledge-page")).PlatformKnowledgePage,
}))
const PlatformAuthorityPage = lazy(async () => ({
  default: (await import("@/components/platform/platform-authority-pages")).PlatformAuthorityPage,
}))
const PlatformContractorPage = lazy(async () => ({
  default: (await import("@/components/platform/platform-owner-contractor-pages")).PlatformContractorPage,
}))
const PlatformOwnerPage = lazy(async () => ({
  default: (await import("@/components/platform/platform-owner-contractor-pages")).PlatformOwnerPage,
}))
const PlatformTenantAccountsPage = lazy(async () => ({
  default: (await import("@/components/platform/platform-tenant-accounts-page")).PlatformTenantAccountsPage,
}))
const PlatformUsersPage = lazy(async () => ({
  default: (await import("@/components/platform/platform-users-page")).PlatformUsersPage,
}))
const PlatformProjectsPage = lazy(async () => ({
  default: (await import("@/components/platform/platform-project-approvals-page")).PlatformProjectsPage,
}))
const PlatformPriceStatsPage = lazy(async () => ({
  default: (await import("@/components/platform/platform-price-stats-page")).PlatformPriceStatsPage,
}))
const PlatformUserStatsPage = lazy(async () => ({
  default: (await import("@/components/platform/platform-user-stats-page")).PlatformUserStatsPage,
}))

export interface AppRouterProps {
  accessSource?: AccessSource
  /** 顶栏右侧插槽（如用户菜单）。 */
  headerActions?: ReactNode
  /** 测试用：指定挂载时的路径（只读一次，与 usePathname 行为一致）。 */
  initialPathname?: string
  /** 公司成员页数据源；测试注入假实现，生产走默认接口适配器。 */
  companyMembersApi?: CompanyMembersApi
  /** 公司首页总览数据源；测试注入假实现，生产走默认接口适配器。 */
  companyOverviewApi?: CompanyOverviewPageApi
  /** 每日记录数据源；测试注入假实现，生产走默认接口适配器。 */
  dailyRecordsApi?: DailyRecordsApi
  /** 监理周报数据源；测试注入假实现，生产走默认接口适配器。 */
  weeklyReportsApi?: WeeklyReportsApi
  /** 监理月报数据源；测试注入假实现，生产走默认接口适配器。 */
  monthlyReportsApi?: MonthlyReportsApi
  /** 总监审批数据源；测试注入假实现，生产走默认接口适配器。 */
  approvalsApi?: ApprovalsApi
  /** 危大管理数据源；测试注入假实现，生产走默认接口适配器。 */
  hazardsApi?: HazardsApi
  /** 资料归档数据源；测试注入假实现，生产走默认接口适配器。 */
  archiveApi?: ArchiveApi
  /** 台账查询数据源；测试注入假实现，生产走默认接口适配器。 */
  ledgerApi?: LedgersApi
  /** 项目首页数据源；测试注入假实现，生产走默认接口适配器。 */
  projectHomeApi?: ProjectHomeApi
  /** 事件提醒数据源；测试注入假实现，生产走默认接口适配器。 */
  eventsApi?: EventsApi
  /** 平台首页用户信息统计数据源；测试注入假实现，生产走默认接口适配器。 */
  platformHomeUsersApi?: PlatformUserStatsApi
  /** 平台首页价格统计数据源；测试注入假实现，生产走默认接口适配器。 */
  platformHomePricesApi?: PlatformPriceStatsApi
  /** 平台「全系统用户管理」数据源；测试注入假实现，生产走默认接口适配器。 */
  platformUsersApi?: PlatformUsersApi
}

/**
 * 顶栏角色徽标：项目页优先取真实项目角色，其余取当前公司的真实角色；
 * 外部联系人等没有角色的情况返回 null，不显示徽标、也不写死任何角色名。
 */
function resolveRoleDisplayName(
  accessSource: AccessSource,
  mode: WorkspaceChromeMode,
  match: RouteMatch,
): string | null {
  const workspace = accessSource.workspace
  if (workspace === null || workspace === undefined) return null

  if (mode === "project" && match.kind === "project") {
    const project = workspace.projects.find((row) => row.projectId === match.pid)
    if (project?.role !== null && project?.role !== undefined) {
      return PROJECT_ROLE_DISPLAY_NAMES[project.role as ProjectRoleCode] ?? null
    }
  }

  const tenant = workspace.tenants.find((row) => row.tenantId === workspace.currentTenantId)
  if (tenant?.role === null || tenant?.role === undefined) return null
  return TENANT_ROLE_DISPLAY_NAMES[tenant.role as TenantRoleCode] ?? null
}

function readBrowserLocation(): string {
  if (typeof window === "undefined") return "/"
  return `${window.location.pathname}${window.location.search}`
}

function locationMatches(target: string): boolean {
  return readBrowserLocation() === target
}

function anonymousGuardTarget(match: RouteMatch, pathname: string): string | null {
  if (match.kind === "root") return buildLoginPathWithReturnTo("/")
  if (match.kind === "redirect") {
    let current: RouteMatch = matchRoute(match.to)
    while (current.kind === "redirect") {
      current = matchRoute(current.to)
    }
    if (isProtectedRoute(current)) {
      // 项目根路径的 redirect 目标是 `/home`，但 returnTo 不能写死成首页：
      // 根路径要留给渲染层按有效权限选第一个可读入口，否则无首页权账号登录后会先撞 403。
      if (projectRootId(pathname) !== null) {
        return buildLoginPathWithReturnTo(normalizePath(pathname))
      }
      return buildLoginPathWithReturnTo(match.to)
    }
    return null
  }
  if (isProtectedRoute(match)) return buildLoginPathWithReturnTo(pathname)
  return null
}

function resolveRedirect(
  match: RouteMatch,
  accessSource: AccessSource,
  pathname: string,
): { to: string; replace: boolean } | null {
  const normalized = normalizePath(pathname)

  if (accessSource.status === "authenticated" && match.kind === "login") {
    const returnTo = readReturnToFromSearch(
      typeof window === "undefined" ? "" : window.location.search,
    )
    const landing = normalizePath(accessSource.landingPath)
    const targetPath = returnTo ?? landing
    return locationMatches(targetPath) ? null : { to: targetPath, replace: true }
  }

  if (accessSource.status === "unknown") {
    return null
  }

  if (accessSource.status === "anonymous") {
    if (match.kind === "not-found" && pathname.startsWith("/projects/")) {
      const target = buildLoginPathWithReturnTo(pathname)
      return locationMatches(target) ? null : { to: target, replace: true }
    }
    const guard = anonymousGuardTarget(match, pathname)
    if (guard) {
      return locationMatches(guard) ? null : { to: guard, replace: true }
    }
    return null
  }

  // 项目根路径不能无条件去 `/home`：由渲染层按有效权限选第一个可读入口，
  // 并避免先被这里重定向到 home 再撞 403（会造成来回跳转）。
  if (projectRootId(pathname) !== null) {
    return null
  }

  if (match.kind === "platform" && match.section === "home/users" && accessSource.isPlatformAdmin
    && !canViewPlatform(accessSource.platformRole, match.section)) {
    return { to: accessSource.landingPath, replace: true }
  }
  if (match.kind === "root") {
    const landing = normalizePath(accessSource.landingPath)
    return normalized === landing ? null : { to: landing, replace: true }
  }

  if (match.kind === "redirect") {
    const to = normalizePath(match.to)
    return normalized === to ? null : { to: match.to, replace: true }
  }

  return null
}

function shellKeyForPath(pathname: string): string {
  if (pathname.startsWith("/company")) return "company"
  const project = pathname.match(/^\/projects\/([^/]+)/u)
  if (project) return `project:${project[1]}`
  return "none"
}

export function AppRouter({
  accessSource = anonymousAccessSource,
  headerActions,
  initialPathname,
  companyMembersApi,
  companyOverviewApi,
  dailyRecordsApi,
  weeklyReportsApi,
  monthlyReportsApi,
  approvalsApi,
  hazardsApi,
  archiveApi,
  ledgerApi,
  projectHomeApi,
  eventsApi,
  platformHomeUsersApi,
  platformHomePricesApi,
  platformUsersApi,
}: AppRouterProps) {
  const pathname = usePathname(initialPathname)
  const match = useMemo(() => matchRoute(pathname), [pathname])
  const routeFallback = <DashboardLoading />

  const workspaceMode: WorkspaceChromeMode =
    match.kind === "company" || match.kind === "project" || match.kind === "projects-list" || match.kind === "platform"
      ? match.kind
      : "none"
  const { sidebarHeader, sidebarFooter } = useWorkspaceChromeParts(
    accessSource, workspaceMode, match.kind === "project" ? match.pid : null,
  )
  const roleName = useMemo(
    () => resolveRoleDisplayName(accessSource, workspaceMode, match),
    [accessSource, workspaceMode, match],
  )

  // 项目根路径 `/projects/<pid>`：渲染层按有效权限解析首个可读入口。
  // 跳转放在 AppRouter 的 effect 里，避免子组件 effect 早于路径监听注册而丢失导航事件。
  const projectRoot = projectRootId(pathname)
  const projectRootPermissions =
    projectRoot !== null &&
    match.kind === "redirect" &&
    accessSource.status === "authenticated" &&
    accessSource.mustChangePassword !== true
      ? accessSource.projectPermissions(projectRoot)
      : null
  const projectRootEntry =
    projectRootPermissions instanceof Set
      ? firstReadableProjectPath(projectRoot ?? "", projectRootPermissions)
      : null

  const headerSearch =
    accessSource.status === "authenticated" ? <WorkspaceCommandHost accessSource={accessSource} /> : undefined
  const [loginError, setLoginError] = useState<string | undefined>()
  const [loginNotice, setLoginNotice] = useState<string | undefined>()
  const [loginSubmitting, setLoginSubmitting] = useState(false)
  const loginInFlight = useRef(false)

  useEffect(() => {
    const target = resolveRedirect(match, accessSource, pathname)
    if (target) navigateTo(target.to, { replace: target.replace })
  }, [match, accessSource, pathname])

  useEffect(() => {
    if (projectRootEntry !== null) {
      navigateTo(projectRootEntry, { replace: true })
    }
  }, [projectRootEntry])

  useEffect(() => {
    if (match.kind !== "login") return
    const notice = consumeLoginNotice()
    if (notice !== undefined) {
      // 一次性提示（改密成功 / 会话过期）走普通提示位；清掉可能残留的登录失败文案，
      // 避免错误位盖住提示，导致「重置密码」的固定指引也显示不出来。
      setLoginError(undefined)
      setLoginNotice(notice)
    }
  }, [match.kind, pathname])

  const handleLogin = useCallback(
    async (payload: LoginSubmitPayload) => {
      if (loginInFlight.current) return
      loginInFlight.current = true
      setLoginSubmitting(true)
      setLoginError(undefined)
      setLoginNotice(undefined)
      try {
        await accessSource.login?.(payload)
      } catch (error) {
        if (error instanceof ApiError || error instanceof NetworkError) {
          setLoginError(formatLoginErrorMessage(error))
        } else if (error instanceof Error) {
          setLoginError(error.message)
        } else {
          setLoginError("登录失败，请稍后再试")
        }
      } finally {
        loginInFlight.current = false
        setLoginSubmitting(false)
      }
    },
    [accessSource],
  )

  // 强制改密优先于登录落点与 returnTo：已认证但尚未改密时，登录页/业务页都先让位。
  if (accessSource.status === "authenticated" && accessSource.mustChangePassword === true) {
    return <ForcedPasswordChangePage />
  }

  if (match.kind === "login") {
    return (
      <LoginPage
        onSubmit={handleLogin}
        submitting={loginSubmitting}
        submitError={loginError}
        notice={loginNotice}
      />
    )
  }

  if (match.kind === "forbidden") {
    return <ForbiddenPage />
  }

  if (match.kind === "not-found") {
    return <NotFoundPage />
  }

  if (accessSource.status === "unknown") {
    if (match.kind === "root" || match.kind === "redirect" || isProtectedRoute(match)) {
      return routeFallback
    }
  }

  const rootProjectId = projectRoot
  if (
    rootProjectId !== null &&
    match.kind === "redirect" &&
    accessSource.status === "authenticated"
  ) {
    const permState = projectRootPermissions
    if (permState === null || permState === "loading") {
      return routeFallback
    }
    if (permState === "forbidden") {
      return <ForbiddenPage backPath="/projects" />
    }
    if (projectRootEntry !== null) {
      // 跳转由 AppRouter 的 effect 统一执行，这里仅显示加载标志。
      return routeFallback
    }
    return (
      <AppShell
        key={`shell-project-empty:${rootProjectId}`}
        nav={buildProjectNav(rootProjectId, canViewTeam(accessSource.workspace, rootProjectId))}
        canAccess={(req) => permState.has(req)}
        pageTitle="项目"
        roleName={roleName}
        headerActions={headerActions}
        headerSearch={headerSearch}
        sidebarHeader={sidebarHeader}
        sidebarFooter={sidebarFooter}
      >
        <EmptyState
          title="暂无可访问的内容"
          description="当前账号在该项目暂无可访问的菜单，请联系管理员。"
          actionLabel="返回项目选择"
          onAction={() => navigateTo("/projects")}
        />
      </AppShell>
    )
  }

  if (match.kind === "root" || match.kind === "redirect") {
    return routeFallback
  }

  if (accessSource.status === "anonymous") {
    return routeFallback
  }

  if (match.kind === "projects-list") {
    return (
      <AppShell
        key="shell-projects-list"
        nav={{ groups: [] }}
        canAccess={() => false}
        pageTitle="选择项目"
        roleName={roleName}
        headerActions={headerActions}
        headerSearch={headerSearch}
        sidebarHeader={sidebarHeader}
        sidebarFooter={sidebarFooter}
      >
        <ProjectPicker
          projects={accessSource.projects}
          pathname="/projects"
          readProjectPermissions={(pid) => accessSource.projectPermissions(pid)}
        />
      </AppShell>
    )
  }

  if (match.kind === "company") {
    const companyAccess: NavAccessCheck = (req) => accessSource.companyPermissions().has(req)
    return (
      <AppShell
        key={`shell-company:${accessSource.workspace?.currentTenantId}:${roleName}`}
        nav={COMPANY_NAV_CONFIG}
        notifications={companyAccess("company.project.manage")
          ? <CompanyTaskBell key={accessSource.workspace?.currentTenantId} />
          : undefined}
        canAccess={companyAccess}
        pageTitle={COMPANY_PAGES[match.section]?.title}
        roleName={roleName}
        headerActions={headerActions}
        headerSearch={headerSearch}
        sidebarHeader={sidebarHeader}
        sidebarFooter={sidebarFooter}
      >
        <Suspense fallback={routeFallback}>
          {renderCompanyPage(match.section, accessSource, companyMembersApi, companyOverviewApi)}
        </Suspense>
      </AppShell>
    )
  }

  if (match.kind === "platform") {
    const role = accessSource.platformRole
    if (!accessSource.isPlatformAdmin || !canViewPlatform(role, match.section, match.customerId)) {
      return <ForbiddenPage backPath={accessSource.landingPath} />
    }
    const pageDef = PLATFORM_PAGES[match.section]
    const organization = ORGANIZATION_SECTIONS.some((item) => item.value === match.section)
    const legacyPath = organization && !pathname.startsWith("/platform/users") ? pathname : undefined
    const pageTitle = organization ? "用户与组织" : pageDef?.title ?? "平台"
    const page = match.section === "system"
      ? <PlatformSystemPage admin={role === "admin"} />
      : renderPlatformPage(match.section, pageTitle, platformHomeUsersApi, platformHomePricesApi, platformUsersApi, match.customerId)
    return (
      <AppShell
        key="shell-platform"
        nav={buildPlatformNav(legacyPath, role)}
        notifications={match.section !== "system" && (role === "admin" || role === "maintenance") && <PlatformAlerts />}
        pageTitle={pageTitle}
        roleName={role ? platformRoles[role] : roleName}
        headerActions={headerActions}
        sidebarHeader={sidebarHeader}
      >
        <Suspense fallback={routeFallback}>
          {organization ? <PlatformOrganization section={match.section}>{page}</PlatformOrganization> : page}
        </Suspense>
      </AppShell>
    )
  }

  if (match.kind === "project") {
    const permState = accessSource.projectPermissions(match.pid)
    if (permState === "loading") {
      return routeFallback
    }
    if (permState === "forbidden") {
      return <ForbiddenPage backPath="/projects" />
    }
    const showTeam = canViewTeam(accessSource.workspace, match.pid)
    if (match.section === "team" && !showTeam) return <ForbiddenPage backPath="/projects" />
    const project = accessSource.projects.find((p) => p.id === match.pid)
    const subtitle = project?.name
    const initialStatus = accessSource.workspace?.projects.find((item) => item.projectId === match.pid)?.status
    const renderProject = (projectStatus = initialStatus) => {
      const projectLocked = projectStatus !== undefined
        && projectStatus !== "in_progress"
        && projectStatus !== "closing"
      const recordsLocked = projectLocked && (match.section === "records" || match.section === "approvals")
      const pagePermissions = new Set(permState)
      if (projectLocked) {
        pagePermissions.delete("project.archive.upload")
        pagePermissions.delete("project.hazard.manage")
        pagePermissions.delete("project.event.manage")
        pagePermissions.delete("project.record.create")
        pagePermissions.delete("project.record.update_own")
        pagePermissions.delete("project.record.update_any")
        pagePermissions.delete("project.approval.decide")
      }
      const shell = (
        <AppShell
          key={`${shellKeyForPath(pathname)}:${roleName}:${projectLocked}`}
          nav={buildProjectNav(match.pid, showTeam)}
          canAccess={(req) => pagePermissions.has(req)}
          pageTitle={match.page === "weekly" ? "监理周报" : match.page === "periodic" ? "监理期报" : match.page === "monthly" ? "监理月报" : PROJECT_PAGES[match.section]?.title}
          roleName={roleName}
          notifications={permState.has("project.home.view") ? <ProjectTaskBell /> : undefined}
          headerActions={headerActions}
          headerSearch={headerSearch}
          sidebarHeader={sidebarHeader}
          sidebarFooter={sidebarFooter}
        >
          {recordsLocked && permState.has(match.section === "records" ? "project.record.view" : "project.approval.view") ? (
            <p className="mb-4 rounded-lg bg-muted px-4 py-3 ly-body">
              当前项目仅可查阅记录。进行中或结束申请中的项目可以填报和审批。
            </p>
          ) : null}
          {/* 读写状态切换时关闭旧操作窗口，重新读取首页等页面的可编辑字段。 */}
          <Suspense fallback={routeFallback} key={projectLocked ? "readonly" : "editable"}>
            {renderProjectWorkspacePage(
              match.section,
              pagePermissions,
              match.pid,
              subtitle,
              match.page,
              dailyRecordsApi,
              weeklyReportsApi,
              monthlyReportsApi,
              approvalsApi,
              hazardsApi,
              archiveApi,
              ledgerApi,
              projectHomeApi,
              eventsApi,
            )}
          </Suspense>
        </AppShell>
      )
      return (
        <ProjectWeatherProvider
          projectId={match.pid}
          enabled={pagePermissions.has("project.record.create")}
          api={projectHomeApi}
        >
          {shell}
        </ProjectWeatherProvider>
      )
    }
    return (
      <ProjectTasksProvider key={match.pid} projectId={match.pid} enabled={permState.has("project.home.view")}>
        {renderProject}
      </ProjectTasksProvider>
    )
  }

  return <NotFoundPage />
}

/**
 * F-87：平台分支只按 section 替换已实现的统计页，其余 section 继续走占位页。
 * F-92：知识库 section 渲染平台知识管理库。
 * F-91-7：全系统用户管理 section 渲染平台用户页。
 * F-90-6：建设单位/施工单位账号 section 渲染复用参建单位组件的平台页。
 * 平台门闸在调用前已校验 `accessSource.isPlatformAdmin`。
 */
function renderPlatformPage(
  section: string,
  title: string,
  usersApi?: PlatformUserStatsApi,
  pricesApi?: PlatformPriceStatsApi,
  platformUsersApi?: PlatformUsersApi,
  customerId?: string,
): ReactNode {
  if (section === "home/users") {
    return <PlatformOverviewPage />
  }
  if (section === "users/stats") {
    return <PlatformUserStatsPage api={usersApi} />
  }
  if (section === "home/prices") {
    return <PlatformPriceStatsPage api={pricesApi} />
  }
  if (section === "company/accounts") {
    return <PlatformTenantAccountsPage customerId={customerId} />
  }
  if (section === "users") {
    return <PlatformUsersPage api={platformUsersApi} />
  }
  if (section === "knowledge") {
    return <PlatformKnowledgePage />
  }
  if (section === "projects") {
    return <PlatformProjectsPage />
  }
  if (section === "authority/province") {
    return <PlatformAuthorityPage level={1} />
  }
  if (section === "authority/city") {
    return <PlatformAuthorityPage level={2} />
  }
  if (section === "authority/district") {
    return <PlatformAuthorityPage level={3} />
  }
  // PC-73 ⑤：菜单名与路径交叉——建设单位账号设置挂在 construction，施工挂在 build。
  if (section === "construction/accounts") {
    return <PlatformOwnerPage />
  }
  if (section === "build/accounts") {
    return <PlatformContractorPage />
  }
  // 其余平台分区仍由 F-86 占位页承接，等 F-87/F-88/F-90～F-92 逐个替换。
  return <PlatformPlaceholderPage title={title} />
}

function renderCompanyPage(
  section: string,
  accessSource: AccessSource,
  companyMembersApi?: CompanyMembersApi,
  companyOverviewApi?: CompanyOverviewPageApi,
): ReactNode {
  const page = COMPANY_PAGES[section]
  if (!page) return <NotFoundPage />
  const perms = accessSource.companyPermissions()
  if (!perms.has(page.requires)) {
    return <ForbiddenPage backPath={accessSource.landingPath} />
  }
  if (section === "overview") {
    const tenantId = accessSource.workspace?.currentTenantId ?? null
    return (
      <CompanyOverviewPage
        key={tenantId ?? "no-tenant"}
        tenantId={tenantId}
        api={companyOverviewApi}
        permissions={perms}
      />
    )
  }
  if (section === "projects") {
    return (
      <CompanyProjectsPage
        key={accessSource.workspace?.currentTenantId}
        permissions={perms}
        canCreate={canCreateCompanyProject(accessSource.workspace, perms)}
        workspace={accessSource.workspace}
      />
    )
  }
  if (section === "members") {
    return <CompanyMembersPage canManage={perms.has("company.member.manage")} api={companyMembersApi} />
  }
  if (section === "parties" || section === "authority" || section === "owner" || section === "contractor") {
    const tenantId = accessSource.workspace?.currentTenantId ?? null
    // 参建单位页的项目候选只含当前公司项目：accessSource.projects 是账号在所有公司的
    // 可见项目（映射时已丢 tenantId），直接下发会把别家公司项目名暴露给当前公司表单。
    // showClosed 取 true，与公司项目页默认「全部状态」、施工人员页直接使用全量项目一致。
    const projects =
      tenantId === null
        ? []
        : projectsForTenant(accessSource.workspace?.projects ?? [], tenantId, true).map(
            (project) => ({ id: project.projectId, name: project.name }),
          )
    return (
      <PartiesPage
        key={`${tenantId}-${section}`}
        companyType={section === "parties" ? undefined : section}
        permissions={perms}
        projects={projects}
      />
    )
  }
  if (section === "workers") {
    return <WorkersPage permissions={perms} projects={accessSource.projects} />
  }
  if (section === "knowledge") {
    return <KnowledgePage mode="company" permissions={perms} />
  }
  return <PlaceholderPage title={page.title} />
}

function renderProjectWorkspacePage(
  section: string,
  permissions: Set<string>,
  pid: string,
  subtitle?: string,
  page?: "weekly" | "monthly" | "periodic",
  dailyRecordsApi?: DailyRecordsApi,
  weeklyReportsApi?: WeeklyReportsApi,
  monthlyReportsApi?: MonthlyReportsApi,
  approvalsApi?: ApprovalsApi,
  hazardsApi?: HazardsApi,
  archiveApi?: ArchiveApi,
  ledgerApi?: LedgersApi,
  projectHomeApi?: ProjectHomeApi,
  eventsApi?: EventsApi,
): ReactNode {
  const pageDef = PROJECT_PAGES[section]
  if (!pageDef) return <NotFoundPage />
  if (!permissions.has(pageDef.requires)) {
    const entryPath = firstReadableProjectPath(pid, permissions)
    const currentPath = `/projects/${pid}/${section}`
    // 返回目标必须是另一个可读页；若解析结果异常地等于当前无权页，退回项目选择，保证不循环。
    const backPath = entryPath !== null && entryPath !== currentPath ? entryPath : "/projects"
    return <ForbiddenPage backPath={backPath} />
  }
  if (section === "home") {
    return <ProjectHomePage projectId={pid} permissions={permissions} api={projectHomeApi} />
  }
  if (section === "team") {
    return <ProjectTeamPage key={pid} projectId={pid} />
  }
  if (section === "approvals") {
    return <ApprovalsPage key={pid} projectId={pid} projectName={subtitle} permissions={permissions} api={approvalsApi} />
  }
  if (section === "hazards") {
    return <HazardsPage projectId={pid} permissions={permissions} api={hazardsApi} />
  }
  if (section === "events") {
    return <EventsPage projectId={pid} permissions={permissions} api={eventsApi} />
  }
  if (section === "records" && page === "weekly") {
    return <WeeklyReportsPage pid={pid} permissions={permissions} api={weeklyReportsApi} />
  }
  if (section === "records" && (page === "monthly" || page === "periodic")) {
    return <MonthlyReportsPage key={page} periodic={page === "periodic"} pid={pid} permissions={permissions} api={monthlyReportsApi} />
  }
  if (section === "records") {
    return (
      <DailyRecordsPage
        key={pid}
        projectId={pid}
        permissions={permissions}
        api={dailyRecordsApi}
        projectName={subtitle}
      />
    )
  }
  if (section === "archive") {
    return (
      <ArchivePage
        key={`${pid}-${section}`}
        projectId={pid}
        permissions={permissions}
        api={archiveApi}
      />
    )
  }
  if (section === "ledger") {
    return (
      <LedgerPage
        projectId={pid}
        permissions={permissions}
        api={ledgerApi}
        archiveApi={archiveApi}
      />
    )
  }
  if (section === "search") {
    return <SearchPage projectId={pid} permissions={permissions} />
  }
  if (section === "standards") {
    return <KnowledgePage mode="project" projectId={pid} permissions={permissions} />
  }
  return <PlaceholderPage title={pageDef.title} subtitle={subtitle} />
}
