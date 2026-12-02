/** 与后端约定的请求 ID 头名（对齐 `apps/api/src/request-id.ts`）。 */
export const REQUEST_ID_HEADER = "x-request-id" as const

/** 统一失败响应体。 */
export interface ApiFailureBody {
  readonly code: string
  readonly message: string
  readonly requestId: string
}

export interface LoginSuccessBody {
  readonly token: string
  readonly expiresAt: string
  /** F-94：为 true 时前端进入强制改密页。 */
  readonly mustChangePassword?: boolean
  readonly user: {
    readonly id: string
    readonly displayName: string
  }
}

/** F-94：强制改密成功后重新签发会话的响应体；旧后端返回 204、没有响应体。 */
export interface ChangePasswordSuccessBody {
  readonly token: string
  readonly expiresAt: string
  readonly mustChangePassword: false
  readonly user: {
    readonly id: string
    readonly displayName: string
  }
}

export interface MeSuccessBody {
  readonly user: {
    readonly id: string
    readonly displayName: string
    readonly phoneMasked: string
    readonly isPlatformAdmin: boolean
    /** F-94：为 true 时前端进入强制改密页。 */
    readonly mustChangePassword?: boolean
  }
  readonly tenants: readonly TenantSummary[]
  readonly projects: readonly ProjectSummary[]
  readonly landing: {
    readonly path: string
  }
}

export interface TenantSummary {
  readonly tenantId: string
  readonly tenantName: string
  readonly kind: string
  /** 外部联系人等公司成员可能为 null（F-18b）。 */
  readonly role: string | null
  readonly isOwner: boolean
  readonly permissions: readonly string[]
}

export interface ProjectSummary {
  readonly projectId: string
  readonly tenantId: string
  readonly code: string
  readonly name: string
  readonly status: string
  readonly via: string
  /** 非项目成员的公司管理员只读进入时可为 null（F-18b）。 */
  readonly role: string | null
  readonly position: string | null
}

export interface ProjectAccessBody {
  readonly projectId: string
  readonly tenantId: string
  readonly via: string
  /** 与 /auth/me 一致，非成员只读等场景可为 null（F-18b）。 */
  readonly role: string | null
  readonly position: string | null
  readonly permissions: readonly string[]
}