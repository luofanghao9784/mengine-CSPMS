import { describe, expect, it } from "vitest"

import {
  SIDEBAR_COLLAPSED_KEY,
  navigateTo,
  normalizePath,
  readCollapsed,
  readPathname,
  writeCollapsed,
  type CollapsedStorage,
} from "./shell-state"

/** 内存存储，行为与 localStorage 一致，并记录每次写入。 */
function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  const writes: string[] = []
  const storage: CollapsedStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      writes.push(`${key}=${value}`)
      data.set(key, value)
    },
  }
  return { storage, writes, data }
}

/** 与真实隐私模式一致：读写都抛错。 */
const throwingStorage: CollapsedStorage = {
  getItem: () => {
    throw new Error("存储不可用（演示）")
  },
  setItem: () => {
    throw new Error("存储不可用（演示）")
  },
}

describe("路径归一", () => {
  it("正向：去掉结尾斜杠，根路径保持 /", () => {
    expect(normalizePath("/test-open")).toBe("/test-open")
    expect(normalizePath("/test-open/")).toBe("/test-open")
    expect(normalizePath("/test-open///")).toBe("/test-open")
    expect(normalizePath("/")).toBe("/")
    expect(normalizePath("")).toBe("/")
  })
})

describe("折叠状态持久化", () => {
  it("正向：写入后读回一致，键固定为 mengine.shell.sidebar-collapsed", () => {
    const { storage, writes } = memoryStorage()

    expect(readCollapsed(storage)).toBe(false)
    expect(writeCollapsed(storage, true)).toBe(true)
    expect(readCollapsed(storage)).toBe(true)
    expect(writeCollapsed(storage, false)).toBe(true)
    expect(readCollapsed(storage)).toBe(false)
    expect(writes).toEqual([`${SIDEBAR_COLLAPSED_KEY}=1`, `${SIDEBAR_COLLAPSED_KEY}=0`])
  })

  it("正向：已有记录时按记录初始化（刷新后保持）", () => {
    expect(readCollapsed(memoryStorage({ [SIDEBAR_COLLAPSED_KEY]: "1" }).storage)).toBe(true)
    expect(readCollapsed(memoryStorage({ [SIDEBAR_COLLAPSED_KEY]: "0" }).storage)).toBe(false)
  })

  it("反向：记录值不是 1 时按未折叠处理，不把任意字符串当成折叠", () => {
    expect(readCollapsed(memoryStorage({ [SIDEBAR_COLLAPSED_KEY]: "true" }).storage)).toBe(false)
  })

  it("反向：没有存储可用时不抛错，读回展开、写入返回 false", () => {
    expect(readCollapsed(null)).toBe(false)
    expect(writeCollapsed(null, true)).toBe(false)
  })

  it("反向：存储抛错（隐私模式）时不冒泡，按展开处理并返回 false", () => {
    expect(readCollapsed(throwingStorage)).toBe(false)
    expect(writeCollapsed(throwingStorage, true)).toBe(false)
  })
})

describe("当前路径读取", () => {
  it("正向：读 jsdom 的 location.pathname 并归一", () => {
    window.history.pushState({}, "", "/test-records/")
    expect(readPathname()).toBe("/test-records")
    window.history.pushState({}, "", "/")
  })
})

describe("navigateTo", () => {
  it("replace 时不新增历史条目", () => {
    window.history.pushState({}, "", "/test-replace-a")
    const lengthBeforeReplace = window.history.length
    navigateTo("/test-replace-b", { replace: true })
    expect(window.history.length).toBe(lengthBeforeReplace)
    expect(readPathname()).toBe("/test-replace-b")
    navigateTo("/test-replace-c")
    expect(window.history.length).toBe(lengthBeforeReplace + 1)
    window.history.pushState({}, "", "/")
  })
})
