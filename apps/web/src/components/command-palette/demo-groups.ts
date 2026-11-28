import { FileText, FolderKanban, Plus, Settings } from "lucide-react"

import type { CommandPaletteGroup } from "./types"

/** 示例页与单测共用的假搜索源，全部带「（演示）」标记。 */
export const DEMO_COMMAND_GROUPS: readonly CommandPaletteGroup[] = [
  {
    id: "jump",
    label: "跳转",
    items: [
      { id: "overview", label: "测试-总览页（演示）", keywords: ["cs", "zl"], hint: "G O" },
      { id: "records", label: "测试-记录列表（演示）", keywords: ["jl", "lb"], hint: "G R" },
    ],
  },
  {
    id: "project",
    label: "项目",
    items: [
      {
        id: "proj-a",
        label: "测试-项目甲（演示）",
        keywords: ["xm", "jia"],
        hint: "进行中",
      },
      {
        id: "proj-b",
        label: "测试-项目乙（演示）",
        keywords: ["xm", "yi"],
        hint: "商议中",
      },
    ],
  },
  {
    id: "action",
    label: "操作",
    items: [
      { id: "add", label: "测试-添加记录（演示）", icon: Plus, keywords: ["tj", "jl"], hint: "N" },
      {
        id: "export",
        label: "测试-导出日志（演示）",
        icon: FileText,
        keywords: ["dc", "rz"],
      },
      {
        id: "settings",
        label: "测试-系统设置（演示）",
        icon: Settings,
        keywords: ["xt", "sz"],
      },
      {
        id: "meta",
        label: "测试-正则元字符（演示）",
        keywords: ["(test)", ".*"],
        hint: ".*",
      },
    ],
  },
  {
    id: "page",
    label: "页面",
    items: [
      {
        id: "kanban",
        label: "测试-看板视图（演示）",
        icon: FolderKanban,
        keywords: ["kb", "st"],
      },
    ],
  },
]