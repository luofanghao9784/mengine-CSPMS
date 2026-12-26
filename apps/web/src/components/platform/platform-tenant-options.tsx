import { useCallback, useEffect, useMemo, useState } from "react"

import type { PartiesPageTenantOption } from "@/components/company/parties-page"
import { Button } from "@/components/ui/button"

import { createPlatformTenantsApi, type PlatformTenantsApi } from "./platform-tenant-accounts-api"

/** 「所属公司」候选分页大小：与 F-90-5 主管部门页一致。 */
const PLATFORM_TENANT_OPTIONS_PAGE_SIZE = 100

type PlatformTenantOptionsState = "loading" | "ready" | "error"

interface PlatformTenantOptions {
  readonly tenants: readonly PartiesPageTenantOption[]
  readonly state: PlatformTenantOptionsState
  /** 失败重试：重新从第一页拉取候选。 */
  readonly retry: () => void
}

/**
 * F-90-6：「所属公司」候选加载从主管部门页抽出，主管部门省/市/区与建设/施工页共用。
 *
 * 生产走 `GET /platform/tenants` 分页取全量候选；测试可注入假实现。加载中/失败重试
 * 由调用方用 `PlatformTenantOptionsNotice` 统一呈现，各页行为保持一致。
 */
export function usePlatformTenantOptions(tenantsApi?: PlatformTenantsApi): PlatformTenantOptions {
  const resolvedApi = useMemo(() => tenantsApi ?? createPlatformTenantsApi(), [tenantsApi])
  const [tenants, setTenants] = useState<readonly PartiesPageTenantOption[]>([])
  const [state, setState] = useState<PlatformTenantOptionsState>("loading")
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setState("loading")
    void (async () => {
      const collected: PartiesPageTenantOption[] = []
      let page = 1
      for (;;) {
        const result = await resolvedApi.list({
          page,
          pageSize: PLATFORM_TENANT_OPTIONS_PAGE_SIZE,
        })
        if (controller.signal.aborted) return
        if (!result.ok) {
          setState("error")
          return
        }
        collected.push(
          ...result.data.items.map((tenant) => ({
            id: tenant.id,
            name: tenant.name,
            isActive: tenant.isActive,
          })),
        )
        if (result.data.items.length === 0 || collected.length >= result.data.total) break
        page += 1
      }
      if (!controller.signal.aborted) {
        setTenants(collected)
        setState("ready")
      }
    })()
    return () => controller.abort()
  }, [reloadKey, resolvedApi])

  const retry = useCallback(() => {
    setReloadKey((value) => value + 1)
  }, [])

  return { tenants, state, retry }
}

/**
 * 「所属公司」候选加载态提示：加载中只提示；失败给出重试按钮，避免静默失败后
 * 新建单位无法选公司。三处平台参建单位页共用同一文案与样式。
 */
export function PlatformTenantOptionsNotice({
  state,
  onRetry,
}: {
  readonly state: PlatformTenantOptionsState
  readonly onRetry: () => void
}) {
  if (state === "loading") {
    return <p className="ly-footnote text-muted-foreground">所属公司候选加载中…</p>
  }
  if (state === "error") {
    return (
      <p role="alert" className="flex flex-wrap items-center gap-2 ly-footnote text-destructive">
        所属公司候选加载失败，新建单位前请重试。
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          重试
        </Button>
      </p>
    )
  }
  return null
}
