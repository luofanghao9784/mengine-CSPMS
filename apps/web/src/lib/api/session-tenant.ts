/** 当前公司上下文（内存态，供公司级 API 自动附带 X-Tenant-Id）。 */

let activeTenantId: string | null = null

export function setApiActiveTenantId(tenantId: string | null): void {
  activeTenantId = tenantId
}

export function getApiActiveTenantId(): string | null {
  return activeTenantId
}

export function resolveCompanyApiTenantId(path: string, explicitTenantId?: string): string | undefined {
  if (explicitTenantId !== undefined) {
    return explicitTenantId
  }
  const normalized = path.split("?")[0] ?? path
  if (!normalized.startsWith("/company/")) {
    return undefined
  }
  return activeTenantId ?? undefined
}

/** 测试用：重置内存中的当前公司。 */
export function resetApiActiveTenantForTests(): void {
  activeTenantId = null
}