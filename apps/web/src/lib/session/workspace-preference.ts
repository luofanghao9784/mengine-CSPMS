import { PERMISSION } from "@/app/permission-codes"
import type { MeSuccessBody, TenantSummary } from "../api/types"

export function canEnterCompany(tenant: TenantSummary): boolean {
  return tenant.kind === "staff" && Boolean(tenant.role) && tenant.permissions.includes(PERMISSION.companyOverviewView)
}

// 平台端沿用服务端默认入口。只保存公司 ID，不保存权限、令牌或任意跳转地址。
export function rememberedCompany(me: MeSuccessBody): TenantSummary | undefined {
  if (typeof window === "undefined" || (!me.user.isPlatformAdmin && me.tenants.length < 2)) return undefined
  try {
    const id = window.localStorage.getItem("mengine:workspace:" + me.user.id)
    return me.tenants.find(tenant => tenant.tenantId === id && canEnterCompany(tenant))
  } catch (error) {
    console.error("无法读取工作区偏好", error instanceof DOMException || error instanceof Error ? error.name : "unknown")
    return undefined
  }
}

export function rememberWorkspace(userId: string, companyId: string | null): void {
  const key = "mengine:workspace:" + userId
  try {
    if (companyId === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, companyId)
  } catch (error) {
    console.error("无法保存工作区偏好", error instanceof DOMException || error instanceof Error ? error.name : "unknown")
  }
}
