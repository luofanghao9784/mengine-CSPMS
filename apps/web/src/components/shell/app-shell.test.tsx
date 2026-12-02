import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { stubMatchMedia } from "@/test/motion-env"
import { AppShell, SIDEBAR_WIDTH_PX } from "./app-shell"
import { DEMO_NAV_ACCESS, DEMO_NAV_CONFIG, type NavConfig } from "./nav-config"
import { SIDEBAR_COLLAPSED_KEY } from "./shell-state"

const renderShell = (props: Partial<Parameters<typeof AppShell>[0]> = {}) =>
  render(
    <AppShell nav={DEMO_NAV_CONFIG} canAccess={DEMO_NAV_ACCESS} {...props}>
      <p>测试-内容区（演示）</p>
    </AppShell>,
  )

const rail = () => screen.getByRole("complementary", { name: "侧边导航" })
const mainNav = () => screen.getByRole("navigation", { name: "主导航" })

beforeEach(() => {
  window.localStorage.clear()
  document.documentElement.classList.remove("dark")
  window.history.pushState({}, "", "/")
  stubMatchMedia(false)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
  document.documentElement.classList.remove("dark")
})

describe("验收 1：折叠 / 展开", () => {
  it("正向：点折叠按钮后宽度变 64px，再点回 248px", async () => {
    const user = userEvent.setup()
    renderShell()

    expect(rail()).toHaveStyle({ width: `${SIDEBAR_WIDTH_PX.expanded}px` })
    expect(rail()).toHaveAttribute("data-collapsed", "false")

    await user.click(screen.getByRole("button", { name: "折叠侧栏" }))

    expect(rail()).toHaveStyle({ width: `${SIDEBAR_WIDTH_PX.collapsed}px` })
    expect(rail()).toHaveAttribute("data-collapsed", "true")

    await user.click(screen.getByRole("button", { name: "展开侧栏" }))

    expect(rail()).toHaveStyle({ width: `${SIDEBAR_WIDTH_PX.expanded}px` })
    expect(rail()).toHaveAttribute("data-collapsed", "false")
  })

  it("正向：折叠状态写入 localStorage，重新挂载后仍是折叠", async () => {
    const user = userEvent.setup()
    const first = renderShell()
    await user.click(screen.getByRole("button", { name: "折叠侧栏" }))

    expect(window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe("1")

    first.unmount()
    renderShell()

    expect(rail()).toHaveAttribute("data-collapsed", "true")
    expect(rail()).toHaveStyle({ width: `${SIDEBAR_WIDTH_PX.collapsed}px` })
  })

  it("反向：localStorage 里没有记录时默认展开，不把缺失当成折叠", () => {
    renderShell()

    expect(window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBeNull()
    expect(rail()).toHaveAttribute("data-collapsed", "false")
  })

  it("正向：折叠态没有可见文字，悬停与聚焦时给出 tooltip", async () => {
    const user = userEvent.setup()
    renderShell({ nav: DEMO_NAV_CONFIG })

    await user.click(screen.getByRole("button", { name: "折叠侧栏" }))

    const item = within(rail()).getByRole("link", { name: "测试-总览（演示）" })
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument()

    await user.hover(item)
    const tooltip = await screen.findByRole("tooltip")
    expect(tooltip).toHaveTextContent("测试-总览（演示）")
    expect(item).toHaveAttribute("aria-describedby", tooltip.id)

    await user.unhover(item)
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument()

    item.focus()
    expect(await screen.findByRole("tooltip")).toHaveTextContent("测试-总览（演示）")
  })

  it("反向：展开态不显示 tooltip，避免重复朗读", async () => {
    const user = userEvent.setup()
    renderShell()

    await user.hover(within(rail()).getByRole("link", { name: "测试-总览（演示）" }))

    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument()
  })
})

describe("F-83：侧栏字号放大（老板反馈：侧栏与右侧正文观感一致）", () => {
  it("正向：导航项 14px / 行高 1.5、图标 18px、项高 40px，项与项之间仍无间距", () => {
    renderShell({ pathname: "/test-overview" })

    const items = within(mainNav()).getAllByRole("link")
    expect(items).toHaveLength(2)
    for (const item of items) {
      expect(item).toHaveClass("h-10")
      expect(item).toHaveClass("text-[14px]")
      expect(item).toHaveClass("leading-[1.5]")
      expect(item.querySelector("svg")).toHaveClass("size-[18px]")
    }
    // 同一分组内两项是相邻兄弟：中间没有额外间距包裹层，节距就是项高 40px。
    expect(items[0]?.nextElementSibling).toBe(items[1])
  })

  it("正向：分组标题 12px、品牌名 15px，展开宽度 248px", () => {
    renderShell()

    expect(SIDEBAR_WIDTH_PX.expanded).toBe(248)
    expect(rail()).toHaveStyle({ width: "248px" })
    expect(within(mainNav()).getByText("测试分组（演示）")).toHaveClass(
      "text-[12px]",
      "leading-[1.5]",
    )
    expect(within(rail()).getByText("梦擎监理管理系统")).toHaveClass("text-[15px]", "leading-[1.5]")
  })

  it("正向：品牌区中文 15px + 英文短名 12px muted 单行，logo 有浅色圆角底板", () => {
    renderShell()

    const chinese = within(rail()).getByText("梦擎监理管理系统")
    expect(chinese).toHaveClass("text-[15px]", "leading-[1.5]", "font-semibold")

    const english = within(rail()).getByText("Mengine CSPMS")
    expect(english).toHaveClass(
      "text-[12px]",
      "leading-[1.5]",
      "whitespace-nowrap",
      "truncate",
      "text-sidebar-foreground/60",
    )

    const logo = rail().querySelector('[data-slot="shell-logo"]')
    expect(logo).not.toBeNull()
    expect(logo).toHaveClass("size-8", "bg-white", "rounded-lg")
    // 中文与英文两行所在行与 logo 一起垂直居中。
    expect(logo?.parentElement).toHaveClass("items-center")

    const image = logo?.querySelector("img")
    expect(image).toHaveAttribute("src", "/logo.png")
    // 旁边已有可见中文名，logo 按装饰性处理，不重复朗读。
    expect(image).toHaveAttribute("alt", "")
    expect(image).toHaveClass("object-contain", "size-7")
  })

  it("正向：折叠态只保留 logo，不显示中英文文字，logo 用品牌名作替代文本", async () => {
    const user = userEvent.setup()
    renderShell()

    await user.click(screen.getByRole("button", { name: "折叠侧栏" }))

    expect(within(rail()).queryByText("梦擎监理管理系统")).not.toBeInTheDocument()
    expect(within(rail()).queryByText("Mengine CSPMS")).not.toBeInTheDocument()

    const logo = rail().querySelector('[data-slot="shell-logo"]')
    expect(logo).not.toBeNull()
    expect(logo?.querySelector("img")).toHaveAttribute("alt", "梦擎监理管理系统")
  })

  it("正向：折叠态图标仍居中、项高 40px", async () => {
    const user = userEvent.setup()
    renderShell()

    await user.click(screen.getByRole("button", { name: "折叠侧栏" }))

    for (const item of within(mainNav()).getAllByRole("link")) {
      expect(item).toHaveClass("h-10")
      expect(item).toHaveClass("justify-center")
      expect(item.querySelector("svg")).toHaveClass("size-[18px]")
    }
  })
})

describe("顶栏", () => {
  it("正向：渲染标题与用户菜单占位", () => {
    renderShell({ title: "测试-标题（演示）" })

    expect(screen.getByRole("heading", { level: 1, name: "测试-标题（演示）" })).toBeInTheDocument()
    expect(screen.getByLabelText("用户菜单占位")).toHaveTextContent("测试-用户（演示）")
  })

  it("正向：面包屑显示「工作台 / 页名」，页名取 pageTitle，标题 h1 仍保留", () => {
    renderShell({ title: "梦擎监理管理系统", pageTitle: "测试-页名（演示）" })

    const breadcrumb = screen.getByRole("navigation", { name: "面包屑" })
    expect(breadcrumb).toHaveTextContent("工作台 / 测试-页名（演示）")
    expect(screen.getByRole("heading", { level: 1, name: "测试-页名（演示）" })).toBeInTheDocument()
    // 侧栏品牌仍用 title，不被页名替换。
    expect(within(rail()).getByText("梦擎监理管理系统")).toBeInTheDocument()
  })

  it("正向：传入真实角色名时显示徽标，不传时不渲染", () => {
    const first = renderShell({ roleName: "公司管理员" })
    expect(screen.getByText("公司管理员")).toBeInTheDocument()
    expect(document.querySelector('[data-slot="shell-role-badge"]')).not.toBeNull()
    first.unmount()

    renderShell({ roleName: null })
    expect(document.querySelector('[data-slot="shell-role-badge"]')).toBeNull()
  })

  it("正向：铃铛是禁用的视觉入口，无红点、无数字、无点击行为", async () => {
    const user = userEvent.setup()
    renderShell()

    const bell = screen.getByRole("button", { name: "通知" })
    expect(bell).toBeDisabled()
    expect(bell).toHaveAttribute("title", "通知功能暂未开放")
    expect(bell.textContent).toBe("")
    expect(bell.querySelector("[data-slot='badge']")).toBeNull()

    await user.click(bell)
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("反向：传入 headerActions 时真实顶栏不再渲染「测试-用户（演示）」占位", () => {
    renderShell({ headerActions: <button type="button">真实用户菜单</button> })

    expect(screen.queryByLabelText("用户菜单占位")).not.toBeInTheDocument()
    expect(screen.queryByText("测试-用户（演示）")).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "真实用户菜单" })).toBeInTheDocument()
  })

  it("正向：顶栏有明暗切换按钮，aria-pressed 随切换变化", async () => {
    const user = userEvent.setup()
    renderShell()

    const lightToggle = screen.getByRole("button", { name: "切换为深色模式" })
    expect(lightToggle).toHaveAttribute("aria-pressed", "false")
    expect(document.documentElement).not.toHaveClass("dark")

    await user.click(lightToggle)

    const darkToggle = screen.getByRole("button", { name: "切换为浅色模式" })
    expect(darkToggle).toHaveAttribute("aria-pressed", "true")
    expect(document.documentElement).toHaveClass("dark")
    expect(window.localStorage.getItem("cspms-theme")).toBe("dark")

    await user.click(darkToggle)

    expect(screen.getByRole("button", { name: "切换为深色模式" })).toHaveAttribute(
      "aria-pressed",
      "false",
    )
    expect(document.documentElement).not.toHaveClass("dark")
  })

  it("正向（回归）：顶栏相对定位且层级高于内容区，用户菜单不被总览装饰层遮挡", () => {
    renderShell()

    const header = document.querySelector('[data-slot="shell-header"]')
    expect(header).not.toBeNull()
    expect(header).toHaveClass("relative")
    expect(header).toHaveClass("z-30")
    // 半透明模糊保留；层级问题靠 z-index 解决，不是把 backdrop-blur 删掉。
    expect(header).toHaveClass("backdrop-blur-md")
  })
})

describe("验收 2：键盘操作、选中高亮与滑动指示器", () => {
  it("正向：Tab 依次经过两个导航项与顶栏两个按钮", async () => {
    const user = userEvent.setup()
    renderShell()

    await user.tab()
    expect(within(rail()).getByRole("link", { name: "测试-总览（演示）" })).toHaveFocus()

    await user.tab()
    expect(within(rail()).getByRole("link", { name: "测试-记录（演示）" })).toHaveFocus()

    await user.tab()
    expect(screen.getByRole("button", { name: "打开导航" })).toHaveFocus()

    await user.tab()
    expect(screen.getByRole("button", { name: "折叠侧栏" })).toHaveFocus()
  })

  it("正向：折叠按钮可用 Enter 操作，焦点停留不变", async () => {
    const user = userEvent.setup()
    renderShell()

    screen.getByRole("button", { name: "折叠侧栏" }).focus()
    await user.keyboard("{Enter}")

    expect(rail()).toHaveAttribute("data-collapsed", "true")
    expect(screen.getByRole("button", { name: "展开侧栏" })).toHaveFocus()
  })

  it("正向：Enter 激活导航项，选中项随路径变化，指示器跟随", async () => {
    const user = userEvent.setup()
    renderShell({ pathname: "/test-overview" })

    const first = within(rail()).getByRole("link", { name: "测试-总览（演示）" })
    const second = within(rail()).getByRole("link", { name: "测试-记录（演示）" })

    expect(first).toHaveAttribute("aria-current", "page")
    expect(second).not.toHaveAttribute("aria-current")

    second.focus()
    await user.keyboard("{Enter}")

    expect(second).toHaveAttribute("aria-current", "page")
    expect(first).not.toHaveAttribute("aria-current")
    expect(window.location.pathname).toBe("/test-records")
    expect(rail().querySelector('[data-slot="shell-nav-indicator"]')).toHaveAttribute(
      "data-active-id",
      "test-records",
    )
  })

  it("正向：普通左键点击才走页内导航，并压入一条历史记录", async () => {
    const user = userEvent.setup()
    renderShell({ pathname: "/test-overview" })
    const lengthBefore = window.history.length

    await user.click(within(rail()).getByRole("link", { name: "测试-记录（演示）" }))

    expect(window.location.pathname).toBe("/test-records")
    expect(window.history.length).toBe(lengthBefore + 1)
  })

  it("反向：Ctrl / Cmd / Shift / Alt 点击都不被拦截，交给浏览器原生打开", () => {
    window.history.pushState({}, "", "/test-overview")
    renderShell()
    const link = within(rail()).getByRole("link", { name: "测试-记录（演示）" })

    // jsdom 不会真的开新标签；这里看的是「有没有被 preventDefault」——
    // 被拦截后事件不可取消，dispatchEvent 返回 false。原生行为保真才返回 true。
    const modifierClicks = [
      { label: "Ctrl", init: { button: 0, ctrlKey: true } },
      { label: "Cmd", init: { button: 0, metaKey: true } },
      { label: "Shift", init: { button: 0, shiftKey: true } },
      { label: "Alt", init: { button: 0, altKey: true } },
    ]

    for (const { label, init } of modifierClicks) {
      const event = new MouseEvent("click", { bubbles: true, cancelable: true, ...init })
      const notPrevented = link.dispatchEvent(event)

      expect(event.defaultPrevented, label).toBe(false)
      expect(notPrevented, label).toBe(true)
      // 未被拦截，就不该被改成页内导航的目标路径
      expect(window.location.pathname, label).toBe("/test-overview")
      expect(link, label).not.toHaveAttribute("aria-current", "page")
    }
  })

  it("反向：中键点击不触发页内导航（真实浏览器只派发 auxclick，不派发 click）", () => {
    window.history.pushState({}, "", "/test-overview")
    renderShell()
    const link = within(rail()).getByRole("link", { name: "测试-记录（演示）" })

    // 真实浏览器里中键不派发 click 事件，所以外壳的 onClick 根本不会被调用；
    // 这里按真实行为派发 auxclick，并确认没有任何监听把它的默认行为拦掉。
    const auxClick = new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 })
    const notPrevented = link.dispatchEvent(auxClick)

    expect(auxClick.defaultPrevented).toBe(false)
    expect(notPrevented).toBe(true)
    // 兜底：即便某些环境下中键也派发了 click，button 守卫也会放行。
    const clickWithMiddleButton = new MouseEvent("click", { bubbles: true, cancelable: true, button: 1 })
    expect(link.dispatchEvent(clickWithMiddleButton)).toBe(true)
    expect(clickWithMiddleButton.defaultPrevented).toBe(false)

    expect(window.location.pathname).toBe("/test-overview")
  })

  it("正向：浏览器前进后退时选中项跟着回退", async () => {
    const user = userEvent.setup()
    window.history.pushState({}, "", "/test-overview")
    renderShell()

    await user.click(within(rail()).getByRole("link", { name: "测试-记录（演示）" }))
    expect(within(rail()).getByRole("link", { name: "测试-记录（演示）" })).toHaveAttribute("aria-current", "page")

    window.history.back()
    await screen.findByRole("link", { name: "测试-总览（演示）" })

    expect(await screen.findByRole("link", { name: "测试-总览（演示）" })).toHaveAttribute("aria-current", "page")
  })

  it("正向：指示器位置与高度取自选中项的实际几何，切换选中项后重新定位", async () => {
    const user = userEvent.setup()
    const geometry: Record<string, { top: number; height: number }> = {
      "test-overview": { top: 24, height: 32 },
      "test-records": { top: 60, height: 32 },
    }
    // jsdom 不做布局，offsetTop / offsetHeight 恒为 0；按 item-id 伪造几何量，
    // 这样能真正验证「指示器跟着选中项走」的计算，而不是只看有没有挂类名。
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function offsetTop(
      this: HTMLElement,
    ) {
      const itemId = this.getAttribute("data-item-id")
      return itemId === null ? 0 : (geometry[itemId]?.top ?? 0)
    })
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function offsetHeight(
      this: HTMLElement,
    ) {
      const itemId = this.getAttribute("data-item-id")
      return itemId === null ? 0 : (geometry[itemId]?.height ?? 0)
    })

    renderShell({ pathname: "/test-overview" })
    const indicator = () => rail().querySelector<HTMLElement>('[data-slot="shell-nav-indicator"]')

    expect(indicator()?.style.transform).toBe("translate3d(0px, 24px, 0px)")
    expect(indicator()?.style.height).toBe("32px")

    await user.click(within(rail()).getByRole("link", { name: "测试-记录（演示）" }))

    expect(indicator()?.style.transform).toBe("translate3d(0px, 60px, 0px)")
    expect(indicator()?.style.height).toBe("32px")
  })

  it("反向：指示器与分组容器同级，选中后分组不整体位移", async () => {
    const user = userEvent.setup()
    renderShell({ pathname: "/test-overview" })

    const nav = rail().querySelector('[data-slot="shell-nav"]')
    const groupsBox = nav?.querySelector(":scope > .space-y-4")
    expect(groupsBox).not.toBeNull()
    // 指示器若插在分组容器外面成为它的兄弟，`:first-child` 之类的选择器会失效、分组整体下移。
    const indicator = rail().querySelector('[data-slot="shell-nav-indicator"]')
    expect(indicator?.parentElement).toBe(nav)
    expect(groupsBox?.parentElement).toBe(nav)

    const before = Array.from(rail().querySelectorAll('[data-slot="shell-nav-group"]')).map((node) => node.className)

    await user.click(within(rail()).getByRole("link", { name: "测试-记录（演示）" }))

    const after = Array.from(rail().querySelectorAll('[data-slot="shell-nav-group"]')).map((node) => node.className)
    expect(after).toEqual(before)
  })

  it("反向：路径不匹配任何导航项时没有选中项，也不渲染指示器", () => {
    renderShell({ pathname: "/no-such-page" })

    expect(rail().querySelector('[aria-current="page"]')).toBeNull()
    expect(rail().querySelector('[data-slot="shell-nav-indicator"]')).toBeNull()
  })
})

