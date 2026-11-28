import { useCallback, useMemo } from "react"

import { AppRouter, LOGIN_NOTICE_STORAGE_KEY } from "./app/app-router"
import { useSessionAccessSource } from "./app/create-session-access-source"
import { buildLoginPathWithReturnTo, readReturnToFromSearch } from "./app/return-to"
import { UserMenu } from "./components/shell/user-menu"
import { navigateTo, readPathname } from "./components/shell/shell-state"
import "@/lib/session/project-access-fetch"
import { SessionProvider, useSession } from "./lib/session/session-provider"

function requireLoginRedirect(): void {
  if (typeof window === "undefined") return
  const path = readPathname()
  if (path === "/login") return
  navigateTo(buildLoginPathWithReturnTo(path), { replace: true })
}

function AuthenticatedAppRouter() {
  const session = useSession()

  const onLoginSuccess = useCallback((landingPath: string) => {
    const returnTo = readReturnToFromSearch(window.location.search)
    const target = returnTo ?? landingPath
    navigateTo(target, { replace: true })
  }, [])

  const callbacks = useMemo(() => ({ onLoginSuccess }), [onLoginSuccess])

  const accessSource = useSessionAccessSource(callbacks)

  const handleLogout = useCallback(async () => {
    await session.logout()
    navigateTo("/login", { replace: true })
  }, [session])

  const handlePasswordChanged = useCallback(async () => {
    try {
      window.sessionStorage.setItem(LOGIN_NOTICE_STORAGE_KEY, "密码已修改，请重新登录")
    } catch (storageError: unknown) {
      if (import.meta.env.DEV) {
        console.warn("[app] sessionStorage 不可用，改密提示未写入", storageError)
      }
    }
    await session.logout()
    navigateTo("/login", { replace: true })
  }, [session])

  const headerActions =
    session.state.status === "authenticated" ? (
      <UserMenu
        displayName={session.state.me.user.displayName}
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