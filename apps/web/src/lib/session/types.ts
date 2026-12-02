import type { ApiError, NetworkError } from "../api/errors"
import type { RememberPersistHint } from "../api/token-store"
import type { MeSuccessBody, TenantSummary } from "../api/types"

export type SessionStatus = "unknown" | "anonymous" | "authenticated"

export interface AuthenticatedSession {
  readonly status: "authenticated"
  readonly me: MeSuccessBody
}

export type SessionState =
  | { readonly status: "unknown" }
  | { readonly status: "anonymous" }
  | AuthenticatedSession

export interface SessionContextValue {
  readonly state: SessionState
  readonly rememberPersistHint: RememberPersistHint | null
  readonly clearRememberPersistHint: () => void
  readonly currentTenant: TenantSummary | null
  readonly setCurrentTenantId: (tenantId: string) => void
  readonly login: (phone: string, password: string, remember: boolean) => Promise<ApiError | NetworkError | null>
  /** F-94：应用强制改密后服务端重新签发的令牌，沿用当前令牌的存储位置并刷新 `/auth/me`。 */
  readonly applyIssuedToken: (token: string) => Promise<ApiError | NetworkError | null>
  readonly logout: () => Promise<void>
  readonly refreshMe: () => Promise<void>
}