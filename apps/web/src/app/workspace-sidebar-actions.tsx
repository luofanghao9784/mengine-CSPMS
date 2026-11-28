import { ArrowLeftRight, Building2 } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"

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
  if (mode === "company") {
    if (!hasCompanyRole) {
      return null
    }
    return (
      <div className={cn("border-t border-sidebar-border/50 p-3", collapsed && "flex justify-center")}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={cn(
            "w-full justify-start gap-2 text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
            collapsed && "size-8 justify-center px-0",
          )}
          aria-label="进入项目"
          onClick={onEnterProjects}
        >
          <ArrowLeftRight aria-hidden="true" className="size-4 shrink-0" />
          {!collapsed && <span className="truncate">进入项目</span>}
        </Button>
      </div>
    )
  }

  if (!hasCompanyRole) {
    return null
  }

  return (
    <div className={cn("border-t border-sidebar-border/50 p-3", collapsed && "flex justify-center")}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={cn(
          "w-full justify-start gap-2 text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
          collapsed && "size-8 justify-center px-0",
        )}
        aria-label="返回公司"
        onClick={onReturnCompany}
      >
        <Building2 aria-hidden="true" className="size-4 shrink-0" />
        {!collapsed && <span className="truncate">返回公司</span>}
      </Button>
    </div>
  )
}