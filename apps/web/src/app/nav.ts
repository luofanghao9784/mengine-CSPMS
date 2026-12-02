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
 *
 * 分组与入口文案对齐立达平台级顶栏/侧栏（规格 §6.0）：功能入口一项不少，
 * 未实现的业务统一进受门闸保护的占位页（F-87～F-92 再逐个替换正文）。
 * 路径是本仓库的稳定路由，与立达原始路径的对照见 PR 说明。
 */
export const PLATFORM_NAV_CONFIG: NavConfig = {
  groups: [
    {
      id: "platform-home",
      label: "首页",
      items: [
        {
          id: "platform-home-users",
          label: "用户信息统计",
          icon: "bar-chart-3",
          path: "/platform/home/users",
        },
        {
          id: "platform-home-prices",
          label: "价格统计",
          icon: "badge-dollar-sign",
          path: "/platform/home/prices",
        },
      ],
    },
    {
      id: "platform-company",
      label: "监理公司",
      items: [
        {
          id: "platform-company-accounts",
          label: "监理公司账户设置",
          icon: "building-2",
          path: "/platform/company/accounts",
        },
      ],
    },
    {
      id: "platform-approvals",
      label: "待审核项目",
      items: [
        {
          id: "platform-approvals-new",
          label: "新增项目申请",
          icon: "file-check",
          path: "/platform/approvals/new-project",
        },
        {
          id: "platform-approvals-price",
          label: "价格商议申请",
          icon: "badge-dollar-sign",
          path: "/platform/approvals/price-negotiation",
        },
        {
          id: "platform-approvals-close",
          label: "项目结束申请",
          icon: "clipboard-list",
          path: "/platform/approvals/project-close",
        },
      ],
    },
    {
      id: "platform-authority",
      label: "主管部门",
      items: [
        {
          id: "platform-authority-province",
          label: "省级账号管理",
          icon: "landmark",
          path: "/platform/authority/province",
        },
        {
          id: "platform-authority-city",
          label: "市级账号管理",
          icon: "landmark",
          path: "/platform/authority/city",
        },
        {
          id: "platform-authority-district",
          label: "区级账号管理",
          icon: "landmark",
          path: "/platform/authority/district",
        },
      ],
    },
    {
      id: "platform-external",
      label: "外部账号",
      items: [
        {
          id: "platform-construction-accounts",
          label: "建设单位账号设置",
          icon: "building-2",
          path: "/platform/construction/accounts",
        },
        {
          id: "platform-build-accounts",
          label: "施工单位账号设置",
          icon: "hard-hat",
          path: "/platform/build/accounts",
        },
      ],
    },
    {
      id: "platform-system",
      label: "全系统",
      items: [
        {
          id: "platform-system-projects",
          label: "全系统项目管理",
          icon: "folder-kanban",
          path: "/platform/projects",
        },
        {
          id: "platform-system-users",
          label: "全系统用户管理",
          icon: "users",
          path: "/platform/users",
        },
        {
          id: "platform-system-knowledge",
          label: "平台知识管理库",
          icon: "book-open",
          path: "/platform/knowledge",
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