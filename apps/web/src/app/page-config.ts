import { PERMISSION, type MenuPermissionCode } from "./permission-codes"

export interface WorkspacePageDef {
  id: string
  title: string
  requires: MenuPermissionCode
}

/** 平台页定义：平台入口不挂公司权限点，统一由 `isPlatformAdmin` 门闸判定。 */
export interface PlatformPageDef {
  id: string
  title: string
}

/**
 * F-86 平台占位页清单：key 为 `/platform/` 之后的完整子路径，
 * 标题与 `PLATFORM_NAV_CONFIG` 的菜单名一一对应。
 */
export const PLATFORM_PAGES: Record<string, PlatformPageDef> = {
  "home/users": { id: "platform-home-users", title: "用户信息统计" },
  "home/prices": { id: "platform-home-prices", title: "价格统计" },
  "company/accounts": { id: "platform-company-accounts", title: "监理公司账户设置" },
  "approvals/new-project": { id: "platform-approvals-new", title: "新增项目申请" },
  "approvals/price-negotiation": { id: "platform-approvals-price", title: "价格商议申请" },
  "approvals/project-close": { id: "platform-approvals-close", title: "项目结束申请" },
  "authority/province": { id: "platform-authority-province", title: "省级账号管理" },
  "authority/city": { id: "platform-authority-city", title: "市级账号管理" },
  "authority/district": { id: "platform-authority-district", title: "区级账号管理" },
  "construction/accounts": { id: "platform-construction-accounts", title: "建设单位账号设置" },
  "build/accounts": { id: "platform-build-accounts", title: "施工单位账号设置" },
  projects: { id: "platform-system-projects", title: "全系统项目管理" },
  users: { id: "platform-system-users", title: "全系统用户管理" },
  knowledge: { id: "platform-system-knowledge", title: "平台知识管理库" },
}

export const COMPANY_PAGES: Record<string, WorkspacePageDef> = {
  overview: {
    id: "company-overview",
    title: "项目总览",
    requires: PERMISSION.companyOverviewView,
  },
  projects: {
    id: "company-projects",
    title: "项目管理",
    requires: PERMISSION.companyProjectView,
  },
  members: {
    id: "company-members",
    title: "公司成员",
    requires: PERMISSION.companyMemberView,
  },
  parties: {
    id: "company-parties",
    title: "参建单位",
    requires: PERMISSION.companyPartyView,
  },
  workers: {
    id: "company-workers",
    title: "施工人员",
    requires: PERMISSION.companyWorkerView,
  },
  knowledge: {
    id: "company-knowledge",
    title: "公司知识库",
    requires: PERMISSION.companyKnowledgeView,
  },
}

export const PROJECT_PAGES: Record<string, WorkspacePageDef> = {
  home: { id: "project-home", title: "项目首页", requires: PERMISSION.projectHomeView },
  records: { id: "project-records", title: "每日记录", requires: PERMISSION.projectRecordView },
  approvals: { id: "project-approvals", title: "总监审批", requires: PERMISSION.projectApprovalView },
  hazards: { id: "project-hazards", title: "危大管理", requires: PERMISSION.projectHazardView },
  events: { id: "project-events", title: "事件提醒", requires: PERMISSION.projectEventView },
  archive: { id: "project-archive", title: "资料归档", requires: PERMISSION.projectArchiveView },
  search: { id: "project-search", title: "全域搜索", requires: PERMISSION.projectSearchUse },
  ledger: { id: "project-ledger", title: "台账查询", requires: PERMISSION.projectLedgerView },
  standards: { id: "project-standards", title: "规范查询", requires: PERMISSION.projectStandardView },
}