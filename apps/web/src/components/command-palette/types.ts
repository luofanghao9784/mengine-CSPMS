import type { LucideIcon } from "lucide-react"
import type { ReactNode } from "react"

/** 单条命令项：搜索源由调用方注入，不写死业务菜单。 */
export interface CommandPaletteItem {
  id: string
  label: string
  /** 可选扩展关键词（如拼音首字母），由调用方提供，组件不引入拼音库。 */
  keywords?: readonly string[]
  /** 右侧辅助文案（演示快捷键提示等） */
  hint?: string
  icon?: LucideIcon
}

export interface CommandPaletteGroup {
  id: string
  label: string
  items: readonly CommandPaletteItem[]
}

export interface CommandPaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  groups: readonly CommandPaletteGroup[]
  /** 回车确认时注入；无命中结果时不调用。 */
  onSelect?: (item: CommandPaletteItem) => void
  placeholder?: string
  /** 底栏右侧说明，默认「演示数据」 */
  footerNote?: ReactNode
}