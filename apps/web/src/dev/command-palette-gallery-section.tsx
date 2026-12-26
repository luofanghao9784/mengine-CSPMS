import { useState } from "react"
import { Search } from "lucide-react"

import {
  CommandPalette,
  DEMO_COMMAND_GROUPS,
  useCommandPaletteHotkey,
  type CommandPaletteItem,
} from "@/components/command-palette"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"

/**
 * 命令面板示例（F-09），挂在 `/components` 开发示例页。
 * 快捷键与按钮均可唤起；选中结果只写入本区块日志，不做路由跳转。
 */
export function CommandPaletteGallerySection() {
  const [open, setOpen] = useState(false)
  const [lastPick, setLastPick] = useState<string | null>(null)

  useCommandPaletteHotkey(true, () => setOpen((value) => !value))

  const handleSelect = (item: CommandPaletteItem) => {
    setLastPick(item.label)
    console.info("[演示] 命令面板选中（仅打日志）", { id: item.id, label: item.label })
  }

  return (
    <div id="cmdk" className="grid gap-5">
      <section className="rounded-xl bg-card p-6 ring-1 ring-foreground/10">
        <h2 className="ly-headline font-semibold text-foreground">命令面板（F-09）</h2>
        <p className="mt-1 ly-footnote text-muted-foreground">
          ⌘K / Ctrl+K 唤起，Esc 关闭；方向键循环选择，回车确认。搜索源与回调均由 props 注入，数据均为假数据。
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" onClick={() => setOpen(true)}>
            <Search aria-hidden="true" className="size-4" />
            打开命令面板
            <Kbd className="ml-2">⌘K</Kbd>
          </Button>
          {lastPick ? (
            <p className="ly-footnote text-muted-foreground">
              上次选中：<span className="text-foreground">{lastPick}</span>
            </p>
          ) : (
            <p className="ly-footnote text-muted-foreground">尚未选中任何项（演示）</p>
          )}
        </div>
        <CommandPalette
          open={open}
          onOpenChange={setOpen}
          groups={DEMO_COMMAND_GROUPS}
          onSelect={handleSelect}
          placeholder="搜索测试项（演示）…"
        />
      </section>
    </div>
  )
}

export default CommandPaletteGallerySection