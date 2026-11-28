import type { ApiError, NetworkError } from "../api/errors"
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
  readonly currentTenant: TenantSummary | null
  readonly setCurrentTenantId: (tenantId: string) => void
  readonly login: (phone: string, password: string, remember: boolean) => Promise<ApiError | NetworkError | null>
  readonly logout: () => Promise<void>
  readonly refreshMe: () => Promise<void>
}