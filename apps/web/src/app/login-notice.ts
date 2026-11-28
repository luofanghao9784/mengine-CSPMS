/** 登录页一次性提示（如改密成功后）在 sessionStorage 中的键名。 */
export const LOGIN_NOTICE_STORAGE_KEY = "mengine:login-notice"

function storageErrorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown"
}

/** 写入登录页提示；存储失败时记录错误名并继续（不阻断登出）。 */
export function persistLoginNotice(message: string): void {
  if (typeof window === "undefined") return
  try {
    window.sessionStorage.setItem(LOGIN_NOTICE_STORAGE_KEY, message)
  } catch (writeError: unknown) {
    console.error("[login-notice] sessionStorage 写入失败", { errorName: storageErrorName(writeError) })
  }
}

/** 读取并清除登录页提示；读取失败时记录错误名并返回 undefined。 */
export function consumeLoginNotice(): string | undefined {
  if (typeof window === "undefined") return undefined
  try {
    const value = window.sessionStorage.getItem(LOGIN_NOTICE_STORAGE_KEY)
    if (value === null || value.length === 0) return undefined
    window.sessionStorage.removeItem(LOGIN_NOTICE_STORAGE_KEY)
    return value
  } catch (readError: unknown) {
    console.error("[login-notice] sessionStorage 读取失败", { errorName: storageErrorName(readError) })
    return undefined
  }
}