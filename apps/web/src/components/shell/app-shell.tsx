import { moveChoiceFocus } from "@/components/ui/choice-navigation"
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
import { createPortal } from "react-dom"
import { Dialog as Drawer } from "@base-ui/react/dialog"
import { Bell, Menu, PanelLeftClose, PanelLeftOpen, X } from "lucide-react"
import { cn } from "cn"

import { AppShell as LanyunShell, Sidebar, SideBrand, NavGroup as NavigationGroup, NavItem as NavigationItem, Page } from "@lanyun/ui"
import { EmptyState } from "@/components/business/empty-state"
import { PageTransition, motionVars, useReducedMotion } from "@/components/motion"
import { BRAND_EN, BRAND_ZH } from "@/lib/brand"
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
import { PageTabs } from "./page-tabs"
import { useFormDismiss } from "../form-dialog/use-form-dismiss"
import "./shell.css"

/** 岚云侧栏展开 232px，收起时保留项目原有的图标栏。 */
export const SIDEBAR_WIDTH_PX = { expanded: 232, collapsed: 64 } as const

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
    // 侧栏切换会卸载账号表单及项目切换器。浮层关闭后再切换导航宿主。
    const observer = new MutationObserver(syncLayout)
    function syncLayout() {
      if (document.querySelector(".ly-side-layer, .ly-acenter, [data-slot=dialog-content]")) {
        observer.observe(document.body, { childList: true, subtree: true })
        return
      }
      observer.disconnect()
      setIsLgUp(media.matches)
    }
    syncLayout()
    media.addEventListener("change", syncLayout)
    return () => {
      observer.disconnect()
      media.removeEventListener("change", syncLayout)
    }
  }, [])

  return isLgUp
}

interface SidebarNavProps {
  groups: readonly NavGroup[]
  activeId: string | null
  collapsed: boolean
  onNavigate: (target: string) => void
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
  const nav = useRef<HTMLDivElement>(null)
  const [tooltip, setTooltip] = useState<{ id: string; label: string; top: number; left: number } | null>(null)

  useLayoutEffect(() => {
    const place = () => {
      const indicator = indicatorRef.current
      const active = activeId === null ? undefined : nav.current?.querySelector<HTMLElement>('[aria-current="page"]')
      if (!indicator) return
      indicator.style.transform = `translate3d(0, ${active?.offsetTop ?? 0}px, 0)`
      indicator.style.height = `${active?.offsetHeight ?? 0}px`
    }

    place()
    window.addEventListener("resize", place)
    return () => window.removeEventListener("resize", place)
  }, [activeId, collapsed, groups])

  // 从标签、搜索或浏览器历史进入时，短屏也能直接看见当前菜单。
  useLayoutEffect(() => {
    setTooltip(null)
    nav.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest" })
  }, [activeId, collapsed])

  useEffect(() => {
    if (!tooltip) return
    const hide = () => setTooltip(null)
    window.addEventListener("scroll", hide, true)
    window.addEventListener("resize", hide)
    return () => {
      window.removeEventListener("scroll", hide, true)
      window.removeEventListener("resize", hide)
    }
  }, [tooltip])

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
    onNavigate(item.path)
  }

  if (groups.length === 0) {
    return (
      <EmptyState
        className="py-10"
        title="暂无导航项"
        description="请联系管理员确认账号权限。"
      />
    )
  }

  return (
    <div ref={nav} className="relative" data-slot="shell-nav"
      onKeyDown={(event) => { if (event.key === "Escape") setTooltip(null) }}
    >
      {activeId !== null && (
        <span
          ref={indicatorRef}
          aria-hidden="true"
          data-slot="shell-nav-indicator"
          data-active-id={activeId}
          data-motion-state={reduced ? "static" : "animated"}
          className={cn(
            "pointer-events-none absolute left-0 top-0 w-0.5 rounded-full bg-primary",
            reduced ? "" : "shell-nav-indicator",
          )}
          style={motionVars("normal") as CSSProperties}
        />
      )}

      {groups.map((group) => (
        <NavigationGroup key={group.id} label={collapsed ? undefined : group.label}>
          {group.items.map((item) => {
            const Icon = resolveNavIcon(item.icon)
            const icon = <Icon aria-hidden="true" size={16} />
            const active = item.id === activeId
            return (
              <NavigationItem
                key={item.id}
                href={item.path}
                current={active}
                icon={collapsed ? undefined : icon}
                aria-label={item.label}
                data-slot="shell-nav-item"
                data-item-id={item.id}
                data-active={active}
                aria-describedby={tooltip?.id === item.id ? `shell-nav-tooltip-${item.id}` : undefined}
                onClick={(event) => handleClick(event, item)}
                onPointerEnter={(event) => showTooltip(item, event.currentTarget)}
                onPointerLeave={() => setTooltip(null)}
                onFocus={(event) => showTooltip(item, event.currentTarget)}
                onBlur={() => setTooltip(null)}
              >
                {collapsed ? (
                  <span className="flex justify-center">
                    {icon}
                    <span className="sr-only">{item.label}</span>
                  </span>
                ) : item.label}
              </NavigationItem>
            )
          })}
        </NavigationGroup>
      ))}

      {tooltip !== null && createPortal(
        <span
          role="tooltip"
          id={`shell-nav-tooltip-${tooltip.id}`}
          data-slot="shell-nav-tooltip"
          className="ly-tooltip cspms-hint -translate-y-1/2"
          style={{ top: tooltip.top, left: tooltip.left }} // lanyun-ui-check-ignore 按折叠菜单的实测位置锚定键盘和鼠标提示
        >
          {tooltip.label}
        </span>,
        document.body,
      )}
    </div>
  )
}

