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
