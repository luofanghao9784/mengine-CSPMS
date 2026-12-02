import type { ProjectSummary, TenantSummary } from "@/lib/api/types"
import { setApiActiveTenantId } from "@/lib/api/session-tenant"

import type { AccessSource, DemoProject } from "./access-source"
import { hasAnyCompanyRole, pickPrimaryStaffTenantId } from "./workspace-data"

export interface DemoAccessFixture {
  landingPath: string
  /** F-86：演示平台号置 true；未填默认 false。 */
  readonly isPlatformAdmin?: boolean
  companyPermissions: readonly string[]
  projects: readonly DemoProject[]
  /** pid → 权限点列表；不在表内视为 forbidden */
  projectPermissionsById: Readonly<Record<string, readonly string[]>>
  readonly tenants: readonly TenantSummary[]
  readonly projectSummaries: readonly ProjectSummary[]
  readonly currentTenantId: string | null
}

const DEMO_TENANT_ADMIN: TenantSummary = {
  tenantId: "demo-tenant-01",
  tenantName: "测试-监理公司（演示）",
  kind: "staff",
  role: "company_admin",
  isOwner: false,
  permissions: [
    "company.overview.view",
    "company.project.view",
    "company.member.view",
    "company.party.view",
    "company.party.manage",
    "company.worker.view",
    "company.knowledge.view",
  ],
}

const DEMO_TENANT_USER: TenantSummary = {
  ...DEMO_TENANT_ADMIN,
  role: "company_user",
  permissions: ["company.overview.view", "company.project.view", "company.knowledge.view"],
}

let demoTenantOverride: string | null = DEMO_TENANT_ADMIN.tenantId

/** 演示环境内存中的当前公司（多公司账号测试用，不入 localStorage）。 */
export function getDemoCurrentTenantId(): string | null {
  return demoTenantOverride
}

export function setDemoCurrentTenantId(tenantId: string): void {
  demoTenantOverride = tenantId
  setApiActiveTenantId(tenantId)
}

export function resetDemoCurrentTenantId(): void {
  demoTenantOverride = DEMO_TENANT_ADMIN.tenantId
  setApiActiveTenantId(DEMO_TENANT_ADMIN.tenantId)
}

/** 仅用于用例与 /components 示例页，不得在生产入口引用。 */
export function createDemoAccessSource(fixture: DemoAccessFixture): AccessSource {
  const workspaceTenants = fixture.tenants
  const currentTenantId = fixture.currentTenantId ?? demoTenantOverride

  return {
    status: "authenticated",
    landingPath: fixture.landingPath,
    isPlatformAdmin: fixture.isPlatformAdmin ?? false,
    companyPermissions: () => new Set(fixture.companyPermissions),
    projects: fixture.projects,
    projectPermissions(pid: string) {
      const list = fixture.projectPermissionsById[pid]
      if (list === undefined) return "forbidden"
      return new Set(list)
    },
    workspace: {
      tenants: workspaceTenants,
      projects: fixture.projectSummaries,
      currentTenantId,
      primaryStaffTenantId: pickPrimaryStaffTenantId(workspaceTenants),
      hasCompanyRole: hasAnyCompanyRole(workspaceTenants),
      setCurrentTenantId: setDemoCurrentTenantId,
    },
    login: async () => {
      /* 演示访问来源不接真实登录 */
    },
  }
}

const PROJECT_A: ProjectSummary = {
  projectId: "demo-pid-001",
  tenantId: "demo-tenant-01",
  code: "P-01",
  name: "测试-监理项目甲（演示）",
  status: "in_progress",
  via: "member",
  role: "chief",
  position: "总监（演示）",
}

const PROJECT_B: ProjectSummary = {
  projectId: "demo-pid-002",
  tenantId: "demo-tenant-01",
  code: "P-02",
  name: "测试-监理项目乙（演示）",
  status: "in_progress",
  via: "company_admin",
  role: null,
  position: null,
}

const PROJECT_CLOSED: ProjectSummary = {
  projectId: "demo-pid-closed",
  tenantId: "demo-tenant-01",
  code: "P-99",
  name: "测试-已结束项目（演示）",
  status: "closed",
  via: "member",
  role: "inspector",
  position: "监理员（演示）",
}

const DEMO_TENANT_B: TenantSummary = {
  tenantId: "demo-tenant-02",
  tenantName: "测试-第二公司（演示）",
  kind: "staff",
  role: "company_admin",
  isOwner: false,
  permissions: ["company.overview.view", "company.project.view"],
}

