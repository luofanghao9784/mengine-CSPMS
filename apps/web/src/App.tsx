import { AppRouter } from "./app/app-router"
import { anonymousAccessSource } from "./app/access-source"

/**
 * 应用入口（F-30a）：路由 → 工作区 → AppShell；生产环境使用匿名访问来源，登录页可见。
 */
function App() {
  return <AppRouter accessSource={anonymousAccessSource} />
}

export default App