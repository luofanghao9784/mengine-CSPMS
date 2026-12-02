/// <reference types="node" />

import { existsSync, readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { describe, expect, it } from "vitest"

import { BRAND_DOCUMENT_TITLE, BRAND_EN, BRAND_EN_FULL, BRAND_ZH } from "./lib/brand"

const webRoot = resolve(import.meta.dirname, "..")
const html = readFileSync(join(webRoot, "index.html"), "utf8")

function pngSize(file: string): [number, number] {
  const buffer = readFileSync(file)
  expect(buffer.subarray(1, 4).toString("ascii")).toBe("PNG")
  return [buffer.readUInt32BE(16), buffer.readUInt32BE(20)]
}

describe("F-85：品牌文案与浏览器标题", () => {
  it("正向：中文名不动，英文短名与全称各就各位", () => {
    expect(BRAND_ZH).toBe("梦擎监理管理系统")
    expect(BRAND_EN).toBe("Mengine CSPMS")
    expect(BRAND_EN_FULL).toBe("Construction Supervision Project Management System")
    expect(BRAND_DOCUMENT_TITLE).toBe("梦擎监理管理系统 · Mengine CSPMS")
  })

  it("正向：index.html 的 title 为中文名 + 英文短名", () => {
    expect(html).toContain(`<title>${BRAND_DOCUMENT_TITLE}</title>`)
    expect(html).toContain("<title>梦擎监理管理系统 · Mengine CSPMS</title>")
  })
})

describe("F-85：favicon 与 apple-touch-icon 接入", () => {
  it("正向：32 / 16 的 png、ico 与 180 的 apple-touch-icon 都在 head 里引用", () => {
    expect(html).toMatch(/<link[^>]*rel="icon"[^>]*sizes="32x32"[^>]*href="\/favicon-32\.png"[^>]*\/?>/u)
    expect(html).toMatch(/<link[^>]*rel="icon"[^>]*sizes="16x16"[^>]*href="\/favicon-16\.png"[^>]*\/?>/u)
    expect(html).toMatch(/<link[^>]*rel="icon"[^>]*href="\/favicon\.ico"[^>]*\/?>/u)
    expect(html).toMatch(
      /<link[^>]*rel="apple-touch-icon"[^>]*sizes="180x180"[^>]*href="\/apple-touch-icon\.png"[^>]*\/?>/u,
    )
  })

  it("正向：public 下的图标资源都在，尺寸与规格一致", () => {
    const publicDir = join(webRoot, "public")
    for (const name of ["logo.png", "favicon-32.png", "favicon-16.png", "favicon.ico", "apple-touch-icon.png"]) {
      const file = join(publicDir, name)
      expect(existsSync(file)).toBe(true)
      expect(statSync(file).size).toBeGreaterThan(0)
    }

    expect(pngSize(join(publicDir, "logo.png"))).toEqual([512, 512])
    expect(pngSize(join(publicDir, "favicon-32.png"))).toEqual([32, 32])
    expect(pngSize(join(publicDir, "favicon-16.png"))).toEqual([16, 16])
    expect(pngSize(join(publicDir, "apple-touch-icon.png"))).toEqual([180, 180])
  })
})