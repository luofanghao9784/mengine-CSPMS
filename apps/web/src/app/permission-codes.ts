/**
 * 菜单可见性所需的权限点字面量（F-30b：与 @mengine/shared 访问目录对齐）。
 */
import {
  PROJECT_PERMISSION_CODES,
  TENANT_PERMISSION_CODES,
  type ProjectPermissionCode,
  type TenantPermissionCode,
} from "@mengine/shared"

export const PERMISSION = {
  companyOverviewView: "company.overview.view",
  companyProjectView: "company.project.view",
  companyMemberView: "company.member.view",
  companyPartyView: "company.party.view",
  companyWorkerView: "company.worker.view",
  companyKnowledgeView: "company.knowledge.view",
  projectHomeView: "project.home.view",
  projectRecordView: "project.record.view",
  projectApprovalView: "project.approval.view",
  projectHazardView: "project.hazard.view",
  projectEventView: "project.event.view",
  projectArchiveView: "project.archive.view",
  projectSearchUse: "project.search.use",
  projectLedgerView: "project.ledger.view",
  projectStandardView: "project.standard.view",
} as const satisfies Record<string, TenantPermissionCode | ProjectPermissionCode>

export type MenuPermissionCode = (typeof PERMISSION)[keyof typeof PERMISSION]

/** 参建单位写操作权限点（菜单不据此显隐，只在页面按钮上使用）。 */
export const COMPANY_PARTY_MANAGE_PERMISSION = "company.party.manage" satisfies TenantPermissionCode

/** 公司级菜单用到的权限点集合（一致性测试用）。 */
export const MENU_TENANT_PERMISSION_CODES = [
  PERMISSION.companyOverviewView,
  PERMISSION.companyProjectView,
  PERMISSION.companyMemberView,
  PERMISSION.companyPartyView,
  PERMISSION.companyWorkerView,
  PERMISSION.companyKnowledgeView,
] as const satisfies readonly MenuPermissionCode[]

/** 项目级菜单用到的权限点集合（一致性测试用）。 */
export const MENU_PROJECT_PERMISSION_CODES = [
  PERMISSION.projectHomeView,
  PERMISSION.projectRecordView,
  PERMISSION.projectApprovalView,
  PERMISSION.projectHazardView,
  PERMISSION.projectEventView,
  PERMISSION.projectArchiveView,
  PERMISSION.projectSearchUse,
  PERMISSION.projectLedgerView,
  PERMISSION.projectStandardView,
] as const satisfies readonly MenuPermissionCode[]

const tenantSet = new Set<string>(TENANT_PERMISSION_CODES)
const projectSet = new Set<string>(PROJECT_PERMISSION_CODES)

export function menuPermissionScope(code: MenuPermissionCode): "tenant" | "project" {
  if (tenantSet.has(code)) {
    return "tenant"
  }
  if (projectSet.has(code)) {
    return "project"
  }
  throw new Error(`菜单权限点不在共享目录中：${code}`)
}