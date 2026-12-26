import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react"
import { Dialog as CommandDialog } from "@base-ui/react/dialog"
import { CornerDownLeft, Search } from "lucide-react"
import { cn } from "cn"

import { EmptyState } from "@/components/business/empty-state"
import { motionVars, useReducedMotion } from "@/components/motion"
import { Kbd } from "@/components/ui/kbd"
import { filterGroups, flatItemIds, highlightLabel } from "./match"
import type { CommandPaletteGroup, CommandPaletteItem, CommandPaletteProps } from "./types"
import "./command-palette.css"

type FlatRow = { item: CommandPaletteItem; groupLabel: string }

function buildFlatRows(groups: readonly CommandPaletteGroup[]): FlatRow[] {
  return groups.flatMap((group) =>
    group.items.map((item) => ({ item, groupLabel: group.label })),
  )
}

/**
 * 命令面板：键盘唤起、Esc 关闭、方向键循环、回车确认、焦点陷阱由 Base UI Dialog 负责。
 * 搜索与选中后的行为一律通过 props 注入。
 */
export function CommandPalette({
  open,
  onOpenChange,
  groups,
  onSelect,
  placeholder = "搜索页面或操作…",
  footerNote = "演示数据",
}: CommandPaletteProps) {
  const reduced = useReducedMotion()
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const [query, setQuery] = useState("")
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const filtered = useMemo(() => filterGroups(groups, query), [groups, query])
  const flatRows = useMemo(() => buildFlatRows(filtered), [filtered])
  const flatIds = useMemo(() => flatItemIds(filtered), [filtered])

  useLayoutEffect(() => {
    if (!open) return
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setQuery("")
    setSelectedId(flatItemIds(groups)[0] ?? null)
  }, [open, groups])

  useEffect(() => {
    if (!open) return
    const id = window.requestAnimationFrame(() => inputRef.current?.focus())
    return () => window.cancelAnimationFrame(id)
  }, [open])

  useEffect(() => {
    if (flatIds.length === 0) {
      setSelectedId(null)
      return
    }
    if (selectedId === null || !flatIds.includes(selectedId)) {
      setSelectedId(flatIds[0] ?? null)
    }
  }, [flatIds, selectedId])

  const close = useCallback(() => {
    onOpenChange(false)
    const previous = returnFocusRef.current
    if (previous && document.contains(previous)) {
      window.requestAnimationFrame(() => previous.focus())
    }
  }, [onOpenChange])

  const moveSelection = useCallback(
    (delta: number) => {
      if (flatIds.length === 0) return
      setSelectedId((currentId) => {
        const current = currentId === null ? -1 : flatIds.indexOf(currentId)
        const next = (current + delta + flatIds.length) % flatIds.length
        return flatIds[next] ?? null
      })
    },
    [flatIds],
  )

  /** 执行某一项并关闭面板；鼠标点击与回车共用，不依赖当前高亮。 */
  const selectItem = useCallback(
    (item: CommandPaletteItem) => {
      onSelect?.(item)
      close()
    },
    [close, onSelect],
  )

  const runSelectedCommand = useCallback(() => {
    if (!selectedId || flatRows.length === 0) return
    const row = flatRows.find((entry) => entry.item.id === selectedId)
    if (!row) return
    selectItem(row.item)
  }, [flatRows, selectItem, selectedId])

  /**
   * 键盘处理挂在 document 捕获阶段：Base UI 的 Dialog.Popup 会在冒泡阶段拦截
   * ↑↓ 等 COMPOSITE_KEYS，焦点不在输入框时面板内监听收不到，因此在这里统一接管。
   * 只处理属于当前面板的按键：目标在面板内，或焦点回落到 body 且面板仍是当前
   * 交互层。后打开的业务弹窗、输入控件或下拉层取得焦点后，按键直接放行。
   */
  useEffect(() => {
    if (!open) return
    const isPaletteKeyTarget = (target: EventTarget | null) => {
      const panel = panelRef.current
      if (!panel || !(target instanceof Node)) return false
      if (panel.contains(target)) return true
      if (target !== document.body) return false
      // 焦点回落到 body 时继续兜底；若面板已被后打开的模态层隐藏，则不再接管。
      return !panel.closest('[aria-hidden="true"]')
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      // 组字中的回车不拦截；部分浏览器/输入法在 compositionend 之后才发确认回车，
      // 那次 keydown 的 isComposing 为 false 但 keyCode 为 229，同样不能当成打开。
      if (event.isComposing || event.keyCode === 229) return
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Enter") return
      if (!isPaletteKeyTarget(event.target)) return
      if (event.key === "ArrowDown") {
        event.preventDefault()
        moveSelection(1)
      } else if (event.key === "ArrowUp") {
        event.preventDefault()
        moveSelection(-1)
      } else {
        event.preventDefault()
        runSelectedCommand()
      }
    }
    document.addEventListener("keydown", onKeyDown, true)
    return () => document.removeEventListener("keydown", onKeyDown, true)
  }, [runSelectedCommand, moveSelection, open])

  const panelStyle = motionVars("normal") as CSSProperties

  return (
    <CommandDialog.Root open={open} onOpenChange={onOpenChange}>
      <CommandDialog.Portal>
        <CommandDialog.Backdrop
          data-slot="cmdk-backdrop"
          className={cn(
            "fixed inset-0 z-50 bg-ink-950/30 backdrop-blur-[2px]",
            reduced ? "" : "cmdk-backdrop-animated",
          )}
          style={panelStyle}
        />
        <CommandDialog.Popup
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label="命令面板"
          data-slot="cmdk-panel"
          className={cn(
            "fixed top-[14vh] left-1/2 z-50 flex w-[min(600px,calc(100%-2rem))] flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-2xl outline-none",
            reduced ? "-translate-x-1/2" : "cmdk-panel-animated",
          )}
          style={panelStyle}
        >
          <div className="cspms-command-search flex h-10 items-center gap-3 px-2">
            <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <input
              ref={inputRef}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={placeholder}
              placeholder={placeholder}
              aria-controls={listId}
              aria-activedescendant={selectedId ? `cmdk-option-${selectedId}` : undefined}
              autoComplete="off"
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent ly-body outline-none placeholder:text-muted-foreground"
            />
            <Kbd>Esc</Kbd>
          </div>

          <div
            id={listId}
            role="listbox"
            aria-label="命令列表"
            className="max-h-[360px] overflow-y-auto p-2"
          >
            {flatRows.length === 0 ? (
              <EmptyState
                className="py-10"
                title="无匹配结果"
              />
            ) : (
              filtered.map((group) => (
                <div key={group.id} className="pb-1">
                  <div className="px-2 py-1 ly-caption font-medium text-muted-foreground">
                    {group.label}
                  </div>
                  {group.items.map((item) => {
                    const selected = item.id === selectedId
                    const Icon = item.icon
                    const segments = highlightLabel(item.label, query)
                    return (
                      <button
                        key={item.id}
                        type="button"
                        id={`cmdk-option-${item.id}`}
                        role="option"
                        tabIndex={-1}
                        aria-selected={selected}
                        data-slot="cmdk-item"
                        data-selected={selected ? "true" : "false"}
                        onMouseDown={(event) => {
                          // 保住搜索框焦点，避免点击项后方向键被 Base UI 吞掉。
                          event.preventDefault()
                        }}
                        onPointerMove={(event) => {
                          // 列表随键盘选择滚动时，静止的鼠标不能抢走选中项。
                          if (!selected && event.pointerType === "mouse" && (event.movementX || event.movementY)) {
                            setSelectedId(item.id)
                          }
                        }}
                        onClick={() => selectItem(item)}
                        className={cn(
                          "flex h-9 w-full cursor-pointer items-center gap-3 rounded-md px-2 text-left ly-body",
                          selected
                            ? "bg-muted text-foreground"
                            : "text-foreground/80",
                        )}
                      >
                        {Icon ? (
                          <Icon
                            aria-hidden="true"
                            className={cn(
                              "size-4 shrink-0",
                              selected ? "text-primary" : "text-muted-foreground",
                            )}
                          />
                        ) : (
                          <span aria-hidden="true" className="size-4 shrink-0" />
                        )}
                        <span className="min-w-0 flex-1 truncate">
                          {segments.map((part, index) => (
                            <span
                              key={`${item.id}-${index}`}
                              className={part.highlighted ? "font-medium text-primary" : undefined}
                            >
                              {part.text}
                            </span>
                          ))}
                        </span>
                        {item.hint ? (
                          <span className="ly-footnote text-muted-foreground">{item.hint}</span>
                        ) : null}
                        {selected ? (
                          <CornerDownLeft
                            aria-hidden="true"
                            className="size-3.5 text-muted-foreground"
                          />
                        ) : null}
                      </button>
                    )
                  })}
                </div>
              ))
            )}
          </div>

          <div className="flex items-center justify-between border-t bg-muted/40 px-4 py-2 ly-caption text-muted-foreground">
            <span className="flex flex-wrap items-center gap-3">
              <span>
                <Kbd>↑</Kbd> <Kbd>↓</Kbd> 选择
              </span>
              <span>
                <Kbd>↵</Kbd> 打开
              </span>
            </span>
            <span>{footerNote}</span>
          </div>
        </CommandDialog.Popup>
      </CommandDialog.Portal>
    </CommandDialog.Root>
  )
}