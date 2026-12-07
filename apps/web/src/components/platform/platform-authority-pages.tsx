import { useCallback, useEffect, useMemo, useState } from "react"

import { PartiesPage } from "@/components/company/parties-page"
import type { PartiesPageTenantOption } from "@/components/company/parties-page"
import type { PartiesPageApi } from "@/components/company/parties-page-api"
import { Button } from "@/components/ui/button"
import {
  createPlatformTenantsApi,
  type PlatformTenantsApi,
} from "@/components/platform/platform-tenant-accounts-api"

import { createPlatformPartiesPageApi } from "./platform-parties-page-api"

const EMPTY_PERMISSIONS: ReadonlySet<string> = new Set<string>()
const TENANT_PAGE_SIZE = 100

export interface PlatformAuthorityPageProps {
  /** 省=1、市=2、区=3；只影响列表 level 与新建表单地区所需段数。 */
  readonly level: 1 | 2 | 3
  /** 数据源适配器；测试注入假实现，生产走 `/platform/*`。 */
  readonly api?: PartiesPageApi
  /** 所属公司候选数据源；测试注入假实现，生产走 `/platform/tenants`。 */
  readonly tenantsApi?: PlatformTenantsApi
}

/**
 * F-90-5 平台主管部门省/市/区入口：复用公司侧参建单位页组件与交互，
 * 只注入平台适配器、固定部门类型/级别与「所属公司」候选。
 */
export function PlatformAuthorityPage({ level, api, tenantsApi }: PlatformAuthorityPageProps) {
  const resolvedApi = useMemo(() => api ?? createPlatformPartiesPageApi(), [api])
  const resolvedTenantsApi = useMemo(
    () => tenantsApi ?? createPlatformTenantsApi(),
    [tenantsApi],
  )
  const [tenants, setTenants] = useState<readonly PartiesPageTenantOption[]>([])
  const [tenantsState, setTenantsState] = useState<"loading" | "ready" | "error">("loading")
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setTenantsState("loading")
    void (async () => {
      const collected: PartiesPageTenantOption[] = []
      let total = 0
      let page = 1
      for (;;) {
        const result = await resolvedTenantsApi.list({ page, pageSize: TENANT_PAGE_SIZE })
        if (controller.signal.aborted) return
        if (!result.ok) {
          setTenantsState("error")
          return
        }
        total = result.data.total
        collected.push(
          ...result.data.items.map((tenant) => ({ id: tenant.id, name: tenant.name })),
        )
        if (result.data.items.length === 0 || collected.length >= total) break
        page += 1
      }
      if (!controller.signal.aborted) {
        setTenants(collected)
        setTenantsState("ready")
      }
    })()
    return () => controller.abort()
  }, [reloadKey, resolvedTenantsApi])

  const platformConfig = useMemo(
    () => ({
      fixedType: "authority" as const,
      fixedLevel: level,
      tenants,
      canManage: true,
      canEditParty: false,
      canResetContactPassword: false,
    }),
    [level, tenants],
  )

  const retryTenants = useCallback(() => {
    setReloadKey((value) => value + 1)
  }, [])

  return (
    <div className="space-y-3">
      {tenantsState === "loading" ? (
        <p className="text-xs text-muted-foreground">所属公司候选加载中…</p>
      ) : null}
      {tenantsState === "error" ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive">
          所属公司候选加载失败，新建单位前请重试。
          <Button type="button" variant="outline" size="sm" onClick={retryTenants}>
            重试
          </Button>
        </p>
      ) : null}
      <PartiesPage
        permissions={EMPTY_PERMISSIONS}
        projects={[]}
        api={resolvedApi}
        platform={platformConfig}
      />
    </div>
  )
}