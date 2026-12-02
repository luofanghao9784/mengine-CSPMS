import { redactForLog } from "@mengine/shared"

import { ApiError, NetworkError } from "./errors"
import { resolveCompanyApiTenantId } from "./session-tenant"
import { clearToken, getToken, getTokenGeneration } from "./token-store"
import { REQUEST_ID_HEADER, type ApiFailureBody } from "./types"

export type ApiSuccess<T> = { readonly ok: true; readonly data: T }
export type ApiResult<T> = ApiSuccess<T> | { readonly ok: false; readonly error: ApiError | NetworkError }

export interface ApiRequestInit {
  readonly method?: string
  readonly body?: unknown
  readonly tenantId?: string
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
  readonly skipAuth?: boolean
  /**
   * 一次性令牌：只用于本次请求，不写入也不读取 token-store。
   * 登录页「修改密码」用刚登录拿到的临时令牌调改密接口，用完即丢弃。
   */
  readonly authToken?: string
  /**
   * 主动退出/改密后退出：本次请求的 401 不触发全局「会话过期」通知。
   * 仅用于 `/auth/logout`，退出流程由调用方清理令牌与会话，不能被被动过期提示覆盖。
   */
  readonly skipUnauthorizedNotification?: boolean
}

export interface ApiClientOptions {
  readonly baseUrl?: string
  readonly defaultTimeoutMs?: number
}

const DEFAULT_BASE =
  typeof import.meta.env.VITE_API_BASE === "string" && import.meta.env.VITE_API_BASE.length > 0
    ? import.meta.env.VITE_API_BASE
    : "/api"

/** 资料文件上传/下载需要直接 fetch（FormData / blob），复用同一 API 基址。 */
export const API_BASE_URL = DEFAULT_BASE

const DEFAULT_TIMEOUT_MS = 15_000

/** 401 回调附带的现场信息：区分「已登录会话过期」与「本来就没登录」。 */
export interface UnauthorizedNotification {
  /** 401 发生前是否持有令牌。true 表示已登录会话被服务端拒绝（过期/吊销）。 */
  readonly hadToken: boolean
}

let unauthorizedHandler: ((notification: UnauthorizedNotification) => void) | null = null
let unauthorizedNotifiedGeneration: number | null = null

export function setUnauthorizedHandler(
  handler: ((notification: UnauthorizedNotification) => void) | null,
): void {
  unauthorizedHandler = handler
}

function isLoginRequest(path: string, init: ApiRequestInit): boolean {
  const normalized = path.split("?")[0] ?? path
  return normalized === "/auth/login" && (init.method ?? "GET").toUpperCase() === "POST"
}

function handleUnauthorizedForGeneration(tokenGenerationAtRequest: number): void {
  if (unauthorizedNotifiedGeneration === tokenGenerationAtRequest) {
    return
  }
  unauthorizedNotifiedGeneration = tokenGenerationAtRequest
  const hadToken = getToken() !== null
  if (hadToken) {
    clearToken()
  }
  unauthorizedHandler?.({ hadToken })
}

/** 直连 fetch 发请求前记录当前令牌代次；配合 `notifyUnauthorizedForRequest` 使用。 */
export function captureTokenGeneration(): number {
  return getTokenGeneration()
}

/**
 * 直连 fetch（知识库上传/下载/预览等）收到 401 时调用：
 * 旧代次的 401 直接丢弃，不清掉已换新的令牌；同代并发 401 由全局去重只通知一次。
 */
export function notifyUnauthorizedForRequest(tokenGenerationAtRequest: number): void {
  if (getTokenGeneration() !== tokenGenerationAtRequest) {
    return
  }
  handleUnauthorizedForGeneration(tokenGenerationAtRequest)
}

function rejectMissingToken(requestId: string, tokenGenerationAtRequest: number): ApiResult<never> {
  handleUnauthorizedForGeneration(tokenGenerationAtRequest)
  return {
    ok: false,
    error: new ApiError("未登录", {
      code: "UNAUTHENTICATED",
      status: 401,
      requestId,
    }),
  }
}

/** 测试用：重置 401 去重状态。 */
export function resetUnauthorizedNotificationForTests(): void {
  unauthorizedNotifiedGeneration = null
}

function createRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  return `req-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function buildRelativeUrl(baseUrl: string, path: string): string {
  if (/^https?:\/\//i.test(path)) {
    throw new ApiError("禁止使用绝对地址请求 API", {
      code: "INVALID_REQUEST_URL",
      status: 0,
      requestId: createRequestId(),
    })
  }
  const suffix = path.startsWith("/") ? path : `/${path}`
  return `${baseUrl.replace(/\/$/, "")}${suffix}`
}

function mergeAbortSignals(signals: readonly AbortSignal[]): AbortSignal {
  if (signals.length === 1) return signals[0]!
  const controller = new AbortController()
  const onAbort = () => {
    controller.abort()
  }
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort()
      return controller.signal
    }
    signal.addEventListener("abort", onAbort, { once: true })
  }
  return controller.signal
}

function parseRetryAfter(headerValue: string | null): number | undefined {
  if (headerValue === null || headerValue.trim() === "") return undefined
  const seconds = Number.parseInt(headerValue, 10)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds
  const date = Date.parse(headerValue)
  if (!Number.isNaN(date)) {
    const delta = Math.ceil((date - Date.now()) / 1000)
    return delta > 0 ? delta : 0
  }
  return undefined
}

function logClientError(context: Record<string, unknown>): void {
  if (import.meta.env.DEV) {
    console.error("[api-client]", redactForLog(context))
  }
}

export function createApiClient(options: ApiClientOptions = {}) {
  const baseUrl = options.baseUrl ?? DEFAULT_BASE
  const defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS

  async function request<T>(path: string, init: ApiRequestInit = {}): Promise<ApiResult<T>> {
    const method = init.method ?? "GET"
    const timeoutMs = init.timeoutMs ?? defaultTimeoutMs
    const requestId = createRequestId()
    const tokenGenerationAtRequest = getTokenGeneration()

    const token = init.authToken ?? getToken()
    if (!init.skipAuth && token === null) {
      return rejectMissingToken(requestId, tokenGenerationAtRequest) as ApiResult<T>
    }

    let url: string
    try {
      url = buildRelativeUrl(baseUrl, path)
    } catch (error: unknown) {
      if (error instanceof ApiError) {
        return { ok: false, error }
      }
      throw error
    }

    const headers = new Headers({
      Accept: "application/json",
      [REQUEST_ID_HEADER]: requestId,
    })

    if (!init.skipAuth && token !== null) {
      headers.set("Authorization", `Bearer ${token}`)
    }

    const tenantId = resolveCompanyApiTenantId(path, init.tenantId)
    if (tenantId !== undefined) {
      headers.set("X-Tenant-Id", tenantId)
    }

    let body: BodyInit | undefined
    if (init.body !== undefined) {
      headers.set("Content-Type", "application/json")
      body = JSON.stringify(init.body)
    }

    const timeoutController = new AbortController()
    const timeoutId = setTimeout(() => {
      timeoutController.abort()
    }, timeoutMs)

    const signals: AbortSignal[] = [timeoutController.signal]
    if (init.signal) signals.push(init.signal)
    const signal = mergeAbortSignals(signals)

    try {
      const response = await fetch(url, { method, headers, body, signal })
      clearTimeout(timeoutId)

      if (response.status === 204) {
        return { ok: true, data: undefined as T }
      }

      const responseRequestId = response.headers.get(REQUEST_ID_HEADER) ?? requestId

      let payload: unknown = null
      const contentType = response.headers.get("content-type") ?? ""
      if (contentType.includes("application/json")) {
        payload = await response.json()
      } else if (!response.ok) {
        payload = { code: "UNKNOWN", message: response.statusText, requestId: responseRequestId }
      }

      if (!response.ok) {
        const failure = (payload ?? {}) as Partial<ApiFailureBody>
        const code = failure.code ?? "UNKNOWN"
        const message = failure.message ?? "请求失败"
        const retryAfterSeconds =
          response.status === 429 ? parseRetryAfter(response.headers.get("Retry-After")) : undefined

        const apiError = new ApiError(message, {
          code,
          status: response.status,
          requestId: failure.requestId ?? responseRequestId,
          retryAfterSeconds,
        })

        if (
          response.status === 401 &&
          !isLoginRequest(path, init) &&
          !init.skipUnauthorizedNotification
        ) {
          notifyUnauthorizedForRequest(tokenGenerationAtRequest)
        }

        return { ok: false, error: apiError }
      }

      return { ok: true, data: payload as T }
    } catch (cause: unknown) {
      clearTimeout(timeoutId)

      if (init.signal?.aborted && !timeoutController.signal.aborted) {
        return {
          ok: false,
          error: new NetworkError("请求已取消", "aborted"),
        }
      }

      if (timeoutController.signal.aborted) {
        logClientError({ reason: "timeout", path, method, requestId })
        return {
          ok: false,
          error: new NetworkError("请求超时", "timeout"),
        }
      }

      logClientError({ reason: "offline", path, method, requestId, cause })
      return {
        ok: false,
        error: new NetworkError("网络不可用", "offline"),
      }
    }
  }

  return { request }
}

export const defaultApiClient = createApiClient()

export function apiRequest<T>(path: string, init?: ApiRequestInit): Promise<ApiResult<T>> {
  return defaultApiClient.request<T>(path, init)
}