export interface AppShellProps {
  /** 导航配置由外部注入；外壳不写死任何业务菜单 */
  nav: NavConfig
  /** `requires` 的判定函数；不传时带 `requires` 的项按不可见处理 */
  canAccess?: NavAccessCheck
  /** 侧栏品牌名 */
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
   * 侧栏底部的账号入口。
   * 不传时不渲染，不改变现有布局。
   */
  headerActions?: ReactNode
  /** 当前工作区的通知入口。 */
  notifications?: ReactNode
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
  notifications,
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
  const activeItem = useMemo(() => findActiveItem(groups, path), [groups, path])
  const activeId = activeItem?.id ?? null
  const pages = groups.flatMap((group) => group.items)
  const leave = useRef<() => void>(() => undefined)
  const main = useRef<HTMLDivElement>(null)
  const { requestClose, discardDialog } = useFormDismiss({
    open: true,
    dirty: true,
    onClose: () => leave.current(),
  })

  function beforeLeave(action: () => void, changingPage = true) {
    const upload = main.current?.querySelector("[data-upload-state]")
    if (upload?.getAttribute("data-upload-state") === "busy") return
    leave.current = action
    if (upload && changingPage) requestClose()
    else action()
  }

  function visit(target: string, afterLeave?: () => void) {
    beforeLeave(() => {
      afterLeave?.()
      navigateTo(target)
    }, target !== path)
  }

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

  useEffect(() => {
    setDrawerOpen(false)
  }, [isLgUp, path])

  function sidebar(drawer: boolean) {
    const compact = !drawer && collapsed
    const brand = sidebarHeader ?? (
      <SideBrand
        logo={<img src="/logo.png" alt={compact ? title : ""} />}
        name={compact ? null : title}
        caption={compact ? undefined : BRAND_EN}
      />
    )
    const footer = (
      <div className="flex w-full min-w-0 flex-col gap-2">
        {sidebarFooter && <div data-slot="shell-sidebar-footer" data-ly-mode="dark" className="empty:hidden">{sidebarFooter}</div>}
        {headerActions && <div data-slot="shell-header-actions">{headerActions}</div>}
      </div>
    )
    return (
      <ShellSidebarProvider value={{ collapsed: compact, respondsToOpenRequest: drawer || isLgUp, drawer, roleName, beforeLeave }}>
        <Sidebar
          tone="dark"
          brand={sidebarHeader ? <div data-slot="shell-sidebar-header" className={drawer ? "relative z-1" : undefined}>{brand}</div> : brand}
          footer={sidebarFooter || headerActions ? footer : undefined}
        >
          <SidebarNav
            groups={groups}
            activeId={activeId}
            collapsed={compact}
            onNavigate={(target) => visit(target, () => setDrawerOpen(false))}
          />
        </Sidebar>
      </ShellSidebarProvider>
    )
  }

  const rail = (
    <aside
      id={RAIL_ID}
      aria-label="侧边导航"
      data-slot="shell-sidebar"
      data-collapsed={collapsed}
      className={reduced ? undefined : "shell-rail"}
      style={railStyle}
    >
      {sidebar(false)}
    </aside>
  )

