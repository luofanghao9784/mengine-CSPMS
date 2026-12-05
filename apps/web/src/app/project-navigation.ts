import { navigateTo, normalizePath } from "@/components/shell/shell-state"
import {
  clearProjectCache,
  ensureProjectAccessLoaded,
  getProjectAccessCache,
} from "@/lib/api/project-access-cache"

import type { ProjectPermissionState } from "./access-source"
import { invokeBeforeLeaveProject } from "./before-leave-project"
import { PROJECT_PAGES } from "./page-config"
import { matchRoute } from "./routes"

/** 读取某项目有效权限：生产由 access source 接入缓存，演示/旧调用可不传。 */
export type ReadProjectPermissions = (projectId: string) => ProjectPermissionState

export type ProjectEntryResolution =
  | { readonly kind: "ready"; readonly path: string }
  /** 当前账号在该项目没有有效权限（或缓存明确返回 403）。 */
  | { readonly kind: "forbidden" }
  /** 有项目权限，但没有任何可读菜单。 */
  | { readonly kind: "empty" }
  /** 权限加载失败或未认证，不能据此导航。 */
  | { readonly kind: "failed" }

export type ProjectNavigationOutcome = ProjectEntryResolution | { readonly kind: "blocked" }

/**
 * 按侧栏顺序（与 `PROJECT_PAGES` 声明顺序一致，home 在最前）返回第一个可读 section。
 * 权限映射只读 `PROJECT_PAGES[section].requires`，不维护第二份权限表。
 */
export function firstReadableProjectPath(
  projectId: string,
  permissions: ReadonlySet<string>,
): string | null {
  for (const [section, page] of Object.entries(PROJECT_PAGES)) {
    if (permissions.has(page.requires)) {
      return `/projects/${projectId}/${section}`
    }
  }
  return null
}

async function readEffectivePermissions(
  projectId: string,
  readPermissions?: ReadProjectPermissions,
): Promise<ReadonlySet<string> | "forbidden" | "failed"> {
  if (readPermissions !== undefined) {
    const state = readPermissions(projectId)
    if (state !== "loading") return state
  }

  try {
    await ensureProjectAccessLoaded(projectId)
  } catch {
    return "failed"
  }

  const entry = getProjectAccessCache(projectId)
  if (entry?.status === "ready") {
    return new Set(entry.data.permissions)
  }
  if (entry?.status === "error") {
    return entry.code === "FORBIDDEN" ? "forbidden" : "failed"
  }
  return "failed"
}

/** 解析项目入口：只读有效权限，不产生跳转。 */
export async function resolveProjectEntry(
  projectId: string,
  readPermissions?: ReadProjectPermissions,
): Promise<ProjectEntryResolution> {
  const state = await readEffectivePermissions(projectId, readPermissions)
  if (state === "failed") return { kind: "failed" }
  if (state === "forbidden") return { kind: "forbidden" }

  const path = firstReadableProjectPath(projectId, state)
  return path === null ? { kind: "empty" } : { kind: "ready", path }
}

/** 入口失败时给用户看的中文提示；`blocked` 由离开钩子决定，不在这里提示。 */
export function projectEntryNotice(outcome: ProjectNavigationOutcome): string | null {
  if (outcome.kind === "forbidden" || outcome.kind === "empty") {
    return "当前账号在该项目暂无可访问的内容，请联系管理员。"
  }
  if (outcome.kind === "failed") {
    return "项目权限加载失败，请稍后重试。"
  }
  return null
}

/**
 * 进入项目的统一入口：先按有效权限选第一个可读 section，再走既有的离开钩子与清缓存语义。
 * 权限加载中会等待，不误跳 `/home`；失败或无入口时不跳转。
 */
export async function navigateToProjectEntry(
  targetProjectId: string,
  currentPathname: string,
  readPermissions?: ReadProjectPermissions,
): Promise<ProjectNavigationOutcome> {
  const resolution = await resolveProjectEntry(targetProjectId, readPermissions)
  if (resolution.kind !== "ready") return resolution

  const match = matchRoute(normalizePath(currentPathname))
  const fromProjectId = match.kind === "project" ? match.pid : null
  if (fromProjectId !== null && fromProjectId !== targetProjectId) {
    const allowed = await invokeBeforeLeaveProject(fromProjectId)
    if (!allowed) {
      return { kind: "blocked" }
    }
    clearProjectCache(fromProjectId)
  }
  navigateTo(resolution.path)
  return resolution
}

/**
 * 应用内跳转到项目入口。不传 `readPermissions` 时保留历史行为（项目首页），
 * 仅供公司总览卡片等已确认有首页权的员工入口复用；项目选择、切换、命令面板都传权限读取器。
 */
export async function navigateToProjectHome(
  targetProjectId: string,
  currentPathname: string,
  readPermissions?: ReadProjectPermissions,
): Promise<ProjectNavigationOutcome> {
  if (readPermissions !== undefined) {
    return navigateToProjectEntry(targetProjectId, currentPathname, readPermissions)
  }

  const match = matchRoute(normalizePath(currentPathname))
  const fromProjectId = match.kind === "project" ? match.pid : null
  if (fromProjectId !== null && fromProjectId !== targetProjectId) {
    const allowed = await invokeBeforeLeaveProject(fromProjectId)
    if (!allowed) {
      return { kind: "blocked" }
    }
    clearProjectCache(fromProjectId)
  }
  const path = `/projects/${targetProjectId}/home`
  navigateTo(path)
  return { kind: "ready", path }
}

export function navigateToCompanyOverview(): void {
  navigateTo("/company/overview")
}