import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { PlatformUserEditDialog } from "./platform-user-form-dialog"
import type { PlatformUserDetail, PlatformUsersApi } from "./platform-users-api"

const BASE_DETAIL: PlatformUserDetail = {
  memberId: "m-1",
  tenantId: "t-1",
  tenantName: "测试-甲监理公司（测试）",
  name: "测试-普通员工甲（测试）",
  phoneMasked: "139****0001",
  roleCode: "company_user",
  roleName: "普通用户",
  isOwner: false,
  status: "active",
  memberActive: true,
  createdAt: "2026-01-01T08:00:00.000Z",
  capabilities: {
    canEdit: true,
    canEditGlobalProfile: true,
    canToggle: true,
    canDelete: true,
    canResetPassword: true,
  },
  idCardLast6: "123456",
  updatedAt: "2026-01-01T09:00:00.000Z",
  companyCount: 1,
}

const CONFLICT_ERROR = {
  ok: false as const,
  error: { code: "MEMBER_UPDATE_CONFLICT", message: "请刷新" },
}

interface DialogHarness {
  detail: ReturnType<typeof vi.fn>
  update: ReturnType<typeof vi.fn>
  activate: ReturnType<typeof vi.fn>
  api: PlatformUsersApi
  onSaved: ReturnType<typeof vi.fn>
}

function createDialogHarness(overrides: Partial<PlatformUsersApi> = {}): DialogHarness {
  const detail = vi.fn().mockResolvedValue({ ok: true, data: BASE_DETAIL })
  const update = vi.fn().mockResolvedValue({ ok: true, data: BASE_DETAIL })
  const activate = vi.fn().mockResolvedValue({ ok: true, data: BASE_DETAIL })
  const onSaved = vi.fn()
  const api: PlatformUsersApi = {
    list: vi.fn(),
    detail,
    create: vi.fn(),
    update,
    activate,
    deactivate: vi.fn(),
    remove: vi.fn(),
    resetPassword: vi.fn(),
    batchDelete: vi.fn(),
    listTenantCandidates: vi.fn(),
    ...overrides,
  }
  return {
    detail: api.detail as ReturnType<typeof vi.fn>,
    update: api.update as ReturnType<typeof vi.fn>,
    activate: api.activate as ReturnType<typeof vi.fn>,
    api,
    onSaved,
  }
}

function renderDialog(harness: DialogHarness) {
  render(
    <PlatformUserEditDialog
      open
      memberId="m-1"
      api={harness.api}
      onClose={vi.fn()}
      onSaved={harness.onSaved as (detail: PlatformUserDetail) => void}
    />,
  )
}

async function renderLoadedDialog(harness: DialogHarness) {
  renderDialog(harness)
  await screen.findByLabelText(/真实姓名/u)
  await screen.findByRole("radio", { name: "普通用户" })
}

function secondUpdatePayload(update: ReturnType<typeof vi.fn>): Record<string, unknown> {
  return update.mock.calls[1]?.[1] as Record<string, unknown>
}

