import { redactForLog } from "@mengine/shared"

/** 仅供测试断言存储位置，生产逻辑通过本模块 API 访问令牌。 */
export const SESSION_TOKEN_STORAGE_KEY = "mengine-auth-token"

const SESSION_TOKEN_KEY = SESSION_TOKEN_STORAGE_KEY

let memoryToken: string | null = null
/** 每次 setToken / clearToken / 从 session 恢复时递增，用于 401 回调去重。 */
let tokenGeneration = 0

export type TokenStorageFailureKind = "session_read_failed" | "session_write_failed" | "session_remove_failed"

export type TokenReadResult =
  | { readonly ok: true; readonly value: string | null }
  | { readonly ok: false; readonly kind: "session_read_failed" }

export type TokenWriteResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly kind: "session_write_failed" }

export type TokenRemoveResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly kind: "session_remove_failed" }

/** 「记住我」因 session 写入失败而退化为仅内存时，供 UI 提示。 */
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

function readSessionToken(): TokenReadResult {
  try {
    return { ok: true, value: sessionStorage.getItem(SESSION_TOKEN_KEY) }
  } catch (error: unknown) {
    logTokenStorageFailure("read", error)
    return { ok: false, kind: "session_read_failed" }
  }
}

function writeSessionToken(token: string): TokenWriteResult {
  try {
    sessionStorage.setItem(SESSION_TOKEN_KEY, token)
    return { ok: true }
  } catch (error: unknown) {
    logTokenStorageFailure("write", error)
    return { ok: false, kind: "session_write_failed" }
  }
}

function removeSessionToken(): TokenRemoveResult {
  try {
    sessionStorage.removeItem(SESSION_TOKEN_KEY)
    return { ok: true }
  } catch (error: unknown) {
    logTokenStorageFailure("remove", error)
    return { ok: false, kind: "session_remove_failed" }
  }
}

export interface SetTokenOutcome {
  readonly sessionPersisted: boolean
  readonly storageIssue?: TokenStorageFailureKind
}

export interface ClearTokenOutcome {
  readonly sessionCleared: boolean
  readonly storageIssue?: TokenStorageFailureKind
}

/** 模块加载时从 sessionStorage 恢复「记住我」写入的令牌。 */
export function bootstrapTokenFromSession(): void {
  const read = readSessionToken()
  if (!read.ok) {
    return
  }
  if (read.value !== null) {
    memoryToken = read.value
    advanceTokenGeneration()
  }
}

export function getToken(): string | null {
  return memoryToken
}

/**
 * @param remember 为 true 时写入 sessionStorage（关闭浏览器标签即失效）；为 false 时仅内存。
 */
export function setToken(token: string, remember: boolean): SetTokenOutcome {
  clearRememberPersistHint()
  memoryToken = token
  advanceTokenGeneration()

  if (remember) {
    const written = writeSessionToken(token)
    if (!written.ok) {
      rememberPersistHint = {
        kind: "remember_not_persisted",
        message: "无法写入浏览器会话存储，本次仅在内存中保持登录（演示提示）",
      }
      removeSessionToken()
      return { sessionPersisted: false, storageIssue: written.kind }
    }
    return { sessionPersisted: true }
  }

  const removed = removeSessionToken()
  if (!removed.ok) {
    return { sessionPersisted: false, storageIssue: removed.kind }
  }
  return { sessionPersisted: false }
}

export function clearToken(): ClearTokenOutcome {
  memoryToken = null
  advanceTokenGeneration()
  clearRememberPersistHint()
  const removed = removeSessionToken()
  if (!removed.ok) {
    return { sessionCleared: false, storageIssue: removed.kind }
  }
  return { sessionCleared: true }
}

/** 测试与诊断：sessionStorage 中是否有令牌条目（不返回令牌值）。 */
export function hasSessionStoredToken(): boolean {
  const read = readSessionToken()
  if (!read.ok) {
    return false
  }
  return read.value !== null
}

bootstrapTokenFromSession()