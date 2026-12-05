import { useCallback, useMemo, useState } from "react"

import type { LoginSubmitPayload } from "@/components/auth/login-page"
import { usePathname } from "@/components/shell/shell-state"
import { apiRequest } from "@/lib/api/client"
import {
  ensureProjectAccessLoaded,
  getProjectAccessCache,
} from "@/lib/api/project-access-cache"
import type { MeSuccessBody } from "@/lib/api/types"
import { useSession } from "@/lib/session/session-provider"
import type { SessionContextValue } from "@/lib/session/types"
import { useProjectAccess } from "@/lib/session/use-project-access"

import {
  type AccessSource,
  type DemoProject,
  type ProjectPermissionState,
  unknownAccessSource,
} from "./access-source"
import { readReturnToFromSearch } from "./return-to"
import { matchRoute } from "./routes"
import {
  hasAnyCompanyRole,
  pickPrimaryStaffTenantId,
  type WorkspaceSwitchData,
} from "./workspace-data"

export interface SessionAccessCallbacks {
  /** 登录后的最终落点：优先登录页 URL 里的 returnTo，否则为服务端给的 landing。 */
  readonly onLoginSuccess: (targetPath: string) => void
}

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
  callbacks: SessionAccessCallbacks,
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
    workspace = {
      tenants: session.state.me.tenants,
      projects: session.state.me.projects,
      currentTenantId: session.currentTenant?.tenantId ?? null,
      primaryStaffTenantId: pickPrimaryStaffTenantId(session.state.me.tenants),
      hasCompanyRole: hasAnyCompanyRole(session.state.me.tenants),
      setCurrentTenantId: session.setCurrentTenantId,
      readProjectPermissions: (pid: string) =>
        projectPermissionsFromCache(pid, bumpProjectAccess, authenticated),
    }
  }

  return {
    status: session.state.status,
    landingPath,
    isPlatformAdmin,
    mustChangePassword,
    companyPermissions: () => companyPermissionsFromSession(session),
    projects: mapProjects(session.state),
    projectPermissions: (pid: string) =>
      projectPermissionsFromCache(pid, bumpProjectAccess, authenticated),
    workspace,
    login: async (payload: LoginSubmitPayload) => {
      // 在会话状态提交前固定 returnTo：登录成功后路由守卫可能先把 URL 改成目标页，
      // 再读 window.location.search 就会丢掉 returnTo，退回默认落点。
      const returnTo = readReturnToFromSearch(window.location.search)
      const error = await session.login(payload.phone, payload.password, payload.remember)
      if (error !== null) {
        throw error
      }
      await session.refreshMe()
      const meResult = await apiRequest<MeSuccessBody>("/auth/me")
      if (!meResult.ok) {
        throw meResult.error
      }
      callbacks.onLoginSuccess(returnTo ?? meResult.data.landing.path)
    },
  }
}

/** 生产环境：订阅会话与项目 access 缓存，生成实时 AccessSource。 */
export function useSessionAccessSource(callbacks: SessionAccessCallbacks): AccessSource {
  const session = useSession()
  const [, bump] = useState(0)
  const bumpProjectAccess = useCallback(() => {
    bump((value) => value + 1)
  }, [])

  const pathname = usePathname()
  const match = matchRoute(pathname)
  const pathnameProjectId = match.kind === "project" ? match.pid : null
  useProjectAccess(pathnameProjectId)

  return useMemo(
    () => createSessionAccessSource(session, bumpProjectAccess, callbacks),
    [session, bumpProjectAccess, callbacks],
  )
}