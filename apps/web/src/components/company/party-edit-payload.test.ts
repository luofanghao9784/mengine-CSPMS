import { describe, expect, it } from "vitest"

import type { PartyListItem } from "@/lib/api/parties"

import { buildPartyEditPayload } from "./party-edit-payload"

const PROJECT_A = "project-test-a"
const PROJECT_B = "project-test-b"
const PROJECT_C = "project-test-c"
const OWNER: PartyListItem = {
  id: "party-test-owner",
  type: "owner",
  name: "（测试）建设单位",
  remark: "（测试）原备注",
  region: "（测试）原地区",
  creditCode: "（测试）原信用代码",
  regionCodes: null,
  regionPath: null,
  level: null,
  contactName: null,
  contactPhone: null,
  isActive: true,
  projectIds: [PROJECT_A, PROJECT_B],
  projectCount: 2,
  workerCount: 0,
}
const OWNER_VALUES = {
  name: OWNER.name,
  remark: OWNER.remark ?? "",
  region: OWNER.region ?? "",
  creditCode: OWNER.creditCode ?? "",
}
const AUTHORITY: PartyListItem = { ...OWNER, type: "authority", regionCodes: ["11", "1101"] }

describe("参建单位编辑载荷", () => {
  it("只改名称时提交修剪后的名称并省略项目", () => {
    const values = { ...OWNER_VALUES, name: "  （测试）改名  " }
    expect(buildPartyEditPayload(OWNER, values, OWNER.projectIds, undefined)).toStrictEqual({
      name: "（测试）改名",
    })
  })

  it("更换项目时提交新的项目集合", () => {
    expect(buildPartyEditPayload(OWNER, OWNER_VALUES, [PROJECT_A, PROJECT_C], undefined)).toStrictEqual({
      projectIds: [PROJECT_A, PROJECT_C],
    })
  })

  it("项目顺序变化时省略项目", () => {
    expect(buildPartyEditPayload(OWNER, OWNER_VALUES, [PROJECT_B, PROJECT_A], undefined)).toStrictEqual({})
  })

  it("清空项目时提交空数组", () => {
    expect(buildPartyEditPayload(OWNER, OWNER_VALUES, [], undefined)).toStrictEqual({ projectIds: [] })
  })

  it("载荷构造将空白备注、地区和信用代码值转换为 null", () => {
    const values = { ...OWNER_VALUES, remark: " ", region: "", creditCode: " " }
    expect(buildPartyEditPayload(OWNER, values, OWNER.projectIds, undefined)).toStrictEqual({
      remark: null,
      region: null,
      creditCode: null,
    })
  })

  it("主管部门未操作级联或恢复原路径时只提交改过的备注", () => {
    const values = { ...OWNER_VALUES, remark: " （测试）新备注 " }
    const expected = { remark: "（测试）新备注" }
    expect(buildPartyEditPayload(AUTHORITY, values, [], undefined)).toStrictEqual(expected)
    expect(buildPartyEditPayload(AUTHORITY, values, [], ["11", "1101"])).toStrictEqual(expected)
  })

  it("主管部门按顺序比较地区代码并提交变更的路径", () => {
    expect(buildPartyEditPayload(AUTHORITY, OWNER_VALUES, [], ["1101", "11"])).toStrictEqual({
      regionCodes: ["1101", "11"],
    })
  })

  it("名称仅两端空白变化且其余值未改时返回空对象", () => {
    const values = { ...OWNER_VALUES, name: ` ${OWNER.name} ` }
    expect(buildPartyEditPayload(OWNER, values, OWNER.projectIds, undefined)).toStrictEqual({})
  })

  it("启用或停用的详情快照生成的编辑载荷均省略 isActive", () => {
    const inactiveOwner = { ...OWNER, isActive: false }
    const values = { ...OWNER_VALUES, remark: "（测试）新备注" }
    expect(buildPartyEditPayload(OWNER, OWNER_VALUES, OWNER.projectIds, undefined)).not.toHaveProperty("isActive")
    expect(buildPartyEditPayload(OWNER, values, OWNER.projectIds, undefined)).not.toHaveProperty("isActive")
    expect(buildPartyEditPayload(inactiveOwner, OWNER_VALUES, OWNER.projectIds, undefined)).not.toHaveProperty("isActive")
    expect(buildPartyEditPayload(inactiveOwner, values, OWNER.projectIds, undefined)).not.toHaveProperty("isActive")
  })

  it("平台侧编辑停用单位时只提交改过的备注", () => {
    const snapshot = { ...OWNER, isActive: false }
    const values = { ...OWNER_VALUES, remark: "（测试）新备注" }
    expect(buildPartyEditPayload(snapshot, values, snapshot.projectIds, undefined)).toStrictEqual({
      remark: "（测试）新备注",
    })
  })

  it("仅建设单位提交改过的信用代码", () => {
    const values = { ...OWNER_VALUES, creditCode: " （测试）新信用代码 " }
    expect(buildPartyEditPayload(OWNER, values, OWNER.projectIds, undefined)).toStrictEqual({
      creditCode: "（测试）新信用代码",
    })
    expect(buildPartyEditPayload({ ...OWNER, type: "contractor" }, values, OWNER.projectIds, undefined)).toStrictEqual({})
    expect(buildPartyEditPayload(AUTHORITY, values, [], undefined)).toStrictEqual({})
  })
})
