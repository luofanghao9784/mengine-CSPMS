import { ChevronDown, FolderOpen } from "lucide-react"
import { useState, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { useCompactDetail } from "./use-compact-detail"

type FolderDirectoryProps = {
  label: string
  current?: { name: string; count: number }
  className: string
  children: ReactNode
}

export function FolderDirectory({ label, current, className, children }: FolderDirectoryProps) {
  const compact = useCompactDetail(true, 1023)
  if (!compact || !current) {
    return <aside aria-label={label} className={className}>{children}</aside>
  }

  return <FolderPicker label={label} current={current}>{children}</FolderPicker>
}

function FolderPicker({ label, current, children }: Required<Omit<FolderDirectoryProps, "className">>) {
  const [open, setOpen] = useState(false)

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={<Button variant="outline" className="folder-switch w-full min-w-0" />}
        aria-label={`${label}，${current.name}，${current.count} 项`}
      >
        <FolderOpen aria-hidden="true" size={16} strokeWidth={1.6} />
        <span className="min-w-0 flex-1 truncate text-left">{current.name}</span>
        <span className="tnum ly-footnote">{current.count}</span>
        <ChevronDown aria-hidden="true" size={16} strokeWidth={1.6} />
      </DialogTrigger>
      <DialogContent kind="detail">
        <DialogHeader><DialogTitle>{label}</DialogTitle></DialogHeader>
        <div
          className="folder-choices"
          onClick={(event) => {
            // 展开分支和搜索都留在目录里，选定目录才返回列表。
            if (event.target instanceof Element && event.target.closest("[data-folder-choice]")) {
              setOpen(false)
            }
          }}
        >
          {children}
        </div>
      </DialogContent>
    </Dialog>
  )
}
