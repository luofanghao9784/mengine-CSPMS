/**
 * 公司级权限点与公司内置角色目录（F-15a）。
 *
 * 项目级权限与角色由 F-16a 追加；本文件是唯一来源，迁移种子与一致性测试均对齐此处。
 */

/** 公司级（scope = tenant）权限点常量，顺序与任务说明第 9 条一致。 */
export const TENANT_PERMISSION_CODES = [
  'company.overview.view',
  'company.project.view',
  'company.project.manage',
  'company.project.delete',
  'company.member.view',
  'company.member.manage',
  'company.party.view',
  'company.party.manage',
  'company.worker.view',
  'company.worker.manage',
  'company.knowledge.view',
  'company.knowledge.manage',
  'project.approve',
  'project.close',
  'project.reopen',
] as const;

export type TenantPermissionCode = (typeof TENANT_PERMISSION_CODES)[number];

/** 公司内置角色代码。 */
export const TENANT_ROLE_CODES = [
  'company_admin',
  'company_special',
  'company_user',
  'company_readonly',
] as const;

export type TenantRoleCode = (typeof TENANT_ROLE_CODES)[number];

/** 权限点中文说明，写入迁移种子。 */
export const TENANT_PERMISSION_DESCRIPTIONS: Readonly<Record<TenantPermissionCode, string>> = {
  'company.overview.view': '查看公司监理总览（演示）',
  'company.project.view': '查看项目列表（演示）',
  'company.project.manage': '管理项目（演示）',
  'company.project.delete': '删除已结束项目（演示）',
  'company.member.view': '查看公司成员（演示）',
  'company.member.manage': '管理公司成员（演示）',
  'company.party.view': '查看参建单位（演示）',
  'company.party.manage': '管理参建单位（演示）',
  'company.worker.view': '查看施工人员花名册（演示）',
  'company.worker.manage': '管理施工人员花名册（演示）',
  'company.knowledge.view': '查看公司知识库（演示）',
  'company.knowledge.manage': '管理公司知识库（演示）',
  'project.approve': '项目立项审批（演示）',
  'project.close': '项目结束审批（演示）',
  'project.reopen': '已结束项目重新启动（演示）',
};

/** 公司角色中文显示名。 */
export const TENANT_ROLE_DISPLAY_NAMES: Readonly<Record<TenantRoleCode, string>> = {
  company_admin: '公司管理员',
  company_special: '特殊用户',
  company_user: '普通用户',
  company_readonly: '只读用户',
};

/** 普通只读类公司角色共有的权限子集（第 10 条）。 */
export const TENANT_BASIC_PERMISSION_CODES = [
  'company.overview.view',
  'company.project.view',
  'company.knowledge.view',
] as const satisfies readonly TenantPermissionCode[];

/**
 * 公司内置角色 → 权限点映射（第 10 条，仅公司级部分）。
 * `company_admin` 拥有全部公司级权限点；其余三者权限等同。
 */
export const TENANT_ROLE_PERMISSIONS: Readonly<
  Record<TenantRoleCode, readonly TenantPermissionCode[]>
> = {
  company_admin: TENANT_PERMISSION_CODES,
  company_special: TENANT_BASIC_PERMISSION_CODES,
  company_user: TENANT_BASIC_PERMISSION_CODES,
  company_readonly: TENANT_BASIC_PERMISSION_CODES,
};

/** 迁移种子与一致性测试用：扁平化的权限点记录。 */
export interface TenantPermissionRecord {
  readonly code: TenantPermissionCode;
  readonly scope: 'tenant';
  readonly description: string;
}

export function listTenantPermissionRecords(): readonly TenantPermissionRecord[] {
  return TENANT_PERMISSION_CODES.map((code) => ({
    code,
    scope: 'tenant' as const,
    description: TENANT_PERMISSION_DESCRIPTIONS[code],
  }));
}

export interface TenantRoleRecord {
  readonly code: TenantRoleCode;
  readonly scope: 'tenant';
  readonly name: string;
  readonly isSystem: true;
}

