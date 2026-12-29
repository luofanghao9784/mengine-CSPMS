import { Moon, Sun } from "lucide-react"
import type { MouseEvent } from "react"
import { cn } from "cn"

import { useTheme } from "@/lib/theme/theme"

/**
 * 顶栏明暗切换按钮。
 *
 * 图标表示「当前模式」：浅色显示月亮（点击进入深色），深色显示太阳（点击回到浅色）。
 * `aria-pressed` 反映当前是否为深色，读屏用户不必依赖图标判断。
 */
export function ThemeToggle({ className }: { className?: string }) {
  const { resolved, toggle } = useTheme()
  const dark = resolved === "dark"

  function switchMode(event: MouseEvent<HTMLButtonElement>) {
    const root = document.documentElement
    if (!document.startViewTransition || window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      root.hasAttribute("data-theme-reveal")) {
      toggle()
      return
    }

    // 键盘和鼠标都从按钮中心展开，半径取到最远角的距离。
    const rect = event.currentTarget.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))
    root.style.setProperty("--theme-origin", `${x}px ${y}px`)
    root.style.setProperty("--theme-radius", `${radius}px`)
    root.setAttribute("data-theme-reveal", "")
    const transition = document.startViewTransition(toggle)
    void transition.finished.finally(() => {
      root.removeAttribute("data-theme-reveal")
      root.style.removeProperty("--theme-origin")
      root.style.removeProperty("--theme-radius")
    })
  }

  return (
    <button
      type="button"
      data-slot="theme-toggle"
      aria-label={dark ? "切换为浅色模式" : "切换为深色模式"}
      aria-pressed={dark}
      onClick={switchMode}
      className={cn(
        "inline-flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-card text-muted-foreground transition-colors hover:border-ink-300 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
        className,
      )}
    >
      {dark ? (
        <Sun aria-hidden="true" className="size-4" />
      ) : (
        <Moon aria-hidden="true" className="size-4" />
      )}
    </button>
  )
}