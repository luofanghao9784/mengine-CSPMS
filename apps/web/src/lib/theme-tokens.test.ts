/**
 * 主题令牌校验：色阶完整性与对比度（验收表第 4 条）。
 *
 * 直接解析 src/index.css 里的 :root / .dark 变量，避免测试与样式各写一份色值走偏。
 */

/// <reference types="node" />

import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { describe, expect, it } from "vitest"

const cssPath = join(resolve(import.meta.dirname, "../.."), "src/index.css")
const css = readFileSync(cssPath, "utf8")

const STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const
const TONES = ["amber", "violet", "emerald", "sky", "gray", "rose"] as const

function block(selector: string, source = css): string {
  const pattern = new RegExp(`${selector.replace(/[.[\]]/g, "\\$&")}\\s*\\{([\\s\\S]*?)\\n\\}`, "u")
  const match = pattern.exec(source)
  const body = match?.[1]
  if (body === undefined) throw new Error(`index.css 里找不到 ${selector} 块`)
  return body
}

function variables(text: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const match of text.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gu)) {
    const [, name, value] = match
    if (name && value) map.set(name, value.trim())
  }
  return map
}

// 与浏览器导入顺序一致，先加载组件库再应用项目的主题别名。
const tokens = readFileSync(resolve(import.meta.dirname, "../../node_modules/@lanyun/ui/dist/tokens.css"), "utf8")
const light = new Map([...variables(block(":root", tokens)), ...variables(block(":root"))])
const dark = new Map([
  ...light,
  ...variables(block("[data-ly-mode='dark']", tokens)),
  ...variables(block(".dark")),
])

