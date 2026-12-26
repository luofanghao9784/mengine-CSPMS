"use client"

import { Popover as PopoverPrimitive } from "@base-ui/react/popover"
import { CircleHelp } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "cn"

const Popover = PopoverPrimitive.Root

function PopoverTrigger(props: PopoverPrimitive.Trigger.Props) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

function PopoverPortal(props: PopoverPrimitive.Portal.Props) {
  return <PopoverPrimitive.Portal data-slot="popover-portal" {...props} />
}

function PopoverPositioner({
  className,
  side = "bottom",
  sideOffset = 4,
  align = "start",
  ...props
}: PopoverPrimitive.Positioner.Props) {
  return (
    <PopoverPrimitive.Positioner
      data-slot="popover-positioner"
      side={side}
      sideOffset={sideOffset}
      align={align}
      className={cn("isolate z-50", className)}
      {...props}
    />
  )
}

function PopoverContent({ className, ...props }: PopoverPrimitive.Popup.Props) {
  return (
    <PopoverPrimitive.Popup
      data-slot="popover-content"
      className={cn(
        "z-50 w-72 origin-(--transform-origin) rounded-lg border bg-popover p-0 text-popover-foreground shadow-md outline-none",
        className,
      )}
      {...props}
    />
  )
}

export function PageHelp({ children }: { children: React.ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger
        render={<Button type="button" variant="ghost" size="icon-sm" />}
        aria-label="使用说明"
        data-hint="使用说明"
        className="page-help"
      >
        <CircleHelp aria-hidden="true" />
      </PopoverTrigger>
      <PopoverPortal>
        <PopoverPositioner align="end" sideOffset={8}>
          <PopoverContent aria-label="使用说明" className="w-[340px] max-w-[calc(100vw-32px)] p-4 ly-body leading-5">
            <PopoverPrimitive.Arrow className="page-help-arrow" />
            {children}
          </PopoverContent>
        </PopoverPositioner>
      </PopoverPortal>
    </Popover>
  )
}

export { Popover, PopoverTrigger, PopoverPortal, PopoverPositioner, PopoverContent }