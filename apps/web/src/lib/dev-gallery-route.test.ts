import { describe, expect, it } from "vitest"
import { isDevGalleryRoute, rewriteDevComponentsRequest } from "./dev-gallery-route"

describe("/components 示例页路由判定", () => {
  it("正向：只有 /components 与带尾斜杠的 /components/ 命中", () => {
    expect(isDevGalleryRoute("/components")).toBe(true)
    expect(isDevGalleryRoute("/components/")).toBe(true)
  })

  it("反向：首页、子路径与仅含 components 字样的路径都不命中", () => {
    expect(isDevGalleryRoute("/")).toBe(false)
    expect(isDevGalleryRoute("/components/button")).toBe(false)
    expect(isDevGalleryRoute("/my-components")).toBe(false)
    expect(isDevGalleryRoute("/components-preview")).toBe(false)
  })
})

describe("开发服务器 /components 请求重写", () => {
  it("正向：/components 与带查询串的请求被重写成 /", () => {
    expect(rewriteDevComponentsRequest("/components")).toBe("/")
    expect(rewriteDevComponentsRequest("/components?state=loading")).toBe("/?state=loading")
  })

  it("反向：其它路径保持原样，不受影响", () => {
    expect(rewriteDevComponentsRequest("/")).toBe("/")
    expect(rewriteDevComponentsRequest("/components/button")).toBe("/components/button")
    expect(rewriteDevComponentsRequest("/components.html")).toBe("/components.html")
    expect(rewriteDevComponentsRequest("/my-components")).toBe("/my-components")
    expect(rewriteDevComponentsRequest("/src/main.tsx")).toBe("/src/main.tsx")
  })
})
