import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

/**
 * 面板用 `top-[14vh]` + 水平居中，动画终点不得在 Y 轴再偏移 -50%，
 * 否则 fill-mode:both 会把终态固化为错误位置。
 */
describe("命令面板动效 CSS", () => {
  const css = readFileSync(join(import.meta.dirname, "command-palette.css"), "utf8")

  it("反向：keyframes 终点不含 translate3d(-50%, -50%, 0)", () => {
    expect(css).not.toMatch(/translate3d\(\s*-50%\s*,\s*-50%/u)
  })

  it("正向：keyframes 终点仅在 X 轴 -50%，Y 为 0", () => {
    expect(css).toMatch(/translate3d\(\s*-50%\s*,\s*0\s*,\s*0\s*\)\s*scale\(1\)/u)
  })
})