  const tabs = (
    <header data-slot="shell-header" className="relative z-30 flex min-w-0 items-center gap-2 backdrop-blur-md">
      <button
        type="button"
        aria-label="打开导航"
        aria-expanded={drawerOpen}
        onClick={() => setDrawerOpen(true)}
        className="inline-flex size-7 shrink-0 items-center justify-center self-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
      >
        <Menu aria-hidden="true" className="size-4" />
      </button>
      <button
        type="button"
        aria-label={collapsed ? "展开侧栏" : "折叠侧栏"}
        aria-expanded={!collapsed}
        aria-controls={RAIL_ID}
        onClick={toggle}
        className="hidden size-7 shrink-0 items-center justify-center self-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground lg:inline-flex"
      >
        {collapsed ? (
          <PanelLeftOpen aria-hidden="true" className="size-4" />
        ) : (
          <PanelLeftClose aria-hidden="true" className="size-4" />
        )}
      </button>
      <PageTabs path={path} pages={pages} current={activeItem?.path} title={currentTitle} visit={visit} />
      <nav className="sr-only" aria-label="面包屑">
        工作台 / <span data-slot="shell-breadcrumb-current">{currentTitle}</span>
      </nav>
      <h1 className="sr-only">{currentTitle}</h1> {/* lanyun-ui-check-ignore 读屏专用标题，页面上不可见 */}
      {headerSearch ? (
        <div data-slot="shell-header-search" className="ml-auto flex min-w-0 items-center self-center">
          <ShellSidebarProvider value={{ collapsed, beforeLeave, respondsToOpenRequest: false }}>
            {headerSearch}
          </ShellSidebarProvider>
        </div>
      ) : null}
      <div className={cn("flex shrink-0 items-center gap-1 self-center", headerSearch ? "" : "ml-auto")}>
        {roleName ? (
          <span
            data-slot="shell-role-badge"
            className="hidden h-7 items-center gap-1 rounded-full bg-accent px-2 ly-footnote font-medium text-accent-foreground sm:inline-flex"
          >
            <span aria-hidden="true" className="size-1.5 rounded-full bg-brand-500" />
            {roleName}
          </span>
        ) : null}
        <ThemeToggle />
        {notifications ?? (
          <button
            type="button"
            disabled
            aria-label="通知"
            data-hint="通知功能暂未开放"
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-card text-muted-foreground"
          >
            <Bell aria-hidden="true" className="size-4" />
          </button>
        )}
      </div>
    </header>
  )

  const pageOwnsLayout = activeId === "project-home"
    || activeId === "company-overview" || activeId === "platform-home-users"
    || activeId === "platform-company-accounts"
  const content = (
    <div ref={main} className="shell-main min-h-0 flex-1 overflow-auto"
      onClick={(event) => {
        if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
        const link = (event.target as Element).closest("a")
        if (!link || link.target || link.download || link.hasAttribute("download") || link.hash) return
        if (link.origin !== window.location.origin || link.pathname === path) return
        if (!findActiveItem(groups, link.pathname)) return
        event.preventDefault()
        visit(link.pathname + link.search)
      }}>
      <PageTransition key={path} onKeyDown={moveChoiceFocus} className={pageOwnsLayout ? "flex h-full min-h-0 flex-col" : "shell-page"}>
        {children}
      </PageTransition>
    </div>
  )

  return (
    <>
      <LanyunShell className={cn("cspms-shell", activeId?.startsWith("project-") && "project-workspace", className)} sidebar={isLgUp ? rail : undefined} tabs={tabs}>
        {pageOwnsLayout ? content : <Page layout="fill">{content}</Page>}
      </LanyunShell>
      <Drawer.Root open={drawerOpen} onOpenChange={(next, details) => {
        if (details.reason === "escape-key" && document.querySelector(".ly-side-layer, .ly-acenter")) {
          // 让岚云项目面板和账号菜单先处理 Esc，抽屉保持打开。
          details.cancel()
          details.allowPropagation()
          return
        }
        setDrawerOpen(next)
      }}>
        <Drawer.Portal>
          <Drawer.Backdrop
            data-slot="shell-drawer-mask"
            className={cn("fixed inset-0 z-40 bg-ink-950/50", reduced ? "" : "shell-drawer-mask")}
            style={motionVars("normal") as CSSProperties}
          />
          <Drawer.Popup
            aria-label="侧边导航"
            data-slot="shell-drawer"
            className={cn(
              "fixed inset-y-0 left-0 z-50 flex flex-col bg-sidebar text-sidebar-foreground outline-none",
              reduced ? "" : "shell-drawer-panel",
            )}
            style={motionVars("slow") as CSSProperties}
          >
            <Drawer.Close data-ly-mode="dark" aria-label="关闭导航抽屉" className="ly-close absolute top-3 right-2 z-10">
              <X aria-hidden="true" className="size-4" />
            </Drawer.Close>
            {sidebar(true)}
          </Drawer.Popup>
        </Drawer.Portal>
      </Drawer.Root>
      {discardDialog}
    </>
  )
}