export function listTenantRoleRecords(): readonly TenantRoleRecord[] {
  return TENANT_ROLE_CODES.map((code) => ({
    code,
    scope: 'tenant' as const,
    name: TENANT_ROLE_DISPLAY_NAMES[code],
    isSystem: true as const,
  }));
}

export interface TenantRolePermissionEdge {
  readonly roleCode: TenantRoleCode;
  readonly permissionCode: TenantPermissionCode;
}

export function listTenantRolePermissionEdges(): readonly TenantRolePermissionEdge[] {
  const edges: TenantRolePermissionEdge[] = [];
  for (const roleCode of TENANT_ROLE_CODES) {
    for (const permissionCode of TENANT_ROLE_PERMISSIONS[roleCode]) {
      edges.push({ roleCode, permissionCode });
    }
  }
  return edges;
}

/** 项目级（scope = project）权限点常量，顺序与任务说明第 9 条一致。 */
export const PROJECT_PERMISSION_CODES = [
  'project.home.view',
  'project.record.view',
  'project.record.create',
  'project.record.update_own',
  'project.record.update_any',
  'project.approval.view',
  'project.approval.decide',
  'project.hazard.view',
  'project.hazard.manage',
  'project.event.view',
  'project.event.manage',
  'project.archive.view',
  'project.archive.upload',
  'project.search.use',
  'project.ledger.view',
  'project.standard.view',
] as const;

export type ProjectPermissionCode = (typeof PROJECT_PERMISSION_CODES)[number];

/** 项目内置角色代码。 */
export const PROJECT_ROLE_CODES = [
  'chief',
  'prof_supervisor',
  'safety_supervisor',
  'inspector',
  'ext_authority',
  'ext_owner',
  'ext_contractor',
] as const;

export type ProjectRoleCode = (typeof PROJECT_ROLE_CODES)[number];

/** 项目成员岗位常量。 */
export const PROJECT_POSITION_CODES = [
  'chief_supervisor',
  'prof_supervisor',
  'safety_supervisor',
  'inspector',
  'external',
] as const;

export type ProjectPositionCode = (typeof PROJECT_POSITION_CODES)[number];

/** 参建单位类型，决定外部成员默认项目角色。 */
export const PARTY_TYPES = ['authority', 'owner', 'contractor'] as const;

export type PartyType = (typeof PARTY_TYPES)[number];

export const PROJECT_PERMISSION_DESCRIPTIONS: Readonly<Record<ProjectPermissionCode, string>> = {
  'project.home.view': '查看项目首页（演示）',
  'project.record.view': '查看每日记录（演示）',
  'project.record.create': '创建每日记录（演示）',
  'project.record.update_own': '修改本人每日记录（演示）',
  'project.record.update_any': '修改任意每日记录（演示）',
  'project.approval.view': '查看总监审批（演示）',
  'project.approval.decide': '总监审批决策（演示）',
  'project.hazard.view': '查看危大工程（演示）',
  'project.hazard.manage': '管理危大工程（演示）',
  'project.event.view': '查看事件提醒（演示）',
  'project.event.manage': '管理事件提醒（演示）',
  'project.archive.view': '查看资料归档（演示）',
  'project.archive.upload': '上传归档资料（演示）',
  'project.search.use': '使用全域搜索（演示）',
  'project.ledger.view': '查看台账（演示）',
  'project.standard.view': '查看规范查询（演示）',
};

export const PROJECT_ROLE_DISPLAY_NAMES: Readonly<Record<ProjectRoleCode, string>> = {
  chief: '总监',
  prof_supervisor: '专业监理工程师',
  safety_supervisor: '安全监理工程师',
  inspector: '监理员',
  ext_authority: '主管部门',
  ext_owner: '建设单位',
  ext_contractor: '施工单位',
};

/** 第 10 条：专业/安全监理工程师去掉的三项。 */
const SUPERVISOR_EXCLUDED_PERMISSIONS = [
  'project.approval.view',
  'project.approval.decide',
  'project.record.update_any',
] as const satisfies readonly ProjectPermissionCode[];

const SUPERVISOR_PERMISSION_CODES = PROJECT_PERMISSION_CODES.filter(
  (code) => !(SUPERVISOR_EXCLUDED_PERMISSIONS as readonly string[]).includes(code),
) as readonly ProjectPermissionCode[];

