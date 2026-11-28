import { normalizePath } from "@/components/shell/shell-state"

const RETURN_TO_MAX_LENGTH = 512

/** 判断站内相对路径是否可作为登录后返回地址。 */
export function isSafeReturnToPath(path: string): boolean {
  if (path.length === 0 || path.length > RETURN_TO_MAX_LENGTH) {
    return false
  }
  if (!path.startsWith("/")) {
    return false
  }
  if (path.startsWith("//") || path.startsWith("/\\")) {
    return false
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(path)) {
    return false
  }
  return true
}

export function sanitizeReturnToPath(path: string): string | null {
  if (!isSafeReturnToPath(path)) {
    return null
  }
  return normalizePath(path)
}

export function readReturnToFromSearch(search: string): string | null {
  const rawSearch = search.startsWith("?") ? search.slice(1) : search
  if (rawSearch.length === 0) {
    return null
  }
  const value = new URLSearchParams(rawSearch).get("returnTo")
  if (value === null || value.length === 0) {
    return null
  }
  return sanitizeReturnToPath(value)
}

export function buildLoginPathWithReturnTo(pathname: string): string {
  const safe = sanitizeReturnToPath(pathname)
  if (safe === null) {
    return "/login"
  }
  return `/login?returnTo=${encodeURIComponent(safe)}`
}