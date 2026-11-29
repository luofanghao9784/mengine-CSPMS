import type { CompanyProjectStatus } from "@/lib/api/company-projects"

export type ProjectStatusTarget = {
  to: CompanyProjectStatus
  label: string
}

/**
 * 前端展示用的合法目标：与后端 `project_status_transitions` 转换表保持一致；
 * 真正的校验仍由后端完成，这里只决定按钮显隐。
 */
export const PROJECT_STATUS_TRANSITIONS: Record<
  CompanyProjectStatus,
  readonly ProjectStatusTarget[]
> = {
  pending_approval: [{ to: "negotiating", label: "通过立项" }],
  negotiating: [{ to: "in_progress", label: "开工" }],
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
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u

function isCalendarDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/** 表单校验：名称必填、开始/结束日期格式与先后顺序。 */
export function validateProjectForm(values: ProjectFormValues): string | null {
  if (values.name.trim().length === 0) {
    return "请填写项目名称（演示）"
  }
  if (!isCalendarDate(values.startDate)) {
    return "请填写有效的开始时间（YYYY-MM-DD，演示）"
  }
  if (values.endDate.trim().length > 0) {
    if (!isCalendarDate(values.endDate)) {
      return "请填写有效的结束时间（YYYY-MM-DD，演示）"
    }
    if (values.endDate < values.startDate) {
      return "结束时间不能早于开始时间（演示）"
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
