import { Button, IconButton } from "@lanyun/ui"
import { ArrowLeftRight, Building2 } from "lucide-react"

export interface WorkspaceSidebarActionsProps {
  readonly mode: "company" | "project"
  readonly hasCompanyRole: boolean
  readonly collapsed: boolean
  readonly onEnterProjects: () => void
  readonly onReturnCompany: () => void
}

/** 公司/项目工作区侧栏底部的往返操作（F-30b）。 */
export function WorkspaceSidebarActions({
  mode,
  hasCompanyRole,
  collapsed,
  onEnterProjects,
  onReturnCompany,
}: WorkspaceSidebarActionsProps) {
  if (!hasCompanyRole) return null

  const company = mode === "company"
  const label = company ? "进入项目" : "返回公司"
  const Icon = company ? ArrowLeftRight : Building2
  const onClick = company ? onEnterProjects : onReturnCompany

  if (collapsed) {
    return (
      <div className="flex justify-center">
        <IconButton label={label} onClick={onClick}><Icon aria-hidden /></IconButton>
      </div>
    )
  }

  return (
    <Button className="w-full" icon={<Icon aria-hidden />} onClick={onClick}>
      {label}
    </Button>
  )
}
