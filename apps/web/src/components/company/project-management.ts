import type { CompanyProjectStatus } from "@/lib/api/company-projects"

export type ProjectStatusTarget = {
  to: CompanyProjectStatus
  label: string
}

/**
 * 前端展示用的合法目标：与后端 `project_status_transitions` 转换表保持一致；
 * 真正的校验仍由后端完成，这里只决定按钮显隐。
 *
 * F-89（PC-6）：待审批 → 商议中 / 进行中 改由平台管理员审批（权限点 project.approve
 * 已从公司管理员移除），公司页面对这两态不再显示审批按钮；结束申请/重新启动等
 * 公司侧原有操作保持不变。公司接口若仍被调用，后端按权限点返回 403。
 */
export const PROJECT_STATUS_TRANSITIONS: Record<
  CompanyProjectStatus,
  readonly ProjectStatusTarget[]
> = {
  pending_approval: [],
  negotiating: [],
  in_progress: [{ to: "closing", label: "申请结束" }],
  closing: [
    { to: "closed", label: "确认结束" },
    { to: "in_progress", label: "驳回结束" },
  ],
  closed: [{ to: "pending_approval", label: "重新启动" }],
}

export type ProjectFormValues = {
  name: string
  startDate: string
  endDate: string
  chiefMemberId: string
  /** 使用费用，按「元」录入的十进制文本；空串表示不填。 */
  cost: string
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u

function isCalendarDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/** 与后端 `PROJECT_COST_MAX_CENTS` 一致：projects.cost 列 NUMERIC(12,2) 的上限。 */
export const PROJECT_COST_MAX_CENTS = 999_999_999_999
export const PROJECT_COST_MAX_LABEL = "9,999,999,999.99"

const COST_PATTERN = /^\d+(?:\.\d{1,2})?$/u

export type ProjectCostParseResult =
  | { readonly ok: true; readonly cents: number | null }
  | { readonly ok: false; readonly message: string }

/**
 * 「元」文本 → 整数分。空串表示不填（null）。
 * 纯字符串换算，不经过浮点；拒绝负数、非数字和超过 2 位小数。
 */
export function parseProjectCostInput(raw: string): ProjectCostParseResult {
  const value = raw.trim()
  if (value.length === 0) return { ok: true, cents: null }
  if (value.startsWith("-")) {
    return { ok: false, message: "使用费用不能为负数" }
  }
  if (!COST_PATTERN.test(value)) {
    return { ok: false, message: "使用费用应为数字，最多 2 位小数" }
  }
  const [whole = "", fraction = ""] = value.split(".")
  const centsText = `${whole}${fraction.padEnd(2, "0")}`.replace(/^0+(?=\d)/u, "")
  if (
    centsText.length > 12 ||
    (centsText.length === 12 && centsText > String(PROJECT_COST_MAX_CENTS))
  ) {
    return { ok: false, message: `使用费用不能超过 ${PROJECT_COST_MAX_LABEL} 元` }
  }
  return { ok: true, cents: Number(centsText) }
}

/**
 * 整数分 → 「元」回显文本（编辑弹窗固定写法）：
 * 123450 → `1234.5`，29 → `0.29`，0 → `0`。纯字符串换算，不经过浮点。
 */
export function formatProjectCostCents(cents: number): string {
  const text = String(cents).padStart(3, "0")
  const whole = text.slice(0, -2)
  const fraction = text.slice(-2).replace(/0+$/u, "")
  return fraction.length === 0 ? whole : `${whole}.${fraction}`
}

/** 表单校验：名称必填、开始/结束日期格式与先后顺序。 */
export function validateProjectForm(values: ProjectFormValues): string | null {
  if (values.name.trim().length === 0) {
    return "请填写项目名称"
  }
  if (!isCalendarDate(values.startDate)) {
    return "请填写有效的开始时间（YYYY-MM-DD）"
  }
  if (values.endDate.trim().length > 0) {
    if (!isCalendarDate(values.endDate)) {
      return "请填写有效的结束时间（YYYY-MM-DD）"
    }
    if (values.endDate < values.startDate) {
      return "结束时间不能早于开始时间"
    }
  }
  return null
}

export const NO_CHIEF_VALUE = "__none__"

export function chiefValueFromMember(memberId: string | null | undefined): string {
  return memberId === null || memberId === undefined || memberId.length === 0
    ? NO_CHIEF_VALUE
    : memberId
}

export function chiefMemberIdFromValue(value: string): string | null {
  return value === NO_CHIEF_VALUE || value.length === 0 ? null : value
}
