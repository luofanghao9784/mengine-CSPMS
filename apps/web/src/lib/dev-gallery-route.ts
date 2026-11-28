/**
 * 开发用 `/components` 示例页相关的纯函数，抽出来便于单测。
 *
 * 生产构建里 `import.meta.env.DEV` 为 false，`isDevGalleryRoute` 的判断不会生效，
 * 示例页模块也不会进入产物。
 */

/** 判断当前路径是否为示例页路由（忽略结尾斜杠）。 */
export function isDevGalleryRoute(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, "")
  return normalized === "/components"
}

/**
 * 开发服务器上把 `/components` 重写成 `/`。
 *
 * 仓库根目录有 `components.json`（shadcn 配置），Vite 的扩展名补全会把 `/components`
 * 解析成那个 JSON 文件直接返回，页面拿不到 index.html。这里只改路径，查询串保留。
 */
export function rewriteDevComponentsRequest(url: string): string {
  const [pathname = "", query] = url.split("?", 2)
  if (pathname !== "/components") return url
  return query === undefined ? "/" : `/?${query}`
}
