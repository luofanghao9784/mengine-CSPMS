/** 仅供测试断言存储位置，生产逻辑通过本模块 API 访问令牌。 */
export const SESSION_TOKEN_STORAGE_KEY = "mengine-auth-token（演示）"

const SESSION_TOKEN_KEY = SESSION_TOKEN_STORAGE_KEY

let memoryToken: string | null = null

function canUseSessionStorage(): boolean {
  try {
    const probe = "__mengine_session_probe__"
    sessionStorage.setItem(probe, "1")
    sessionStorage.removeItem(probe)
    return true
  } catch {
    return false
  }
}

function readSessionToken(): string | null {
  if (!canUseSessionStorage()) return null
  return sessionStorage.getItem(SESSION_TOKEN_KEY)
}

function writeSessionToken(token: string): void {
  if (!canUseSessionStorage()) return
  sessionStorage.setItem(SESSION_TOKEN_KEY, token)
}

function removeSessionToken(): void {
  if (!canUseSessionStorage()) return
  sessionStorage.removeItem(SESSION_TOKEN_KEY)
}

/** 模块加载时从 sessionStorage 恢复「记住我」写入的令牌。 */
export function bootstrapTokenFromSession(): void {
  const stored = readSessionToken()
  if (stored !== null) {
    memoryToken = stored
  }
}

export function getToken(): string | null {
  return memoryToken
}

/**
 * @param remember 为 true 时写入 sessionStorage（关闭浏览器标签即失效）；为 false 时仅内存。
 */
export function setToken(token: string, remember: boolean): void {
  memoryToken = token
  if (remember) {
    writeSessionToken(token)
  } else {
    removeSessionToken()
  }
}

export function clearToken(): void {
  memoryToken = null
  removeSessionToken()
}

/** 测试与诊断：读取 sessionStorage 中是否有令牌（不返回令牌值）。 */
export function hasSessionStoredToken(): boolean {
  return readSessionToken() !== null
}

bootstrapTokenFromSession()