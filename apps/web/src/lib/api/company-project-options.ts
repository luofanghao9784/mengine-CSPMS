import type { ApiResult } from "./client"
import { listCompanyProjects, type CompanyProject } from "./company-projects"

/** 候选项目全量分页大小；项目名称只在打开表单时按当前公司重新取。 */
export const COMPANY_PROJECT_OPTIONS_PAGE_SIZE = 50

export type CompanyProjectOption = {
  readonly id: string
  readonly name: string
  readonly code: string
}

export function formatCompanyProjectOption(project: CompanyProjectOption): string {
  return project.name
}

/**
 * 取当前公司全部项目候选：按 pageSize=50 与响应 total 翻页，不按名称或状态筛选。
 * 任一分页失败即整体失败，调用方不得回退到会话里的项目快照。
 */
export async function listAllCompanyProjectOptions(excludeClosed = false): Promise<
  ApiResult<readonly CompanyProjectOption[]>
> {
  const projects: CompanyProject[] = []
  let total = 0
  let page = 1
  for (;;) {
    const result = await listCompanyProjects({
      page,
      pageSize: COMPANY_PROJECT_OPTIONS_PAGE_SIZE,
    })
    if (!result.ok) return result
    total = result.data.total
    projects.push(...result.data.items)
    if (result.data.items.length === 0 || projects.length >= total) break
    page += 1
  }
  return {
    ok: true,
    data: projects.filter((project) => !excludeClosed || project.status !== "closed").map((project) => ({ id: project.id, name: project.name, code: project.code })),
  }
}