describe("PlatformUserEditDialog 编辑冲突", () => {
  it("刷新数据：角色两边都改时点名角色，保留服务端值后不再提交 roleCode", async () => {
    const user = userEvent.setup()
    const refreshed: PlatformUserDetail = {
      ...BASE_DETAIL,
      roleCode: "company_readonly",
      roleName: "只读用户",
      updatedAt: "2026-01-02T09:00:00.000Z",
    }
    const harness = createDialogHarness({
      detail: vi
        .fn()
        .mockResolvedValueOnce({ ok: true, data: BASE_DETAIL })
        .mockResolvedValueOnce({ ok: true, data: refreshed }),
      update: vi.fn().mockResolvedValueOnce(CONFLICT_ERROR).mockResolvedValueOnce({
        ok: true,
        data: refreshed,
      }),
    })
    await renderLoadedDialog(harness)

    await user.click(screen.getByRole("radio", { name: "特殊用户" }))
    const nameInput = screen.getByLabelText(/真实姓名/u)
    await user.clear(nameInput)
    await user.type(nameInput, "测试-改角色并改名（测试）")
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(
      await screen.findByText("资料已被其他操作修改，请刷新数据后重试"),
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "刷新数据" }))
    expect(
      await screen.findByText("以下字段已被其他人修改，请确认保留服务端值后再保存：角色"),
    ).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "保留服务端的角色" }))
    expect(screen.getByRole("radio", { name: "只读用户" })).toBeChecked()

    await user.click(screen.getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledTimes(2)
    })
    expect(secondUpdatePayload(harness.update)).toEqual({
      name: "测试-改角色并改名（测试）",
      updatedAt: refreshed.updatedAt,
      rowSnapshot: { roleCode: "company_readonly", active: true },
    })
  })

  it("刷新数据：姓名两边都改时点名姓名，保留服务端值把输入恢复为服务端姓名", async () => {
    const user = userEvent.setup()
    const refreshed: PlatformUserDetail = {
      ...BASE_DETAIL,
      name: "测试-外部改名（测试）",
      updatedAt: "2026-01-02T09:00:00.000Z",
    }
    const harness = createDialogHarness({
      detail: vi
        .fn()
        .mockResolvedValueOnce({ ok: true, data: BASE_DETAIL })
        .mockResolvedValueOnce({ ok: true, data: refreshed }),
      update: vi.fn().mockResolvedValueOnce(CONFLICT_ERROR).mockResolvedValueOnce({
        ok: true,
        data: refreshed,
      }),
    })
    await renderLoadedDialog(harness)

    const nameInput = screen.getByLabelText(/真实姓名/u)
    await user.clear(nameInput)
    await user.type(nameInput, "测试-我改名（测试）")
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(
      await screen.findByText("资料已被其他操作修改，请刷新数据后重试"),
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "刷新数据" }))
    expect(
      await screen.findByText("以下字段已被其他人修改，请确认保留服务端值后再保存：姓名"),
    ).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "保留服务端的姓名" }))
    expect(screen.getByLabelText(/真实姓名/u)).toHaveValue(refreshed.name)
    expect(screen.queryByTestId("platform-user-edit-conflicts")).not.toBeInTheDocument()
  })

  it("刷新数据：启用状态两边都改时点名启用状态", async () => {
    const user = userEvent.setup()
    const refreshed: PlatformUserDetail = {
      ...BASE_DETAIL,
      status: "inactive",
      memberActive: false,
      updatedAt: "2026-01-02T09:00:00.000Z",
    }
    const harness = createDialogHarness({
      detail: vi
        .fn()
        .mockResolvedValueOnce({ ok: true, data: BASE_DETAIL })
        .mockResolvedValueOnce({ ok: true, data: refreshed }),
      update: vi.fn().mockResolvedValueOnce(CONFLICT_ERROR).mockResolvedValueOnce({
        ok: true,
        data: refreshed,
      }),
    })
    await renderLoadedDialog(harness)

    await user.click(screen.getByRole("radio", { name: "停用" }))
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(
      await screen.findByText("资料已被其他操作修改，请刷新数据后重试"),
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "刷新数据" }))
    expect(
      await screen.findByText(
        "以下字段已被其他人修改，请确认保留服务端值后再保存：启用状态",
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "保留服务端的启用状态" })).toBeInTheDocument()
  })

  it("刷新数据：手机号掩码不变但资料版本已变时点名手机号，保留服务端值后请求不带 phone", async () => {
    const user = userEvent.setup()
    // B 改了号码中间一位：掩码仍是 139****0001，但 updatedAt 已变。
    const refreshed: PlatformUserDetail = {
      ...BASE_DETAIL,
      phoneMasked: "139****0001",
      updatedAt: "2026-01-02T09:00:00.000Z",
    }
    const harness = createDialogHarness({
      detail: vi
        .fn()
        .mockResolvedValueOnce({ ok: true, data: BASE_DETAIL })
        .mockResolvedValueOnce({ ok: true, data: refreshed }),
      update: vi.fn().mockResolvedValueOnce(CONFLICT_ERROR).mockResolvedValueOnce({
        ok: true,
        data: refreshed,
      }),
    })
    await renderLoadedDialog(harness)

    const nameInput = screen.getByLabelText(/真实姓名/u)
    await user.clear(nameInput)
    await user.type(nameInput, "测试-改姓名并重填号码（测试）")
    await user.type(screen.getByLabelText(/登录手机号/u), "13900000001")
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(
      await screen.findByText("资料已被其他操作修改，请刷新数据后重试"),
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "刷新数据" }))
    expect(
      await screen.findByText("以下字段已被其他人修改，请确认保留服务端值后再保存：手机号"),
    ).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "保留服务端的手机号" }))
    expect(screen.getByLabelText(/登录手机号/u)).toHaveValue("")

    await user.click(screen.getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledTimes(2)
    })
    const payload = secondUpdatePayload(harness.update)
    expect(payload).toEqual({
      name: "测试-改姓名并重填号码（测试）",
      updatedAt: refreshed.updatedAt,
      rowSnapshot: { roleCode: "company_user", active: true },
    })
    expect(payload).not.toHaveProperty("phone")
  })

  it("出现手机号冲突后手动清空号码再保存，请求不带顶层 phone", async () => {
    const user = userEvent.setup()
    const refreshed: PlatformUserDetail = {
      ...BASE_DETAIL,
      phoneMasked: "139****0001",
      updatedAt: "2026-01-02T09:00:00.000Z",
    }
    const harness = createDialogHarness({
      detail: vi
        .fn()
        .mockResolvedValueOnce({ ok: true, data: BASE_DETAIL })
        .mockResolvedValueOnce({ ok: true, data: refreshed }),
      update: vi.fn().mockResolvedValueOnce(CONFLICT_ERROR).mockResolvedValueOnce({
        ok: true,
        data: refreshed,
      }),
    })
    await renderLoadedDialog(harness)

    const nameInput = screen.getByLabelText(/真实姓名/u)
    await user.clear(nameInput)
    await user.type(nameInput, "测试-手清号码（测试）")
    const phoneInput = screen.getByLabelText(/登录手机号/u)
    await user.type(phoneInput, "13900000001")
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(
      await screen.findByText("资料已被其他操作修改，请刷新数据后重试"),
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "刷新数据" }))
    expect(
      await screen.findByText("以下字段已被其他人修改，请确认保留服务端值后再保存：手机号"),
    ).toBeInTheDocument()

    await user.clear(screen.getByLabelText(/登录手机号/u))
    await user.click(screen.getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledTimes(2)
    })
    expect(secondUpdatePayload(harness.update)).not.toHaveProperty("phone")
  })

  it("刷新数据：身份证后 6 位两边都改时点名，保留服务端值后请求不带 idCardLast6", async () => {
    const user = userEvent.setup()
    const refreshed: PlatformUserDetail = {
      ...BASE_DETAIL,
      idCardLast6: "111222",
      updatedAt: "2026-01-02T09:00:00.000Z",
    }
    const harness = createDialogHarness({
      detail: vi
        .fn()
        .mockResolvedValueOnce({ ok: true, data: BASE_DETAIL })
        .mockResolvedValueOnce({ ok: true, data: refreshed }),
      update: vi.fn().mockResolvedValueOnce(CONFLICT_ERROR).mockResolvedValueOnce({
        ok: true,
        data: refreshed,
      }),
    })
    await renderLoadedDialog(harness)

    const nameInput = screen.getByLabelText(/真实姓名/u)
    await user.clear(nameInput)
    await user.type(nameInput, "测试-改尾号并改名（测试）")
    const idCardInput = screen.getByLabelText("身份证后 6 位")
    await user.clear(idCardInput)
    await user.type(idCardInput, "654321")
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(
      await screen.findByText("资料已被其他操作修改，请刷新数据后重试"),
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "刷新数据" }))
    expect(
      await screen.findByText(
        "以下字段已被其他人修改，请确认保留服务端值后再保存：身份证后 6 位",
      ),
    ).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "保留服务端的身份证后 6 位" }))
    expect(screen.getByLabelText("身份证后 6 位")).toHaveValue("111222")

    await user.click(screen.getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledTimes(2)
    })
    expect(secondUpdatePayload(harness.update)).toEqual({
      name: "测试-改尾号并改名（测试）",
      updatedAt: refreshed.updatedAt,
      rowSnapshot: { roleCode: "company_user", active: true },
    })
  })

  it("确认启用账号：角色冲突与刷新数据同一句点名提示；启用动作本身不冲突", async () => {
    const user = userEvent.setup()
    const disabledDetail: PlatformUserDetail = {
      ...BASE_DETAIL,
      status: "inactive",
      memberActive: false,
      capabilities: { ...BASE_DETAIL.capabilities, canDelete: false },
    }
    // B 已把角色改为只读并保存；A 的启用接口读回的就是这份最新资料。
    const activatedDetail: PlatformUserDetail = {
      ...BASE_DETAIL,
      status: "active",
      roleCode: "company_readonly",
      roleName: "只读用户",
      updatedAt: "2026-01-03T09:00:00.000Z",
    }
    const harness = createDialogHarness({
      detail: vi.fn().mockResolvedValueOnce({ ok: true, data: disabledDetail }),
      update: vi
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          error: {
            code: "ACCOUNT_DISABLED",
            message: "账号已被全局停用，确需启用请确认后重试",
          },
        })
        .mockResolvedValueOnce({ ok: true, data: activatedDetail }),
      activate: vi.fn().mockResolvedValue({ ok: true, data: activatedDetail }),
    })
    await renderLoadedDialog(harness)

    expect(screen.getByRole("radio", { name: "停用" })).toBeChecked()
    await user.click(screen.getByText("启用", { selector: "label" }))
    await user.click(screen.getByRole("radio", { name: "特殊用户" }))
    const nameInput = screen.getByLabelText(/真实姓名/u)
    await user.clear(nameInput)
    await user.type(nameInput, "（测试）启用改名")
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(
      await screen.findByText("该账号已被全局停用，确需启用请确认"),
    ).toBeInTheDocument()
    expect(harness.update).toHaveBeenNthCalledWith(1, "m-1", {
      name: "（测试）启用改名",
      roleCode: "company_special",
      active: true,
      updatedAt: disabledDetail.updatedAt,
      rowSnapshot: { roleCode: "company_user", active: false },
    })

    await user.click(screen.getByRole("button", { name: "确认启用账号" }))
    await waitFor(() => {
      expect(harness.activate).toHaveBeenCalledWith("m-1", { confirmEnableAccount: true })
    })
    // 与「刷新数据」路径完全相同的点名文案与字段标签。
    expect(
      await screen.findByText("以下字段已被其他人修改，请确认保留服务端值后再保存：角色"),
    ).toBeInTheDocument()
    // 启用动作本身达成的「已启用」不算启用状态冲突。
    expect(screen.queryByRole("button", { name: "保留服务端的启用状态" })).not.toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "保留服务端的角色" }))
    expect(screen.getByRole("radio", { name: "只读用户" })).toBeChecked()

    await user.click(screen.getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(harness.update).toHaveBeenCalledTimes(2)
    })
    const payload = secondUpdatePayload(harness.update)
    expect(payload).toEqual({
      name: "（测试）启用改名",
      updatedAt: activatedDetail.updatedAt,
      rowSnapshot: { roleCode: "company_readonly", active: true },
    })
    expect(payload).not.toHaveProperty("roleCode")
    expect(payload).not.toHaveProperty("active")
  })

  it("公司整体停用但关系未变时，不把启用状态误报为冲突", async () => {
    const user = userEvent.setup()
    const disabledTenantDetail: PlatformUserDetail = {
      ...BASE_DETAIL,
      status: "inactive",
      memberActive: true,
    }
    // 服务端仍是「公司停用、关系启用」，只有资料版本变了；关系状态没有被别人改。
    const refreshed: PlatformUserDetail = {
      ...disabledTenantDetail,
      updatedAt: "2026-01-02T09:00:00.000Z",
    }
    const harness = createDialogHarness({
      detail: vi
        .fn()
        .mockResolvedValueOnce({ ok: true, data: disabledTenantDetail })
        .mockResolvedValueOnce({ ok: true, data: refreshed }),
      update: vi.fn().mockResolvedValueOnce(CONFLICT_ERROR).mockResolvedValueOnce({
        ok: true,
        data: refreshed,
      }),
    })
    await renderLoadedDialog(harness)

    const nameInput = screen.getByLabelText(/真实姓名/u)
    await user.clear(nameInput)
    await user.type(nameInput, "测试-停用关系（测试）")
    await user.click(screen.getByRole("radio", { name: "停用" }))
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(
      await screen.findByText("资料已被其他操作修改，请刷新数据后重试"),
    ).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "刷新数据" }))
    expect(
      await screen.findByText("已刷新为最新资料，请确认后重新保存。"),
    ).toBeInTheDocument()
    // 公司停用不算关系冲突；操作者选的「停用」保留。
    expect(screen.queryByTestId("platform-user-edit-conflicts")).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "保留服务端的启用状态" }),
    ).not.toBeInTheDocument()
    expect(screen.getByRole("radio", { name: "停用" })).toBeChecked()
  })
})
