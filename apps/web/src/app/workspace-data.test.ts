import { describe, expect, it } from "vitest"

import type { ProjectSummary } from "@/lib/api/types"

import {
  listWorkspaceProjects,
  matchesWorkspaceSearch,
  projectsForTenant,
} from "./workspace-data"

const CLOSED: ProjectSummary = {
  projectId: "demo-pid-closed",
  tenantId: "demo-tenant-01",
  code: "P-99",
  name: "测试-已结束项目（演示）",
  status: "closed",
  via: "member",
  role: "inspector",
  position: "监理员（演示）",
}

const ACTIVE: ProjectSummary = {
  projectId: "demo-pid-001",
  tenantId: "demo-tenant-01",
  code: "P-01",
  name: "测试-监理项目甲（演示）",
  status: "in_progress",
  via: "member",
  role: "chief",
  position: "总监（演示）",
}

const TENANT_B_PROJECT: ProjectSummary = {
  ...ACTIVE,
  projectId: "demo-pid-tenant-b",
  tenantId: "demo-tenant-02",
  code: "P-B2",
  name: "测试-乙公司专属项目（演示）",
}

describe("workspace-data 过滤（变异防护）", () => {
  it("正向：默认隐藏 closed 项目", () => {
    const list = projectsForTenant([ACTIVE, CLOSED], "demo-tenant-01", false)
    expect(list.map((row) => row.projectId)).toEqual(["demo-pid-001"])
  })

  it("正向：租户过滤只保留当前公司项目", () => {
    const list = listWorkspaceProjects([ACTIVE, TENANT_B_PROJECT], "demo-tenant-01", false, true)
    expect(list.map((row) => row.projectId)).toEqual(["demo-pid-001"])
  })

  it("反向：搜索无匹配时 matchesWorkspaceSearch 为 false", () => {
    expect(matchesWorkspaceSearch("测试-不存在关键词", ACTIVE.name, ACTIVE.code)).toBe(false)
  })
})