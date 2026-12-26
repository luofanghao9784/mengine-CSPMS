/**
 * 构建产物检查：开发示例页和本地模拟登录不得进入生产构建。
 *
 * 在 `apps/web` 的 build 脚本最后一步执行（vite build 之后）。发现示例页标记就退出 1。
 * 只依赖 Node 内置模块。
 */

import { readdirSync, readFileSync, existsSync } from "node:fs"
import { join, resolve } from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"

/**
 * 示例页独有的标记：标题文案、模块路径、无障碍标签都算。
 * F-07 的动效区块、F-08 的外壳区块、F-09 的命令面板区块、F-10 的登录页区块、
 * F-11 的列表模板区块都挂在同一套机制下，它们的模块路径与标题也一并纳入检查。
 */
export const GALLERY_MARKERS = [
  "组件示例（开发用，演示）",
  "components-gallery",
  "/components 示例页",
  "motion-gallery-section",
  "动效组件（F-07）",
  "shell-gallery-section",
  "应用外壳（F-08）",
  "command-palette-gallery-section",
  "命令面板（F-09）",
  "login-gallery-section",
  "登录页（F-10）",
  "list-gallery-section",
  "列表页模板（F-11）",
  "routing-gallery-section",
  "工作区与路由（F-30a）",
  "access-source-demo",
  "DEMO_COMPANY_ADMIN",
  "模拟账号一键登录",
  "local-demo-login",
  "/__local-demo/",
]

/** 返回命中的标记列表；空数组表示干净。 */
export function scanBundle(code) {
  return GALLERY_MARKERS.filter((marker) => code.includes(marker))
}

export function scanDist(distDir) {
  const assetsDir = join(distDir, "assets")
  if (!existsSync(assetsDir)) {
    throw new Error(`找不到构建产物目录：${assetsDir}`)
  }
  const bundles = readdirSync(assetsDir).filter((name) => name.endsWith(".js"))
  if (bundles.length === 0) {
    throw new Error(`${assetsDir} 下没有 JS 产物，构建可能未完成`)
  }
  const hits = []
  for (const name of bundles) {
    const found = scanBundle(readFileSync(join(assetsDir, name), "utf8"))
    if (found.length > 0) hits.push({ file: name, markers: found })
  }
  return { bundleCount: bundles.length, hits }
}

function runEntry() {
  const distDir = resolve(process.argv[2] ?? join(import.meta.dirname, "..", "dist"))
  let result
  try {
    result = scanDist(distDir)
  } catch (error) {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 2
    return
  }
  if (result.hits.length > 0) {
    process.stderr.write("构建产物里出现了开发专用入口，请检查开发环境条件分支：\n")
    for (const hit of result.hits) {
      process.stderr.write(`  - ${hit.file}: ${hit.markers.join("、")}\n`)
    }
    process.exitCode = 1
    return
  }
  process.stdout.write(
    `已检查 ${result.bundleCount} 个 JS 产物，未发现 /components 示例页标记或本地模拟登录入口。\n`
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runEntry()
}