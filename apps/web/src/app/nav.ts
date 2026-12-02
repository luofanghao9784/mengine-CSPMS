import type { NavConfig } from "@/components/shell/nav-config"

import { PERMISSION } from "./permission-codes"

/** 公司工作区导航：6 项，分 3 组。 */
export const COMPANY_NAV_CONFIG: NavConfig = {
  groups: [
    {
      id: "company-workbench",
      label: "工作台",
      items: [
        {
          id: "company-overview",
          label: "项目总览",
          icon: "layout-dashboard",
          path: "/company/overview",
          requires: PERMISSION.companyOverviewView,
        },
        {
          id: "company-projects",
          label: "项目管理",
          icon: "folder-kanban",
          path: "/company/projects",
          requires: PERMISSION.companyProjectView,
        },
      ],
    },
    {
      id: "company-org",
      label: "组织与单位",
      items: [
        {
          id: "company-members",
          label: "公司成员",
          icon: "users",
          path: "/company/members",
          requires: PERMISSION.companyMemberView,
        },
        {
          id: "company-parties",
          label: "参建单位",
          icon: "building-2",
          path: "/company/parties",
          requires: PERMISSION.companyPartyView,
        },
        {
          id: "company-workers",
          label: "施工人员",
          icon: "hard-hat",
          path: "/company/workers",
          requires: PERMISSION.companyWorkerView,
        },
      ],
    },
    {
      id: "company-knowledge",
      label: "知识",
      items: [
        {
          id: "company-knowledge",
          label: "公司知识库",
          icon: "book-open",
          path: "/company/knowledge",
          requires: PERMISSION.companyKnowledgeView,
        },
      ],
    },
  ],
}

/**
 * F-86 平台工作区导航：视觉与公司级同一套 AppShell / token，仅换 IA。
 * 本 PR 只开「平台首页」；F-87～F-92 的业务页做好后再逐个加入，
 * 不在这里放指向公司业务页的假链接。
 */
export const PLATFORM_NAV_CONFIG: NavConfig = {
  groups: [
    {
      id: "platform-workbench",
      label: "平台工作台",
      items: [
        {
          id: "platform-home",
          label: "平台首页",
          icon: "layout-dashboard",
          path: "/platform/home",
        },
      ],
    },
  ],
}

/** 项目工作区导航：按 pid 生成路径，9 项分 3 组。 */
export function buildProjectNav(pid: string): NavConfig {
  const base = `/projects/${pid}`
  return {
    groups: [
      {
        id: "project-field",
        label: "现场作业",
        items: [
          {
            id: "project-home",
            label: "项目首页",
            icon: "home",
            path: `${base}/home`,
            requires: PERMISSION.projectHomeView,
          },
          {
            id: "project-records",
            label: "每日记录",
            icon: "clipboard-list",
            path: `${base}/records`,
            requires: PERMISSION.projectRecordView,
          },
          {
            id: "project-approvals",
            label: "总监审批",
            icon: "check-square",
            path: `${base}/approvals`,
            requires: PERMISSION.projectApprovalView,
          },
          {
            id: "project-hazards",
            label: "危大管理",
            icon: "alert-triangle",
            path: `${base}/hazards`,
            requires: PERMISSION.projectHazardView,
          },
          {
            id: "project-events",
            label: "事件提醒",
            icon: "bell",
            path: `${base}/events`,
            requires: PERMISSION.projectEventView,
          },
        ],
      },
      {
        id: "project-archive",
        label: "资料",
        items: [
          {
            id: "project-archive",
            label: "资料归档",
            icon: "archive",
            path: `${base}/archive`,
            requires: PERMISSION.projectArchiveView,
          },
        ],
      },
      {
        id: "project-query",
        label: "查询",
        items: [
          {
            id: "project-search",
            label: "全域搜索",
            icon: "search",
            path: `${base}/search`,
            requires: PERMISSION.projectSearchUse,
          },
          {
            id: "project-ledger",
            label: "台账查询",
            icon: "book-marked",
            path: `${base}/ledger`,
            requires: PERMISSION.projectLedgerView,
          },
          {
            id: "project-standards",
            label: "规范查询",
            icon: "library",
            path: `${base}/standards`,
            requires: PERMISSION.projectStandardView,
          },
        ],
      },
    ],
  }
}