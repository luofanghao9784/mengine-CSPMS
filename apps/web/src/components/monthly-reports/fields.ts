import type { MonthlyReportTextFields, PeriodicFields } from "./types"

export interface TextFieldDef {
  readonly id: keyof MonthlyReportTextFields | keyof PeriodicFields
  readonly label: string
  readonly required?: boolean
}

/** 14 项正文文案逐字照抄立达（去掉末尾全角冒号作 label）。 */
export const TEXT_FIELD_DEFS = [
  {
    id: "finishedProgress",
    label: "截止本月末完成形象进度（各单体工程或专项工程）",
  },
  { id: "nextMonthPlanProgress", label: "下月计划完成形象进度" },
  { id: "progressComparison", label: "本月实际进度与计划进度比较" },
  { id: "safetyManagementReview", label: "施工单位安全生产管理工作评述" },
  { id: "progressControlWork", label: "工程进度控制的工作情况" },
  { id: "qualityControlWork", label: "工程质量控制的工作情况" },
  { id: "safetySupervisionWork", label: "安全生产管理的监理工作情况" },
  { id: "progressControlProblem", label: "工程进度控制的主要问题分析及处理情况" },
  { id: "qualityControlProblem", label: "工程质量控制的主要问题分析及处理情况" },
  { id: "safetyManagementProblem", label: "施工单位安全生产管理的主要问题分析及处理情况" },
  { id: "measurementPaymentProblem", label: "工程计量与工程款支付的主要问题分析及处理情况" },
  { id: "contractManagementProblem", label: "合同管理及其他事项的主要问题分析及处理情况" },
  { id: "supervisionEmphasis", label: "工程监理的工作重点", required: true },
  { id: "internalManagementEmphasis", label: "项目监理机构内部管理的工作重点" },
] as const satisfies readonly TextFieldDef[]

export const PERIODIC_FIELD_DEFS: readonly TextFieldDef[] = [
  { id: "periodProgress", label: "工程进展情况" },
  { id: "periodQuality", label: "工程质量情况" },
  { id: "safetyManagementReview", label: "施工单位安全生产管理工作评述" },
  { id: "completedPayment", label: "已完成工程量与已付工程款的统计及说明" },
  { id: "progressControlWork", label: "工程进度控制的工作情况" },
  { id: "qualityControlWork", label: "工程质量控制的工作情况" },
  { id: "paymentControl", label: "工程计量与工程款支付的工作情况" },
  { id: "safetySupervisionWork", label: "安全生产管理的监理工作情况" },
  { id: "workStatistics", label: "监理工作统计及工作照片" },
  { id: "progressControlProblem", label: "工程进度控制的主要问题分析及处理情况" },
  { id: "qualityControlProblem", label: "工程质量控制的主要问题分析及处理情况" },
  { id: "safetyManagementProblem", label: "施工单位安全生产管理的主要问题分析及处理情况" },
  { id: "measurementPaymentProblem", label: "工程计量与工程款支付的主要问题分析及处理情况" },
  { id: "contractManagementProblem", label: "合同管理及其他事项的主要问题分析及处理情况" },
  { id: "supervisionEmphasis", label: "工程监理的工作重点", required: true },
  { id: "internalManagementEmphasis", label: "项目监理机构内部管理的工作重点" },
]
