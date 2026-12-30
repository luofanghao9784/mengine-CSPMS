import { normalizePath } from "@/components/shell/shell-state"

import { ORGANIZATION_SECTIONS, PLATFORM_PAGES } from "./page-config"

/** 项目 ID 允许小写字母、数字与连字符，长度 3–48。 */
export const PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/u

const COMPANY_SECTIONS = new Set([
  "overview",
  "projects",
  "members",
  "parties",
  "authority",
  "owner",
  "contractor",
  "workers",
  "knowledge",
])

const PROJECT_SECTIONS = new Set([
  "home",
  "team",
  "records",
  "approvals",
  "hazards",
  "events",
  "archive",
  "search",
  "ledger",
  "standards",
])

/** F-86：平台子路径与导航/占位页清单一致（业务页后续任务再填）。 */
const PLATFORM_PATHS = new Set(Object.keys(PLATFORM_PAGES))

export function isValidProjectId(pid: string): boolean {
  return PROJECT_ID_PATTERN.test(pid)
}

export type RouteMatch =
  | { kind: "root" }
  | { kind: "login" }
  | { kind: "redirect"; to: string }
  | { kind: "company"; section: string }
  | { kind: "platform"; section: string; customerId?: string }
  | { kind: "projects-list" }
  | { kind: "project"; pid: string; section: string; page?: "weekly" | "monthly" | "periodic" }
  | { kind: "forbidden" }
  | { kind: "not-found" }

function splitSegments(pathname: string): string[] {
  const normalized = normalizePath(pathname)
  if (normalized === "/") return []
  return normalized.slice(1).split("/")
}

/**
 * 纯函数路由匹配：不读 window，不做重定向副作用。
 * 尾斜杠在入参侧应先经 normalizePath 处理。
 */
export function matchRoute(pathname: string): RouteMatch {
  const segments = splitSegments(pathname)

  if (segments.length === 0) {
    return { kind: "root" }
  }

  const [head, ...rest] = segments

  if (head === "login") {
    return rest.length === 0 ? { kind: "login" } : { kind: "not-found" }
  }

  if (head === "403") {
    return rest.length === 0 ? { kind: "forbidden" } : { kind: "not-found" }
  }

  if (head === "company") {
    if (rest.length === 0) return { kind: "redirect", to: "/company/overview" }
    const companySection = rest[0]
    if (rest.length === 1 && companySection !== undefined && COMPANY_SECTIONS.has(companySection)) {
      return { kind: "company", section: companySection }
    }
    return { kind: "not-found" }
  }

  if (head === "platform") {
    if (rest.length === 0) return { kind: "redirect", to: "/platform/home/users" }
    const sub = rest.join("/")
    if (sub === "home") return { kind: "redirect", to: "/platform/home/users" }
    if (rest.length === 3 && rest[0] === "company" && rest[1] === "accounts" &&
        /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(rest[2]!)) {
      return { kind: "platform", section: "company/accounts", customerId: rest[2] }
    }
    if (sub.startsWith("users/") && !PLATFORM_PATHS.has(sub)) {
      const section = sub.slice("users/".length)
      if (!section.startsWith("users") && ORGANIZATION_SECTIONS.some((item) => item.value === section)) {
        return { kind: "platform", section }
      }
    }
    if (PLATFORM_PATHS.has(sub)) {
      return { kind: "platform", section: sub }
    }
    return { kind: "not-found" }
  }

  if (head === "projects") {
    if (rest.length === 0) return { kind: "projects-list" }
    const [pid, section, sub, ...extra] = rest
    if (pid === undefined || !isValidProjectId(pid)) return { kind: "not-found" }
    if (extra.length > 0) return { kind: "not-found" }
    if (section === undefined) return { kind: "redirect", to: `/projects/${pid}/home` }
    // 每日记录下的「监理周报」「监理月报」「监理期报」子页面；其他三级路径仍视为不存在。
    if (section === "records" && sub === "weekly") {
      return { kind: "project", pid, section, page: "weekly" }
    }
    if (section === "records" && (sub === "monthly" || sub === "periodic")) {
      return { kind: "project", pid, section, page: sub }
    }
    if (sub !== undefined) return { kind: "not-found" }
    if (section === "upload") return { kind: "redirect", to: `/projects/${pid}/archive` }
    if (PROJECT_SECTIONS.has(section)) return { kind: "project", pid, section }
    return { kind: "not-found" }
  }

  return { kind: "not-found" }
}

/** `/projects/<pid>` 根路径的项目 id；只匹配无 section 的合法项目根。 */
export function projectRootId(pathname: string): string | null {
  const segments = splitSegments(pathname)
  if (segments.length !== 2 || segments[0] !== "projects") return null
  const pid = segments[1]
  return pid !== undefined && isValidProjectId(pid) ? pid : null
}

export function isProtectedRoute(match: RouteMatch): boolean {
  if (
    match.kind === "root" ||
    match.kind === "login" ||
    match.kind === "not-found" ||
    match.kind === "forbidden"
  ) {
    return false
  }
  if (match.kind === "redirect") return match.to !== "/login"
  return true
}
