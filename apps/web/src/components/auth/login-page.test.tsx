import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { LoginPage } from "./login-page"
import { stubCanvas2d, stubIntersectionObserver, stubMatchMedia } from "../../test/motion-env"

/*
 * 以下输入值全部编造：电话号一律用全 0 的假号码，密码用 test- 前缀的假串，
 * 不含任何真实账号、姓名或单位。
 */
const FAKE_PHONE = "00000000001"
const FAKE_PASSWORD = "test-1234"
const FIXED = { phone: FAKE_PHONE, password: FAKE_PASSWORD, remember: false }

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

const renderPage = (props: Parameters<typeof LoginPage>[0] = {}) => {
  const utils = render(<LoginPage {...props} />)
  act(() => intersection.intersectAll())
  return utils
}

const phoneBox = () => screen.getByLabelText("电话号")
const passwordBox = () => screen.getByLabelText("密码")
const submitButton = () => screen.getByRole("button", { name: /^登录/u })
const idleButton = () => screen.getByRole("button", { name: /^登录$/u })

describe("校验：空值、过短、过长、含空格各有提示，合法值才提交", () => {
  it("反向：空值提交被拦截，两个字段各有明确提示，不触发提交回调", async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderPage({ onSubmit })

    await user.click(submitButton())

    expect(await screen.findByText(/请输入电话号/u)).toBeInTheDocument()
    expect(screen.getByText(/请输入密码/u)).toBeInTheDocument()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("反向：电话号 2 位与密码 5 位分别提示下限", async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderPage({ onSubmit })

    await user.type(phoneBox(), "00")
    await user.type(passwordBox(), "test1")
    await user.click(submitButton())

    expect(await screen.findByText("电话号至少 3 位")).toBeInTheDocument()
    expect(screen.getByText("密码至少 6 位")).toBeInTheDocument()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("反向：电话号 21 位提示上限 20 位", async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderPage({ onSubmit })

    await user.type(phoneBox(), "0".repeat(21))
    await user.type(passwordBox(), FAKE_PASSWORD)
    await user.click(submitButton())

    expect(await screen.findByText("电话号最多 20 位")).toBeInTheDocument()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("反向：电话号含空格时提示不能包含空格", async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderPage({ onSubmit })

    await user.type(phoneBox(), "000 0000")
    await user.type(passwordBox(), FAKE_PASSWORD)
    await user.click(submitButton())

    expect(await screen.findByText("电话号不能包含空格")).toBeInTheDocument()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("正向：合法输入触发一次提交回调，携带输入值与默认关闭的「记住登录」", async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderPage({ onSubmit })

    await user.type(phoneBox(), FAKE_PHONE)
    await user.type(passwordBox(), FAKE_PASSWORD)
    await user.click(submitButton())

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit).toHaveBeenCalledWith(FIXED)
  })

  it("反向：非法输入被拦截后改好才触发回调", async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderPage({ onSubmit })

    await user.type(phoneBox(), "0")
    await user.type(passwordBox(), FAKE_PASSWORD)
    await user.click(submitButton())
    expect(onSubmit).not.toHaveBeenCalled()

    await user.type(phoneBox(), "000000001")
    await user.click(submitButton())

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit).toHaveBeenCalledWith({ ...FIXED, phone: "0000000001" })
  })

  it("正向：提交失败后错误提示随输入即时消失", async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(submitButton())
    expect(await screen.findByText(/请输入电话号/u)).toBeInTheDocument()

    await user.type(phoneBox(), FAKE_PHONE)
    expect(screen.queryByText(/请输入电话号/u)).not.toBeInTheDocument()
  })
})

