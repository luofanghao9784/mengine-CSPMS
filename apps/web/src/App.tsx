import { useCallback, useMemo } from "react"

import { AppRouter } from "./app/app-router"
import { persistLoginNotice } from "./app/login-notice"
import { useSessionAccessSource } from "./app/create-session-access-source"
import { buildLoginPathWithReturnTo } from "./app/return-to"
import { UserMenu } from "./components/shell/user-menu"
import { navigateTo, readPathname } from "./components/shell/shell-state"
import "@/lib/session/project-access-fetch"
import type { UnauthorizedNotification } from "./lib/api/client"
import { SessionProvider, useSession } from "./lib/session/session-provider"

/** 会话过期（401 前持有令牌）的一次性登录页提示；本来未登录时不会写入。 */
const LOGIN_EXPIRED_NOTICE = "登录已过期，请重新登录"

function requireLoginRedirect(notification: UnauthorizedNotification): void {
  if (typeof window === "undefined") return
  if (notification.hadToken) {
    persistLoginNotice(LOGIN_EXPIRED_NOTICE)
  }
  const path = readPathname()
  if (path === "/login") return
  navigateTo(buildLoginPathWithReturnTo(path), { replace: true })
}

function AuthenticatedAppRouter() {
  const session = useSession()

  const onLoginSuccess = useCallback((targetPath: string) => {
    navigateTo(targetPath, { replace: true })
  }, [])

  const callbacks = useMemo(() => ({ onLoginSuccess }), [onLoginSuccess])

  const accessSource = useSessionAccessSource(callbacks)

  const handleLogout = useCallback(async () => {
    await session.logout()
    navigateTo("/login", { replace: true })
  }, [session])

  const handlePasswordChanged = useCallback(() => {
    // F-94g：改密成功后旧会话已被服务端全部吊销，不再调用必然 401 的 /auth/logout；
    // 只清本地令牌与会话状态，让登录页稳定展示改密成功通知。
    persistLoginNotice("密码已修改，请重新登录")
    session.clearSessionAfterPasswordChange()
    navigateTo("/login", { replace: true })
  }, [session])

  const headerActions =
    session.state.status === "authenticated" ? (
      <UserMenu
        displayName={session.state.me.user.displayName}
        phoneMasked={session.state.me.user.phoneMasked}
        onLogout={handleLogout}
        onPasswordChanged={handlePasswordChanged}
      />
    ) : undefined

  return <AppRouter accessSource={accessSource} headerActions={headerActions} />
}

/**
 * 应用入口（F-23）：会话提供方 + 真实 AccessSource + 登录守卫。
 */
function App() {
  return (
    <SessionProvider onRequireLogin={requireLoginRedirect}>
      <AuthenticatedAppRouter />
    </SessionProvider>
  )
}

export default App