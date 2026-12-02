/// <reference types="node" />

import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"

/**
 * 证明 `/components` 开发示例页不进生产产物，分两层：
 *   1. 入口守卫：main.tsx 必须用 import.meta.env.DEV + 动态 import，且没有静态 import 示例页；
 *   2. 产物检查：apps/web/scripts/check-no-dev-gallery.mjs 在 vite build 之后扫描 dist/assets，
 *      这里用临时目录跑真实脚本，覆盖「干净 / 混入示例页 / 没有产物」三种结果。
 */
const webRoot = resolve(import.meta.dirname, "../..")
const scriptPath = join(webRoot, "scripts/check-no-dev-gallery.mjs")
const mainSource = readFileSync(join(webRoot, "src/main.tsx"), "utf8")
const pkg = JSON.parse(readFileSync(join(webRoot, "package.json"), "utf8")) as {
  scripts: Record<string, string>
}

const tempDirs: string[] = []

function makeDist(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "web-dist-"))
  tempDirs.push(root)
  const assets = join(root, "assets")
  mkdirSync(assets, { recursive: true })
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(assets, name), content, "utf8")
  }
  return root
}

function runCheck(distDir: string): { code: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [scriptPath, distDir], { encoding: "utf8" })
    return { code: 0, stdout, stderr: "" }
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string }
    return { code: failure.status ?? -1, stdout: failure.stdout ?? "", stderr: failure.stderr ?? "" }
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("入口守卫", () => {
  it("正向：main.tsx 用 import.meta.env.DEV 守卫并动态 import 示例页", () => {
    expect(mainSource).toContain("import.meta.env.DEV")
    expect(mainSource).toContain('import("./dev/components-gallery")')
  })

  it("反向：没有静态 import 示例页；否则它会无条件进入产物", () => {
    expect(mainSource).not.toMatch(/^import .*components-gallery/mu)
  })

  it("build 脚本在 vite build 之后执行产物检查", () => {
    expect(pkg.scripts.build).toMatch(/vite build && node scripts\/check-no-dev-gallery\.mjs/u)
  })
})

describe("产物检查脚本", () => {
  it("正向：产物里没有示例页标记时退出 0", () => {
    const dist = makeDist({ "index-abc.js": "const a=1;console.log('梦擎监理管理系统 · Mengine CSPMS')" })

    const result = runCheck(dist)
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("未发现 /components 示例页标记")
  })

  it("反向：产物里出现示例页标题时退出 1 并指出文件", () => {
    const dist = makeDist({
      "index-abc.js": "const a=1",
      "gallery-def.js": 'const title="组件示例（开发用，演示）"',
    })

    const result = runCheck(dist)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("gallery-def.js")
  })

  it("反向：产物里出现示例页模块路径时同样退出 1", () => {
    const dist = makeDist({ "index-abc.js": 'import("./dev/components-gallery")' })

    expect(runCheck(dist).code).toBe(1)
  })

  it("反向：产物里出现 F-07 动效区块时同样退出 1", () => {
    const dist = makeDist({
      "index-abc.js": "const a=1",
      "motion-def.js": 'import("./dev/motion-gallery-section")',
    })

    const result = runCheck(dist)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("motion-def.js")
  })

  it("反向：动效区块的标题出现在产物里也退出 1", () => {
    const dist = makeDist({ "index-abc.js": 'const title="动效组件（F-07）"' })

    expect(runCheck(dist).code).toBe(1)
  })

  it("反向：F-08 外壳区块不会被塞进生产产物", () => {
    const dist = makeDist({
      "index-abc.js": "const a=1",
      "shell-def.js": 'import("./dev/shell-gallery-section")',
    })

    const result = runCheck(dist)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("shell-def.js")
    expect(result.stderr).toContain("shell-gallery-section")
  })

  it("反向：外壳区块的标题出现在产物里也退出 1", () => {
    const dist = makeDist({ "index-abc.js": 'const title="应用外壳（F-08）"' })

    expect(runCheck(dist).code).toBe(1)
  })

  it("反向：F-09 命令面板区块不会被塞进生产产物", () => {
    const dist = makeDist({
      "index-abc.js": "const a=1",
      "cmdk-def.js": 'import("./dev/command-palette-gallery-section")',
    })

    const result = runCheck(dist)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("cmdk-def.js")
    expect(result.stderr).toContain("command-palette-gallery-section")
  })

  it("反向：命令面板区块的标题出现在产物里也退出 1", () => {
    const dist = makeDist({ "index-abc.js": 'const title="命令面板（F-09）"' })

    expect(runCheck(dist).code).toBe(1)
  })

  it("反向：产物里出现 F-10 登录页区块时同样退出 1", () => {
    const dist = makeDist({
      "index-abc.js": "const a=1",
      "login-def.js": 'import("./dev/login-gallery-section")',
    })

    const result = runCheck(dist)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("login-def.js")
  })

  it("反向：登录页区块的标题出现在产物里也退出 1", () => {
    const dist = makeDist({ "index-abc.js": 'const title="登录页（F-10）"' })

    expect(runCheck(dist).code).toBe(1)
  })

  it("反向：产物里出现 F-11 列表模板区块时同样退出 1", () => {
    const dist = makeDist({
      "index-abc.js": "const a=1",
      "list-def.js": 'import("./dev/list-gallery-section")',
    })

    const result = runCheck(dist)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("list-def.js")
  })

  it("反向：列表模板区块的标题出现在产物里也退出 1", () => {
    const dist = makeDist({ "index-abc.js": 'const title="列表页模板（F-11）"' })

    expect(runCheck(dist).code).toBe(1)
  })

  it("反向：F-30a 路由区块不会被塞进生产产物", () => {
    const dist = makeDist({
      "index-abc.js": "const a=1",
      "routing-def.js": 'import("./dev/routing-gallery-section")',
    })

    const result = runCheck(dist)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("routing-def.js")
  })

  it("反向：路由区块的标题出现在产物里也退出 1", () => {
    const dist = makeDist({ "index-abc.js": 'const title="工作区与路由（F-30a）"' })

    expect(runCheck(dist).code).toBe(1)
  })

  it("反向：演示访问来源模块不得进入生产产物", () => {
    const dist = makeDist({ "index-abc.js": 'import("./app/access-source-demo")' })

    expect(runCheck(dist).code).toBe(1)
  })

  it("反向：没有产物目录时退出 2，不静默通过", () => {
    const result = runCheck(join(tmpdir(), "definitely-missing-dist-dir"))

    expect(result.code).toBe(2)
    expect(result.stderr).toContain("找不到构建产物目录")
  })

  it("反向：产物目录里没有 JS 文件时退出 2", () => {
    const dist = makeDist({ "index-abc.css": "body{}" })

    expect(runCheck(dist).code).toBe(2)
  })
})