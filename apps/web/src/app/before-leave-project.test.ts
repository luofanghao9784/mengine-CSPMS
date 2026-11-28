import { describe, expect, it, vi } from "vitest"

import {
  invokeBeforeLeaveProject,
  registerBeforeLeaveProject,
} from "./before-leave-project"

describe("F-30b beforeLeaveProject 钩子", () => {
  it("正向：无注册处理器时默认允许离开", async () => {
    await expect(invokeBeforeLeaveProject("demo-pid-001")).resolves.toBe(true)
  })

  it("正向：注册处理器返回 false 时阻止离开", async () => {
    const handler = vi.fn(() => false)
    const unregister = registerBeforeLeaveProject(handler)
    await expect(invokeBeforeLeaveProject("demo-pid-001")).resolves.toBe(false)
    expect(handler).toHaveBeenCalledWith("demo-pid-001")
    unregister()
  })

  it("反向：注销后不再调用已移除的处理器", async () => {
    const handler = vi.fn(() => false)
    const unregister = registerBeforeLeaveProject(handler)
    unregister()
    await expect(invokeBeforeLeaveProject("demo-pid-001")).resolves.toBe(true)
    expect(handler).not.toHaveBeenCalled()
  })
})