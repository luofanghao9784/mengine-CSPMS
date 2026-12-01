import { act, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  stubAnimationFrame,
  stubCanvas2d,
  stubIntersectionObserver,
  stubMatchMedia,
  trackAllListeners,
} from "../../test/motion-env"
import BlurText from "./BlurText"
import CountUp from "./CountUp"
import DotGrid from "./DotGrid"
import Magnet from "./Magnet"
import { PageTransition, SlidingIndicator } from "./PageTransition"
import ShinyText from "./ShinyText"
import SpotlightCard from "./SpotlightCard"

const flushFrames = (frames: ReturnType<typeof stubAnimationFrame>, times: number[]) => {
  for (const time of times) frames.flush(time)
}

let intersection: ReturnType<typeof stubIntersectionObserver>

beforeEach(() => {
  intersection = stubIntersectionObserver()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("减少动态效果：开启时的静态表现", () => {
  it("CountUp：直接显示终值，不排任何动画帧", () => {
    stubMatchMedia(true)
    const frames = stubAnimationFrame()

    render(<CountUp to={1280} startOnView={false} separator="," />)

    expect(screen.getByText("1,280", { selector: ".sr-only" })).toBeInTheDocument()
    expect(frames.pending()).toBe(0)
  })

  it("BlurText：不加动画类，整段文字立即可读", () => {
    stubMatchMedia(true)

    const { container } = render(<BlurText text="测试-监理记录" revealOnView={false} />)

    const root = container.firstElementChild
    expect(root).toHaveAttribute("data-motion-state", "static")
    expect(container.querySelector(".motion-blur-text")).toBeNull()
    expect(screen.getByText("测试-监理记录", { selector: ".sr-only" })).toBeInTheDocument()
  })

  it("ShinyText：不进入扫光状态，文字用纯色", () => {
    stubMatchMedia(true)

    const { container } = render(<ShinyText text="测试-扫光标题" />)
    act(() => intersection.intersectAll())

    const root = container.firstElementChild
    expect(root).toHaveAttribute("data-motion-state", "static")
    expect(container.querySelector(".motion-shiny-text")).toBeNull()
    expect(container.querySelector('[aria-hidden="true"]')?.getAttribute("style")).toContain("color")
  })

  it("Magnet：不挂指针监听，内容保持静止", () => {
    stubMatchMedia(true)
    const ledger = trackAllListeners()

    const { unmount } = render(
      <Magnet>
        <button type="button">测试-磁吸按钮</button>
      </Magnet>,
    )

    expect(ledger.leaked()).toEqual([])
    unmount()
    ledger.restore()
  })

  it("DotGrid：只静态绘制，不挂指针监听也不排帧", () => {
    stubMatchMedia(true)
    const frames = stubAnimationFrame()
    const canvas = stubCanvas2d()
    const ledger = trackAllListeners()

    const { container } = render(<DotGrid />)

    expect(container.querySelector("canvas")).not.toBeNull()
    expect(frames.pending()).toBe(0)
    // 画过一次静态点阵，说明 2D 上下文可用时确实会绘制
    expect(canvas.paints()).toBeGreaterThan(0)
    // 减少动态效果下唯一保留的监听是页面可见性，且卸载时会移除
    expect(ledger.leaked()).toEqual(["document:visibilitychange"])
  })
})

describe("减少动态效果：关闭时的动画路径", () => {
  it("CountUp：逐帧推进到终值，结束后不再排帧", () => {
    stubMatchMedia(false)
    const frames = stubAnimationFrame()

    const { container } = render(<CountUp to={100} startOnView={false} />)
    const live = container.querySelector("span > span")

    expect(frames.pending()).toBe(1)
    flushFrames(frames, [0, 100, 200, 300])

    expect(live?.textContent).toBe("100")
    expect(frames.pending()).toBe(0)
  })

  it("BlurText：进入视口后加上动画类", () => {
    stubMatchMedia(false)

    const { container } = render(<BlurText text="测试-逐字浮现" split="letters" />)
    const root = container.firstElementChild
    expect(root).toHaveAttribute("data-motion-state", "static")

    act(() => intersection.intersectAll())

    expect(root).toHaveAttribute("data-motion-state", "animated")
    expect(container.querySelectorAll(".motion-blur-text").length).toBeGreaterThan(1)
  })

  it("ShinyText：进入视口后进入扫光状态，并使用令牌变量", () => {
    stubMatchMedia(false)

    const { container } = render(<ShinyText text="测试-扫光标题" />)
    act(() => intersection.intersectAll())

    const root = container.firstElementChild
    expect(root).toHaveAttribute("data-motion-state", "animated")
    const shine = container.querySelector(".motion-shiny-text")
    expect(shine).not.toBeNull()
    expect(shine?.getAttribute("style")).toContain("--motion-duration: 300ms")
  })

  it("Magnet：指针进入时排帧，离开并回位后停住", () => {
    stubMatchMedia(false)
    const frames = stubAnimationFrame()

    render(
      <Magnet padding={120} maxOffset={10}>
        <button type="button">测试-磁吸按钮</button>
      </Magnet>,
    )

    window.dispatchEvent(new Event("pointermove"))
    expect(frames.pending()).toBe(1)

    flushFrames(frames, [0, 400, 800, 1200])
    expect(frames.pending()).toBe(0)
  })

  it("SpotlightCard：指针移动时排帧，离开后淡出停住", () => {
    stubMatchMedia(false)
    const frames = stubAnimationFrame()

    const { container } = render(
      <SpotlightCard>
        <p>测试-聚光卡片</p>
      </SpotlightCard>,
    )

    const card = container.firstElementChild as HTMLElement
    card.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }))
    expect(frames.pending()).toBe(1)

    card.dispatchEvent(new MouseEvent("pointerleave", { bubbles: true }))
    flushFrames(frames, [0, 400, 800, 1200, 1600])
    expect(frames.pending()).toBe(0)
  })
})

