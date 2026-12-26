import { Children, useRef, useState, type ReactNode } from "react"
import { Ellipsis } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverPortal, PopoverPositioner, PopoverTrigger } from "@/components/ui/popover"

interface ActionMenuProps {
  children: ReactNode
  label?: string
  /** 子项自己管理预览、编辑等弹窗时，收起菜单也要保留子项。 */
  keepMounted?: boolean
}

export function ActionMenu({ children, label = "更多操作", keepMounted }: ActionMenuProps) {
  const [open, setOpen] = useState(false)
  const [container, setContainer] = useState<HTMLElement>()
  const trigger = useRef<HTMLButtonElement>(null)
  const actions = Children.toArray(children).filter(Boolean)
  if (actions.length < 2) return actions[0] ?? null

  return (
    <Popover open={open} onOpenChange={(next) => {
      if (next) {
        const owner = trigger.current?.ownerDocument
        setContainer(owner === document ? undefined : owner?.body)
      }
      setOpen(next)
    }}>
      <PopoverTrigger
        ref={trigger}
        render={<Button type="button" variant="outline" size="icon" />}
        aria-label={label}
        className="action-trigger"
      >
        <Ellipsis aria-hidden="true" size={14} strokeWidth={1.6} />
      </PopoverTrigger>
      <PopoverPortal keepMounted={keepMounted} container={container}>
        <PopoverPositioner align="end" sideOffset={6}>
          <PopoverContent
            aria-label={label}
            className="action-menu grid max-h-(--available-height) w-max max-w-[calc(100vw-24px)] min-w-32 overflow-y-auto p-1"
            onKeyDown={(event) => {
              if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
              const menu = event.currentTarget
              const target = event.target as HTMLElement
              if (!menu.contains(target) || target.closest("input, textarea, select, [contenteditable]")) return
              const items = Array.from(menu.querySelectorAll<HTMLElement>('button:enabled, a[href]'))
                .filter((item) => !item.closest('[hidden], [aria-disabled="true"], [inert]'))
              if (!items.length) return
              const index = items.indexOf(target)
              let next = index + 1
              if (event.key === "Home") next = 0
              if (event.key === "End") next = items.length - 1
              if (event.key === "ArrowUp") next = index <= 0 ? items.length - 1 : index - 1
              event.preventDefault()
              items[next % items.length]?.focus()
            }}
            onClick={(event) => {
              const target = event.target as Element
              if (!event.currentTarget.contains(target) || !target.closest("button:enabled, a[href]")) return
              trigger.current?.focus({ preventScroll: true })
              setOpen(false)
            }}
          >
            {actions}
          </PopoverContent>
        </PopoverPositioner>
      </PopoverPortal>
    </Popover>
  )
}