describe("验收 3：减少动态效果", () => {
  it("正向：常规偏好下侧栏与指示器带过渡类，指示器标记为 animated", () => {
    renderShell({ pathname: "/test-overview" })

    expect(rail().className).toContain("shell-rail")
    const indicator = rail().querySelector('[data-slot="shell-nav-indicator"]')
    expect(indicator?.className).toContain("shell-nav-indicator")
    expect(indicator).toHaveAttribute("data-motion-state", "animated")
  })

  it("反向：prefers-reduced-motion 下没有滑动与过渡类，内容区也不播放进入动效", () => {
    stubMatchMedia(true)
    renderShell({ pathname: "/test-overview" })

    expect(rail().className).not.toContain("shell-rail")
    const indicator = rail().querySelector('[data-slot="shell-nav-indicator"]')
    expect(indicator?.className).not.toContain("shell-nav-indicator")
    expect(indicator).toHaveAttribute("data-motion-state", "static")
    expect(document.querySelector(".motion-page-enter")).toBeNull()
  })

  it("反向：减少动态效果下抽屉与遮罩同样不带动画类", async () => {
    stubMatchMedia(true)
    const user = userEvent.setup()
    renderShell()

    await user.click(screen.getByRole("button", { name: "打开导航" }))

    expect(screen.getByRole("dialog", { name: "侧边导航" }).className).not.toContain("shell-drawer-panel")
    expect(document.querySelector('[data-slot="shell-drawer-mask"]')?.className).not.toContain("shell-drawer-mask")
  })
})