describe("DotGrid 可见性与卸载", () => {
  it("页面不可见时取消 rAF，恢复可见后可以再次唤醒", () => {
    stubMatchMedia(false)
    const frames = stubAnimationFrame()
    const canvas2d = stubCanvas2d()

    const { container } = render(<DotGrid proximity={100} />)
    const canvas = container.querySelector("canvas") as HTMLCanvasElement
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width: 300,
      height: 200,
      right: 300,
      bottom: 200,
      toJSON: () => ({}),
    })

    window.dispatchEvent(Object.assign(new Event("pointermove"), { clientX: 150, clientY: 100 }))
    expect(frames.pending()).toBe(1)

    Object.defineProperty(document, "hidden", { configurable: true, value: true })
    document.dispatchEvent(new Event("visibilitychange"))
    expect(frames.pending()).toBe(0)

    canvas2d.reset()
    Object.defineProperty(document, "hidden", { configurable: true, value: false })
    document.dispatchEvent(new Event("visibilitychange"))
    expect(frames.pending()).toBe(1)
    // 恢复可见后继续重绘
    flushFrames(frames, [16])
    expect(canvas2d.paints()).toBeGreaterThan(0)
    Object.defineProperty(document, "hidden", { configurable: true, value: false })
  })

  it("尺寸为 0（所在层 display:none）时不建网格、不绘制，也不排帧", () => {
    stubMatchMedia(false)
    const frames = stubAnimationFrame()
    const canvas2d = stubCanvas2d({ width: 0, height: 0 })

    const { container } = render(<DotGrid proximity={100} />)
    expect(container.querySelector("canvas")).not.toBeNull()
    expect(canvas2d.paints()).toBe(0)

    window.dispatchEvent(Object.assign(new Event("pointermove"), { clientX: 10, clientY: 10 }))
    expect(frames.pending()).toBe(0)
  })

  it("卸载后取消 rAF，并移除全部监听", () => {
    stubMatchMedia(false)
    const frames = stubAnimationFrame()
    stubCanvas2d()
    const ledger = trackAllListeners()

    const { container, unmount } = render(<DotGrid />)
    const canvas = container.querySelector("canvas") as HTMLCanvasElement
    window.dispatchEvent(new Event("pointermove"))
    expect(frames.pending()).toBe(1)

    unmount()

    expect(frames.pending()).toBe(0)
    expect(ledger.leaked()).toEqual([])
    expect(canvas.isConnected).toBe(false)
    ledger.restore()
  })
})

describe("页面过渡与滑动指示器", () => {
  it("关闭减少动态效果：页面过渡带进入动画类", () => {
    stubMatchMedia(false)

    const { container } = render(<PageTransition>测试-页面内容</PageTransition>)

    expect(container.firstElementChild).toHaveAttribute("data-motion-state", "animated")
    expect(container.firstElementChild).toHaveClass("motion-page-enter")
  })

  it("开启减少动态效果：页面过渡不加动画类，内容照样渲染", () => {
    stubMatchMedia(true)

    const { container } = render(<PageTransition>测试-页面内容</PageTransition>)

    expect(container.firstElementChild).toHaveAttribute("data-motion-state", "static")
    expect(container.firstElementChild).not.toHaveClass("motion-page-enter")
    expect(screen.getByText("测试-页面内容")).toBeInTheDocument()
  })

  it("滑动指示器：位置与宽度由 props 决定，隐藏时仍是同一个节点", () => {
    stubMatchMedia(false)

    const { container, rerender } = render(<SlidingIndicator x={0} width={96} />)
    const indicator = container.firstElementChild as HTMLElement
    expect(indicator.style.transform).toBe("translate3d(0px, 0px, 0px)")
    expect(indicator.style.width).toBe("96px")
    expect(indicator).toHaveClass("motion-sliding-indicator")

    rerender(<SlidingIndicator x={104} width={96} />)
    expect(container.firstElementChild).toBe(indicator)
    expect(indicator.style.transform).toBe("translate3d(104px, 0px, 0px)")

    rerender(<SlidingIndicator x={104} width={96} visible={false} />)
    expect(indicator).toHaveClass("opacity-0")
  })

  it("滑动指示器：开启减少动态效果时不加过渡类", () => {
    stubMatchMedia(true)

    const { container } = render(<SlidingIndicator x={40} width={80} />)

    expect(container.firstElementChild).not.toHaveClass("motion-sliding-indicator")
    expect(container.firstElementChild).toHaveAttribute("data-motion-state", "static")
  })
})
