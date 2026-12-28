import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"

import {
  apiRequest,
  setUnauthorizedHandler,
  type UnauthorizedNotification,
} from "../api/client"
import { setApiActiveTenantId } from "../api/session-tenant"
import { ApiError, NetworkError } from "../api/errors"
import { clearProjectCache } from "../api/project-access-cache"
import {
  clearRememberPersistHint,
  clearToken,
  getRememberPersistHint,
  getToken,
  getTokenGeneration,
  hasLocalStoredToken,
  setToken,
} from "../api/token-store"
import type { LoginSuccessBody, MeSuccessBody, TenantSummary } from "../api/types"
import type { SessionContextValue, SessionState } from "./types"
import { rememberedCompany } from "./workspace-preference"

const SessionContext = createContext<SessionContextValue | null>(null)

function pickDefaultTenant(tenants: readonly TenantSummary[]): TenantSummary | null {
  const staff = tenants.find((tenant) => tenant.role !== null && tenant.role !== undefined)
  return staff ?? null
}

function shouldBecomeAnonymous(error: ApiError | NetworkError): boolean {
  return error instanceof ApiError && error.status === 401
}

export interface SessionProviderProps {
  readonly children: ReactNode
  /** F-23 注入：401 后跳转登录页；`hadToken` 区分会话过期与本来未登录。 */
  readonly onRequireLogin?: (notification: UnauthorizedNotification) => void
}

