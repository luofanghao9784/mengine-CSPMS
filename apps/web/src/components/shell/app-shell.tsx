import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react"
import { Dialog as Drawer } from "@base-ui/react/dialog"
import { Bell, ChevronDown, Menu, PanelLeftClose, PanelLeftOpen, X } from "lucide-react"
import { cn } from "cn"

import { BrandLogo } from "@/components/brand/brand-logo"
import { EmptyState } from "@/components/business/empty-state"
import { PageTransition, motionVars, useReducedMotion } from "@/components/motion"
import { BRAND_EN, BRAND_ZH } from "@/lib/brand"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { ThemeToggle } from "./theme-toggle"
import {
  findActiveItem,
  resolveNavIcon,
  visibleNavGroups,
  type NavAccessCheck,
  type NavConfig,
  type NavGroup,
  type NavItem,
} from "./nav-config"
import { ShellSidebarProvider } from "./shell-sidebar-context"
import { defaultCollapsedStorage, navigateTo, useCollapsedState, usePathname } from "./shell-state"
import "./shell.css"

/**
 * 展开 / 折叠两种宽度，本 PR 只在这里定义一次。
 * F-83：展开宽度由设计稿的 232px 放大到 248px（老板要求侧栏字号与右侧正文观感一致），
 * 保证 14px 下「演示建设监理有限公司」这类 10 字公司名与导航项都不被截断。
 */
export const SIDEBAR_WIDTH_PX = { expanded: 248, collapsed: 64 } as const

const RAIL_ID = "shell-sidebar"
const LG_MEDIA_QUERY = "(min-width: 1024px)"

function useLgViewport(): boolean {
  const [isLgUp, setIsLgUp] = useState(() => {
    if (typeof window === "undefined") return true
    if (typeof window.matchMedia !== "function") return true
    return window.matchMedia(LG_MEDIA_QUERY).matches
  })

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return
    const media = window.matchMedia(LG_MEDIA_QUERY)
    const onChange = () => {
      setIsLgUp(media.matches)
    }
    onChange()
    media.addEventListener("change", onChange)
    return () => media.removeEventListener("change", onChange)
  }, [])

  return isLgUp
}

interface SidebarNavProps {
  groups: readonly NavGroup[]
  activeId: string | null
  collapsed: boolean
  onNavigate?: () => void
}

/**
 * 侧栏导航：分组 + 项 + 滑动选中指示器。
 *
 * 指示器的纵向位置在布局阶段量一次（选中项、折叠状态、分组变化时重算），
 * 位置变化交给 CSS 过渡；开启「减少动态效果」时不挂过渡类。
 * 折叠态没有文字，鼠标悬停与键盘聚焦时用 tooltip 补上名称。
 */