const PROJECT_TENANT_B: ProjectSummary = {
  projectId: "demo-pid-tenant-b",
  tenantId: "demo-tenant-02",
  code: "P-B2",
  name: "测试-乙公司专属项目（演示）",
  status: "in_progress",
  via: "member",
  role: "chief",
  position: "总监（演示）",
}

/** 公司管理员（演示）：全部公司级菜单权限点 + 可进演示项目。 */
export const DEMO_COMPANY_ADMIN: DemoAccessFixture = {
  landingPath: "/company/overview",
  companyPermissions: DEMO_TENANT_ADMIN.permissions,
  tenants: [DEMO_TENANT_ADMIN, DEMO_TENANT_B],
  currentTenantId: DEMO_TENANT_ADMIN.tenantId,
  projects: [
    { id: PROJECT_A.projectId, name: PROJECT_A.name },
    { id: PROJECT_B.projectId, name: PROJECT_B.name },
  ],
  projectSummaries: [PROJECT_A, PROJECT_B, PROJECT_CLOSED, PROJECT_TENANT_B],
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
    "demo-pid-closed": ["project.home.view"],
    "demo-pid-tenant-b": [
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

const DEMO_TENANT_A_EXTERNAL: TenantSummary = {
  tenantId: "demo-tenant-01",
  tenantName: "测试-外部挂靠公司（演示）",
  kind: "external",
  role: null,
  isOwner: false,
  permissions: [],
}

/** 多公司：A 外部联系人 + B 员工（演示）。 */
export const DEMO_MULTI_EXTERNAL_STAFF: DemoAccessFixture = {
  landingPath: "/projects",
  companyPermissions: DEMO_TENANT_B.permissions,
  tenants: [DEMO_TENANT_A_EXTERNAL, DEMO_TENANT_B],
  currentTenantId: DEMO_TENANT_B.tenantId,
  projects: [
    { id: PROJECT_A.projectId, name: PROJECT_A.name },
    { id: PROJECT_TENANT_B.projectId, name: PROJECT_TENANT_B.name },
  ],
  projectSummaries: [PROJECT_A, PROJECT_TENANT_B],
  projectPermissionsById: {
    "demo-pid-001": ["project.home.view", "project.archive.view", "project.event.view"],
    "demo-pid-tenant-b": [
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

/** 普通公司用户（演示）：仅 3 项公司菜单权限，只看到成员项目。 */
export const DEMO_COMPANY_USER: DemoAccessFixture = {
  landingPath: "/company/overview",
  companyPermissions: DEMO_TENANT_USER.permissions,
  tenants: [DEMO_TENANT_USER],
  currentTenantId: DEMO_TENANT_USER.tenantId,
  projects: [{ id: PROJECT_A.projectId, name: PROJECT_A.name }],
  projectSummaries: [PROJECT_A],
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
  tenants: [
    {
      tenantId: "demo-tenant-01",
      tenantName: "测试-监理公司（演示）",
      kind: "external",
      role: null,
      isOwner: false,
      permissions: [],
    },
  ],
  currentTenantId: null,
  projects: [{ id: PROJECT_A.projectId, name: PROJECT_A.name }],
  projectSummaries: [PROJECT_A],
  projectPermissionsById: {
    "demo-pid-001": ["project.home.view", "project.archive.view", "project.event.view"],
  },
}

/** 外部联系人 · 施工单位（演示）：仅项目首页。 */
export const DEMO_EXT_CONTRACTOR: DemoAccessFixture = {
  landingPath: "/projects/demo-pid-001/home",
  companyPermissions: [],
  tenants: [
    {
      tenantId: "demo-tenant-01",
      tenantName: "测试-监理公司（演示）",
      kind: "external",
      role: null,
      isOwner: false,
      permissions: [],
    },
  ],
  currentTenantId: null,
  projects: [{ id: PROJECT_A.projectId, name: PROJECT_A.name }],
  projectSummaries: [PROJECT_A],
  projectPermissionsById: {
    "demo-pid-001": ["project.home.view"],
  },
}

/** 纯平台管理员（演示）：无公司角色、无项目，只能进 `/platform/*`。 */
export const DEMO_PLATFORM_ADMIN: DemoAccessFixture = {
  landingPath: "/platform/home/users",
  isPlatformAdmin: true,
  companyPermissions: [],
  tenants: [],
  currentTenantId: null,
  projects: [],
  projectSummaries: [],
  projectPermissionsById: {},
}