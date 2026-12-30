import { describe, expect, it } from "vitest"

import { buildProjectNav } from "./nav"
import { canViewTeam } from "./project-team-access"
import { matchRoute } from "./routes"

const tenant = {
  tenantId: "demo-company", tenantName: "测试-公司", role: "company_user", kind: "staff", isOwner: false, permissions: [],
}
const project = {
  tenantId: tenant.tenantId, projectId: "demo-project", name: "测试-项目", code: "demo-a",
  via: "member", role: "inspector", position: "inspector", status: "in_progress",
}
const link = (include: boolean) => buildProjectNav(project.projectId, include).groups[0]!.items

describe("项目团队入口", () => {
  it("在册监理及同公司只读管理员可见，位于首页之后，与首页同受项目访问限制", () => {
    const staff = canViewTeam({ tenants: [tenant], projects: [project] }, project.projectId)
    expect(staff).toBe(true)
    expect(link(staff).slice(0, 2).map((item) => item.id)).toEqual(["project-home", "project-team"])
    expect(link(staff)[1]).toMatchObject({ path: "/projects/demo-project/team", requires: "project.home.view" })
    expect(matchRoute("/projects/demo-project/team")).toEqual({ kind: "project", pid: project.projectId, section: "team" })
    expect(canViewTeam({
      tenants: [{ ...tenant, role: "company_admin" }],
      projects: [{ ...project, role: null, position: null, via: "company_admin" }],
    }, project.projectId)).toBe(true)
  })

  it.each([
    null,
    { tenants: [tenant], projects: [] },
    { tenants: [{ ...tenant, kind: "external" }], projects: [project] },
    { tenants: [tenant], projects: [{ ...project, position: "external" }] },
    { tenants: [tenant], projects: [{ ...project, via: "company_admin" }] },
    { tenants: [tenant], projects: [{ ...project, tenantId: "demo-other" }] },
  ])("拒绝无授权的工作区和外部联系人 %#", (workspace) => {
    const allowed = canViewTeam(workspace, project.projectId)
    expect(allowed).toBe(false)
    expect(link(allowed).map((item) => item.id)).not.toContain("project-team")
  })
})
