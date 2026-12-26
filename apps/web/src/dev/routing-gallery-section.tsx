import { useMemo, useState } from "react"

import { AppRouter } from "@/app/app-router"
import {
  createDemoAccessSource,
  DEMO_COMPANY_ADMIN,
  DEMO_COMPANY_USER,
  DEMO_EXT_CONTRACTOR,
  DEMO_EXT_OWNER,
} from "@/app/access-source-demo"
import { navigateTo } from "@/components/shell/shell-state"
import { Button } from "@/components/ui/button"

const FIXTURES = [
  { id: "admin", label: "公司管理员（演示）", fixture: DEMO_COMPANY_ADMIN, startPath: "/company/overview" },
  { id: "user", label: "普通用户（演示）", fixture: DEMO_COMPANY_USER, startPath: "/company/overview" },
  { id: "owner", label: "外部联系人·建设单位（演示）", fixture: DEMO_EXT_OWNER, startPath: "/projects/demo-pid-001/home" },
  {
    id: "contractor",
    label: "外部联系人·施工单位（演示）",
    fixture: DEMO_EXT_CONTRACTOR,
    startPath: "/projects/demo-pid-001/home",
  },
] as const

const DEFAULT_FIXTURE = FIXTURES[0]

/** F-30a：工作区与路由演示区块。 */
export function RoutingGallerySection() {
  const [activeId, setActiveId] = useState<string>(DEFAULT_FIXTURE.id)
  const active = FIXTURES.find((f) => f.id === activeId) ?? DEFAULT_FIXTURE

  const accessSource = useMemo(() => createDemoAccessSource(active.fixture), [active.fixture])

  const switchFixture = (id: string) => {
    const next = FIXTURES.find((f) => f.id === id) ?? DEFAULT_FIXTURE
    setActiveId(id)
    navigateTo(next.startPath)
  }

  return (
    <section id="routing" aria-labelledby="routing-gallery-title" className="scroll-mt-20 border-t pt-10">
      <h2 id="routing-gallery-title" className="ly-title font-semibold">
        工作区与路由（F-30a / F-30b）
      </h2>
      <p className="mt-1 ly-footnote text-muted-foreground">
        切换演示身份观察菜单、工作区切换器与 403；数据均带「（演示）」标记，不发起网络请求。
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {FIXTURES.map((f) => (
          <Button
            key={f.id}
            type="button"
            size="sm"
            variant={f.id === activeId ? "default" : "outline"}
            onClick={() => switchFixture(f.id)}
          >
            {f.label}
          </Button>
        ))}
      </div>
      <div className="mt-4 overflow-hidden rounded-lg border bg-background">
        <AppRouter key={activeId} accessSource={accessSource} initialPathname={active.startPath} />
      </div>
    </section>
  )
}