/** 第 10 条：监理员权限子集。 */
export const INSPECTOR_PERMISSION_CODES = [
  'project.home.view',
  'project.record.view',
  'project.record.create',
  'project.record.update_own',
  'project.hazard.view',
  'project.event.view',
  'project.event.manage',
  'project.archive.view',
  'project.archive.upload',
  'project.search.use',
  'project.ledger.view',
  'project.standard.view',
] as const satisfies readonly ProjectPermissionCode[];

/** 第 10 条：主管部门/建设单位只读子集。 */
export const EXTERNAL_AUTHORITY_OWNER_PERMISSION_CODES = [
  'project.home.view',
  'project.archive.view',
  'project.event.view',
] as const satisfies readonly ProjectPermissionCode[];

/** 第 10 条：施工单位最小权限。 */
export const EXTERNAL_CONTRACTOR_PERMISSION_CODES = [
  'project.home.view',
] as const satisfies readonly ProjectPermissionCode[];

/** F-97-4：外部联系人访问位常量（1 首页 / 2 资料归档 / 4 事件提醒，0–7）。 */
export const PARTY_ACCESS_HOME = 1;
export const PARTY_ACCESS_ARCHIVE = 2;
export const PARTY_ACCESS_EVENT = 4;
export const PARTY_ACCESS_MAX = PARTY_ACCESS_HOME | PARTY_ACCESS_ARCHIVE | PARTY_ACCESS_EVENT;

/** F-97-4：访问位 → 项目权限点映射。 */
export const PARTY_ACCESS_PERMISSION_CODES = [
  { bit: PARTY_ACCESS_HOME, code: 'project.home.view' },
  { bit: PARTY_ACCESS_ARCHIVE, code: 'project.archive.view' },
  { bit: PARTY_ACCESS_EVENT, code: 'project.event.view' },
] as const satisfies readonly { readonly bit: number; readonly code: ProjectPermissionCode }[];

/**
 * F-97-4：按账号访问位裁剪外部角色上限。
 *
 * `null` 表示历史账号，返回角色上限原样；非 0–7 的值按 0（零权限）保守处理，不抛异常。
 */
export function projectPermissionsForPartyAccess(
  roleCap: readonly ProjectPermissionCode[],
  partyAccess: number | null,
): readonly ProjectPermissionCode[] {
  if (partyAccess === null) {
    return roleCap;
  }
  const normalized =
    Number.isInteger(partyAccess) && partyAccess >= 0 && partyAccess <= PARTY_ACCESS_MAX
      ? partyAccess
      : 0;
  const allowed = new Set<ProjectPermissionCode>();
  for (const { bit, code } of PARTY_ACCESS_PERMISSION_CODES) {
    if ((normalized & bit) !== 0) {
      allowed.add(code);
    }
  }
  return roleCap.filter((code) => allowed.has(code));
}

/**
 * 项目内置角色 → 权限点映射（第 10 条）。
 */
export const PROJECT_ROLE_PERMISSIONS: Readonly<
  Record<ProjectRoleCode, readonly ProjectPermissionCode[]>
> = {
  chief: PROJECT_PERMISSION_CODES,
  prof_supervisor: SUPERVISOR_PERMISSION_CODES,
  safety_supervisor: SUPERVISOR_PERMISSION_CODES,
  inspector: INSPECTOR_PERMISSION_CODES,
  ext_authority: EXTERNAL_AUTHORITY_OWNER_PERMISSION_CODES,
  ext_owner: EXTERNAL_AUTHORITY_OWNER_PERMISSION_CODES,
  ext_contractor: EXTERNAL_CONTRACTOR_PERMISSION_CODES,
};

/** 内部员工岗位 → 默认项目角色。 */
export const STAFF_POSITION_DEFAULT_ROLE: Readonly<
  Record<
    Exclude<ProjectPositionCode, 'external'>,
    ProjectRoleCode
  >
> = {
  chief_supervisor: 'chief',
  prof_supervisor: 'prof_supervisor',
  safety_supervisor: 'safety_supervisor',
  inspector: 'inspector',
};

