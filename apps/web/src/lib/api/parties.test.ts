import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./client", () => ({
  apiRequest: vi.fn(),
}))

import { apiRequest } from "./client"
import {
  deleteCompanyParty,
  getCompanyPartyDetail,
  updateCompanyParty,
} from "./parties"

const request = vi.mocked(apiRequest)

describe("参建单位单资源接口 URL 必须带显式 type", () => {
  beforeEach(() => {
    request.mockReset()
    request.mockResolvedValue({ ok: true, data: undefined })
  })

  it("详情请求带 ?type= 与对应类型", async () => {
    await getCompanyPartyDetail("party-owner", "owner")
    expect(request).toHaveBeenCalledWith("/company/parties/party-owner?type=owner")
  })

  it("更新请求带 ?type= 与对应类型", async () => {
    await updateCompanyParty("party-contractor", "contractor", { name: "测试-改名（测试）" })
    expect(request).toHaveBeenCalledWith("/company/parties/party-contractor?type=contractor", {
      method: "PATCH",
      body: { name: "测试-改名（测试）" },
    })
  })

  it("删除请求带 ?type= 与对应类型", async () => {
    await deleteCompanyParty("party-authority", "authority")
    expect(request).toHaveBeenCalledWith("/company/parties/party-authority?type=authority", {
      method: "DELETE",
    })
  })
})