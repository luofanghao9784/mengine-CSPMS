import { useState } from "react"

import { EmptyState } from "@/components/business/empty-state"
import { Button } from "@/components/ui/button"

import type { DemoProject } from "./access-source"
import {
  navigateToProjectHome,
  projectEntryNotice,
  type ReadProjectPermissions,
} from "./project-navigation"

interface ProjectPickerProps {
  projects: readonly DemoProject[]
  /** 当前路径；选择器自身固定在 `/projects`，保留参数便于统一入口逻辑。 */
  pathname?: string
  readProjectPermissions?: ReadProjectPermissions
}

/** 项目选择页：只列访问来源给出的可进入项目。 */
export function ProjectPicker({
  projects,
  pathname = "/projects",
  readProjectPermissions,
}: ProjectPickerProps) {
  const [notice, setNotice] = useState<string | null>(null)
  const [pendingProjectId, setPendingProjectId] = useState<string | null>(null)

  const enterProject = async (projectId: string) => {
    if (pendingProjectId !== null) return
    setNotice(null)
    setPendingProjectId(projectId)
    try {
      const outcome = await navigateToProjectHome(projectId, pathname, readProjectPermissions)
      if (outcome.kind === "blocked") {
        return
      }
      const nextNotice = projectEntryNotice(outcome)
      if (nextNotice !== null) {
        setNotice(nextNotice)
      }
    } finally {
      setPendingProjectId(null)
    }
  }

  if (projects.length === 0) {
    return (
      <div className="w-full">
        <EmptyState
          title="暂无可进入的项目"
          description="当前账号暂无可访问的内容，请联系管理员。"
        />
      </div>
    )
  }

  return (
    <div className="w-full">
      <h2 className="sr-only">选择项目</h2>
      {notice !== null && (
        <p role="status" className="mt-3 ly-body leading-5 text-muted-foreground">
          {notice}
        </p>
      )}
      <ul className="mt-6 space-y-2" aria-label="可进入项目列表">
        {projects.map((project) => (
          <li key={project.id}>
            <Button
              type="button"
              variant="outline"
              className="project-choice w-full justify-start text-left"
              aria-busy={pendingProjectId === project.id}
              disabled={pendingProjectId !== null}
              onClick={() => {
                void enterProject(project.id)
              }}
            >
              <span className="block ly-body font-medium">{project.name}</span>
            </Button>
          </li>
        ))}
      </ul>
    </div>
  )
}