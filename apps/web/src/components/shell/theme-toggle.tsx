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
  const { resolved, toggle } = useTheme()
  const dark = resolved === "dark"

  return (
    <button
      type="button"
      data-slot="theme-toggle"
      aria-label={dark ? "切换为浅色模式" : "切换为深色模式"}
      aria-pressed={dark}
      onClick={toggle}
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