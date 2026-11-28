import { describe, expect, it } from "vitest"

import type { ProjectSummary } from "@/lib/api/types"

import { buildWorkspaceCommandGroups, workspaceSwitchItemId } from "./workspace-command-groups"

const PLAIN_NAME_PROJECT: ProjectSummary = {
  projectId: "test-pid-plain",
  tenantId: "demo-tenant-01",
  code: "P-PLAIN",
  name: "测试-无演示后缀项目",
  status: "in_progress",
  via: "member",
  role: "chief",
  position: "总监",
}

describe("workspace-command-groups", () => {
  it("正向：切换命令标签为「切换到」加项目名，不含硬拼演示后缀", () => {
    const groups = buildWorkspaceCommandGroups({
      projects: [PLAIN_NAME_PROJECT],
      hasCompanyRole: false,
    })
    const item = groups[0]?.items.find((row) => row.id === workspaceSwitchItemId("test-pid-plain"))
    expect(item?.label).toBe("切换到 测试-无演示后缀项目")
    expect(item?.label).not.toContain("（演示）")
  })
})