function SidebarNav({ groups, activeId, collapsed, onNavigate }: SidebarNavProps) {
  const reduced = useReducedMotion()
  const indicatorRef = useRef<HTMLSpanElement>(null)
  const itemRefs = useRef(new Map<string, HTMLAnchorElement>())
  const [tooltip, setTooltip] = useState<{ id: string; label: string; top: number; left: number } | null>(null)

  useLayoutEffect(() => {
    const place = () => {
      const indicator = indicatorRef.current
      const active = activeId === null ? undefined : itemRefs.current.get(activeId)
      if (!indicator) return
      indicator.style.transform = `translate3d(0, ${active?.offsetTop ?? 0}px, 0)`
      indicator.style.height = `${active?.offsetHeight ?? 0}px`
    }

    place()
    window.addEventListener("resize", place)
    return () => window.removeEventListener("resize", place)
  }, [activeId, collapsed, groups])

  // 展开后文字已经可见，残留的 tooltip 反而挡视线。
  useLayoutEffect(() => setTooltip(null), [collapsed])

  const showTooltip = (item: NavItem, element: HTMLElement) => {
    if (!collapsed) return
    const rect = element.getBoundingClientRect()
    setTooltip({ id: item.id, label: item.label, top: rect.top + rect.height / 2, left: rect.right + 8 })
  }

  /**
   * 只拦截普通左键点击，其余交给浏览器默认行为：
   * Ctrl/Cmd/Shift/Alt 点击、中键点击（`button !== 0`）、带 `target` 的链接都由浏览器决定
   * 是开新标签、开新窗口还是下载，不能一律变成当前页内导航。
   */
  const handleClick = (event: MouseEvent<HTMLAnchorElement>, item: NavItem) => {
    if (event.button !== 0) return
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return

    event.preventDefault()
    navigateTo(item.path)
    onNavigate?.()
  }

  if (groups.length === 0) {
    return (
      <EmptyState
        className="py-10"
        title="暂无导航项"
        description="当前没有可见的导航项（演示），请检查传入的导航配置。"
      />
    )
  }

  return (
    <div className="relative" data-slot="shell-nav">
      {activeId !== null && (
        <span
          ref={indicatorRef}
          aria-hidden="true"
          data-slot="shell-nav-indicator"
          data-active-id={activeId}
          data-motion-state={reduced ? "static" : "animated"}
          className={cn(
            "pointer-events-none absolute inset-x-0 top-0 rounded-lg bg-sidebar-accent",
            reduced ? "" : "shell-nav-indicator",
          )}
          style={motionVars("normal") as CSSProperties}
        />
      )}

      <div className="space-y-4">
        {groups.map((group) => (
          <div key={group.id} data-slot="shell-nav-group">
            <div
              className={cn(
                "flex items-center px-2.5 pb-1.5 text-[12px] leading-[1.5] font-medium text-ink-500",
                collapsed ? "justify-center" : "",
              )}
            >
              {collapsed ? (
                <span aria-hidden="true" className="h-px w-4 bg-sidebar-foreground/20" />
              ) : (
                (group.label ?? "")
              )}
            </div>
            <div>
              {group.items.map((item) => {
                const Icon = resolveNavIcon(item.icon)
                const active = item.id === activeId
                return (
                  <a
                    key={item.id}
                    ref={(element) => {
                      if (element) itemRefs.current.set(item.id, element)
                      else itemRefs.current.delete(item.id)
                    }}
                    href={item.path}
                    data-slot="shell-nav-item"
                    data-item-id={item.id}
                    data-active={active ? "true" : "false"}
                    aria-current={active ? "page" : undefined}
                    aria-describedby={tooltip?.id === item.id ? `shell-nav-tooltip-${item.id}` : undefined}
                    onClick={(event) => handleClick(event, item)}
                    onPointerEnter={(event) => showTooltip(item, event.currentTarget)}
                    onPointerLeave={() => setTooltip(null)}
                    onFocus={(event) => showTooltip(item, event.currentTarget)}
                    onBlur={() => setTooltip(null)}
                    className={cn(
                      "relative z-10 flex h-10 w-full items-center gap-2.5 rounded-lg text-[14px] leading-[1.5] transition-colors",
                      collapsed ? "justify-center" : "px-2.5",
                      active
                        ? "text-white"
                        : "text-ink-300 hover:bg-white/[0.04] hover:text-white",
                    )}
                  >
                    <Icon
                      aria-hidden="true"
                      className={cn("size-[18px] shrink-0", active && "text-brand-400")}
                    />
                    {collapsed ? (
                      <span className="sr-only">{item.label}</span>
                    ) : (
                      <span className="truncate">{item.label}</span>
                    )}
                  </a>
                )
              })}
            </div>
          </div>
        ))}
      </div>

      {tooltip !== null && (
        <span
          role="tooltip"
          id={`shell-nav-tooltip-${tooltip.id}`}
          data-slot="shell-nav-tooltip"
          className="fixed z-50 -translate-y-1/2 rounded-md bg-ink-950 px-2 py-1 text-[12px] leading-[1.5] whitespace-nowrap text-ink-50 shadow-md"
          style={{ top: tooltip.top, left: tooltip.left }}
        >
          {tooltip.label}
        </span>
      )}
    </div>
  )
}

