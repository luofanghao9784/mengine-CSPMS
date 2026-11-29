import { redactForLog } from "@mengine/shared"

/**
 * 令牌存储（F-32）。
 *
 * - 勾选「记住登录」：令牌写入 `localStorage`，有效期 7 天，关浏览器后再打开仍保持登录；
 * - 不勾选：令牌写入 `sessionStorage`，同一标签页刷新仍保持登录，关闭标签即失效；
 * - `localStorage` 写入失败时退化为 `sessionStorage`；两者都写入失败时才只放内存；
 * - 任何情况下都不存密码；退出登录、改密成功、请求返回 401 时两种存储一起清空。
 */
export const TOKEN_STORAGE_KEY = "mengine-auth-token"
/** 兼容旧引用：令牌在 sessionStorage 里也用同一个键（旧标签页的令牌仍能恢复）。 */
export const SESSION_TOKEN_STORAGE_KEY = TOKEN_STORAGE_KEY
export const LOCAL_TOKEN_STORAGE_KEY = TOKEN_STORAGE_KEY

let memoryToken: string | null = null
/** 每次 setToken / clearToken / 从存储恢复时递增，用于 401 回调去重。 */
let tokenGeneration = 0

export type TokenStorageFailureKind =
  | "local_read_failed"
  | "local_write_failed"
  | "local_remove_failed"
  | "session_read_failed"
  | "session_write_failed"
  | "session_remove_failed"

export type TokenReadResult =
  | { readonly ok: true; readonly value: string | null }
  | { readonly ok: false; readonly kind: TokenStorageFailureKind }

export type TokenWriteResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly kind: TokenStorageFailureKind }

export type TokenRemoveResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly kind: TokenStorageFailureKind }

/** 因浏览器存储写入失败而降低持久化能力（退化为 sessionStorage 或仅内存）时，供 UI 提示。 */
export type RememberPersistHint = {
  readonly kind: "remember_not_persisted"
  readonly message: string
}

let rememberPersistHint: RememberPersistHint | null = null

export function getRememberPersistHint(): RememberPersistHint | null {
  return rememberPersistHint
}

export function clearRememberPersistHint(): void {
  rememberPersistHint = null
}

export function getTokenGeneration(): number {
  return tokenGeneration
}

function advanceTokenGeneration(): void {
  tokenGeneration += 1
}

function logTokenStorageFailure(operation: string, error: unknown): void {
  if (import.meta.env.DEV) {
    console.error("[token-store]", redactForLog({ operation, error }))
  }
}

function readToken(storage: Storage, failureKind: TokenStorageFailureKind): TokenReadResult {
  try {
    return { ok: true, value: storage.getItem(TOKEN_STORAGE_KEY) }
  } catch (error: unknown) {
    logTokenStorageFailure("read", error)
    return { ok: false, kind: failureKind }
  }
}

function writeToken(
  storage: Storage,
  token: string,
  failureKind: TokenStorageFailureKind,
): TokenWriteResult {
  try {
    storage.setItem(TOKEN_STORAGE_KEY, token)
    return { ok: true }
  } catch (error: unknown) {
    logTokenStorageFailure("write", error)
    return { ok: false, kind: failureKind }
  }
}

function removeToken(storage: Storage, failureKind: TokenStorageFailureKind): TokenRemoveResult {
  try {
    storage.removeItem(TOKEN_STORAGE_KEY)
    return { ok: true }
  } catch (error: unknown) {
    logTokenStorageFailure("remove", error)
    return { ok: false, kind: failureKind }
  }
}

function readLocalToken(): TokenReadResult {
  return readToken(localStorage, "local_read_failed")
}

function writeLocalToken(token: string): TokenWriteResult {
  return writeToken(localStorage, token, "local_write_failed")
}

function removeLocalToken(): TokenRemoveResult {
  return removeToken(localStorage, "local_remove_failed")
}

function readSessionToken(): TokenReadResult {
  return readToken(sessionStorage, "session_read_failed")
}

function writeSessionToken(token: string): TokenWriteResult {
  return writeToken(sessionStorage, token, "session_write_failed")
}

function removeSessionToken(): TokenRemoveResult {
  return removeToken(sessionStorage, "session_remove_failed")
}

