import { useState, type ReactNode } from "react"

import { AppShell } from "@/components/shell"
import { DEMO_NAV_CONFIG } from "@/components/shell/nav-config"

function ShellSection({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <section className="rounded-xl bg-card p-6 ring-1 ring-foreground/10">
      <h2 className="ly-headline font-semibold text-foreground">{title}</h2>
      <p className="mt-1 ly-footnote text-muted-foreground">{hint}</p>
      <div className="mt-5">{children}</div>
    </section>
  )
}

/**
 * 应用外壳示例（F-08），作为 `/components` 开发示例页里的一个区块。
 *
 * 外壳按视口高度撑满，所以这里给一个固定高度的容器。导航用唯一的假配置；
 * 勾选框切换假判定函数，演示 `requires` 的显示 / 隐藏两个方向。
 */
export function ShellGallerySection() {
  const [allowGated, setAllowGated] = useState(true)

  return (
    <div id="shell" className="grid gap-5">
      <ShellSection
        title="应用外壳（F-08）"
        hint="可折叠侧栏（232px / 64px，状态记入 localStorage）、顶栏用户菜单占位、内容区；导航由外部配置注入。"
      >
        <label className="mb-4 flex w-fit items-center gap-2 ly-footnote text-muted-foreground">
          <input
            type="checkbox"
            checked={allowGated}
            onChange={(event) => setAllowGated(event.target.checked)}
            className="size-3.5 accent-primary"
          />
          假判定函数返回 true（不勾选时「需要权限」的占位项隐藏）
        </label>
        <div className="h-[520px] overflow-hidden rounded-xl border">
          <AppShell
            nav={DEMO_NAV_CONFIG}
            canAccess={() => allowGated}
            pathname="/test-overview"
            title="测试-外壳示例（演示）"
            className="h-full min-h-0"
          >
            <p className="ly-body text-muted-foreground">
              测试-内容区（演示）。宽度小于 lg 时侧栏变成抽屉，用顶栏左侧的按钮打开。
            </p>
          </AppShell>
        </div>
      </ShellSection>
    </div>
  )
}
