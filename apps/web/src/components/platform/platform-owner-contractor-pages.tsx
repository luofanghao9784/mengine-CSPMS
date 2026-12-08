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

interface PlatformPartyPageProps {
  /** 数据源适配器；测试注入假实现，生产走 `/platform/*`。 */
  readonly api?: PartiesPageApi
  /** 所属公司候选数据源；测试注入假实现，生产走 `/platform/tenants`。 */
  readonly tenantsApi?: PlatformTenantsApi
}

interface PlatformTypedPartiesPageProps extends PlatformPartyPageProps {
  /** 建设=owner、施工=contractor；只影响类型特有列与页面文案。 */
  readonly type: "owner" | "contractor"
}

/**
 * F-90-6 建设/施工平台页的内部共用实现：仍渲染同一个 `PartiesPage`，
 * 只注入平台适配器、固定类型与「所属公司」候选，不复制第二套业务组件。
 */
function PlatformTypedPartiesPage({
  type,
  api,
  tenantsApi,
}: PlatformTypedPartiesPageProps) {
  const resolvedApi = useMemo(() => api ?? createPlatformPartiesPageApi(), [api])
  const { tenants, state: tenantsState, retry: retryTenants } = usePlatformTenantOptions(tenantsApi)

  const platformConfig = useMemo(
    () => ({
      fixedType: type,
      tenants,
      showLegacyContact: false,
      canManage: true,
      canEditParty: true,
      canResetContactPassword: true,
    }),
    [tenants, type],
  )

  return (
    <div className="space-y-3">
      <PlatformTenantOptionsNotice state={tenantsState} onRetry={retryTenants} />
      <PartiesPage
        permissions={EMPTY_PERMISSIONS}
        projects={[]}
        api={resolvedApi}
        platform={platformConfig}
      />
    </div>
  )
}

/**
 * 建设单位账号页：菜单名「建设单位账号设置」对应 `/platform/construction/accounts`，
 * 类型固定为 owner（PC-73 ⑤，路径与菜单名交叉但不改路径）。
 */
export function PlatformOwnerPage(props: PlatformPartyPageProps) {
  return <PlatformTypedPartiesPage type="owner" {...props} />
}

/**
 * 施工单位账号页：菜单名「施工单位账号设置」对应 `/platform/build/accounts`，
 * 类型固定为 contractor；施工人数列取名册 `workerCount`（F-97-3 真实计数）。
 */
export function PlatformContractorPage(props: PlatformPartyPageProps) {
  return <PlatformTypedPartiesPage type="contractor" {...props} />
}
