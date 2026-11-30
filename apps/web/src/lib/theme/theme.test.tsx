import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  THEME_STORAGE_KEY,
  readStoredTheme,
  useTheme,
  writeStoredTheme,
} from "./theme"

beforeEach(() => {
  window.localStorage.clear()
  document.documentElement.classList.remove("dark")
})

afterEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
  document.documentElement.classList.remove("dark")
})

describe("明暗主题", () => {
  it("默认浅色：首次访问没有 dark 类，也不写入 localStorage", () => {
    const { result } = renderHook(() => useTheme())

    expect(result.current.theme).toBe("light")
    expect(document.documentElement).not.toHaveClass("dark")
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull()
  })

  it("点击切换后根节点加 dark 类，localStorage 写入 dark；再切回浅色", () => {
    const { result } = renderHook(() => useTheme())

    act(() => result.current.toggle())

    expect(result.current.theme).toBe("dark")
    expect(document.documentElement).toHaveClass("dark")
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark")

    act(() => result.current.toggle())

    expect(result.current.theme).toBe("light")
    expect(document.documentElement).not.toHaveClass("dark")
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("light")
  })

  it("已保存 dark 时首次渲染即为深色", () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, "dark")

    const { result } = renderHook(() => useTheme())

    expect(result.current.theme).toBe("dark")
    expect(document.documentElement).toHaveClass("dark")
  })

  it("localStorage 读取抛错时退回浅色且不抛出", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage blocked")
    })

    expect(() => readStoredTheme()).not.toThrow()
    const { result } = renderHook(() => useTheme())

    expect(result.current.theme).toBe("light")
    expect(document.documentElement).not.toHaveClass("dark")
  })

  it("localStorage 写入失败只影响持久化，当前页面仍可切换", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage blocked")
    })
    const { result } = renderHook(() => useTheme())

    expect(() => writeStoredTheme("dark")).not.toThrow()
    expect(writeStoredTheme("dark")).toBe(false)

    act(() => result.current.toggle())
    expect(result.current.theme).toBe("dark")
    expect(document.documentElement).toHaveClass("dark")
  })

  it("setTheme 可显式指定主题", () => {
    const { result } = renderHook(() => useTheme())

    act(() => result.current.setTheme("dark"))
    expect(document.documentElement).toHaveClass("dark")
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark")
  })
})