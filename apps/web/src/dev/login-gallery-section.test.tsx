import { act, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { LoginGallerySection } from "./login-gallery-section"
import { stubCanvas2d, stubIntersectionObserver, stubMatchMedia } from "../test/motion-env"

let intersection: ReturnType<typeof stubIntersectionObserver>

beforeEach(() => {
  stubMatchMedia(false)
  intersection = stubIntersectionObserver()
  stubCanvas2d()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const renderSection = () => {
  const utils = render(<LoginGallerySection />)
  act(() => intersection.intersectAll())
  return utils
}

describe("登录页区块（挂在 /components 示例页下）", () => {
  it("正向：区块带 id=login，可从 /components#login 直达", () => {
    const { container } = renderSection()

    expect(container.querySelector("#login")).not.toBeNull()
  })

  it("正向：区块里是登录表单，标题为「登录页（F-10）」", () => {
    renderSection()

    expect(screen.getByRole("heading", { name: "登录页（F-10）" })).toBeInTheDocument()
    expect(screen.getByLabelText("电话号")).toBeInTheDocument()
    expect(screen.getByLabelText("密码")).toBeInTheDocument()
  })

  it("反向：区块文字全部是编造内容，没有真实手机号、身份证号", () => {
    const { container } = renderSection()

    const text = container.textContent ?? ""
    expect(text).toContain("（F-10）")
    expect(text).not.toMatch(/1[3-9]\d{9}/u)
    expect(text).not.toMatch(/\d{17}[\dXx]/u)
  })

  it("正向：示例页的提交回调只打日志、不发请求，也没有预填值", async () => {
    const user = userEvent.setup()
    const fetchSpy = vi.fn()
    vi.stubGlobal("fetch", fetchSpy)
    const logSpy = vi.spyOn(console, "info").mockImplementation(() => {})
    const setItem = vi.spyOn(Storage.prototype, "setItem")
    renderSection()

    expect(screen.getByLabelText("电话号")).toHaveValue("")
    await user.type(screen.getByLabelText("电话号"), "00000000001")
    await user.type(screen.getByLabelText("密码"), "test-1234{Enter}")

    expect(logSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
  })
})
