import { Moon, Sun } from "lucide-react"
import { cn } from "cn"

import { useTheme } from "@/lib/theme/theme"

/**
 * 顶栏明暗切换按钮。
 *
 * 图标表示「当前模式」：浅色显示月亮（点击进入深色），深色显示太阳（点击回到浅色）。
 * `aria-pressed` 反映当前是否为深色，读屏用户不必依赖图标判断。
 */
export function ThemeToggle({ className }: { className?: string }) {
  const { theme, toggle } = useTheme()
  const dark = theme === "dark"

  return (
    <button
      type="button"
      data-slot="theme-toggle"
      aria-label={dark ? "切换为浅色模式" : "切换为深色模式"}
      aria-pressed={dark}
      onClick={toggle}
      className={cn(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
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