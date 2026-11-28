import { PERMISSION, type MenuPermissionCode } from "./permission-codes"

export interface WorkspacePageDef {
  id: string
  title: string
  requires: MenuPermissionCode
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