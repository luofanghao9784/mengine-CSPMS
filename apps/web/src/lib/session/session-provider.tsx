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
} from "../api/client"
import type { ApiError, NetworkError } from "../api/errors"
import {
  bindProjectAccessFetcher,
  clearProjectCache,
} from "../api/project-access-cache"
import { clearToken, getToken, setToken } from "../api/token-store"
import type { LoginSuccessBody, MeSuccessBody, ProjectAccessBody, TenantSummary } from "../api/types"
import type { SessionContextValue, SessionState } from "./types"

const SessionContext = createContext<SessionContextValue | null>(null)

function pickDefaultTenant(tenants: readonly TenantSummary[]): TenantSummary | null {
  if (tenants.length === 0) return null
  return tenants[0] ?? null
}

export interface SessionProviderProps {
  readonly children: ReactNode
  /** F-23 注入：401 后跳转登录页。 */
  readonly onRequireLogin?: () => void
}

export function SessionProvider({ children, onRequireLogin }: SessionProviderProps) {
  const [state, setState] = useState<SessionState>({ status: "unknown" })
  const [currentTenant, setCurrentTenant] = useState<TenantSummary | null>(null)
  const onRequireLoginRef = useRef(onRequireLogin)

  useEffect(() => {
    onRequireLoginRef.current = onRequireLogin
  }, [onRequireLogin])

  const applyMe = useCallback((me: MeSuccessBody) => {
    setState({ status: "authenticated", me })
    setCurrentTenant((previous) => {
      if (previous && me.tenants.some((tenant) => tenant.tenantId === previous.tenantId)) {
        return previous
      }
      return pickDefaultTenant(me.tenants)
    })
  }, [])

  const refreshMe = useCallback(async () => {
    const result = await apiRequest<MeSuccessBody>("/auth/me")
    if (!result.ok) {
      setState({ status: "anonymous" })
      setCurrentTenant(null)
      return
    }
    applyMe(result.data)
  }, [applyMe])

  useEffect(() => {
    bindProjectAccessFetcher(async (projectId: string) => {
      const result = await apiRequest<ProjectAccessBody>(`/projects/${projectId}/access`)
      if (!result.ok) {
        throw result.error
      }
      return result.data
    })
  }, [])

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setState({ status: "anonymous" })
      setCurrentTenant(null)
      clearProjectCache()
      onRequireLoginRef.current?.()
    })
    return () => {
      setUnauthorizedHandler(null)
    }
  }, [])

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
      if (match) setCurrentTenant(match)
    },
    [state],
  )

  const login = useCallback(
    async (phone: string, password: string, remember: boolean): Promise<ApiError | NetworkError | null> => {
      const result = await apiRequest<LoginSuccessBody>("/auth/login", {
        method: "POST",
        body: { phone, password },
        skipAuth: true,
      })
      if (!result.ok) {
        return result.error
      }
      setToken(result.data.token, remember)
      const meResult = await apiRequest<MeSuccessBody>("/auth/me")
      if (!meResult.ok) {
        clearToken()
        setState({ status: "anonymous" })
        setCurrentTenant(null)
        return meResult.error
      }
      applyMe(meResult.data)
      return null
    },
    [applyMe],
  )

  const logout = useCallback(async () => {
    await apiRequest<undefined>("/auth/logout", { method: "POST" })
    clearToken()
    clearProjectCache()
    setState({ status: "anonymous" })
    setCurrentTenant(null)
  }, [])

  const value = useMemo<SessionContextValue>(
    () => ({
      state,
      currentTenant,
      setCurrentTenantId,
      login,
      logout,
      refreshMe,
    }),
    [currentTenant, login, logout, refreshMe, setCurrentTenantId, state],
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