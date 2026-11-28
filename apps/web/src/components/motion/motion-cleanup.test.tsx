import { act, render } from "@testing-library/react"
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

let intersection: ReturnType<typeof stubIntersectionObserver>

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

beforeEach(() => {
  intersection = stubIntersectionObserver()
})

/** 让组件走完「挂载 → 有指针交互 → 卸载」的完整路径，再断言没有残留。 */
const unmountAndCollect = (element: React.ReactElement, interact?: (container: HTMLElement) => void) => {
  const frames = stubAnimationFrame()
  const canvas = stubCanvas2d()
  const ledger = trackAllListeners()
  const { container, unmount } = render(element)

  interact?.(container)
  unmount()

  const leaked = ledger.leaked()
  const pending = frames.pending()
  ledger.restore()
  return { leaked, pending, canvas, container }
}

describe("卸载后无遗留监听 / 定时器 / RAF", () => {
  it("BlurText：观察器断开，没有遗留监听与帧", () => {
    stubMatchMedia(false)

    const result = unmountAndCollect(<BlurText text="测试-清理验证" />, () => {
      act(() => intersection.intersectAll())
    })

    expect(result.leaked).toEqual([])
    expect(result.pending).toBe(0)
  })

  it("ShinyText：观察器断开，没有遗留监听与帧", () => {
    stubMatchMedia(false)

    const result = unmountAndCollect(<ShinyText text="测试-清理验证" />, () => {
      act(() => intersection.intersectAll())
    })

    expect(result.leaked).toEqual([])
    expect(result.pending).toBe(0)
  })

  it("CountUp：计数中途卸载，帧被取消", () => {
    stubMatchMedia(false)

    const result = unmountAndCollect(<CountUp to={900} startOnView={false} />)

    expect(result.leaked).toEqual([])
    expect(result.pending).toBe(0)
  })

  it("Magnet：指针交互后卸载，监听与帧都清干净", () => {
    stubMatchMedia(false)

    const result = unmountAndCollect(
      <Magnet>
        <button type="button">测试-磁吸</button>
      </Magnet>,
      () => {
        window.dispatchEvent(new Event("pointermove"))
      },
    )

    expect(result.leaked).toEqual([])
    expect(result.pending).toBe(0)
  })

  it("SpotlightCard：指针交互后卸载，监听与帧都清干净", () => {
    stubMatchMedia(false)

    const result = unmountAndCollect(
      <SpotlightCard>
        <p>测试-聚光</p>
      </SpotlightCard>,
      (container) => {
        const card = container.firstElementChild as HTMLElement
        card.dispatchEvent(new Event("pointermove", { bubbles: true }))
      },
    )

    expect(result.leaked).toEqual([])
    expect(result.pending).toBe(0)
  })

  it("DotGrid：指针交互后卸载，监听、观察器与帧都清干净", () => {
    stubMatchMedia(false)

    const result = unmountAndCollect(<DotGrid />, () => {
      window.dispatchEvent(new Event("pointermove"))
    })

    expect(result.leaked).toEqual([])
    expect(result.pending).toBe(0)
    expect(result.canvas.paints()).toBeGreaterThan(0)
  })

  it("PageTransition 与 SlidingIndicator：不挂任何监听，卸载后也无残留", () => {
    stubMatchMedia(false)

    const result = unmountAndCollect(
      <>
        <PageTransition>测试-页面</PageTransition>
        <SlidingIndicator x={24} width={64} />
      </>,
    )

    expect(result.leaked).toEqual([])
    expect(result.pending).toBe(0)
  })
})

describe("无权限面：以「偏好开启 / 关闭」两向用例替代", () => {
  it("正向：偏好关闭时组件进入动画状态（能用）", () => {
    stubMatchMedia(false)
    intersection = stubIntersectionObserver()

    const { container } = render(<ShinyText text="测试-双向用例" />)
    act(() => intersection.intersectAll())

    expect(container.firstElementChild).toHaveAttribute("data-motion-state", "animated")
  })

  it("反向：偏好开启时同一组件不进入动画状态（不产生动效）", () => {
    stubMatchMedia(true)
    intersection = stubIntersectionObserver()

    const { container } = render(<ShinyText text="测试-双向用例" />)
    act(() => intersection.intersectAll())

    expect(container.firstElementChild).toHaveAttribute("data-motion-state", "static")
    expect(container.querySelector(".motion-shiny-text")).toBeNull()
  })
})
