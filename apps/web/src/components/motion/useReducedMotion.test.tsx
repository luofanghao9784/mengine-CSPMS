import { act, renderHook } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { stubMatchMedia } from "../../test/motion-env"
import { useReducedMotion } from "./useReducedMotion"

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("useReducedMotion", () => {
  it("正向：读取到系统开启减少动态效果时返回 true", () => {
    stubMatchMedia(true)

    const { result } = renderHook(() => useReducedMotion())

    expect(result.current).toBe(true)
  })

  it("反向：系统未开启时返回 false", () => {
    stubMatchMedia(false)

    const { result } = renderHook(() => useReducedMotion())

    expect(result.current).toBe(false)
  })

  it("用户中途切换系统偏好时跟着更新", () => {
    const media = stubMatchMedia(false)
    const { result } = renderHook(() => useReducedMotion())

    act(() => media.set(true))
    expect(result.current).toBe(true)

    act(() => media.set(false))
    expect(result.current).toBe(false)
  })

  it("卸载后注销 change 监听，不留下回调", () => {
    const media = stubMatchMedia(false)
    const { unmount } = renderHook(() => useReducedMotion())

    expect(media.listenerCount()).toBe(1)
    unmount()
    expect(media.listenerCount()).toBe(0)
  })

  it("没有 matchMedia 的环境按未开启处理，不抛错", () => {
    vi.stubGlobal("matchMedia", undefined)

    const { result } = renderHook(() => useReducedMotion())

    expect(result.current).toBe(false)
  })
})