describe("密码显隐、回车提交与加载态", () => {
  it("正向：密码框默认隐藏，切换按钮可显示再隐藏，并带 aria-pressed", async () => {
    const user = userEvent.setup()
    renderPage()

    expect(passwordBox()).toHaveAttribute("type", "password")
    await user.click(screen.getByRole("button", { name: "显示密码" }))
    expect(passwordBox()).toHaveAttribute("type", "text")
    expect(screen.getByRole("button", { name: "隐藏密码" })).toHaveAttribute("aria-pressed", "true")

    await user.click(screen.getByRole("button", { name: "隐藏密码" }))
    expect(passwordBox()).toHaveAttribute("type", "password")
  })

  it("正向：在输入框里按回车即可提交", async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderPage({ onSubmit })

    await user.type(phoneBox(), FAKE_PHONE)
    await user.type(passwordBox(), `${FAKE_PASSWORD}{Enter}`)

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
  })

  it("反向：提交中按钮禁用并带 aria-busy，连点或多按回车只提交一次", async () => {
    const user = userEvent.setup()
    let release: () => void = () => {}
    const onSubmit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    renderPage({ onSubmit })

    await user.type(phoneBox(), FAKE_PHONE)
    await user.type(passwordBox(), FAKE_PASSWORD)
    await user.click(submitButton())

    const button = await screen.findByRole("button", { name: /登录中/u })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute("aria-busy", "true")

    await user.click(button)
    await user.type(passwordBox(), "{Enter}")
    expect(onSubmit).toHaveBeenCalledTimes(1)

    release()
    await waitFor(() => expect(idleButton()).toBeEnabled())
    expect(phoneBox()).toBeEnabled()
  })

  it("反向：提交回调抛错时在错误提示位提示且按钮恢复可用（不吞异常）", async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn(() => Promise.reject(new Error("测试-提交失败")))
    renderPage({ onSubmit })

    await user.type(phoneBox(), FAKE_PHONE)
    await user.type(passwordBox(), FAKE_PASSWORD)
    await user.click(submitButton())

    expect(await screen.findByText("登录提交失败，请稍后再试")).toBeInTheDocument()
    expect(idleButton()).toBeEnabled()
  })

  it("正向：调用方注入的 submitError 显示在表单顶部错误位", () => {
    renderPage({ submitError: "测试-电话号或密码不正确" })

    expect(screen.getByRole("alert")).toHaveTextContent("测试-电话号或密码不正确")
  })
})

describe("布局稳定：出错时不新增行，卡片不位移", () => {
  it("正向：出错时错误提示替换说明文字的显示位置，并接管 aria-describedby", async () => {
    const user = userEvent.setup()
    renderPage()

    const hint = document.getElementById("login-phone-hint")
    await user.click(submitButton())
    await screen.findByText(/请输入电话号/u)

    const error = document.getElementById("login-phone-error")
    expect(error?.parentElement).toBe(hint?.parentElement)
    expect(hint).toHaveClass("invisible")
    expect(phoneBox()).toHaveAttribute("aria-describedby", "login-phone-error")
  })

  it("反向：提交失败提示与副标题共用一格，副标题被隐藏而不换行", () => {
    const { rerender } = renderPage()
    const subtitle = screen.getByText("使用公司分配的账号登录")
    const cellBefore = subtitle.parentElement

    rerender(<LoginPage submitError="测试-电话号或密码不正确" />)

    expect(screen.getByRole("alert").parentElement).toBe(cellBefore)
    expect(screen.getByText("使用公司分配的账号登录")).toHaveClass("invisible")
  })
})

describe("无障碍：错误提示与输入框关联、焦点管理", () => {
  it("正向：输入框用 aria-describedby 指向说明文字，出错后同时指向错误提示并标 aria-invalid", async () => {
    const user = userEvent.setup()
    renderPage()

    expect(phoneBox()).toHaveAttribute("aria-describedby", "login-phone-hint")
    expect(passwordBox()).toHaveAttribute("aria-describedby", "login-password-hint")
    expect(document.getElementById("login-phone-hint")).toHaveTextContent("3–20 位")
    expect(document.getElementById("login-password-hint")).toHaveTextContent("至少 6 位")

    await user.click(submitButton())

    expect(phoneBox()).toHaveAttribute("aria-invalid", "true")
    expect(phoneBox()).toHaveAttribute("aria-describedby", "login-phone-error")
    expect(document.getElementById("login-phone-error")).toHaveAttribute("role", "alert")
  })

  it("反向：没有错误时不渲染错误节点，也不标 aria-invalid", () => {
    renderPage()

    expect(document.getElementById("login-phone-error")).toBeNull()
    expect(document.getElementById("login-password-error")).toBeNull()
    expect(phoneBox()).not.toHaveAttribute("aria-invalid")
    expect(passwordBox()).not.toHaveAttribute("aria-invalid")
  })

  it("正向：提交失败后焦点落到第一个出错字段；电话号合法时落到密码框", async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(submitButton())
    expect(phoneBox()).toHaveFocus()

    await user.type(phoneBox(), FAKE_PHONE)
    await user.click(submitButton())
    expect(passwordBox()).toHaveFocus()
  })

  it("正向：「记住登录（7 天）」默认关闭，勾选后随提交回调传出 true", async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderPage({ onSubmit })

    const remember = screen.getByRole("checkbox", { name: "记住登录（7 天）" })
    expect(remember).toHaveAttribute("aria-checked", "false")
    await user.click(remember)
    expect(remember).toHaveAttribute("aria-checked", "true")

    await user.type(phoneBox(), FAKE_PHONE)
    await user.type(passwordBox(), FAKE_PASSWORD)
    await user.click(submitButton())

    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ ...FIXED, remember: true }))
  })
})