export interface AppShellProps {
  /** 导航配置由外部注入；外壳不写死任何业务菜单 */
  nav: NavConfig
  /** `requires` 的判定函数；不传时带 `requires` 的项按不可见处理 */
  canAccess?: NavAccessCheck
  /** 顶栏标题；侧栏品牌也用它，避免两个名字各写一份 */
  title?: string
  /**
   * 顶栏面包屑与页面标题（如「项目总览」）；不传时退回 `title`。
   * 侧栏品牌仍用 `title`，两者分开后页面名不会替换成品牌名。
   */
  pageTitle?: string
  /** 当前角色显示名（来自真实角色目录）；为空时不显示徽标。 */
  roleName?: string | null
  /**
   * 当前路径的起始值；不传则读 `window.location.pathname`。
   * 它只在挂载时读一次，之后随前进后退与外壳内导航更新；**父组件后续改这个 prop 不会同步**，
   * 需要受控路径请在调用方自己持有状态并重挂外壳。
   */
  pathname?: string
  /** 外层容器的额外类名；嵌在固定高度的容器里时用 `h-full min-h-0` 覆盖默认的整屏高度 */
  className?: string
  /**
   * 顶栏右侧、用户菜单占位左侧的自定义区域（如命令面板触发按钮）。
   * 不传时不渲染，不改变现有布局。
   */
  headerActions?: ReactNode
  /**
   * 顶栏「搜索」区域：渲染在面包屑之后、角色徽章之前，并自动靠右推挤。
   * 不传时布局与 F-08 完全一致。
   */
  headerSearch?: ReactNode
  /**
   * 侧栏顶部、主导航上方的自定义区域（如工作区切换器，F-30b）。
   * 不传时布局与 F-08 完全一致。
   */
  sidebarHeader?: ReactNode
  /**
   * 侧栏底部、主导航下方的自定义区域（如进入项目/返回公司，F-30b）。
   */
  sidebarFooter?: ReactNode
  children: ReactNode
}

/**
 * 应用外壳（F-08）：可折叠侧栏 + 顶栏 + 内容区。
 *
 * 边界：导航数据一律由 `nav` 注入；`requires` 只做显隐，不接真实角色判定；
 * 不含公司/项目切换器与整站路由层级；窄屏下侧栏变成可关闭的抽屉。
 */
