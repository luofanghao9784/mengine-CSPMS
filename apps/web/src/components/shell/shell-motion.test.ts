/// <reference types="node" />

import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

import { MOTION_DURATION_MS } from "@/components/motion/tokens"

const shellDir = import.meta.dirname

const read = (name: string) => readFileSync(join(shellDir, name), "utf8")

const componentSources = readdirSync(shellDir)
  .filter((name) => /\.(?:ts|tsx)$/u.test(name) && !name.includes(".test."))
  .map((name) => ({ name, text: read(name) }))

const shellCss = read("shell.css")

describe("外壳的动效令牌", () => {
  it("反向：组件源码里没有毫秒与缓动字面量，时长一律取自 tokens", () => {
    expect(componentSources.length).toBeGreaterThanOrEqual(4)

    for (const source of componentSources) {
      expect(source.text, source.name).not.toMatch(/\b\d+m?s\b/u)
      expect(source.text, source.name).not.toMatch(/cubic-bezier\(/u)
    }
  })

  it("正向：组件通过 motionVars / motion 组件取令牌，而不是自己算时长", () => {
    const shell = read("app-shell.tsx")

    expect(shell).toContain("motionVars(")
    expect(shell).toContain("useReducedMotion")
    expect(shell).toContain("PageTransition")
    // 用到的档位必须是令牌里真实存在的名字
    const used = [...shell.matchAll(/motionVars\("(\w+)"\)/gu)].map((match) => match[1])
    expect(used.length).toBeGreaterThan(0)
    for (const name of used) expect(Object.keys(MOTION_DURATION_MS)).toContain(name)
  })

  it("反向：shell.css 的时长与缓动全部走令牌变量", () => {
    expect(shellCss).not.toMatch(/\d+(?:\.\d+)?m?s\b/u)
    expect(shellCss).not.toMatch(/cubic-bezier\(/u)
    expect(shellCss).toContain("var(--motion-duration)")
    expect(shellCss).toContain("var(--motion-ease)")
  })

  it("正向：shell.css 每个动效类在 reduce 块里都有对应关闭项", () => {
    const animatedClasses = [...shellCss.matchAll(/^\.(shell-[\w-]+)\s*\{/gmu)].map((match) => match[1])
    expect(animatedClasses.length).toBeGreaterThanOrEqual(3)

    const reducedBlock = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/u.exec(shellCss)
    const body = reducedBlock?.[1]
    expect(body, "shell.css 里找不到 prefers-reduced-motion 块").toBeTruthy()

    for (const name of animatedClasses) {
      if (name === undefined) continue
      expect(body, `${name} 在 reduce 块里没有关闭`).toContain(`.${name}`)
    }
  })
})