/** 令牌最终存放的位置：localStorage（记住登录）、sessionStorage（本标签页）或仅内存。 */
export type TokenStorageLocation = "local" | "session" | "memory"

export interface SetTokenOutcome {
  /** 是否写入了浏览器存储（localStorage 或 sessionStorage）；false 表示仅内存。 */
  readonly persisted: boolean
  /** 令牌实际写入的位置。 */
  readonly storage: TokenStorageLocation
  readonly storageIssue?: TokenStorageFailureKind
}

export interface ClearTokenOutcome {
  readonly cleared: boolean
  readonly storageIssue?: TokenStorageFailureKind
}

/**
 * 模块加载时恢复令牌：优先 localStorage（记住登录），其次 sessionStorage（不勾选，本标签页有效）。
 */
export function bootstrapTokenFromStorage(): void {
  const local = readLocalToken()
  if (local.ok && local.value !== null) {
    memoryToken = local.value
    advanceTokenGeneration()
    // 只保留一处令牌：清掉旧版本留在 sessionStorage 里的令牌。
    removeSessionToken()
    return
  }
  const session = readSessionToken()
  if (session.ok && session.value !== null) {
    memoryToken = session.value
    advanceTokenGeneration()
  }
}

/** 兼容旧引用。 */
export const bootstrapTokenFromSession = bootstrapTokenFromStorage

export function getToken(): string | null {
  return memoryToken
}

/**
 * @param remember 为 true 时写入 localStorage（7 天记住登录）；为 false 时写入 sessionStorage
 *   （同一标签页刷新仍有效，关闭标签即失效）。localStorage 写入失败时退化为 sessionStorage。
 */
export function setToken(token: string, remember: boolean): SetTokenOutcome {
  clearRememberPersistHint()
  memoryToken = token
  advanceTokenGeneration()

  if (remember) {
    const local = writeLocalToken(token)
    if (local.ok) {
      // 只保留一处令牌，避免同一浏览器里两份令牌各自过期。
      removeSessionToken()
      return { persisted: true, storage: "local" }
    }

    // localStorage 不可用时退化为 sessionStorage：本次仍能刷新保持登录，但关标签后失效。
    removeLocalToken()
    const session = writeSessionToken(token)
    if (session.ok) {
      rememberPersistHint = {
        kind: "remember_not_persisted",
        message: "无法写入浏览器本地存储，本次在标签页内保持登录，关闭标签后需重新登录",
      }
      return { persisted: true, storage: "session", storageIssue: local.kind }
    }

    removeSessionToken()
    rememberPersistHint = {
      kind: "remember_not_persisted",
      message: "无法写入浏览器存储，本次仅在内存中保持登录",
    }
    return { persisted: false, storage: "memory", storageIssue: session.kind }
  }

  const session = writeSessionToken(token)
  if (!session.ok) {
    removeLocalToken()
    rememberPersistHint = {
      kind: "remember_not_persisted",
      message: "无法写入浏览器存储，本次仅在内存中保持登录",
    }
    return { persisted: false, storage: "memory", storageIssue: session.kind }
  }

  const local = removeLocalToken()
  if (!local.ok) {
    return { persisted: true, storage: "session", storageIssue: local.kind }
  }
  return { persisted: true, storage: "session" }
}

export function clearToken(): ClearTokenOutcome {
  memoryToken = null
  advanceTokenGeneration()
  clearRememberPersistHint()
  const local = removeLocalToken()
  const session = removeSessionToken()
  if (!local.ok) {
    return { cleared: false, storageIssue: local.kind }
  }
  if (!session.ok) {
    return { cleared: false, storageIssue: session.kind }
  }
  return { cleared: true }
}

/** 测试与诊断：sessionStorage 中是否有令牌条目（不返回令牌值）。 */
export function hasSessionStoredToken(): boolean {
  const read = readSessionToken()
  if (!read.ok) {
    return false
  }
  return read.value !== null
}

/** 测试与诊断：localStorage 中是否有令牌条目（不返回令牌值）。 */
export function hasLocalStoredToken(): boolean {
  const read = readLocalToken()
  if (!read.ok) {
    return false
  }
  return read.value !== null
}

bootstrapTokenFromStorage()