import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"

import { LoginPage, type LoginSubmitPayload } from "@/components/auth/login-page"
import type { NavAccessCheck } from "@/components/shell/nav-config"
import { AppShell } from "@/components/shell"
import { TableSkeleton } from "@/components/business/skeletons"
import { navigateTo, normalizePath, usePathname } from "@/components/shell/shell-state"

import { anonymousAccessSource, type AccessSource } from "./access-source"
import { ForbiddenPage, NotFoundPage } from "./error-pages"
import { buildProjectNav, COMPANY_NAV_CONFIG } from "./nav"
import { COMPANY_PAGES, PROJECT_PAGES } from "./page-config"
import { PlaceholderPage } from "./placeholder-page"
import { ProjectPicker } from "./project-picker"
import { isProtectedRoute, matchRoute, type RouteMatch } from "./routes"

export interface AppRouterProps {
  accessSource?: AccessSource
  /** 测试用：指定挂载时的路径（只读一次，与 usePathname 行为一致）。 */
  initialPathname?: string
}

function resolveRedirect(
  match: RouteMatch,
  accessSource: AccessSource,
  pathname: string,
): string | null {
  if (match.kind === "root") {
    const target =
      accessSource.status === "anonymous" ? "/login" : normalizePath(accessSource.landingPath)
    return pathname === target ? null : target
  }
  if (match.kind === "redirect") {
    return pathname === normalizePath(match.to) ? null : match.to
  }
  if (accessSource.status === "anonymous" && isProtectedRoute(match)) {
    return pathname === "/login" ? null : "/login"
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
  initialPathname,
}: AppRouterProps) {
  const pathname = usePathname(initialPathname)
  const match = useMemo(() => matchRoute(pathname), [pathname])
  const [loginError, setLoginError] = useState<string | undefined>()

  useEffect(() => {
    const target = resolveRedirect(match, accessSource, pathname)
    if (target) navigateTo(target)
  }, [match, accessSource, pathname])

  const handleLogin = useCallback(
    async (payload: LoginSubmitPayload) => {
      setLoginError(undefined)
      try {
        await accessSource.login?.(payload)
      } catch (error) {
        const message = error instanceof Error ? error.message : "登录失败（演示）"
        setLoginError(message)
      }
    },
    [accessSource],
  )

  if (match.kind === "login") {
    return <LoginPage onSubmit={handleLogin} submitError={loginError} />
  }

  if (match.kind === "forbidden") {
    return <ForbiddenPage />
  }

  if (match.kind === "not-found") {
    return <NotFoundPage />
  }

  if (match.kind === "root" || match.kind === "redirect") {
    return <RouteBusySkeleton />
  }

  if (accessSource.status === "anonymous") {
    return <RouteBusySkeleton />
  }

  if (match.kind === "projects-list") {
    return (
      <AppShell key="shell-projects-list" nav={{ groups: [] }} canAccess={() => false} title="选择项目（演示）">
        <ProjectPicker projects={accessSource.projects} />
      </AppShell>
    )
  }

  if (match.kind === "company") {
    const companyAccess: NavAccessCheck = (req) => accessSource.companyPermissions().has(req)
    return (
      <AppShell key="shell-company" nav={COMPANY_NAV_CONFIG} canAccess={companyAccess}>
        {renderCompanyPage(match.section, accessSource)}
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
    const subtitle = project ? `测试-项目：${project.name}` : undefined
    return (
      <AppShell
        key={shellKeyForPath(pathname)}
        nav={buildProjectNav(match.pid)}
        canAccess={projectAccess}
      >
        {renderProjectWorkspacePage(match.section, permState, subtitle)}
      </AppShell>
    )
  }

  return <NotFoundPage />
}

function renderCompanyPage(section: string, accessSource: AccessSource): ReactNode {
  const page = COMPANY_PAGES[section]
  if (!page) return <NotFoundPage />
  const perms = accessSource.companyPermissions()
  if (!perms.has(page.requires)) {
    return <ForbiddenPage backPath={accessSource.landingPath} />
  }
  return <PlaceholderPage title={page.title} />
}

function renderProjectWorkspacePage(
  section: string,
  permissions: Set<string>,
  subtitle?: string,
): ReactNode {
  const page = PROJECT_PAGES[section]
  if (!page) return <NotFoundPage />
  if (!permissions.has(page.requires)) {
    return <ForbiddenPage />
  }
  return <PlaceholderPage title={page.title} subtitle={subtitle} />
}