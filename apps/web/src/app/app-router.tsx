import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"

import { LoginPage, type LoginSubmitPayload } from "@/components/auth/login-page"
import { ForcedPasswordChangePage } from "@/components/auth/forced-password-change-page"
import { ApprovalsPage } from "@/components/approvals/approvals-page"
import type { ApprovalsApi } from "@/components/approvals/types"
import { ArchivePage } from "@/components/archive/archive-page"
import type { ArchiveApi } from "@/components/archive/types"
import { SearchPage } from "@/components/search/search-page"
import { DailyRecordsPage } from "@/components/daily-records/daily-records-page"
import type { DailyRecordsApi } from "@/components/daily-records/types"
import { EventsPage } from "@/components/events/events-page"
import type { EventsApi } from "@/components/events/types"
import { HazardsPage } from "@/components/hazards/hazards-page"
import type { HazardsApi } from "@/components/hazards/types"
import { LedgerPage } from "@/components/ledgers/ledger-page"
import type { LedgersApi } from "@/components/ledgers/types"
import { KnowledgePage } from "@/components/knowledge/knowledge-page"
import { PartiesPage } from "@/components/company/parties-page"
import { PlatformKnowledgePage } from "@/components/platform/platform-knowledge-page"
import { PlatformAuthorityPage } from "@/components/platform/platform-authority-pages"
import {
  PlatformContractorPage,
  PlatformOwnerPage,
} from "@/components/platform/platform-owner-contractor-pages"
import { PlatformPlaceholderPage } from "@/components/platform/platform-placeholder-page"
import { PlatformTenantAccountsPage } from "@/components/platform/platform-tenant-accounts-page"
import { PlatformUsersPage } from "@/components/platform/platform-users-page"
import type { PlatformUsersApi } from "@/components/platform/platform-users-api"
import {
  PlatformProjectQueuePage,
  PlatformProjectsPage,
} from "@/components/platform/platform-project-approvals-page"
import {
  PlatformPriceStatsPage,
  type PlatformPriceStatsApi,
} from "@/components/platform/platform-price-stats-page"
import {
  PlatformUserStatsPage,
  type PlatformUserStatsApi,
} from "@/components/platform/platform-user-stats-page"
import { ProjectHomePage } from "@/components/project-home/project-home-page"
import type { ProjectHomeApi } from "@/components/project-home/types"
import type { NavAccessCheck } from "@/components/shell/nav-config"
import { AppShell } from "@/components/shell"
import { TableSkeleton } from "@/components/business/skeletons"
import { EmptyState } from "@/components/business/empty-state"
import { CompanyOverviewPage } from "@/components/company/company-overview-page"
import type { CompanyOverviewPageApi } from "@/components/company/company-overview-page"
import { CompanyProjectsPage } from "@/components/company/company-projects-page"
import { CompanyMembersPage } from "@/components/company-members/company-members-page"
import type { CompanyMembersApi } from "@/components/company-members/types"
import { WorkersPage } from "@/components/workers/workers-page"
import { MonthlyReportsPage } from "@/components/monthly-reports/monthly-reports-page"
import type { MonthlyReportsApi } from "@/components/monthly-reports/types"
import { WeeklyReportsPage } from "@/components/weekly-reports/weekly-reports-page"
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
import { buildProjectNav, COMPANY_NAV_CONFIG, PLATFORM_NAV_CONFIG } from "./nav"
import { PLATFORM_PAGES } from "./page-config"
import { COMPANY_PAGES, PROJECT_PAGES } from "./page-config"
import { PlaceholderPage } from "./placeholder-page"
import { ProjectPicker } from "./project-picker"
import { consumeLoginNotice } from "./login-notice"
import { firstReadableProjectPath } from "./project-navigation"
import { isProtectedRoute, matchRoute, projectRootId, type RouteMatch } from "./routes"
import { useWorkspaceChromeParts } from "./workspace-chrome"
import { WorkspaceCommandHost } from "./workspace-command-host"
import { projectsForTenant } from "./workspace-data"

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
  mode: "company" | "project" | "projects-list" | "none",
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

