import { useMemo } from "react"

import { PartiesPage } from "@/components/company/parties-page"
import type { PartiesPageApi } from "@/components/company/parties-page-api"

import { createPlatformPartiesPageApi } from "./platform-parties-page-api"
import type { PlatformTenantsApi } from "./platform-tenant-accounts-api"
import {
  PlatformTenantOptionsNotice,
  usePlatformTenantOptions,
} from "./platform-tenant-options"

const EMPTY_PERMISSIONS: ReadonlySet<string> = new Set<string>()

export interface PlatformAuthorityPageProps {
  /** 省=1、市=2、区=3；用于列表级别及表单地区所需段数。 */
  readonly level: 1 | 2 | 3
  /** 数据源适配器；测试注入假实现，生产走 `/platform/*`。 */
  readonly api?: PartiesPageApi
  /** 所属公司候选数据源；测试注入假实现，生产走 `/platform/tenants`。 */
  readonly tenantsApi?: PlatformTenantsApi
}

/**
 * F-90-5 平台主管部门省/市/区入口：复用公司侧参建单位页组件与交互，
 * 只注入平台适配器、固定部门类型/级别与「所属公司」候选。
 *
 * F-90-6：「所属公司」候选加载抽到 `usePlatformTenantOptions`，
 * 与建设/施工页共用同一加载/失败重试行为；本页展示与文案不变。
 */
export function PlatformAuthorityPage({ level, api, tenantsApi }: PlatformAuthorityPageProps) {
  const resolvedApi = useMemo(() => api ?? createPlatformPartiesPageApi(), [api])
  const { tenants, state: tenantsState, retry: retryTenants } = usePlatformTenantOptions(tenantsApi)

  const platformConfig = useMemo(
    () => ({
      fixedType: "authority" as const,
      fixedLevel: level,
      tenants,
      showLegacyContact: false,
      canManage: true,
      canEditParty: true,
      canResetContactPassword: true,
    }),
    [level, tenants],
  )

  return (
    <div className="space-y-3">
      <PlatformTenantOptionsNotice state={tenantsState} onRetry={retryTenants} />
      <PartiesPage
        key={level}
        permissions={EMPTY_PERMISSIONS}
        projects={[]}
        api={resolvedApi}
        platform={platformConfig}
      />
    </div>
  )
}
