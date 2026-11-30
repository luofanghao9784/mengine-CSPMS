/// <reference types="node" />

import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { describe, expect, it } from "vitest"

import {
  MOTION_DURATION_MS,
  MOTION_DURATION_NAMES,
  MOTION_EASING,
  MOTION_EASING_POINTS,
  cssTransition,
  durationMs,
  motionVars,
} from "./tokens"
import { createEasing, easeStandard } from "./easing"

const motionDir = import.meta.dirname
const webSrc = resolve(motionDir, "../..")

/** 直接读文件原文，不依赖 Vitest 对 CSS 的转译：要校验的正是样式表里的字面量。 */
const readSource = (relative: string): string => readFileSync(join(webSrc, relative), "utf8")

const indexCss = readSource("index.css")
const motionCss = readSource("components/motion/motion.css")

/** 组件源码（不含用例），用来检查有没有硬编码的时长与缓动。 */
const componentSources = readdirSync(motionDir)
  .filter((name) => /\.(?:ts|tsx)$/u.test(name) && !name.includes(".test.") && name !== "tokens.ts")
  .map((name) => ({ name, text: readFileSync(join(motionDir, name), "utf8") }))

describe("动效令牌只有一处定义", () => {
  it("正向：四档时长恰好是 150 / 200 / 300 / 600ms，缓动是 cubic-bezier(0.2, 0.8, 0.2, 1)", () => {
    expect(MOTION_DURATION_NAMES).toEqual(["fast", "normal", "slow", "reveal"])
    expect(MOTION_DURATION_MS).toEqual({ fast: 150, normal: 200, slow: 300, reveal: 600 })
    expect(durationMs()).toBe(200)
    expect(durationMs("fast")).toBe(150)
    expect(durationMs("slow")).toBe(300)
    expect(durationMs("reveal")).toBe(600)
    expect(MOTION_EASING).toBe("cubic-bezier(0.2, 0.8, 0.2, 1)")
    expect([...MOTION_EASING_POINTS]).toEqual([0.2, 0.8, 0.2, 1])
  })

  it("反向：index.css 与 motion.css 里都没有第二份时长 / 缓动定义", () => {
    for (const [name, text] of [
      ["index.css", indexCss],
      ["motion.css", motionCss],
    ] as const) {
      expect(text, name).not.toMatch(/--duration-(?:fast|normal|slow)\s*:/u)
      expect(text, name).not.toMatch(/--ease-standard\s*:/u)
      expect(text, name).not.toMatch(/cubic-bezier\(0\.2,\s*0\.8,\s*0\.2,\s*1\)/u)
    }
  })

  it("反向：index.css 里唯一的毫秒字面量是无障碍开关 0.01ms，且只在 prefers-reduced-motion 块内", () => {
    // 这条不是放宽检查，而是收紧：index.css 出现任何别的时长（例如把 200ms 写回色阶变量）
    // 或 0.01ms 跑到减少动效块之外，都会失败。
    const literals = [...indexCss.matchAll(/(\d+(?:\.\d+)?)ms\b/gu)].map((match) => match[1])
    expect(literals.length).toBeGreaterThan(0)
    expect(new Set(literals)).toEqual(new Set(["0.01"]))

    const reducedBlock = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\s*\}\n/u.exec(indexCss)
    const blockBody = reducedBlock?.[1]
    expect(blockBody, "index.css 里找不到 prefers-reduced-motion 块").toBeTruthy()
    expect(blockBody).toContain("0.01ms")

    // 块外的内容不允许出现毫秒
    const outside = indexCss.replace(reducedBlock?.[0] ?? "", "")
    expect(outside).not.toMatch(/\d+(?:\.\d+)?ms\b/u)
  })

  it("反向：motion.css 的时长与缓动全部走令牌变量", () => {
    expect(motionCss).not.toMatch(/\d+m?s\b/u)
    expect(motionCss).not.toMatch(/cubic-bezier\(/u)
    expect(motionCss).toContain("var(--motion-duration)")
    expect(motionCss).toContain("var(--motion-ease)")
  })

  it("反向：组件不硬编码时长与缓动，一律取自 tokens", () => {
    expect(componentSources.length).toBeGreaterThanOrEqual(6)

    for (const source of componentSources) {
      expect(source.text, source.name).not.toMatch(/\b\d+m?s\b/u)
      expect(source.text, source.name).not.toMatch(/cubic-bezier\(/u)
    }
  })

  it("motionVars 把令牌挂成 CSS 变量，样式表只引用变量", () => {
    expect(motionVars("slow")).toEqual({
      "--motion-duration": "300ms",
      "--motion-ease": MOTION_EASING,
    })
  })

  it("cssTransition 用令牌拼出完整简写", () => {
    expect(cssTransition("transform", "fast")).toBe("transform 150ms cubic-bezier(0.2, 0.8, 0.2, 1)")
    expect(cssTransition("opacity")).toBe("opacity 200ms cubic-bezier(0.2, 0.8, 0.2, 1)")
  })
})

describe("缓动函数", () => {
  it("正向：端点固定为 0 和 1，中间单调递增", () => {
    expect(easeStandard(0)).toBe(0)
    expect(easeStandard(1)).toBe(1)
    const middle = easeStandard(0.5)
    expect(middle).toBeGreaterThan(0)
    expect(middle).toBeLessThan(1)
    expect(easeStandard(0.25)).toBeLessThan(middle)
    expect(easeStandard(0.75)).toBeGreaterThan(middle)
  })

  it("反向：超出 0~1 的进度被夹紧，不产生越界值", () => {
    expect(easeStandard(-2)).toBe(0)
    expect(easeStandard(3)).toBe(1)
  })

  it("自定义控制点与默认令牌分开生效", () => {
    const linear = createEasing([0, 0, 1, 1])
    expect(linear(0.5)).toBeCloseTo(0.5, 2)
  })
})