export function AppShell({
  nav,
  canAccess,
  title = BRAND_ZH,
  pageTitle,
  roleName,
  pathname,
  className,
  headerActions,
  headerSearch,
  sidebarHeader,
  sidebarFooter,
  children,
}: AppShellProps) {
  const reduced = useReducedMotion()
  const path = usePathname(pathname)
  const currentTitle = pageTitle ?? title
  // 分组与选中项只在配置、判定函数或路径变化时重算，避免每次渲染都换新数组。
  const groups = useMemo(() => visibleNavGroups(nav, canAccess), [nav, canAccess])
  const activeId = useMemo(() => findActiveItem(groups, path)?.id ?? null, [groups, path])

  // 存储句柄只取一次：默认是 localStorage，取不到时为 null（按展开处理）。
  const [storage] = useState(() => defaultCollapsedStorage())
  const { collapsed, toggle } = useCollapsedState(storage)

  // 抽屉开合交给 Base UI 的 Dialog：Esc、点遮罩、焦点陷阱与关闭后回焦都由它负责。
  const [drawerOpen, setDrawerOpen] = useState(false)
  const isLgUp = useLgViewport()

  const railStyle = {
    ...motionVars("slow"),
    width: `${collapsed ? SIDEBAR_WIDTH_PX.collapsed : SIDEBAR_WIDTH_PX.expanded}px`,
  } as CSSProperties

  const railSidebarContext = useMemo(
    () => ({ collapsed, respondsToOpenRequest: isLgUp }),
    [collapsed, isLgUp],
  )
  const drawerSidebarContext = useMemo(
    () => ({ collapsed: false, respondsToOpenRequest: !isLgUp && drawerOpen }),
    [drawerOpen, isLgUp],
  )

  return (
    <div className={cn("flex min-h-dvh bg-background", className)}>
      <aside
        id={RAIL_ID}
        aria-label="侧边导航"
        data-slot="shell-sidebar"
        data-collapsed={collapsed ? "true" : "false"}
        className={cn(
          "relative hidden shrink-0 flex-col overflow-x-hidden border-r border-sidebar-border bg-sidebar px-3 pb-3 text-sidebar-foreground lg:flex",
          reduced ? "" : "shell-rail",
        )}
        style={railStyle}
      >
        <span
          aria-hidden="true"
          data-slot="shell-sidebar-topline"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-brand-500/70 to-transparent dark:via-brand-400/60"
        />
        <ShellSidebarProvider value={railSidebarContext}>
          <div className={cn("flex h-14 shrink-0 items-center gap-2.5", collapsed ? "justify-center" : "px-1")}>
            <BrandLogo
              dataSlot="shell-logo"
              alt={collapsed ? BRAND_ZH : ""}
              className={reduced ? "" : "shell-logo-shine"}
              style={motionVars("reveal") as CSSProperties}
            />
            {!collapsed && (
              <span className="flex min-w-0 flex-col justify-center">
                <span
                  data-slot="shell-brand-zh"
                  className="truncate text-[15px] leading-[1.5] font-semibold"
                >
                  {title}
                </span>
                <span
                  data-slot="shell-brand-en"
                  className="truncate whitespace-nowrap text-[12px] leading-[1.5] text-sidebar-foreground/60"
                >
                  {BRAND_EN}
                </span>
              </span>
            )}
          </div>
          {sidebarHeader ? (
            <div
              data-slot="shell-sidebar-header"
              className={cn("shrink-0 pb-1.5", collapsed && "flex justify-center")}
            >
              {sidebarHeader}
            </div>
          ) : null}
          {/*
            `-mx-3 px-3` 让导航的 padding box 覆盖整个侧栏宽度：
            选中指示器的橙条用 `left:-12px` 定位到侧栏最左边缘，
            overflow 裁剪发生在 padding edge，不加这两项时橙条会被裁掉。
          */}
          <nav
            aria-label="主导航"
            className="-mx-3 min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 pt-4"
          >
            <SidebarNav groups={groups} activeId={activeId} collapsed={collapsed} />
          </nav>
          {sidebarFooter ? (
            <div data-slot="shell-sidebar-footer" className="shrink-0">
              {sidebarFooter}
            </div>
          ) : null}
        </ShellSidebarProvider>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* `backdrop-blur` 会形成层叠上下文；没有 z-index 时整个顶栏会被内容区里 z-10 的
            总览 Hero / DotGrid 盖住，用户菜单下拉因此点不到。固定抬到内容区之上。 */}
        <header
          data-slot="shell-header"
          className="relative z-30 flex h-14 shrink-0 items-center gap-3 border-b border-border bg-white/80 px-6 backdrop-blur-md dark:bg-ink-950/55"
        >
          <button
            type="button"
            aria-label="打开导航"
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen(true)}
            className="inline-flex size-9 items-center justify-center rounded-[6.4px] text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
          >
            <Menu aria-hidden="true" className="size-4" />
          </button>
          <button
            type="button"
            aria-label={collapsed ? "展开侧栏" : "折叠侧栏"}
            aria-expanded={!collapsed}
            aria-controls={RAIL_ID}
            onClick={toggle}
            className="hidden size-9 items-center justify-center rounded-[6.4px] text-muted-foreground hover:bg-muted hover:text-foreground lg:inline-flex"
          >
            {collapsed ? (
              <PanelLeftOpen aria-hidden="true" className="size-4" />
            ) : (
              <PanelLeftClose aria-hidden="true" className="size-4" />
            )}
          </button>
          <nav
            aria-label="面包屑"
            className="block min-w-0 truncate text-[13px] leading-[1.5] text-muted-foreground"
          >
            工作台{" "}
            <span aria-hidden="true" className="text-muted-foreground">
              /
            </span>{" "}
            <span data-slot="shell-breadcrumb-current" className="font-medium text-foreground">
              {currentTitle}
            </span>
          </nav>
          {/* 页面标题保留在 DOM 里供读屏与既有用例使用，视觉上由面包屑承担。 */}
          <h1 className="sr-only">{currentTitle}</h1>
          {headerSearch ? (
            <div data-slot="shell-header-search" className="ml-auto flex min-w-0 items-center">
              {headerSearch}
            </div>
          ) : null}
          <div className={cn("flex items-center gap-3", headerSearch ? "" : "ml-auto")}>
            {roleName ? (
              <span
                data-slot="shell-role-badge"
                className="hidden h-7 items-center gap-1.5 rounded-full bg-brand-50 px-2.5 text-[12px] font-medium text-brand-700 sm:inline-flex dark:bg-brand-400/15 dark:text-brand-300"
              >
                <span aria-hidden="true" className="size-1.5 rounded-full bg-brand-500" />
                {roleName}
              </span>
            ) : null}
            <ThemeToggle />
            {/* 系统暂无通知功能，只保留视觉入口：不可点、无红点、无数字。 */}
            <button
              type="button"
              disabled
              aria-label="通知"
              title="通知功能暂未开放"
              className="inline-flex size-9 shrink-0 items-center justify-center rounded-[6.4px] border border-border bg-card text-muted-foreground"
            >
              <Bell aria-hidden="true" className="size-4" />
            </button>
            {headerActions ? (
              <div data-slot="shell-header-actions" className="flex items-center gap-2">
                {headerActions}
              </div>
            ) : null}
          </div>
          {headerActions || headerSearch ? null : (
            <div
              data-slot="shell-user-placeholder"
              className="ml-auto flex items-center gap-2 rounded-md py-1 pr-1 pl-2"
              aria-label="用户菜单占位"
            >
              <Avatar size="sm">
                <AvatarFallback>测</AvatarFallback>
              </Avatar>
              <span className="hidden text-[12px] leading-[1.5] text-muted-foreground sm:inline">测试-用户（演示）</span>
              <ChevronDown aria-hidden="true" className="size-3.5 text-muted-foreground" />
            </div>
          )}
        </header>

        <main className="min-h-0 flex-1 overflow-y-auto">
          <PageTransition key={path} className="px-6 pt-5 pb-10">
            {children}
          </PageTransition>
        </main>
      </div>

      <Drawer.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
        <Drawer.Portal>
          <Drawer.Backdrop
            data-slot="shell-drawer-mask"
            className={cn("fixed inset-0 z-40 bg-ink-950/50 lg:hidden", reduced ? "" : "shell-drawer-mask")}
            style={motionVars("normal") as CSSProperties}
          />
          <Drawer.Popup
            aria-label="侧边导航"
            data-slot="shell-drawer"
            className={cn(
              "fixed inset-y-0 left-0 z-50 flex flex-col bg-sidebar text-sidebar-foreground outline-none lg:hidden",
              reduced ? "" : "shell-drawer-panel",
            )}
            style={{ ...motionVars("slow"), width: `${SIDEBAR_WIDTH_PX.expanded}px` } as CSSProperties}
          >
            <ShellSidebarProvider value={drawerSidebarContext}>
              <div className="flex h-14 shrink-0 items-center justify-between gap-2 px-4">
                <div className="flex min-w-0 items-center gap-2.5">
                  <BrandLogo dataSlot="shell-drawer-logo" alt="" />
                  <span className="flex min-w-0 flex-col justify-center">
                    <span className="truncate text-[15px] leading-[1.5] font-semibold">{title}</span>
                    <span className="truncate whitespace-nowrap text-[12px] leading-[1.5] text-sidebar-foreground/60">
                      {BRAND_EN}
                    </span>
                  </span>
                </div>
                <Drawer.Close
                  aria-label="关闭导航抽屉"
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-sidebar-foreground/75 hover:bg-sidebar-accent"
                >
                  <X aria-hidden="true" className="size-4" />
                </Drawer.Close>
              </div>
              {sidebarHeader ? (
                <div data-slot="shell-sidebar-header" className="shrink-0 px-3 pb-2">
                  {sidebarHeader}
                </div>
              ) : null}
              <nav aria-label="主导航（抽屉）" className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
                <SidebarNav
                  groups={groups}
                  activeId={activeId}
                  collapsed={false}
                  onNavigate={() => setDrawerOpen(false)}
                />
              </nav>
              {sidebarFooter ? (
                <div data-slot="shell-sidebar-footer" className="shrink-0">
                  {sidebarFooter}
                </div>
              ) : null}
            </ShellSidebarProvider>
          </Drawer.Popup>
        </Drawer.Portal>
      </Drawer.Root>
    </div>
  )
}