function RouteBusySkeleton() {
  return (
    <div className="p-6" aria-busy="true">
      <TableSkeleton rows={4} columnWidths={[120, 200, 160, 80]} />
    </div>
  )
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

  const workspaceMode: "company" | "project" | "projects-list" | "none" =
    match.kind === "company"
      ? "company"
      : match.kind === "projects-list"
        ? "projects-list"
        : match.kind === "project"
          ? "project"
          : "none"
  const { sidebarHeader, sidebarFooter } = useWorkspaceChromeParts(accessSource, workspaceMode)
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
      return <RouteBusySkeleton />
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
      return <RouteBusySkeleton />
    }
    if (permState === "forbidden") {
      return <ForbiddenPage backPath="/projects" />
    }
    if (projectRootEntry !== null) {
      // 跳转由 AppRouter 的 effect 统一执行，这里只显示骨架。
      return <RouteBusySkeleton />
    }
    return (
      <AppShell
        key={`shell-project-empty:${rootProjectId}`}
        nav={buildProjectNav(rootProjectId)}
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
    return <RouteBusySkeleton />
  }

  if (accessSource.status === "anonymous") {
    return <RouteBusySkeleton />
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
        key="shell-company"
        nav={COMPANY_NAV_CONFIG}
        canAccess={companyAccess}
        pageTitle={COMPANY_PAGES[match.section]?.title}
        roleName={roleName}
        headerActions={headerActions}
        headerSearch={headerSearch}
        sidebarHeader={sidebarHeader}
        sidebarFooter={sidebarFooter}
      >
        {renderCompanyPage(match.section, accessSource, companyMembersApi, companyOverviewApi)}
      </AppShell>
    )
  }

  if (match.kind === "platform") {
    if (!accessSource.isPlatformAdmin) {
      return <ForbiddenPage backPath={accessSource.landingPath} />
    }
    const pageDef = PLATFORM_PAGES[match.section]
    const pageTitle = pageDef?.title ?? "平台"
    return (
      <AppShell
        key="shell-platform"
        nav={PLATFORM_NAV_CONFIG}
        pageTitle={pageTitle}
        roleName={roleName}
        headerActions={headerActions}
        sidebarFooter={sidebarFooter}
      >
        {renderPlatformPage(
          match.section,
          pageTitle,
          platformHomeUsersApi,
          platformHomePricesApi,
          platformUsersApi,
        )}
      </AppShell>
    )
  }

  if (match.kind === "project") {
    const permState = accessSource.projectPermissions(match.pid)
    if (permState === "loading") {
      return <RouteBusySkeleton />
    }
    if (permState === "forbidden") {
      return <ForbiddenPage backPath="/projects" />
    }
    const projectAccess: NavAccessCheck = (req) => permState.has(req)
    const project = accessSource.projects.find((p) => p.id === match.pid)
    const subtitle = project?.name
    return (
      <AppShell
        key={shellKeyForPath(pathname)}
        nav={buildProjectNav(match.pid)}
        canAccess={projectAccess}
        pageTitle={PROJECT_PAGES[match.section]?.title}
        roleName={roleName}
        headerActions={headerActions}
        headerSearch={headerSearch}
        sidebarHeader={sidebarHeader}
        sidebarFooter={sidebarFooter}
      >
        {renderProjectWorkspacePage(
          match.section,
          permState,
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
      </AppShell>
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
): ReactNode {
  if (section === "home/users") {
    return <PlatformUserStatsPage api={usersApi} />
  }
  if (section === "home/prices") {
    return <PlatformPriceStatsPage api={pricesApi} />
  }
  if (section === "company/accounts") {
    return <PlatformTenantAccountsPage />
  }
  if (section === "users") {
    return <PlatformUsersPage api={platformUsersApi} />
  }
  if (section === "knowledge") {
    return <PlatformKnowledgePage />
  }
  if (section === "approvals/new-project") {
    return <PlatformProjectQueuePage queue="new" />
  }
  if (section === "approvals/price-negotiation") {
    return <PlatformProjectQueuePage queue="price" />
  }
  if (section === "approvals/project-close") {
    return <PlatformProjectQueuePage queue="close" />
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
    return <CompanyProjectsPage permissions={perms} />
  }
  if (section === "members") {
    return <CompanyMembersPage canManage={perms.has("company.member.manage")} api={companyMembersApi} />
  }
  if (section === "parties") {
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
        key={tenantId ?? "no-tenant"}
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
  page?: "weekly" | "monthly",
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
  if (section === "approvals") {
    return <ApprovalsPage projectId={pid} permissions={permissions} api={approvalsApi} />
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
  if (section === "records" && page === "monthly") {
    return <MonthlyReportsPage pid={pid} permissions={permissions} api={monthlyReportsApi} />
  }
  if (section === "records") {
    return (
      <DailyRecordsPage
        projectId={pid}
        permissions={permissions}
        api={dailyRecordsApi}
        weatherApi={projectHomeApi}
        projectName={subtitle}
      />
    )
  }
  if (section === "archive") {
    return <ArchivePage projectId={pid} permissions={permissions} api={archiveApi} />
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
