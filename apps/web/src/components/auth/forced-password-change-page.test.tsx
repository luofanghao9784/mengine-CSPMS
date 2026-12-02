import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { ApiError } from "@/lib/api/errors"

import { ForcedPasswordChangePage } from "./forced-password-change-page"

const OLD = "测试-临时口令-旧"
const NEW = "测试-新口令-甲乙"

function fill(oldPassword: string, newPassword: string, confirmPassword: string) {
  return {
    oldPassword,
    newPassword,
    confirmPassword,
  }
}

describe("ForcedPasswordChangePage 强制改密", () => {
  it("反向：新密码少于 8 位与两次不一致都在前端拦截，不调用提交", async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<ForcedPasswordChangePage onSubmit={onSubmit} onChanged={() => {}} />)

    await user.type(screen.getByLabelText("原密码"), OLD)
    await user.type(screen.getByLabelText("新密码"), "测试-短")
    await user.type(screen.getByLabelText("确认新密码"), "测试-短")
    await user.click(screen.getByRole("button", { name: "修改密码" }))
    expect(screen.getByRole("alert")).toHaveTextContent("新密码长度不得少于 8 位")
    expect(onSubmit).not.toHaveBeenCalled()

    await user.clear(screen.getByLabelText("新密码"))
    await user.type(screen.getByLabelText("新密码"), NEW)
    await user.clear(screen.getByLabelText("确认新密码"))
    await user.type(screen.getByLabelText("确认新密码"), "测试-不一致")
    await user.click(screen.getByRole("button", { name: "修改密码" }))
    expect(screen.getByRole("alert")).toHaveTextContent("两次输入的新密码不一致")
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("正向：校验通过后提交并回调 onChanged；页面上不展示任何口令", async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn().mockResolvedValue(null)
    const onChanged = vi.fn()
    render(<ForcedPasswordChangePage onSubmit={onSubmit} onChanged={onChanged} />)

    await user.type(screen.getByLabelText("原密码"), OLD)
    await user.type(screen.getByLabelText("新密码"), NEW)
    await user.type(screen.getByLabelText("确认新密码"), NEW)
    await user.click(screen.getByRole("button", { name: "修改密码" }))

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(fill(OLD, NEW, NEW))
    })
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).not.toContain(OLD)
    expect(document.body.textContent).not.toContain(NEW)
  })

  it("反向：服务端返回旧密码错误时显示提示，不回调成功", async () => {
    const user = userEvent.setup()
    const onChanged = vi.fn()
    const onSubmit = vi.fn().mockResolvedValue(
      new ApiError("原密码不正确", {
        code: "OLD_PASSWORD_INCORRECT",
        status: 400,
        requestId: "测试-请求",
      }),
    )
    render(<ForcedPasswordChangePage onSubmit={onSubmit} onChanged={onChanged} />)

    await user.type(screen.getByLabelText("原密码"), "测试-错误旧口令")
    await user.type(screen.getByLabelText("新密码"), NEW)
    await user.type(screen.getByLabelText("确认新密码"), NEW)
    await user.click(screen.getByRole("button", { name: "修改密码" }))

    expect(await screen.findByRole("alert")).toHaveTextContent("原密码不正确")
    expect(onChanged).not.toHaveBeenCalled()
  })
})