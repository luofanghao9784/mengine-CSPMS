import type { CommandPaletteGroup, CommandPaletteItem } from "./types"

/**
 * 命令面板用的简单子串匹配与高亮。
 * 不对 label / keywords 做模糊分词，不引入第三方搜索库。
 */

/** 转义用户输入中的正则元字符，避免构造 RegExp 时抛错或误匹配。 */
export function escapeRegexMeta(input: string): string {
  return input.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")
}

function includesQuery(haystack: string, needle: string): boolean {
  if (needle === "") return true
  try {
    const pattern = new RegExp(escapeRegexMeta(needle), "iu")
    return pattern.test(haystack)
  } catch {
    // 理论上 escape 之后不应失败；兜一层避免用例环境异常被吞掉。
    return haystack.toLowerCase().includes(needle.toLowerCase())
  }
}

/** 是否在 label 或 keywords 任一字段命中查询串。 */
export function matchesQuery(
  query: string,
  label: string,
  keywords?: readonly string[],
): boolean {
  const q = query.trim()
  if (q === "") return true
  if (includesQuery(label, q)) return true
  if (!keywords) return false
  return keywords.some((kw) => includesQuery(kw, q))
}

export interface HighlightSegment {
  text: string
  highlighted: boolean
}

/**
 * 把 label 拆成「普通 / 高亮」片段，用于渲染匹配高亮。
 * 查询为空或 label 未命中时整段不高亮。
 */
export function highlightLabel(label: string, query: string): HighlightSegment[] {
  const q = query.trim()
  if (q === "") return [{ text: label, highlighted: false }]

  let pattern: RegExp
  try {
    pattern = new RegExp(escapeRegexMeta(q), "iu")
  } catch {
    return [{ text: label, highlighted: false }]
  }

  const match = pattern.exec(label)
  if (!match || match.index === undefined) {
    return [{ text: label, highlighted: false }]
  }

  const start = match.index
  const end = start + match[0].length
  const segments: HighlightSegment[] = []
  if (start > 0) segments.push({ text: label.slice(0, start), highlighted: false })
  segments.push({ text: label.slice(start, end), highlighted: true })
  if (end < label.length) segments.push({ text: label.slice(end), highlighted: false })
  return segments.length > 0 ? segments : [{ text: label, highlighted: false }]
}

/** 过滤分组：去掉空组，组内只保留命中的项。 */
export function filterGroups(
  groups: readonly CommandPaletteGroup[],
  query: string,
): CommandPaletteGroup[] {
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => matchesQuery(query, item.label, item.keywords)),
    }))
    .filter((group) => group.items.length > 0)
}

/** 将过滤后的分组拍平成行 id 列表，供方向键循环选择。 */
export function flatItemIds(groups: readonly { items: readonly CommandPaletteItem[] }[]): string[] {
  return groups.flatMap((group) => group.items.map((item) => item.id))
}