export function SessionProvider({ children, onRequireLogin }: SessionProviderProps) {
  const [state, setState] = useState<SessionState>({ status: "unknown" })
  const [rememberPersistHint, setRememberPersistHint] = useState(getRememberPersistHint())
  const [currentTenant, setCurrentTenant] = useState<TenantSummary | null>(null)
  /**
   * 当前公司与 React state 双写：模块级 `setApiActiveTenantId` 必须在 setState 之前同步完成，
   * 否则子页面的首个 effect 请求会先于 Provider 的 effect 发出，丢掉 `X-Tenant-Id`（M1）。
   */
  const currentTenantRef = useRef<TenantSummary | null>(null)
  const refreshVersion = useRef(0)
  /** 主动退出/改密后退出流程：期间任何 401 都不触发被动过期提示。 */
  const logoutInProgressRef = useRef(false)
  const onRequireLoginRef = useRef(onRequireLogin)

  useEffect(() => {
    onRequireLoginRef.current = onRequireLogin
  }, [onRequireLogin])

  /** 同步更新模块级租户，再提交 React state；所有租户变更入口都必须走这里。 */
  const applyCurrentTenant = useCallback((tenant: TenantSummary | null) => {
    currentTenantRef.current = tenant
    setApiActiveTenantId(tenant?.tenantId ?? null)
    setCurrentTenant(tenant)
  }, [])

  /** 清空会话现场：先同步清租户，再置匿名，确保导航到登录页前已无业务上下文。 */
  const clearSession = useCallback(() => {
    refreshVersion.current += 1
    applyCurrentTenant(null)
    setState({ status: "anonymous" })
  }, [applyCurrentTenant])

  const applyMe = useCallback(
    (me: MeSuccessBody) => {
      const previous = currentTenantRef.current
      const next = me.tenants.find((tenant) => tenant.tenantId === previous?.tenantId && tenant.role)
        ?? rememberedCompany(me)
        ?? pickDefaultTenant(me.tenants)
      applyCurrentTenant(next)
      setState({ status: "authenticated", me })
    },
    [applyCurrentTenant],
  )

  /** 兜底：外部若只改了 state（历史路径），仍在提交后校准模块级租户。 */
  useEffect(() => {
    setApiActiveTenantId(currentTenantRef.current?.tenantId ?? null)
  }, [currentTenant])

  const refreshMe = useCallback(async () => {
    // 打开切换器和保存项目可能重叠，旧请求不能覆盖新数据或已切换的账号。
    const generation = getTokenGeneration()
    const version = ++refreshVersion.current
    const result = await apiRequest<MeSuccessBody>("/auth/me")
    if (version !== refreshVersion.current || generation !== getTokenGeneration()) return
    if (!result.ok) {
      if (shouldBecomeAnonymous(result.error)) {
        clearSession()
      }
      return
    }
    applyMe(result.data)
  }, [applyMe, clearSession])

  useEffect(() => {
    setUnauthorizedHandler((notification) => {
      // 主动退出/改密后退出：401 只说明旧会话已吊销，不能覆盖已写入的一次性提示。
      if (logoutInProgressRef.current) return
      clearSession()
      clearProjectCache()
      onRequireLoginRef.current?.(notification)
    })
    return () => {
      setUnauthorizedHandler(null)
    }
  }, [clearSession])

  useEffect(() => {
    if (getToken() === null) {
      setState({ status: "anonymous" })
      return
    }
    void refreshMe()
  }, [refreshMe])

  const setCurrentTenantId = useCallback(
    (tenantId: string) => {
      if (state.status !== "authenticated") return
      const match = state.me.tenants.find((tenant) => tenant.tenantId === tenantId)
      if (match?.role !== null && match?.role !== undefined) {
        applyCurrentTenant(match)
      }
    },
    [applyCurrentTenant, state],
  )

  /**
   * 把已签发的令牌落到当前存储位置，并用它重新取 `/auth/me`。
   * 登录与强制改密后重新签发共用这段步骤，避免两处各自维护一份。
   */
  const establishSession = useCallback(
    async (token: string, remember: boolean): Promise<ApiError | NetworkError | null> => {
      setToken(token, remember)
      setRememberPersistHint(getRememberPersistHint())
      const meResult = await apiRequest<MeSuccessBody>("/auth/me")
      if (!meResult.ok) {
        clearToken()
        if (shouldBecomeAnonymous(meResult.error)) {
          clearSession()
        }
        return meResult.error
      }
      applyMe(meResult.data)
      return null
    },
    [applyMe, clearSession],
  )

  const login = useCallback(
    async (phone: string, password: string, remember: boolean): Promise<ApiError | NetworkError | null> => {
      const result = await apiRequest<LoginSuccessBody>("/auth/login", {
        method: "POST",
        body: { phone, password, remember },
        skipAuth: true,
      })
      if (!result.ok) {
        return result.error
      }
      return establishSession(result.data.token, remember)
    },
    [establishSession],
  )

  /**
   * F-94：强制改密成功后服务端已吊销旧会话并签发新令牌。
   * 沿用当前令牌的存储位置（记住登录=localStorage，否则 sessionStorage），
   * 清掉旧会话派生的项目访问缓存后重新取 `/auth/me`，让路由直接进入系统。
   */
  const applyIssuedToken = useCallback(
    async (token: string): Promise<ApiError | NetworkError | null> => {
      clearProjectCache()
      return establishSession(token, hasLocalStoredToken())
    },
    [establishSession],
  )

  /**
   * 清本地会话现场并回到未登录：主动登出与改密成功共用。
   * 先同步清租户与令牌，确保后续请求不再携带已吊销的旧令牌。
   */
  const clearLocalSession = useCallback(() => {
    void clearToken()
    clearProjectCache()
    clearSession()
  }, [clearSession])

  const logout = useCallback(async () => {
    logoutInProgressRef.current = true
    try {
      const result = await apiRequest<undefined>("/auth/logout", {
        method: "POST",
        skipUnauthorizedNotification: true,
      })
      void result
    } finally {
      clearLocalSession()
      logoutInProgressRef.current = false
    }
  }, [clearLocalSession])

  /**
   * F-94g：主动改密成功后服务端已吊销全部旧会话。
   * 此时再调 `/auth/logout` 必然 401，会把本次退出卷进登录失败通道；
   * 这里只清本地令牌与会话状态，由调用方展示改密成功提示并回登录页。
   */
  const clearSessionAfterPasswordChange = useCallback(() => {
    clearLocalSession()
  }, [clearLocalSession])

  const dismissRememberHint = useCallback(() => {
    clearRememberPersistHint()
    setRememberPersistHint(null)
  }, [])

  const value = useMemo<SessionContextValue>(
    () => ({
      state,
      rememberPersistHint,
      clearRememberPersistHint: dismissRememberHint,
      currentTenant,
      setCurrentTenantId,
      login,
      applyIssuedToken,
      clearSessionAfterPasswordChange,
      logout,
      refreshMe,
    }),
    [
      applyIssuedToken,
      clearSessionAfterPasswordChange,
      currentTenant,
      dismissRememberHint,
      login,
      logout,
      rememberPersistHint,
      refreshMe,
      setCurrentTenantId,
      state,
    ],
  )

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession(): SessionContextValue {
  const context = useContext(SessionContext)
  if (context === null) {
    throw new Error("useSession 必须在 SessionProvider 内使用")
  }
  return context
}
