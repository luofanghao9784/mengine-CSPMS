import { describe, expect, it } from "vitest"

import type { ProjectSummary } from "@/lib/api/types"

import type { TenantSummary } from "@/lib/api/types"

import {
  canCreateCompanyProject,
  listWorkspaceProjects,
  matchesWorkspaceSearch,
  projectsForTenant,
  resolveStaffTenantIdForReturn,
  type WorkspaceSwitchData,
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

const TENANT_A: TenantSummary = {
  tenantId: "demo-tenant-01",
  tenantName: "测试-公司甲",
  kind: "staff",
  role: "company_admin",
  isOwner: false,
  permissions: [],
}

const TENANT_B: TenantSummary = {
  tenantId: "demo-tenant-02",
  tenantName: "测试-公司乙",
  kind: "staff",
  role: "company_admin",
  isOwner: false,
  permissions: [],
}

function workspaceData(overrides: Partial<WorkspaceSwitchData> = {}): WorkspaceSwitchData {
  return {
    tenants: [TENANT_A, TENANT_B],
    projects: [ACTIVE, TENANT_B_PROJECT],
    currentTenantId: TENANT_A.tenantId,
    primaryStaffTenantId: TENANT_A.tenantId,
    hasCompanyRole: true,
    ...overrides,
  }
}

describe("新建项目只认当前公司的管理员身份", () => {
  const permissions = new Set(["company.project.view", "company.project.manage"])

  it("公司管理员无需是主管理员，切换到只有普通身份的公司后不能新建", () => {
    const tenants = [TENANT_A, { ...TENANT_B, role: "company_user" }]
    expect(canCreateCompanyProject(workspaceData({ tenants }), permissions)).toBe(true)
    const switched = workspaceData({ tenants, currentTenantId: TENANT_B.tenantId })
    expect(canCreateCompanyProject(switched, permissions)).toBe(false)
    expect(canCreateCompanyProject(undefined, permissions)).toBe(false)
  })
})

describe("resolveStaffTenantIdForReturn（变异防护）", () => {
  it("正向：项目路径返回该项目所属员工公司", () => {
    expect(resolveStaffTenantIdForReturn(workspaceData(), "/projects/demo-pid-tenant-b/home")).toBe(
      "demo-tenant-02",
    )
  })

  it("正向：非项目路径退回首个员工公司", () => {
    expect(resolveStaffTenantIdForReturn(workspaceData(), "/company/overview")).toBe("demo-tenant-01")
  })
})
