/**
 * 菜单可见性所需的权限点字面量（F-30a）。
 * F-30b 将从 @mengine/shared 访问目录导入并加一致性用例。
 */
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
} as const

export type MenuPermissionCode = (typeof PERMISSION)[keyof typeof PERMISSION]