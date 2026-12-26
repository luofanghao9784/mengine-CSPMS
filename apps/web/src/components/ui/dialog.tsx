import { Alert, Sheet } from "@lanyun/ui"
import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { XIcon } from "lucide-react"
import { BrandLogo } from "@/components/brand/brand-logo"

function Dialog({ ...props }: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-black/10 supports-backdrop-filter:backdrop-blur-xs",
        className
      )}
      {...props}
    />
  )
}

function DialogContent({
  className,
  children,
  kind = "form",
  showCloseButton = kind === "detail" || kind === "preview" || kind === "message",
  closeLabel = kind === "detail" ? "关闭" : "关闭面板",
  ...props
}: DialogPrimitive.Popup.Props & {
  kind?: "form" | "large-form" | "alert" | "detail" | "preview" | "message"
  showCloseButton?: boolean
  closeLabel?: string
}) {
  const panel = React.useRef<HTMLDivElement>(null)
  const parts = React.Children.toArray(children)
  const header = parts.find((child) => React.isValidElement(child) && child.type === DialogHeader)
  const footer = parts.find((child) => React.isValidElement(child) && child.type === DialogFooter)
  const body = parts.filter((child) => child !== header && child !== footer)
  const close = showCloseButton && !(kind === "message" && footer) ? (
    <DialogPrimitive.Close data-slot="dialog-close" className="ly-close" aria-label={closeLabel}>
      <XIcon aria-hidden="true" className="size-4" />
    </DialogPrimitive.Close>
  ) : null
  // 由外层统一处理焦点、嵌套关闭和未保存拦截，岚云面板负责标题、滚动区与操作栏。
  const size = kind === "detail" ? "xl" : kind === "large-form" ? "lg" : "md"

  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Popup
        ref={panel}
        initialFocus={kind === "alert" ? () =>
          panel.current?.querySelector<HTMLElement>('[data-variant="primary"]:enabled') ?? true : undefined}
        data-slot="dialog-content"
        data-panel-kind={kind}
        className={cn(
          "fixed top-1/2 left-1/2 z-50 w-full -translate-x-1/2 -translate-y-1/2 outline-none",
          kind === "preview" && "grid gap-4 rounded-xl p-4",
          className
        )}
        {...props}
      >
        {kind === "preview" ? (
          <>
            {children}
            {close}
          </>
        ) : kind === "alert" ? (
          <Alert
            open inline embedded
            title={header}
            icon={<BrandLogo size="sm" alt="" />}
            accessory={body}
            actions={[]}
            actionSlot={footer}
          />
        ) : (
          <Sheet open inline embedded size={size} title={header} headerAccessory={close} footer={footer}>
            <div className="cspms-panel-body">{body}</div>
          </Sheet>
        )}
      </DialogPrimitive.Popup>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2", className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex min-w-0 flex-wrap items-center justify-end gap-2",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close render={<Button variant="outline" />}>
          关闭
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "font-heading text-base leading-none font-medium",
        className
      )}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
