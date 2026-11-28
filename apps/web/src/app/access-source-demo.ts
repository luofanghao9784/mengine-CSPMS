import type { AccessSource, DemoProject } from "./access-source"

export interface DemoAccessFixture {
  landingPath: string
  companyPermissions: readonly string[]
  projects: readonly DemoProject[]
  /** pid → 权限点列表；不在表内视为 forbidden */
  projectPermissionsById: Readonly<Record<string, readonly string[]>>
}

/** 仅用于用例与 /components 示例页，不得在生产入口引用。 */
export function createDemoAccessSource(fixture: DemoAccessFixture): AccessSource {
  return {
    status: "authenticated",
    landingPath: fixture.landingPath,
    companyPermissions: () => new Set(fixture.companyPermissions),
    projects: fixture.projects,
    projectPermissions(pid: string) {
      const list = fixture.projectPermissionsById[pid]
      if (list === undefined) return "forbidden"
      return new Set(list)
    },
    login: async () => {
      /* 演示访问来源不接真实登录 */
    },
  }
}

/** 公司管理员（演示）：全部公司级菜单权限点 + 可进演示项目。 */
export const DEMO_COMPANY_ADMIN: DemoAccessFixture = {
  landingPath: "/company/overview",
  companyPermissions: [
    "company.overview.view",
    "company.project.view",
    "company.member.view",
    "company.party.view",
    "company.worker.view",
    "company.knowledge.view",
  ],
  projects: [
    { id: "demo-pid-001", name: "测试-监理项目甲（演示）" },
    { id: "demo-pid-002", name: "测试-监理项目乙（演示）" },
  ],
  projectPermissionsById: {
    "demo-pid-001": [
      "project.home.view",
      "project.record.view",
      "project.approval.view",
      "project.hazard.view",
      "project.event.view",
      "project.archive.view",
      "project.search.use",
      "project.ledger.view",
      "project.standard.view",
    ],
    "demo-pid-002": [
      "project.home.view",
      "project.record.view",
      "project.approval.view",
      "project.hazard.view",
      "project.event.view",
      "project.archive.view",
      "project.search.use",
      "project.ledger.view",
      "project.standard.view",
    ],
  },
}

/** 普通公司用户（演示）：仅 3 项公司菜单权限。 */
export const DEMO_COMPANY_USER: DemoAccessFixture = {
  landingPath: "/company/overview",
  companyPermissions: ["company.overview.view", "company.project.view", "company.knowledge.view"],
  projects: [{ id: "demo-pid-001", name: "测试-监理项目甲（演示）" }],
  projectPermissionsById: {
    "demo-pid-001": [
      "project.home.view",
      "project.record.view",
      "project.hazard.view",
      "project.event.view",
      "project.archive.view",
      "project.search.use",
      "project.ledger.view",
      "project.standard.view",
    ],
  },
}

/** 外部联系人 · 建设单位（演示）：项目内 3 项菜单。 */
export const DEMO_EXT_OWNER: DemoAccessFixture = {
  landingPath: "/projects/demo-pid-001/home",
  companyPermissions: [],
  projects: [{ id: "demo-pid-001", name: "测试-监理项目甲（演示）" }],
  projectPermissionsById: {
    "demo-pid-001": ["project.home.view", "project.archive.view", "project.event.view"],
  },
}

/** 外部联系人 · 施工单位（演示）：仅项目首页。 */
export const DEMO_EXT_CONTRACTOR: DemoAccessFixture = {
  landingPath: "/projects/demo-pid-001/home",
  companyPermissions: [],
  projects: [{ id: "demo-pid-001", name: "测试-监理项目甲（演示）" }],
  projectPermissionsById: {
    "demo-pid-001": ["project.home.view"],
  },
}