/** 逐层解析 var(--x) 引用，取到最终的十六进制色值。 */
function resolveColor(name: string, scope: Map<string, string>, depth = 0): string {
  if (depth > 5) throw new Error(`变量 ${name} 的 var() 引用层数过深`)

  const raw = scope.get(name)
  if (/^#[0-9a-f]{6}$/iu.test(raw ?? "")) return raw as string

  // 仅处理项目使用的两种不透明色按 sRGB 百分比混合的写法。
  const mix = /^color-mix\(in srgb, var\((--[a-z0-9-]+)\) (\d+)%, var\((--[a-z0-9-]+)\)\)$/u.exec(raw ?? "")
  if (mix) {
    const first = resolveColor(mix[1] ?? "", scope, depth + 1)
    const second = resolveColor(mix[3] ?? "", scope, depth + 1)
    const weight = Number(mix[2]) / 100
    const channels = [1, 3, 5].map((offset) => {
      const a = Number.parseInt(first.slice(offset, offset + 2), 16)
      const b = Number.parseInt(second.slice(offset, offset + 2), 16)
      return Math.round(a * weight + b * (1 - weight)).toString(16).padStart(2, "0")
    })
    return "#" + channels.join("")
  }

  const reference = /^var\((--[a-z0-9-]+)\)$/u.exec(raw ?? "")
  if (!reference) throw new Error(`变量 ${name} 无法解析为色值：${String(raw)}`)

  return resolveColor(reference[1] ?? "", scope, depth + 1)
}

function relativeLuminance(color: string): number {
  const channel = (offset: number) => {
    const value = Number.parseInt(color.slice(offset, offset + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

function contrast(foreground: string, background: string): number {
  const [lighter = 0, darker = 0] = [
    relativeLuminance(foreground),
    relativeLuminance(background),
  ].sort((left, right) => right - left)
  return (lighter + 0.05) / (darker + 0.05)
}

describe("主题令牌", () => {
  it("岚云蓝色阶与墨色色阶各 11 档齐全", () => {
    for (const step of STEPS) {
      expect(resolveColor(`--brand-${step}`, light)).toMatch(/^#[0-9a-f]{6}$/u)
      expect(resolveColor(`--ink-${step}`, light)).toMatch(/^#[0-9a-f]{6}$/u)
    }
  })

  it("600 档为主色，主色前后对比：500 比 600 亮、700 比 600 暗", () => {
    expect(light.get("--primary")).toBe("var(--brand-600)")
    // 色阶从 50 到 950 单调变暗
    for (const [index, step] of STEPS.slice(0, -1).entries()) {
      const nextStep = STEPS[index + 1] ?? step
      const current = relativeLuminance(resolveColor(`--brand-${step}`, light))
      const next = relativeLuminance(resolveColor(`--brand-${nextStep}`, light))
      expect(current).toBeGreaterThan(next)
    }
  })

  it("六组状态语义色在浅色与深色下都定义了 bg / fg / dot", () => {
    for (const tone of TONES) {
      for (const part of ["bg", "fg", "dot"]) {
        const name = `--tone-${tone}-${part}`
        expect(resolveColor(name, light)).toMatch(/^#[0-9a-f]{6}$/u)
        expect(resolveColor(name, dark)).toMatch(/^#[0-9a-f]{6}$/u)
      }
    }
  })

  it("六组状态标签的前置圆点与自身底色可区分（装饰元素，按 ≥2:1 校验）", () => {
    for (const tone of TONES) {
      const bg = resolveColor(`--tone-${tone}-bg`, light)
      const dot = resolveColor(`--tone-${tone}-dot`, light)
      expect(contrast(dot, bg)).toBeGreaterThanOrEqual(2)
    }
  })

  it("根节点按主题声明 color-scheme，原生控件在深色下不再按浅色绘制", () => {
    function colorScheme(selector: string): string | undefined {
      const match = /(?:^|\n)\s*color-scheme\s*:\s*([a-z-]+)\s*;/u.exec(block(selector))
      return match?.[1]
    }

    expect(colorScheme(":root")).toBe("light")
    expect(colorScheme(".dark")).toBe("dark")
  })
})

describe("WCAG AA 对比度", () => {
  it("主色按钮：白字压在主色 600 档上不低于 4.5:1", () => {
    const primary = resolveColor("--primary", light)
    expect(contrast("#ffffff", primary)).toBeGreaterThanOrEqual(4.5)
    expect(resolveColor("--primary-foreground", light)).toBe("#ffffff")
  })

  it("主色按钮的 hover 态同样达标", () => {
    const hover = resolveColor("--primary-hover", light)
    expect(contrast("#ffffff", hover)).toBeGreaterThanOrEqual(4.5)
  })

  it("正文与次要文字在背景、卡片上都达标", () => {
    const background = resolveColor("--ink-50", light)
    const foreground = resolveColor("--ink-900", light)
    const muted = resolveColor("--ink-600", light)

    expect(contrast(foreground, background)).toBeGreaterThanOrEqual(7)
    expect(contrast(foreground, "#ffffff")).toBeGreaterThanOrEqual(7)
    expect(contrast(muted, background)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(muted, "#ffffff")).toBeGreaterThanOrEqual(4.5)
  })

  it("链接与强调文字用 700 档，在浅底与白底上都达标", () => {
    const background = resolveColor("--background", light)
    expect(contrast(resolveColor("--brand-700", light), background)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(resolveColor("--brand-700", light), "#ffffff")).toBeGreaterThanOrEqual(4.5)
  })

  it("主色也能直接用作链接文字，在页面背景上达标", () => {
    // 主色按钮白字达标还不够：主色同时用于链接与强调文字，必须压得住 --background。
    expect(
      contrast(resolveColor("--primary", light), resolveColor("--background", light))
    ).toBeGreaterThanOrEqual(4.5)
  })

  it.each(TONES)("%s 状态标签：字色与自身底色不低于 4.5:1", (tone) => {
    const bg = resolveColor(`--tone-${tone}-bg`, light)
    const fg = resolveColor(`--tone-${tone}-fg`, light)
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5)
  })

  it.each(TONES)("深色模式 %s 状态标签：字色与自身底色不低于 4.5:1", (tone) => {
    const bg = resolveColor(`--tone-${tone}-bg`, dark)
    const fg = resolveColor(`--tone-${tone}-fg`, dark)
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5)
  })

  it("深色模式正文与主色按钮文字达标", () => {
    expect(
      contrast(resolveColor("--ink-50", dark), resolveColor("--ink-950", dark))
    ).toBeGreaterThanOrEqual(7)
    expect(
      contrast(resolveColor("--primary-foreground", dark), resolveColor("--primary", dark))
    ).toBeGreaterThanOrEqual(4.5)
  })
})
