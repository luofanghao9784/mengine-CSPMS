/** 仅供测试断言存储位置，生产逻辑通过本模块 API 访问令牌。 */
export const SESSION_TOKEN_STORAGE_KEY = "mengine-auth-token（演示）"

const SESSION_TOKEN_KEY = SESSION_TOKEN_STORAGE_KEY

let memoryToken: string | null = null

function readSessionToken(): string | null {
  try {
    return sessionStorage.getItem(SESSION_TOKEN_KEY)
  } catch {
    return null
  }
}

function writeSessionToken(token: string): void {
  sessionStorage.setItem(SESSION_TOKEN_KEY, token)
}

function removeSessionToken(): void {
  try {
    sessionStorage.removeItem(SESSION_TOKEN_KEY)
  } catch {
    // sessionStorage 不可用时忽略
  }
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