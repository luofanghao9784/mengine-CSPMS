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
import { setApiActiveTenantId } from "../api/session-tenant"
import { ApiError, NetworkError } from "../api/errors"
import { clearProjectCache } from "../api/project-access-cache"
import {
  clearRememberPersistHint,
  clearToken,
  getRememberPersistHint,
  getToken,
  setToken,
} from "../api/token-store"
import type { LoginSuccessBody, MeSuccessBody, TenantSummary } from "../api/types"
import type { SessionContextValue, SessionState } from "./types"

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
  /** F-23 注入：401 后跳转登录页。 */
  readonly onRequireLogin?: () => void
}

export function SessionProvider({ children, onRequireLogin }: SessionProviderProps) {
  const [state, setState] = useState<SessionState>({ status: "unknown" })
  const [rememberPersistHint, setRememberPersistHint] = useState(getRememberPersistHint())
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

  useEffect(() => {
    setApiActiveTenantId(currentTenant?.tenantId ?? null)
  }, [currentTenant])

  const refreshMe = useCallback(async () => {
    const result = await apiRequest<MeSuccessBody>("/auth/me")
    if (!result.ok) {
      if (shouldBecomeAnonymous(result.error)) {
        setState({ status: "anonymous" })
        setCurrentTenant(null)
        setApiActiveTenantId(null)
      }
      return
    }
    applyMe(result.data)
  }, [applyMe])

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setState({ status: "anonymous" })
      setCurrentTenant(null)
      setApiActiveTenantId(null)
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
      if (match?.role !== null && match?.role !== undefined) {
        setCurrentTenant(match)
        setApiActiveTenantId(match.tenantId)
      }
    },
    [state],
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
      setToken(result.data.token, remember)
      setRememberPersistHint(getRememberPersistHint())
      const meResult = await apiRequest<MeSuccessBody>("/auth/me")
      if (!meResult.ok) {
        clearToken()
        if (shouldBecomeAnonymous(meResult.error)) {
          setState({ status: "anonymous" })
          setCurrentTenant(null)
          setApiActiveTenantId(null)
        }
        return meResult.error
      }
      applyMe(meResult.data)
      return null
    },
    [applyMe],
  )

  const logout = useCallback(async () => {
    const result =     await apiRequest<undefined>("/auth/logout", { method: "POST" })
    void result
    void clearToken()
    clearProjectCache()
    setState({ status: "anonymous" })
    setCurrentTenant(null)
    setApiActiveTenantId(null)
  }, [])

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
      logout,
      refreshMe,
    }),
    [currentTenant, dismissRememberHint, login, logout, rememberPersistHint, refreshMe, setCurrentTenantId, state],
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