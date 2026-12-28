import { useCallback, useEffect, useMemo, useState } from "react"

import type { LoginSubmitPayload } from "@/components/auth/login-page"
import { usePathname } from "@/components/shell/shell-state"
import {
  ensureProjectAccessLoaded,
  getProjectAccessCache,
} from "@/lib/api/project-access-cache"
import { useSession } from "@/lib/session/session-provider"
import type { SessionContextValue } from "@/lib/session/types"
import { useProjectAccess } from "@/lib/session/use-project-access"
import { canEnterCompany, rememberedCompany, rememberWorkspace } from "@/lib/session/workspace-preference"

import {
  type AccessSource,
  type DemoProject,
  type ProjectPermissionState,
  unknownAccessSource,
} from "./access-source"
import { COMPANY_PAGES } from "./page-config"
import { canViewPlatform, platformRoleOf } from "./platform-roles"
import { matchRoute } from "./routes"
import {
  hasAnyCompanyRole,
  pickPrimaryStaffTenantId,
  type WorkspaceSwitchData,
} from "./workspace-data"

function mapProjects(projects: SessionContextValue["state"]): readonly DemoProject[] {
  if (projects.status !== "authenticated") {
    return []
  }
  return projects.me.projects.map((project) => ({
    id: project.projectId,
    name: project.name,
  }))
}

function companyPermissionsFromSession(session: SessionContextValue): Set<string> {
  if (session.state.status !== "authenticated") {
    return new Set()
  }
  const tenant = session.currentTenant
  if (tenant === null) {
    return new Set()
  }
  return new Set(tenant.permissions)
}

function projectPermissionsFromCache(
  pid: string,
  bump: () => void,
  authenticated: boolean,
): ProjectPermissionState {
  if (!authenticated) {
    return "forbidden"
  }
  const entry = getProjectAccessCache(pid)
  if (entry === undefined) {
    void ensureProjectAccessLoaded(pid).then(bump)
    return "loading"
  }
  if (entry.status === "loading") {
    return "loading"
  }
  if (entry.status === "error") {
    if (entry.code === "UNAUTHENTICATED") {
      // 未认证不是已加载的权限结论：按未加载重新拉取，重新登录后才能恢复正常访问。
      void ensureProjectAccessLoaded(pid).then(bump)
      return "loading"
    }
    return "forbidden"
  }
  return new Set(entry.data.permissions)
}

/**
 * 将 F-22 会话状态适配为 F-30a 的 AccessSource（工厂函数，供测试直接调用）。
 */
export function createSessionAccessSource(
  session: SessionContextValue,
  bumpProjectAccess: () => void,
): AccessSource {
  if (session.state.status === "unknown") {
    return unknownAccessSource
  }

  const authenticated = session.state.status === "authenticated"
  const landingPath = authenticated ? session.state.me.landing.path : "/login"
  const isPlatformAdmin = authenticated ? session.state.me.user.isPlatformAdmin : false
  const mustChangePassword = authenticated ? session.state.me.user.mustChangePassword === true : false

  let workspace: WorkspaceSwitchData | null = null
  if (authenticated) {
    const canSwitch = isPlatformAdmin && session.state.me.tenants.some(canEnterCompany)
    workspace = {
      platformPath: canSwitch ? landingPath : undefined,
      tenants: session.state.me.tenants,
      projects: session.state.me.projects,
      currentTenantId: session.currentTenant?.tenantId ?? null,
      primaryStaffTenantId: pickPrimaryStaffTenantId(session.state.me.tenants),
      hasCompanyRole: hasAnyCompanyRole(session.state.me.tenants),
      setCurrentTenantId: session.setCurrentTenantId,
      refreshProjects: session.refreshMe,
      readProjectPermissions: (pid: string) =>
        projectPermissionsFromCache(pid, bumpProjectAccess, authenticated),
    }
  }

  return {
    status: session.state.status,
    landingPath,
    isPlatformAdmin,
    platformRole: authenticated ? platformRoleOf(session.state.me) : undefined,
    mustChangePassword,
    companyPermissions: () => companyPermissionsFromSession(session),
    projects: mapProjects(session.state),
    projectPermissions: (pid: string) =>
      projectPermissionsFromCache(pid, bumpProjectAccess, authenticated),
    workspace,
    login: async (payload: LoginSubmitPayload) => {
      // 登录已取得当前用户信息，由路由守卫统一处理回跳，避免延迟响应在退出后再次跳转。
      const error = await session.login(payload.phone, payload.password, payload.remember)
      if (error !== null) {
        throw error
      }
    },
  }
}

/** 生产环境：订阅会话与项目 access 缓存，生成实时 AccessSource。 */
export function useSessionAccessSource(): AccessSource {
  const session = useSession()
  const [, bump] = useState(0)
  const bumpProjectAccess = useCallback(() => {
    bump((value) => value + 1)
  }, [])

  const pathname = usePathname()
  const match = useMemo(() => matchRoute(pathname), [pathname])
  const pathnameProjectId = match.kind === "project" ? match.pid : null
  useProjectAccess(pathnameProjectId)

  const source = useMemo(
    () => createSessionAccessSource(session, bumpProjectAccess),
    [session, bumpProjectAccess],
  )
  const { state, currentTenant } = session
  useEffect(() => {
    if (state.status !== "authenticated" || state.me.user.mustChangePassword) return
    const { user, tenants } = state.me
    if (match.kind === "platform" && user.isPlatformAdmin) {
      if (canViewPlatform(source.platformRole, match.section, match.customerId)) {
        rememberWorkspace(user.id, null)
      }
      return
    }
    if (match.kind !== "company" || !currentTenant || !canEnterCompany(currentTenant)) return
    const page = COMPANY_PAGES[match.section]
    if (page && currentTenant.permissions.includes(page.requires) && (user.isPlatformAdmin || tenants.length > 1)) {
      rememberWorkspace(user.id, currentTenant.tenantId)
    }
  }, [state, currentTenant, match, source.platformRole])

  // 只改变默认落点，显式直链和登录回跳仍由路由守卫处理。
  if ((match.kind === "root" || match.kind === "login") && source.workspace?.platformPath &&
      state.status === "authenticated" && currentTenant &&
      rememberedCompany(state.me)?.tenantId === currentTenant.tenantId) {
    return { ...source, landingPath: "/company/overview" }
  }
  return source
}