describe("F-94f 登录页忘记密码入口与提示", () => {
  const resetButton = () => screen.getByRole("button", { name: "重置密码" })

  it("正向：记住登录附近提供「忘记密码？」与「重置密码」按钮，且没有未登录改密入口", () => {
    renderPage()

    expect(screen.getByText("忘记密码？")).toBeInTheDocument()
    expect(resetButton()).toHaveAttribute("type", "button")
    expect(screen.queryByRole("button", { name: "修改密码" })).not.toBeInTheDocument()
    expect(screen.queryByRole("dialog", { name: "修改密码" })).not.toBeInTheDocument()
    expect(
      screen.queryByText(
        "忘记密码？请联系公司管理员重置密码；公司管理员请联系平台管理员。",
      ),
    ).not.toBeInTheDocument()
  })

  it("反向：未点击重置密码时不显示联系管理员提示", () => {
    renderPage()

    expect(screen.queryByText("请联系管理员重置密码")).not.toBeInTheDocument()
    expect(screen.queryByRole("status")).not.toBeInTheDocument()
  })

  it("正向：点击重置密码在提示区显示固定文案，不发请求也不提交表单", async () => {
    const user = userEvent.setup()
    const fetchSpy = vi.fn()
    vi.stubGlobal("fetch", fetchSpy)
    const onSubmit = vi.fn()
    renderPage({ onSubmit })

    await user.click(resetButton())

    const status = screen.getByRole("status")
    expect(status.textContent).toBe("请联系管理员重置密码")
    expect(status).not.toHaveTextContent("未注册")
    expect(status).not.toHaveTextContent("不存在")
    expect(status).not.toHaveTextContent("该手机号")
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(screen.getByText("使用公司分配的账号登录")).toHaveClass("invisible")
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("正向：键盘聚焦重置密码后按回车同样显示提示，也不提交登录表单", async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderPage({ onSubmit })

    resetButton().focus()
    await user.keyboard("{Enter}")

    expect(screen.getByRole("status").textContent).toBe("请联系管理员重置密码")
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("正向：提示文案不随电话号已填或未填而变化", async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(resetButton())
    expect(screen.getByRole("status").textContent).toBe("请联系管理员重置密码")

    await user.type(phoneBox(), FAKE_PHONE)
    expect(screen.getByRole("status").textContent).toBe("请联系管理员重置密码")

    await user.clear(phoneBox())
    expect(screen.getByRole("status").textContent).toBe("请联系管理员重置密码")
  })

  it("正向：登录失败提示仍占错误位，点击重置密码不覆盖错误", async () => {
    const user = userEvent.setup()
    renderPage({ submitError: "测试-电话号或密码不正确" })

    expect(screen.getByRole("alert")).toHaveTextContent("测试-电话号或密码不正确")

    await user.click(resetButton())

    expect(screen.getByRole("alert")).toHaveTextContent("测试-电话号或密码不正确")
    expect(screen.queryByRole("status")).not.toBeInTheDocument()
  })

  it("正向：显示忘记密码提示后仍能正常登录并提交一次", async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    renderPage({ onSubmit })

    await user.click(resetButton())
    expect(screen.getByRole("status").textContent).toBe("请联系管理员重置密码")

    await user.type(phoneBox(), FAKE_PHONE)
    await user.type(passwordBox(), FAKE_PASSWORD)
    await user.click(submitButton())

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit).toHaveBeenCalledWith(FIXED)
    expect(screen.queryByText(/请输入电话号/u)).not.toBeInTheDocument()
  })

  it("正向：登录页渲染与输入都不发请求，也不提交表单", async () => {
    const user = userEvent.setup()
    const fetchSpy = vi.fn()
    vi.stubGlobal("fetch", fetchSpy)
    const onSubmit = vi.fn()
    renderPage({ onSubmit })

    await user.type(phoneBox(), FAKE_PHONE)
    await user.type(passwordBox(), FAKE_PASSWORD)

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(phoneBox()).toHaveValue(FAKE_PHONE)
    expect(passwordBox()).toHaveValue(FAKE_PASSWORD)
    expect(screen.queryByText(/请输入电话号/u)).not.toBeInTheDocument()
  })

  it("正向：普通提示占用错误提示同一格位，不显示为错误", () => {
    renderPage({ notice: "密码已修改，请用新密码登录" })

    const status = screen.getByRole("status")
    expect(status).toHaveTextContent("密码已修改，请用新密码登录")
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(screen.getByText("使用公司分配的账号登录")).toHaveClass("invisible")
  })
})