describe("验收 4：导航配置为空或图标未知", () => {
  it("正向：空配置不崩溃，显示空态文案", () => {
    renderShell({ nav: { groups: [] } })

    expect(screen.getAllByText("暂无导航项").length).toBeGreaterThan(0)
    expect(screen.getByText("测试-内容区（演示）")).toBeInTheDocument()
  })

  it("正向：图标名不认识时回退到占位图标，导航项照常可用", () => {
    const nav: NavConfig = {
      groups: [
        {
          id: "unknown-icon",
          label: "测试分组（演示）",
          items: [{ id: "unknown", label: "测试-未知图标（演示）", icon: "不存在的图标名", path: "/test-unknown" }],
        },
      ],
    }

    renderShell({ nav, pathname: "/test-unknown" })

    const item = within(rail()).getByRole("link", { name: "测试-未知图标（演示）" })
    expect(item).toHaveAttribute("aria-current", "page")
    expect(item.querySelector("svg")).not.toBeNull()
  })

  it("反向：分组里所有项都被 requires 过滤掉时，显示空态而不是空分组标题", () => {
    const nav: NavConfig = {
      groups: [
        {
          id: "gated-only",
          label: "测试分组（演示）",
          items: [{ id: "gated", label: "测试-门槛项（演示）", icon: "gauge", path: "/test-gated", requires: "test-key" }],
        },
      ],
    }

    renderShell({ nav, canAccess: () => false })

    expect(within(rail()).queryByText("测试分组（演示）")).not.toBeInTheDocument()
    expect(screen.getAllByText("暂无导航项").length).toBeGreaterThan(0)
  })
})

