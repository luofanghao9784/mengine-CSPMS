import { AppShell } from "./components/shell"
import { DEMO_NAV_ACCESS, DEMO_NAV_CONFIG } from "./components/shell/nav-config"
import { usePathname } from "./components/shell/shell-state"

/**
 * 应用入口：挂上 F-08 的应用外壳，导航用唯一的假配置（两个占位项）。
 *
 * 层级方案未定，路由只做到「按 pathname 判断选中项」这一步：
 * 点导航会推一条历史记录，外壳随之更新选中项与滑动指示器，内容区仍是占位。
 */
function App() {
  const pathname = usePathname()

  return (
    <AppShell nav={DEMO_NAV_CONFIG} canAccess={DEMO_NAV_ACCESS}>
      <div className="mx-auto max-w-[1080px]">
        <h2 className="text-xl font-semibold tracking-tight text-foreground">测试-内容区占位（演示）</h2>
        <p className="mt-1 text-[13px] text-muted-foreground">
          当前路径：<span className="font-mono">{pathname}</span>（演示数据，不含任何业务页面）
        </p>
      </div>
    </AppShell>
  )
}

export default App
