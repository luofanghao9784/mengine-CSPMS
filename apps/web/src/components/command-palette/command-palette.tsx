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
      const current = selectedId === null ? -1 : flatIds.indexOf(selectedId)
      const next = (current + delta + flatIds.length) % flatIds.length
      setSelectedId(flatIds[next] ?? null)
    },
    [flatIds, selectedId],
  )

  const confirm = useCallback(() => {
    if (!selectedId || flatIds.length === 0) return
    const row = flatRows.find((entry) => entry.item.id === selectedId)
    if (!row) return
    onSelect?.(row.item)
    close()
  }, [close, flatIds.length, flatRows, onSelect, selectedId])

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault()
      moveSelection(1)
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      moveSelection(-1)
    } else if (event.key === "Enter") {
      event.preventDefault()
      confirm()
    }
  }

  const panelStyle = motionVars("normal") as CSSProperties

  return (
    <CommandDialog.Root open={open} onOpenChange={onOpenChange}>
      <CommandDialog.Portal>
        <CommandDialog.Backdrop
          data-slot="cmdk-backdrop"
          className={cn(
            "fixed inset-0 z-50 bg-ink-950/40",
            reduced ? "" : "cmdk-backdrop-animated",
          )}
          style={panelStyle}
        />
        <CommandDialog.Popup
          role="dialog"
          aria-modal="true"
          aria-label="命令面板"
          data-slot="cmdk-panel"
          className={cn(
            "fixed top-[14vh] left-1/2 z-50 flex w-[min(600px,calc(100%-2rem))] flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-lg outline-none",
            reduced ? "-translate-x-1/2" : "cmdk-panel-animated",
          )}
          style={panelStyle}
        >
          <div className="flex h-12 items-center gap-3 border-b border-border px-4">
            <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <input
              ref={inputRef}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onInputKeyDown}
              placeholder={placeholder}
              aria-controls={listId}
              aria-activedescendant={selectedId ? `cmdk-option-${selectedId}` : undefined}
              autoComplete="off"
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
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
                description="试试其它关键词（演示）"
              />
            ) : (
              filtered.map((group) => (
                <div key={group.id} className="pb-1">
                  <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                    {group.label}
                  </div>
                  {group.items.map((item) => {
                    const selected = item.id === selectedId
                    const Icon = item.icon
                    const segments = highlightLabel(item.label, query)
                    return (
                      <div
                        key={item.id}
                        id={`cmdk-option-${item.id}`}
                        role="option"
                        aria-selected={selected}
                        data-slot="cmdk-item"
                        data-selected={selected ? "true" : "false"}
                        className={cn(
                          "flex h-9 cursor-default items-center gap-3 rounded-md px-2 text-[13px]",
                          selected
                            ? "bg-brand-50 text-brand-700 dark:bg-brand-950 dark:text-brand-300"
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
                          <span className="text-xs text-muted-foreground">{item.hint}</span>
                        ) : null}
                        {selected ? (
                          <CornerDownLeft
                            aria-hidden="true"
                            className="size-3.5 text-muted-foreground"
                          />
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              ))
            )}
          </div>

          <div className="flex items-center justify-between border-t border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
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