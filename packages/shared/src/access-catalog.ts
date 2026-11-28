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