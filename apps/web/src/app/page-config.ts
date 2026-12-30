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

/** 用户与组织沿用各类账号的原始入口，页内切换共用一个工作区标签。 */
export const ORGANIZATION_SECTIONS = [
  { value: "users", label: "内部员工" },
  { value: "construction/accounts", label: "建设单位" },
  { value: "build/accounts", label: "施工单位" },
  { value: "authority/province", label: "省级" },
  { value: "authority/city", label: "市级" },
  { value: "authority/district", label: "区级" },
  { value: "users/stats", label: "用户统计" },
]
export const PLATFORM_PAGES: Record<string, PlatformPageDef> = {
  "home/users": { id: "platform-home-users", title: "平台概览" },
  "home/prices": { id: "platform-home-prices", title: "收费概览" },
  "company/accounts": { id: "platform-company-accounts", title: "监理公司" },
  "authority/province": { id: "platform-authority-province", title: "省级账号管理" },
  "authority/city": { id: "platform-authority-city", title: "市级账号管理" },
  "authority/district": { id: "platform-authority-district", title: "区级账号管理" },
  "construction/accounts": { id: "platform-construction-accounts", title: "建设单位账号设置" },
  "build/accounts": { id: "platform-build-accounts", title: "施工单位账号设置" },
  projects: { id: "platform-system-projects", title: "项目收费" },
  users: { id: "platform-system-users", title: "用户与组织" },
  "users/stats": { id: "platform-user-stats", title: "用户统计" },
  system: { id: "platform-system", title: "系统管理" },
  knowledge: { id: "platform-system-knowledge", title: "知识库" },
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
  authority: {
    id: "company-authority",
    title: "主管部门管理",
    requires: PERMISSION.companyPartyView,
  },
  owner: {
    id: "company-owner",
    title: "建设单位管理",
    requires: PERMISSION.companyPartyView,
  },
  contractor: {
    id: "company-contractor",
    title: "施工单位管理",
    requires: PERMISSION.companyPartyView,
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
  team: { id: "project-team", title: "项目团队", requires: PERMISSION.projectHomeView },
  records: { id: "project-records", title: "每日记录", requires: PERMISSION.projectRecordView },
  approvals: { id: "project-approvals", title: "总监审批", requires: PERMISSION.projectApprovalView },
  hazards: { id: "project-hazards", title: "危大管理", requires: PERMISSION.projectHazardView },
  events: { id: "project-events", title: "事件提醒", requires: PERMISSION.projectEventView },
  archive: { id: "project-archive", title: "资料归档", requires: PERMISSION.projectArchiveView },
  search: { id: "project-search", title: "全域搜索", requires: PERMISSION.projectSearchUse },
  ledger: { id: "project-ledger", title: "台账查询", requires: PERMISSION.projectLedgerView },
  standards: { id: "project-standards", title: "规范查询", requires: PERMISSION.projectStandardView },
}
