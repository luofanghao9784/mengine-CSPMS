import { describe, expect, it } from "vitest"

import {
  DEMO_NAV_CONFIG,
  NAV_FALLBACK_ICON,
  findActiveItem,
  resolveNavIcon,
  visibleNavGroups,
  type NavConfig,
} from "./nav-config"

const nav: NavConfig = {
  groups: [
    {
      id: "group-a",
      label: "测试分组一（演示）",
      items: [
        { id: "open", label: "测试-无门槛（演示）", icon: "gauge", path: "/test-open" },
        { id: "gated", label: "测试-有门槛（演示）", icon: "clipboard-list", path: "/test-gated", requires: "test-key" },
      ],
    },
    {
      id: "group-empty-after-filter",
      label: "测试分组二（演示）",
      items: [
        { id: "only-gated", label: "测试-只含门槛项（演示）", icon: "gauge", path: "/test-only", requires: "test-key" },
      ],
    },
  ],
}

describe("可见性过滤（requires 的两个方向）", () => {
  it("正向：requires 满足时该项可见，其余项不受影响", () => {
    const groups = visibleNavGroups(nav, (requirement) => requirement === "test-key")

    const ids = groups.flatMap((group) => group.items.map((item) => item.id))
    expect(ids).toEqual(["open", "gated", "only-gated"])
    expect(groups.map((group) => group.id)).toEqual(["group-a", "group-empty-after-filter"])
  })

  it("反向：requires 不满足时该项隐藏，只有门槛项的分组整组去掉", () => {
    const groups = visibleNavGroups(nav, () => false)

    const ids = groups.flatMap((group) => group.items.map((item) => item.id))
    expect(ids).toEqual(["open"])
    expect(groups.map((group) => group.id)).toEqual(["group-a"])
    expect(groups[0]?.items).toHaveLength(1)
  })

  it("反向：不传判定函数时带 requires 的项按不可见处理，不抛错", () => {
    const groups = visibleNavGroups(nav)

    const ids = groups.flatMap((group) => group.items.map((item) => item.id))
    expect(ids).toEqual(["open"])
  })

  it("反向：判定函数只收到配置里的 requires 键，不读真实角色", () => {
    const asked: string[] = []
    visibleNavGroups(nav, (requirement) => {
      asked.push(requirement)
      return true
    })

    expect(asked).toEqual(["test-key", "test-key"])
  })
})

describe("图标名解析", () => {
  it("正向：已登记的图标名解析成各自的组件", () => {
    expect(resolveNavIcon("gauge")).not.toBe(NAV_FALLBACK_ICON)
    expect(resolveNavIcon("clipboard-list")).not.toBe(NAV_FALLBACK_ICON)
    expect(resolveNavIcon("gauge")).not.toBe(resolveNavIcon("clipboard-list"))
  })

  it("反向：未知或空图标名回退到占位图标，不抛错", () => {
    expect(resolveNavIcon("不存在的图标名")).toBe(NAV_FALLBACK_ICON)
    expect(resolveNavIcon("")).toBe(NAV_FALLBACK_ICON)
  })
})

describe("按路径找选中项", () => {
  const groups = visibleNavGroups(nav, () => true)

  it("正向：路径完全一致时选中该项", () => {
    expect(findActiveItem(groups, "/test-open")?.id).toBe("open")
  })

  it("正向：子路径也算选中父项", () => {
    expect(findActiveItem(groups, "/test-gated/detail")?.id).toBe("gated")
  })

  it("反向：路径不匹配时没有选中项，返回 null", () => {
    expect(findActiveItem(groups, "/no-such-page")).toBeNull()
    expect(findActiveItem(groups, "/")).toBeNull()
  })

  it("反向：只是前缀相同不算命中，避免 /test-openx 命中 /test-open", () => {
    expect(findActiveItem(groups, "/test-openx")).toBeNull()
  })

  it("正向：多个候选时取路径更长（更深）的一项", () => {
    const nested: NavConfig = {
      groups: [
        {
          id: "nested",
          items: [
            { id: "shallow", label: "测试-浅层（演示）", icon: "gauge", path: "/test-nest" },
            { id: "deep", label: "测试-深层（演示）", icon: "gauge", path: "/test-nest/deep" },
          ],
        },
      ],
    }

    expect(findActiveItem(nested.groups, "/test-nest/deep/detail")?.id).toBe("deep")
  })
})

describe("本轮唯一的假导航配置", () => {
  it("正向：恰好两个占位项，名称都带「测试-」与「（演示）」标记", () => {
    const items = DEMO_NAV_CONFIG.groups.flatMap((group) => group.items)

    expect(items).toHaveLength(2)
    for (const item of items) {
      expect(item.label.startsWith("测试-")).toBe(true)
      expect(item.label).toContain("（演示）")
    }
  })

  it("反向：假配置里没有真实业务菜单名", () => {
    const labels = DEMO_NAV_CONFIG.groups.flatMap((group) =>
      [group.label ?? "", ...group.items.map((item) => item.label)].join("\n"),
    )

    for (const forbidden of ["每日记录", "总监审批", "危大管理", "项目管理", "公司用户"]) {
      expect(labels).not.toContain(forbidden)
    }
  })
})
