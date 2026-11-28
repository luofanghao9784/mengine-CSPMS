import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import App from "./App"
import { isDevGalleryRoute } from "./lib/dev-gallery-route"
import "./index.css"

const rootElement = document.getElementById("root")

if (!rootElement) {
  throw new Error("找不到 #root 挂载节点")
}

const root = createRoot(rootElement)

/**
 * `/components` 示例页只在开发环境注册，并且用动态 import 引入：
 * 生产构建时 `import.meta.env.DEV` 为 false，条件分支被静态求值剔除，
 * 示例页模块不会进入产物 —— 由 src/dev/gallery-absent-in-build.test.ts 在构建后校验。
 */
if (import.meta.env.DEV && isDevGalleryRoute(window.location.pathname)) {
  void import("./dev/components-gallery").then(({ ComponentsGallery }) => {
    root.render(
      <StrictMode>
        <ComponentsGallery />
      </StrictMode>
    )
  })
} else {
  root.render(
    <StrictMode>
      <App />
    </StrictMode>
  )
}
