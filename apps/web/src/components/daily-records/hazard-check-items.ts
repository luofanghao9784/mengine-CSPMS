/**
 * F-53 立达「巡视检查(危大)」16 个固定检查项，题目与选项逐字照
 * `/workspace/其他项目-notes/batch8/briefs/lida-patrol-check-items.json`。
 * 后端 `daily-record-groups/inspection.ts` 保留同一份口径并独立校验。
 */

import type { RecordChecklistItemDef } from "./catalog-groups/types"

export const HAZARD_INSPECTION_ITEMS: readonly RecordChecklistItemDef[] = [
  {
    title: "是否已具备必要的合格专项勘察设计文件",
    options: ["具备", "不具备", "本专项工程不涉及"],
  },
  {
    title: "专项施工方案完善情况；方案技术交底、安全交底完成情况",
    options: ["已完善", "未完善"],
  },
  {
    title: "安全管理人员现场履职情况（巡查、指挥、旁站等工作）",
    options: ["在岗履职", "履职较差", "未在岗"],
  },
  {
    title: "班前安全交底活动开展情况（现场安全状况、安全施工注意事项等）",
    options: ["已交底", "未见交底"],
  },
  {
    title: "抽查特种作业人员持证上岗情况",
    options: ["未发现违规", "有不符情形"],
  },
  {
    title: "施工人员安全防护措施是否正常执行落实、有无违章作业情形",
    options: ["未见异常", "未遵守纪律"],
  },
  {
    title: "周边环境、天气情况等对施工部位的影响情况",
    options: ["无影响", "影响不大", "条件恶劣"],
  },
  {
    title: "施工活动对周边影响程度",
    options: ["可控范围", "影响较大"],
  },
  {
    title: "应验收的上一道工序验收情况",
    options: ["已验收", "未验收"],
  },
  {
    title: "施工中所使用主要工程材料及安全措施材料的进场检查验收情况",
    options: ["已检查验收", "未检查验收"],
  },
  {
    title: "施工机械设备进场、安装、拆卸等验收情况",
    options: ["已检查验收通过", "未通知验收，已投入使用"],
  },
  {
    title: "施工机械设备安全运行状况及操作情况",
    options: ["未见明显异常", "非正常使用"],
  },
  {
    title: "现场施工（施工顺序、施工工艺、交叉作业、安全防护、防高坠措施等）与方案设计的符合情况，有无违背强制规范标准要求",
    options: ["未发现不符情形", "存在不符情况"],
  },
  {
    title: "事故隐患、突发情况的应急措施",
    options: ["有预案", "无准备"],
  },
  {
    title: "应监测部位是否已采取监测手段并能预警",
    options: ["按时开展", "未开展"],
  },
  {
    title: "已要求整改事项的整改情况",
    options: ["已整改完成", "正在整改", "未整改"],
  },
]