import { describe, expect, it } from "vitest"

import {
  escapeRegexMeta,
  filterGroups,
  highlightLabel,
  matchesQuery,
} from "./match"

describe("escapeRegexMeta", () => {
  it("正向：正则元字符被转义后可安全用于 RegExp", () => {
    const samples = ["(test)", ".*", "+?", "[]{}", "^$", "\\"]
    for (const sample of samples) {
      const escaped = escapeRegexMeta(sample)
      expect(() => new RegExp(escaped)).not.toThrow()
      expect(sample.match(new RegExp(escaped))).not.toBeNull()
    }
  })

  it("反向：普通中文与字母不被改写", () => {
    expect(escapeRegexMeta("监理日志（演示）")).toBe("监理日志（演示）")
    expect(escapeRegexMeta("abc")).toBe("abc")
  })
})

describe("matchesQuery", () => {
  it("正向：label 子串命中", () => {
    expect(matchesQuery("演示", "测试-总览（演示）")).toBe(true)
  })

  it("正向：keywords 拼音首字母命中", () => {
    expect(matchesQuery("xm", "测试-项目甲（演示）", ["xm", "jia"])).toBe(true)
  })

  it("正向：查询含正则元字符不抛错且按字面量匹配", () => {
    expect(matchesQuery(".*", "测试-正则元字符（演示）", [".*", "(test)"])).toBe(true)
    expect(matchesQuery("(test)", "其它", ["(test)"])).toBe(true)
  })

  it("反向：无命中", () => {
    expect(matchesQuery("zzz", "测试-总览（演示）", ["cs"])).toBe(false)
  })

  it("空查询视为全部命中", () => {
    expect(matchesQuery("", "任意（演示）")).toBe(true)
  })
})

describe("highlightLabel", () => {
  it("正向：命中片段标记为高亮", () => {
    const parts = highlightLabel("测试-总览（演示）", "总览")
    expect(parts.some((part) => part.highlighted && part.text === "总览")).toBe(true)
  })

  it("反向：未命中时整段不高亮", () => {
    const parts = highlightLabel("测试-总览（演示）", "不存在")
    expect(parts).toEqual([{ text: "测试-总览（演示）", highlighted: false }])
  })
})

describe("filterGroups", () => {
  const groups = [
    {
      id: "g1",
      label: "组一",
      items: [
        { id: "a", label: "测试-A（演示）", keywords: ["aa"] },
        { id: "b", label: "测试-B（演示）" },
      ],
    },
  ] as const

  it("正向：过滤后只保留命中项", () => {
    const result = filterGroups(groups, "aa")
    expect(result).toHaveLength(1)
    expect(result[0]?.items.map((item) => item.id)).toEqual(["a"])
  })

  it("反向：全无命中时返回空数组", () => {
    expect(filterGroups(groups, "无此关键字")).toEqual([])
  })
})