describe("验收 5：窄屏抽屉", () => {
  it("正向：打开后出现模态抽屉，关闭按钮把焦点送回触发按钮", async () => {
    const user = userEvent.setup()
    renderShell()

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()

    const trigger = screen.getByRole("button", { name: "打开导航" })
    await user.click(trigger)

    const dialog = screen.getByRole("dialog", { name: "侧边导航" })
    expect(dialog).toHaveAttribute("data-slot", "shell-drawer")
    expect(trigger).toHaveAttribute("aria-expanded", "true")
    expect(within(dialog).getByRole("link", { name: "测试-总览（演示）" })).toBeInTheDocument()
    await waitFor(() => {
      const el = document.activeElement as HTMLElement | null
      expect({
        label: el?.getAttribute("aria-label"),
        inDialog: el === null ? false : dialog.contains(el),
      }).toEqual({ label: "关闭导航抽屉", inDialog: true })
    })
    expect(screen.queryByRole("button", { name: "折叠侧栏" })).not.toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "关闭导航抽屉" }))

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it("正向：抽屉头部与展开侧栏一致，展示 logo 与中英文品牌名", async () => {
    const user = userEvent.setup()
    renderShell()

    await user.click(screen.getByRole("button", { name: "打开导航" }))
    const dialog = screen.getByRole("dialog", { name: "侧边导航" })

    const logo = dialog.querySelector('[data-slot="shell-drawer-logo"]')
    expect(logo).toHaveClass("size-8", "bg-white", "rounded-lg")
    expect(logo?.querySelector("img")).toHaveAttribute("src", "/logo.png")
    expect(within(dialog).getByText("梦擎监理管理系统")).toHaveClass(
      "text-[15px]",
      "leading-[1.5]",
      "font-semibold",
    )
    expect(within(dialog).getByText("Mengine CSPMS")).toHaveClass(
      "text-[12px]",
      "leading-[1.5]",
      "whitespace-nowrap",
      "truncate",
      "text-sidebar-foreground/60",
    )
  })

  it("正向：点遮罩关闭抽屉", async () => {
    const user = userEvent.setup()
    renderShell()

    await user.click(screen.getByRole("button", { name: "打开导航" }))
    expect(screen.getByRole("dialog")).toBeInTheDocument()

    const mask = document.querySelector('[data-slot="shell-drawer-mask"]')
    expect(mask).not.toBeNull()
    await user.click(mask as HTMLElement)

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("正向：Esc 关闭抽屉", async () => {
    const user = userEvent.setup()
    renderShell()

    await user.click(screen.getByRole("button", { name: "打开导航" }))
    await user.keyboard("{Escape}")

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("反向：抽屉未打开时按 Esc 不会凭空产生抽屉", async () => {
    const user = userEvent.setup()
    renderShell()

    await user.keyboard("{Escape}")

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("正向：抽屉里点导航项后抽屉自动关闭，选中项切到该项", async () => {
    const user = userEvent.setup()
    renderShell()

    await user.click(screen.getByRole("button", { name: "打开导航" }))
    const dialog = screen.getByRole("dialog", { name: "侧边导航" })
    await user.click(within(dialog).getByRole("link", { name: "测试-记录（演示）" }))

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(window.location.pathname).toBe("/test-records")
    expect(within(rail()).getByRole("link", { name: "测试-记录（演示）" })).toHaveAttribute(
      "aria-current",
      "page",
    )
  })
})

describe("sidebarHeader / sidebarFooter 插槽（F-30b）", () => {
  it("正向：传入 sidebarHeader 与 sidebarFooter 时在侧栏可见", () => {
    renderShell({
      sidebarHeader: <p data-testid="shell-sidebar-header-demo">测试-顶栏切换器（演示）</p>,
      sidebarFooter: <p data-testid="shell-sidebar-footer-demo">测试-底栏往返（演示）</p>,
    })
    expect(screen.getByTestId("shell-sidebar-header-demo")).toBeInTheDocument()
    expect(screen.getByTestId("shell-sidebar-footer-demo")).toBeInTheDocument()
    expect(document.querySelector('[data-slot="shell-sidebar-header"]')).not.toBeNull()
    expect(document.querySelector('[data-slot="shell-sidebar-footer"]')).not.toBeNull()
  })

  it("正向：窄屏抽屉内可见 sidebarHeader 与 sidebarFooter", async () => {
    const user = userEvent.setup()
    renderShell({
      sidebarHeader: <p data-testid="shell-drawer-header-demo">测试-抽屉切换器（演示）</p>,
      sidebarFooter: <p data-testid="shell-drawer-footer-demo">测试-抽屉底栏（演示）</p>,
    })
    await user.click(screen.getByRole("button", { name: "打开导航" }))
    const dialog = screen.getByRole("dialog", { name: "侧边导航" })
    expect(within(dialog).getByTestId("shell-drawer-header-demo")).toBeInTheDocument()
    expect(within(dialog).getByTestId("shell-drawer-footer-demo")).toBeInTheDocument()
    expect(dialog.querySelector('[data-slot="shell-sidebar-header"]')).not.toBeNull()
  })

  it("反向：未传入时不渲染 shell-sidebar-header 与 shell-sidebar-footer", () => {
    renderShell()
    expect(document.querySelector('[data-slot="shell-sidebar-header"]')).toBeNull()
    expect(document.querySelector('[data-slot="shell-sidebar-footer"]')).toBeNull()
  })
})

describe("headerActions 顶栏插槽", () => {
  it("正向：传入 headerActions 时渲染插槽内容", () => {
    renderShell({
      headerActions: (
        <button type="button" data-testid="shell-header-action-demo">
          测试-顶栏动作（演示）
        </button>
      ),
    })

    expect(screen.getByTestId("shell-header-action-demo")).toBeInTheDocument()
    expect(document.querySelector('[data-slot="shell-header-actions"]')).not.toBeNull()
  })

  it("反向：未传入时不出现 shell-header-actions 且用户菜单仍靠右", () => {
    renderShell()

    expect(document.querySelector('[data-slot="shell-header-actions"]')).toBeNull()
    expect(screen.getByLabelText("用户菜单占位")).toHaveClass("ml-auto")
  })
})

describe("双向权限用例：requires 的显隐（假判定函数，不接真实角色）", () => {
  it("正向：判定通过时带 requires 的项可见、可键盘激活", async () => {
    const user = userEvent.setup()
    renderShell({ canAccess: () => true })

    const item = within(rail()).getByRole("link", { name: "测试-记录（演示）" })
    expect(item).toBeInTheDocument()

    item.focus()
    await user.keyboard("{Enter}")

    expect(item).toHaveAttribute("aria-current", "page")
    expect(window.location.pathname).toBe("/test-records")
  })

  it("反向：判定不通过时该项不可见，也无法被点击或 Tab 到", async () => {
    const user = userEvent.setup()
    renderShell({ canAccess: () => false })

    expect(within(rail()).queryByRole("link", { name: "测试-记录（演示）" })).not.toBeInTheDocument()
    expect(within(rail()).getByRole("link", { name: "测试-总览（演示）" })).toBeInTheDocument()

    await user.tab()
    expect(within(rail()).getByRole("link", { name: "测试-总览（演示）" })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole("button", { name: "打开导航" })).toHaveFocus()
    expect(within(rail()).queryByRole("link", { name: "测试-记录（演示）" })).not.toBeInTheDocument()
  })

  it("反向：直接访问被隐藏项的路径时没有选中高亮，内容区照常渲染", () => {
    renderShell({ canAccess: () => false, pathname: "/test-records" })

    expect(mainNav().querySelector('[aria-current="page"]')).toBeNull()
    expect(screen.getByText("测试-内容区（演示）")).toBeInTheDocument()
  })
})
