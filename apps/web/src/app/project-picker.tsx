import { navigateTo } from "@/components/shell/shell-state"
import { EmptyState } from "@/components/business/empty-state"
import { Button } from "@/components/ui/button"

import type { DemoProject } from "./access-source"

interface ProjectPickerProps {
  projects: readonly DemoProject[]
}

/** 项目选择页：只列访问来源给出的可进入项目。 */
export function ProjectPicker({ projects }: ProjectPickerProps) {
  if (projects.length === 0) {
    return (
      <div className="mx-auto max-w-lg">
        <EmptyState title="暂无可进入的项目" description="当前账号尚未加入任何项目（演示）。" />
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-[640px]">
      <h2 className="text-xl font-semibold tracking-tight text-foreground">选择项目（演示）</h2>
      <p className="mt-1 text-[13px] text-muted-foreground">点击进入对应项目工作区。</p>
      <ul className="mt-6 space-y-2" aria-label="可进入项目列表">
        {projects.map((project) => (
          <li key={project.id}>
            <Button
              type="button"
              variant="outline"
              className="h-auto w-full justify-start px-4 py-3 text-left"
              onClick={() => navigateTo(`/projects/${project.id}/home`)}
            >
              <span className="block text-sm font-medium">{project.name}</span>
              <span className="mt-0.5 block font-mono text-xs text-muted-foreground">{project.id}</span>
            </Button>
          </li>
        ))}
      </ul>
    </div>
  )
}