import type { LoginSubmitPayload } from "@/components/auth/login-page"

import type { PlatformRole } from "./platform-roles"
import type { WorkspaceSwitchData } from "./workspace-data"

export interface DemoProject {
  id: string
  name: string
}

export type ProjectPermissionState = "loading" | "forbidden" | Set<string>

export interface AccessSource {
  status: "unknown" | "anonymous" | "authenticated"
  landingPath: string
  /** F-86：平台级门闸只认后端 `/auth/me` 返回的 `user.isPlatformAdmin`。 */
  isPlatformAdmin: boolean
  platformRole?: PlatformRole
  /** F-94：需要先完成强制改密，前端只渲染改密页。 */
  mustChangePassword?: boolean
  companyPermissions(): Set<string>
  projects: readonly DemoProject[]
  projectPermissions(pid: string): ProjectPermissionState
  /** /auth/me 派生的切换器数据；未登录或未注入时为 null。 */
  readonly workspace?: WorkspaceSwitchData | null
  login?(payload: LoginSubmitPayload): void | Promise<void>
}

/** 会话恢复中占位：受保护路径只显示加载标志，不判 403。 */
export const unknownAccessSource: AccessSource = {
  status: "unknown",
  landingPath: "/login",
  isPlatformAdmin: false,
  companyPermissions: () => new Set(),
  projects: [],
  projectPermissions: () => "loading",
}

/** 生产默认：未登录一律去登录页，提交时提示接入中。 */
export const anonymousAccessSource: AccessSource = {
  status: "anonymous",
  landingPath: "/login",
  isPlatformAdmin: false,
  companyPermissions: () => new Set(),
  projects: [],
  projectPermissions: () => "forbidden",
  login: () => {
    throw new Error("登录功能接入中（演示）")
  },
}