import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { expect, it, vi } from "vitest"
import { openActions } from "@/test/open-actions"

import { ProjectStaffDialog } from "./project-staff-dialog"

vi.mock("@/lib/api/company-project-options", () => ({
  listAllCompanyProjectOptions: async () => ({ ok: true, data: [] }),
  formatCompanyProjectOption: () => "测试-项目",
}))

it.each([["移出", "从本项目移出人员？"], ["调动", "跨项目调动"]])(
  "%s 前清楚列明分工影响，未确认不提前调动人员", async (label, title) => {
    const user = userEvent.setup()
    const api = {
      listProjectStaff: async () => ({ ok: true as const, data: { staff: [{
        id: "test-person", name: "测试-专监", tenantMemberId: "test-member", position: "prof_supervisor" as const,
        createdAt: "2026-01-01", teamImpact: { lead: 2, assist: 1 },
      }] } }),
      addProjectStaffMember: vi.fn(), updateProjectStaffPosition: vi.fn(), removeProjectStaffMember: vi.fn(),
    }
    render(<ProjectStaffDialog open onOpenChange={vi.fn()} project={{ id: "test-project", name: "测试-项目" }}
      candidates={[]} api={api} />)
    const row = (await screen.findByText("测试-专监")).closest("li")!
    await user.click(openActions(within(row)).getByRole("button", { name: `${label} 测试-专监` }))
    const confirm = await screen.findByRole("dialog", { name: title })
    expect(within(confirm).getByText("原项目将空出 2 项主责，移除 1 项协作。重新派入需重新安排分工。")).toBeVisible()
    expect(api.updateProjectStaffPosition).not.toHaveBeenCalled()
    expect(api.removeProjectStaffMember).not.toHaveBeenCalled()
  },
)
