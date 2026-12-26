import { describe, expect, it } from "vitest"

import { PROJECT_PERMISSION_CODES, TENANT_PERMISSION_CODES } from "@mengine/shared"

import { COMPANY_NAV_CONFIG, buildProjectNav } from "./nav"
import { COMPANY_PAGES, PROJECT_PAGES } from "./page-config"
import {
  MENU_PROJECT_PERMISSION_CODES,
  MENU_TENANT_PERMISSION_CODES,
  PERMISSION,
  menuPermissionScope,
} from "./permission-codes"

function collectNavRequires(): string[] {
  const codes: string[] = []
  for (const group of COMPANY_NAV_CONFIG.groups) {
    for (const item of group.items) {
      if (item.requires !== undefined) {
        codes.push(item.requires)
      }
    }
  }
  const projectNav = buildProjectNav("demo-pid-test")
  for (const group of projectNav.groups) {
    for (const item of group.items) {
      if (item.requires !== undefined) {
        codes.push(item.requires)
      }
    }
  }
  return codes
}

describe("F-30b 菜单权限点与共享目录一致", () => {
  it("项目资料只保留归档入口，上传权限不再生成独立菜单或默认落地页", () => {
    const nav = buildProjectNav("demo-pid-test")
    const group = nav.groups.find((item) => item.id === "project-archive")
    expect(group?.items.map(({ label, path, requires }) => ({ label, path, requires }))).toEqual([
      { label: "资料归档", path: "/projects/demo-pid-test/archive", requires: "project.archive.view" },
    ])
    expect(PROJECT_PAGES).not.toHaveProperty("upload")
  })

  it("正向：菜单 requires 中的公司级权限点均存在于 TENANT_PERMISSION_CODES", () => {
    const tenantSet = new Set<string>(TENANT_PERMISSION_CODES)
    for (const code of MENU_TENANT_PERMISSION_CODES) {
      expect(tenantSet.has(code)).toBe(true)
      expect(menuPermissionScope(code)).toBe("tenant")
    }
    for (const def of Object.values(COMPANY_PAGES)) {
      expect(tenantSet.has(def.requires)).toBe(true)
      expect(menuPermissionScope(def.requires)).toBe("tenant")
    }
  })

  it("正向：菜单 requires 中的项目级权限点均存在于 PROJECT_PERMISSION_CODES", () => {
    const projectSet = new Set<string>(PROJECT_PERMISSION_CODES)
    for (const code of MENU_PROJECT_PERMISSION_CODES) {
      expect(projectSet.has(code)).toBe(true)
      expect(menuPermissionScope(code)).toBe("project")
    }
    for (const def of Object.values(PROJECT_PAGES)) {
      expect(projectSet.has(def.requires)).toBe(true)
      expect(menuPermissionScope(def.requires)).toBe("project")
    }
  })

  it("正向：导航配置中出现的权限点集合与 PERMISSION 字面量一致", () => {
    const fromNav = new Set(collectNavRequires())
    const fromObject = new Set<string>(Object.values(PERMISSION))
    expect(fromNav).toEqual(fromObject)
  })

  it("反向：故意不存在的权限点无法通过 scope 解析", () => {
    expect(() => menuPermissionScope("company.fake.not-exist" as (typeof PERMISSION)[keyof typeof PERMISSION])).toThrow(
      /不在共享目录/u,
    )
  })
})