describe("F-85：登录页中英文品牌与 logo", () => {
  it("正向：中文动画标题仍在，正下方是英文短名单行，标题上方有浅色底板 logo", () => {
    const { container } = renderPage()

    const heading = screen.getByRole("heading", { level: 1, name: "梦擎监理管理系统" })
    const english = screen.getByText("Mengine CSPMS")

    expect(english).toHaveClass(
      "text-sm",
      "leading-[1.5]",
      "whitespace-nowrap",
      "text-ink-300",
    )
    // 英文短名在中文标题之后（正下方），不能用英文替换中文。
    expect(
      heading.compareDocumentPosition(english) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(container).not.toHaveTextContent(
      "Construction Supervision Project Management System",
    )

    const logo = container.querySelector('[data-slot="brand-logo"]')
    expect(logo).not.toBeNull()
    expect(logo).toHaveClass("bg-white", "rounded-lg")
    // logo 在标题上方。
    expect(
      logo!.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    const image = logo?.querySelector("img")
    expect(image).toHaveAttribute("src", "/logo.png")
    expect(image).toHaveAttribute("alt", "")
    expect(image).toHaveClass("object-contain")
  })
})

describe("减少动态效果", () => {
  it("正向：开启后标题、扫光、页面过渡都不进入动画状态", () => {
    stubMatchMedia(true)
    const { container } = renderPage()
    act(() => intersection.intersectAll())

    expect(container.querySelector(".motion-blur-text")).toBeNull()
    expect(container.querySelector(".motion-shiny-text")).toBeNull()
    expect(container.querySelector(".motion-page-enter")).toBeNull()
    expect(container.querySelector('[data-motion-state="animated"]')).toBeNull()
  })

  it("反向：未开启时三类动效确实挂上，说明上面的断言不是空转", () => {
    const { container } = renderPage()
    act(() => intersection.intersectAll())

    expect(container.querySelectorAll(".motion-blur-text").length).toBeGreaterThan(0)
    expect(container.querySelector(".motion-shiny-text")).not.toBeNull()
    expect(container.querySelector(".motion-page-enter")).not.toBeNull()
  })
})

describe("不发请求、不存密码、不预填、不含层级选项", () => {
  it("反向：提交合法值不发起网络请求，也不写 localStorage / sessionStorage", async () => {
    const user = userEvent.setup()
    const fetchSpy = vi.fn()
    vi.stubGlobal("fetch", fetchSpy)
    const setItem = vi.spyOn(Storage.prototype, "setItem")
    renderPage({ onSubmit: vi.fn() })

    await user.type(phoneBox(), FAKE_PHONE)
    await user.type(passwordBox(), FAKE_PASSWORD)
    await user.click(submitButton())

    await waitFor(() => expect(idleButton()).toBeEnabled())
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
  })

  it("反向：页面没有任何预填值，也没有平台级 / 公司级下拉", () => {
    renderPage()

    expect(phoneBox()).toHaveValue("")
    expect(passwordBox()).toHaveValue("")
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument()
    expect(screen.queryByText(/平台级/u)).not.toBeInTheDocument()
    expect(screen.queryByText(/公司级/u)).not.toBeInTheDocument()
  })
})