/** 外部成员：参建单位类型 → 默认项目角色。 */
export const PARTY_TYPE_EXTERNAL_ROLE: Readonly<Record<PartyType, ProjectRoleCode>> = {
  authority: 'ext_authority',
  owner: 'ext_owner',
  contractor: 'ext_contractor',
};

/** 岗位 → 允许绑定的项目角色代码（防止权限提升）。 */
export const PROJECT_POSITION_ALLOWED_ROLES: Readonly<
  Record<ProjectPositionCode, readonly ProjectRoleCode[]>
> = {
  chief_supervisor: ['chief'],
  prof_supervisor: ['prof_supervisor'],
  safety_supervisor: ['safety_supervisor'],
  inspector: ['inspector'],
  external: ['ext_authority', 'ext_owner', 'ext_contractor'],
};

export function isProjectPositionRoleAllowed(
  position: ProjectPositionCode,
  roleCode: ProjectRoleCode,
): boolean {
  return (PROJECT_POSITION_ALLOWED_ROLES[position] as readonly string[]).includes(roleCode);
}

export interface ProjectPositionRoleAllowedEdge {
  readonly position: ProjectPositionCode;
  readonly roleCode: ProjectRoleCode;
}

export function listProjectPositionRoleAllowedEdges(): readonly ProjectPositionRoleAllowedEdge[] {
  const edges: ProjectPositionRoleAllowedEdge[] = [];
  for (const position of PROJECT_POSITION_CODES) {
    for (const roleCode of PROJECT_POSITION_ALLOWED_ROLES[position]) {
      edges.push({ position, roleCode });
    }
  }
  return edges;
}

/**
 * 只读集合（第 9 条）：全部以 `.view` 结尾的项目级权限点 + `project.search.use`。
 * 顺序与 `PROJECT_PERMISSION_CODES` 中定义一致。
 */
export function projectReadOnlyPermissions(): readonly ProjectPermissionCode[] {
  return PROJECT_PERMISSION_CODES.filter(
    (code) => code.endsWith('.view') || code === 'project.search.use',
  );
}

export interface ProjectPermissionRecord {
  readonly code: ProjectPermissionCode;
  readonly scope: 'project';
  readonly description: string;
}

export function listProjectPermissionRecords(): readonly ProjectPermissionRecord[] {
  return PROJECT_PERMISSION_CODES.map((code) => ({
    code,
    scope: 'project' as const,
    description: PROJECT_PERMISSION_DESCRIPTIONS[code],
  }));
}

export interface ProjectRoleRecord {
  readonly code: ProjectRoleCode;
  readonly scope: 'project';
  readonly name: string;
  readonly isSystem: true;
}

export function listProjectRoleRecords(): readonly ProjectRoleRecord[] {
  return PROJECT_ROLE_CODES.map((code) => ({
    code,
    scope: 'project' as const,
    name: PROJECT_ROLE_DISPLAY_NAMES[code],
    isSystem: true as const,
  }));
}

export interface ProjectRolePermissionEdge {
  readonly roleCode: ProjectRoleCode;
  readonly permissionCode: ProjectPermissionCode;
}

export function listProjectRolePermissionEdges(): readonly ProjectRolePermissionEdge[] {
  const edges: ProjectRolePermissionEdge[] = [];
  for (const roleCode of PROJECT_ROLE_CODES) {
    for (const permissionCode of PROJECT_ROLE_PERMISSIONS[roleCode]) {
      edges.push({ roleCode, permissionCode });
    }
  }
  return edges;
}

/** 迁移种子与一致性测试：公司级 + 项目级全部权限点。 */
export function listAllPermissionRecords(): readonly (
  | TenantPermissionRecord
  | ProjectPermissionRecord
)[] {
  return [...listTenantPermissionRecords(), ...listProjectPermissionRecords()];
}

/** 迁移种子与一致性测试：公司级 + 项目级全部内置角色。 */
export function listAllRoleRecords(): readonly (TenantRoleRecord | ProjectRoleRecord)[] {
  return [...listTenantRoleRecords(), ...listProjectRoleRecords()];
}