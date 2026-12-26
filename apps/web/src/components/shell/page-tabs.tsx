import { useLayoutEffect, useRef, useState } from "react"
import { TabBar } from "@lanyun/ui"
import { ChevronDown } from "lucide-react"
import { Popover, PopoverContent, PopoverPortal, PopoverPositioner, PopoverTrigger } from "../ui/popover"
import { resolveNavIcon, type NavItem } from "./nav-config"

interface PageTabsProps {
  pages: readonly NavItem[]
  path: string
  current?: string
  title: string
  visit: (path: string, afterLeave?: () => void) => void
}

export function PageTabs({ pages, path, current, title, visit }: PageTabsProps) {
  const home = pages[0]?.path
  const [opened, setOpened] = useState<string[]>([])
  const [pinned, setPinned] = useState<string[]>([])
  const [menu, setMenu] = useState(false)
  const destinations = useRef(new Map<string, string>())
  const bar = useRef<HTMLDivElement>(null)
  const paths = new Set([home, ...opened, current])
  const tabs = Array.from(paths)
    .map((path) => pages.find((page) => page.path === path))
    .filter((page): page is NavItem => Boolean(page))
  const fixed = (path: string) => path === home || pinned.includes(path)
  tabs.sort((a, b) => Number(fixed(b.path)) - Number(fixed(a.path)))
  const index = tabs.findIndex((page) => page.path === current)

  useLayoutEffect(() => {
    if (current) destinations.current.set(current, path + (window.location.pathname === path ? window.location.search : ""))
    if (current) setOpened((prev) => prev.includes(current) ? prev : [...prev, current])
  }, [current, path])

  // 切换、固定或拖动后，保持当前标签可见。
  useLayoutEffect(() => {
    const selected = bar.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
    selected?.scrollIntoView?.({ block: "nearest", inline: "nearest" })
  }, [current, path, opened, pinned, tabs.length])

  function switchTo(url: string, afterLeave?: () => void) {
    visit(destinations.current.get(url) ?? url, afterLeave)
  }

  function togglePin(path: string) {
    if (path === home) return
    setPinned((prev) => prev.includes(path) ? prev.filter((url) => url !== path) : [...prev, path])
  }

  function close(key: string) {
    const focusTarget = bar.current?.querySelectorAll<HTMLElement>('[role="tab"]')[index - 1]
    if (!current && home && key === path) {
      switchTo(home)
      return
    }
    if (fixed(key)) return
    const remove = () => setOpened((prev) => prev.filter((url) => url !== key))
    if (key !== current) remove()
    else if (index > 0) {
      switchTo(tabs[index - 1]!.path, () => {
        remove()
        focusTarget?.focus()
      })
    }
  }

  function closeOthers(rightOnly: boolean) {
    setOpened(tabs.filter(({ path }, i) =>
      fixed(path) || path === current || (rightOnly && i < index),
    ).map((page) => page.path))
    setMenu(false)
  }

  if (!home) return <div className="shell-pages truncate px-2 font-medium">{title}</div>

  const items = tabs.map((page) => {
    const Icon = resolveNavIcon(page.icon)
    return {
      key: page.path,
      label: page.path === current ? title : page.label,
      icon: <Icon aria-hidden size={16} />,
      pinned: fixed(page.path),
    }
  })
  if (!current) items.unshift({ key: path, label: title, pinned: false, icon: <></> })

  return (
    <>
      {tabs.length <= 1 && <span className="shell-current-page font-medium" aria-hidden="true">{title}</span>}
      <div className="shell-pages relative" ref={bar}
        onKeyDown={(event) => {
          if (!(event.target instanceof HTMLElement) || event.target.getAttribute("role") !== "tab") return
          const selected = items.findIndex((item) => item.key === (current ?? path))
          let next = selected
          switch (event.key) {
            case "ArrowRight": next = (selected + 1) % items.length; break
            case "ArrowLeft": next = (selected + items.length - 1) % items.length; break
            case "Delete": {
              const item = items[selected]
              if (!item || item.pinned) return
              event.preventDefault()
              close(item.key)
              return
            }
            case "Home": next = 0; break
            case "End": next = items.length - 1; break
            case "Enter":
            case " ": event.target.click(); break
            default: return
          }
          event.preventDefault()
          const item = items[next]
          if (item && next !== selected) {
            switchTo(item.key, () => bar.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus())
          }
        }}
      >
        <TabBar
          tabs={items}
          activeKey={current ?? path}
          lockedKeys={current ? [home] : [home, path]}
          onSelect={(key) => { if (key !== (current ?? path)) switchTo(key) }}
          onClose={close}
          onTogglePin={togglePin}
          onReorder={(key, target, place) => {
            const order = tabs.map((tab) => tab.path).filter((url) => url !== key)
            const at = order.indexOf(target)
            if (at < 0) return
            order.splice(place === "before" ? at : at + 1, 0, key)
            setOpened(order.filter((url) => url !== home))
          }}
        />
      </div>
      {tabs.length > 1 && (
        <Popover open={menu} onOpenChange={setMenu}>
          <PopoverTrigger aria-label="管理页面标签" className="shell-page-switch self-center shrink-0 rounded-lg p-1">
            <span className="shell-current-page font-medium" aria-hidden="true">{title}</span>
            <ChevronDown aria-hidden className="size-4 shrink-0" />
          </PopoverTrigger>
          <PopoverPortal>
            <PopoverPositioner align="end">
              <PopoverContent aria-label="页面标签" className="grid max-h-[75dvh] w-52 overflow-auto p-1">
                {tabs.map(({ path, label }) => (
                  <button type="button" key={path} className="rounded-lg px-3 py-2 text-left hover:bg-muted aria-current:bg-muted"
                    aria-current={path === current ? "page" : undefined}
                    onClick={() => { setMenu(false); if (path !== current) switchTo(path) }}>
                    {label}{fixed(path) ? " · 已固定" : ""}
                  </button>
                ))}
                {current && !fixed(current) && (
                  <button type="button" className="px-3 py-2 text-left hover:bg-muted"
                    onClick={() => { setMenu(false); close(current) }}>
                    关闭当前页
                  </button>
                )}
                {current && current !== home && (
                  <button type="button" className="border-t px-3 py-2 text-left" onClick={() => { togglePin(current); setMenu(false) }}>
                    {fixed(current) ? "取消固定当前页" : "固定当前页"}
                  </button>
                )}
                <button type="button" className="px-3 py-2 text-left disabled:opacity-50"
                  disabled={!tabs.some(({ path }) => path !== current && !fixed(path))}
                  onClick={() => closeOthers(false)}>关闭其他标签</button>
                <button type="button" className="px-3 py-2 text-left disabled:opacity-50"
                  disabled={index < 0 || !tabs.slice(index + 1).some(({ path }) => !fixed(path))}
                  onClick={() => closeOthers(true)}>关闭右侧标签</button>
              </PopoverContent>
            </PopoverPositioner>
          </PopoverPortal>
        </Popover>
      )}
    </>
  )
}
