import type { NavConfig } from "@/components/shell/nav-config"

import { canViewPlatform, type PlatformRole } from "./platform-roles"
import { PERMISSION } from "./permission-codes"

/** 公司工作区导航：8 项，分 3 组。 */
export const COMPANY_NAV_CONFIG: NavConfig = {
  groups: [
    {
      id: "company-workbench",
      label: "工作台",
      items: [
        {
          id: "company-overview",
          label: "首页",
          icon: "layout-dashboard",
          path: "/company/overview",
          requires: PERMISSION.companyOverviewView,
        },
        {
          id: "company-members",
          label: "公司用户管理",
          icon: "users",
          path: "/company/members",
          requires: PERMISSION.companyMemberView,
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
          id: "company-authority",
          label: "主管部门管理",
          icon: "landmark",
          path: "/company/authority",
          requires: PERMISSION.companyPartyView,
        },
        {
          id: "company-owner",
          label: "建设单位管理",
          icon: "building-2",
          path: "/company/owner",
          requires: PERMISSION.companyPartyView,
        },
        {
          id: "company-contractor",
          label: "施工单位管理",
          icon: "hard-hat",
          path: "/company/contractor",
          requires: PERMISSION.companyPartyView,
        },
        {
          id: "company-workers",
          label: "施工人员管理",
          icon: "contact-round",
          path: "/company/workers",
          requires: PERMISSION.companyWorkerView,
        },
      ],
    },
    {
      id: "company-knowledge",
      items: [
        {
          id: "company-knowledge",
          label: "公司知识管理库",
          icon: "book-open",
          path: "/company/knowledge",
          requires: PERMISSION.companyKnowledgeView,
        },
      ],
    },
  ],
}

export function buildPlatformNav(organizationPath = "/platform/users", role?: PlatformRole): NavConfig {
  const nav: NavConfig = {
    groups: [
      {
        id: "platform-home",
        items: [
          { id: "platform-home-users", label: "平台概览", icon: "layout-dashboard", path: "/platform/home/users" },
          { id: "platform-system", label: "系统管理", icon: "gauge", path: "/platform/system" },
        ],
      },
      {
        id: "platform-company",
        label: "客户管理",
        items: [
          { id: "platform-company-accounts", label: "监理公司", icon: "building-2", path: "/platform/company/accounts" },
          { id: "platform-system-users", label: "用户与组织", icon: "users", path: organizationPath },
        ],
      },
      {
        id: "platform-billing",
        label: "收费管理",
        items: [
          { id: "platform-home-prices", label: "收费概览", icon: "bar-chart-3", path: "/platform/home/prices" },
          { id: "platform-system-projects", label: "项目收费", icon: "hand-coins", path: "/platform/projects" },
        ],
      },
      {
        id: "platform-library",
        label: "知识服务",
        items: [
          { id: "platform-system-knowledge", label: "知识库", icon: "book-open", path: "/platform/knowledge" },
        ],
      },
    ],
  }
  const groups = nav.groups.map((group) => ({
    ...group,
    items: group.items.filter((item) => canViewPlatform(role, item.path.slice("/platform/".length))),
  }))
  return { groups: groups.filter((group) => group.items.length > 0) }
}

/** 项目工作区导航：按 pid 生成路径，9 项分 3 组。 */
export function buildProjectNav(pid: string, includeTeam = false): NavConfig {
  const base = `/projects/${pid}`
  return {
    groups: [
      {
        id: "project-workbench",
        label: "工作台",
        items: [
          {
            id: "project-home",
            label: "首页",
            icon: "home",
            path: `${base}/home`,
            requires: PERMISSION.projectHomeView,
          },
          ...(includeTeam ? [{
            id: "project-team",
            label: "项目团队",
            icon: "users" as const,
            path: `${base}/team`,
            requires: PERMISSION.projectHomeView,
          }] : []),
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
        ],
      },
      {
        id: "project-field",
        label: "现场管理",
        items: [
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
        label: "资料与查询",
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
        label: "资料与查询",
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
