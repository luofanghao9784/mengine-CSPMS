import { Feedback } from "@lanyun/ui"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import App from "./App"
import { mountHints } from "./components/ui/hints"
import { MOTION_DURATION_MS, MOTION_EASING, MOTION_STAGGER_MS } from "./components/motion/tokens"
import { isDevGalleryRoute } from "./lib/dev-gallery-route"
import "./index.css"

const rootElement = document.getElementById("root")

if (!rootElement) {
  throw new Error("找不到 #root 挂载节点")
}

document.documentElement.style.setProperty("--ly-duration", `${MOTION_DURATION_MS.fast}ms`)
document.documentElement.style.setProperty("--ly-ease", MOTION_EASING)
document.documentElement.style.setProperty("--cspms-normal", `${MOTION_DURATION_MS.normal}ms`)
document.documentElement.style.setProperty("--cspms-slow", `${MOTION_DURATION_MS.slow}ms`)
document.documentElement.style.setProperty("--cspms-stagger", `${MOTION_STAGGER_MS}ms`)
const unmountHints = mountHints(document)
if (import.meta.hot) import.meta.hot.dispose(unmountHints)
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
      <Feedback />
    </StrictMode>
  )
}
