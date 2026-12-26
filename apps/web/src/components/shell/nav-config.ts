import {
  AlertTriangle,
  Archive,
  BadgeDollarSign,
  BarChart3,
  Bell,
  BookMarked,
  BookOpen,
  Blocks,
  Building,
  Building2,
  CheckSquare,
  ClipboardList,
  Circle,
  ContactRound,
  FileCheck2,
  FolderKanban,
  Gauge,
  HandCoins,
  HardHat,
  Home,
  Landmark,
  LayoutDashboard,
  Library,
  MapPin,
  Search,
  Upload,
  Users,
  type LucideIcon,
} from "lucide-react"

/**
 * 导航配置（F-08）：外壳只认这份结构，不写死任何业务菜单。
 *
 * 层级方案（公司端 / 项目端如何划分）尚未确定，所以导航数据一律由调用方注入；
 * 本 PR 只提供一份含两个占位项的假配置，真实菜单等层级方案定稿后再接。
 */
export interface NavItem {
  /** 稳定标识，用于选中判定与测试定位，不参与展示 */
  id: string
  label: string
  /** 图标名（见 NAV_ICONS）；未知名字回退到占位图标，不抛错 */
  icon: string
  /** 目标路径，以 `/` 开头 */
  path: string
  /** 可见性条件键，由外部传入的 canAccess 判定；未传判定函数时视为不满足 */
  requires?: string
}

export interface NavGroup {
  id: string
  /** 分组标题；折叠态不显示 */
  label?: string
  items: readonly NavItem[]
}

export interface NavConfig {
  groups: readonly NavGroup[]
}

/** 权限判定占位函数：返回 true 表示满足 requires。本 PR 不接真实角色，由调用方注入。 */
export type NavAccessCheck = (requirement: string) => boolean

/** 已收录的图标名。新增菜单时在这里登记，避免字符串散落在组件里。 */
const NAV_ICONS: Readonly<Record<string, LucideIcon>> = {
  gauge: Gauge,
  "layout-dashboard": LayoutDashboard,
  "clipboard-list": ClipboardList,
  circle: Circle,
  "folder-kanban": FolderKanban,
  users: Users,
  "building-2": Building2,
  building: Building,
  blocks: Blocks,
  "contact-round": ContactRound,
  "hand-coins": HandCoins,
  "map-pin": MapPin,
  "hard-hat": HardHat,
  "book-open": BookOpen,
  home: Home,
  "check-square": CheckSquare,
  "alert-triangle": AlertTriangle,
  bell: Bell,
  upload: Upload,
  archive: Archive,
  search: Search,
  "book-marked": BookMarked,
  library: Library,
  "bar-chart-3": BarChart3,
  "badge-dollar-sign": BadgeDollarSign,
  "file-check": FileCheck2,
  landmark: Landmark,
}

/** 图标名不认识时使用的占位图标。 */
export const NAV_FALLBACK_ICON: LucideIcon = Circle

/** 把图标名解析成组件；不认识的名称回退到占位图标，不抛错。 */
export function resolveNavIcon(name: string): LucideIcon {
  return NAV_ICONS[name] ?? NAV_FALLBACK_ICON
}

/**
 * 按 requires 过滤导航：没有 requires 的项始终可见；
 * 有 requires 的项需要 canAccess 返回 true，未传 canAccess 时按不满足处理（默认拒绝）。
 * 过滤后没有可见项的分组整组去掉。
 */
export function visibleNavGroups(nav: NavConfig, canAccess?: NavAccessCheck): NavGroup[] {
  const groups: NavGroup[] = []

  for (const group of nav.groups) {
    const items = group.items.filter((item) =>
      item.requires === undefined ? true : (canAccess?.(item.requires) ?? false),
    )
    if (!items.length) continue
    // 资料归档与查询保留各自的权限分组，侧栏把连续同名的分组显示在一起。
    const previous = groups.at(-1)
    if (previous && group.label && previous.label === group.label) {
      groups[groups.length - 1] = { ...previous, items: [...previous.items, ...items] }
    } else {
      groups.push({ ...group, items })
    }
  }

  return groups
}

/** 按路径找当前选中项：取路径匹配且最长的一项，支持 `/a` 与 `/a/b` 的层级。 */
export function findActiveItem(groups: readonly NavGroup[], path: string): NavItem | null {
  let matched: NavItem | null = null

  for (const group of groups) {
    for (const item of group.items) {
      const hit = path === item.path || path.startsWith(`${item.path}/`)
      if (hit && (matched === null || item.path.length > matched.path.length)) matched = item
    }
  }

  return matched
}

/** 本轮唯一的假导航配置：两个占位项，名称都带「测试-」与「（演示）」标记。 */
export const DEMO_NAV_CONFIG: NavConfig = {
  groups: [
    {
      id: "test-demo-group",
      label: "测试分组（演示）",
      items: [
        {
          id: "test-overview",
          label: "测试-总览（演示）",
          icon: "gauge",
          path: "/test-overview",
        },
        {
          id: "test-records",
          label: "测试-记录（演示）",
          icon: "clipboard-list",
          path: "/test-records",
          requires: "test-nav-permission",
        },
      ],
    },
  ],
}

/**
 * 演示用判定：本 PR 没有权限面，默认全部放行，好让两个占位项都看得见。
 * 真实角色判定由后续任务注入，外壳本身不做鉴权。
 */
export const DEMO_NAV_ACCESS: NavAccessCheck = () => true
