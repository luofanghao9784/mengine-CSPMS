/**
 * 本包的公开入口：只重新导出 `redact.ts` 与 `role-matrix.ts` 里已有的公开函数与类型，
 * 不引入新逻辑。`exports` 的 `development` 条件会直接指向本文件，由 Node 原生剥离类型运行，
 * 所以这里的相对引用必须写成 `.ts`（构建时由 `rewriteRelativeImportExtensions` 改写回 `.js`）。
 */
export {
  FULL_MASK_POLICY,
  FULL_MASK_TEXT,
  ID_CARD_POLICY,
  NAME_POLICY,
  PHONE_POLICY,
  redact,
  redactForLog,
  redactIdCard,
  redactName,
  redactPhone,
  redactRecord,
} from './redact.ts';
export type {
  FieldPolicy,
  FieldPolicyMap,
  FullPolicy,
  KeepEndsPolicy,
  RedactContext,
  RedactPolicy,
} from './redact.ts';

export { RoleMatrixError, defineRoleMatrix } from './role-matrix.ts';
export type {
  RoleMatrix,
  RoleMatrixCase,
  RoleMatrixConfig,
  RoleMatrixEffect,
  RoleMatrixRow,
} from './role-matrix.ts';

export {
  EXTERNAL_AUTHORITY_OWNER_PERMISSION_CODES,
  EXTERNAL_CONTRACTOR_PERMISSION_CODES,
  INSPECTOR_PERMISSION_CODES,
  PARTY_TYPE_EXTERNAL_ROLE,
  PARTY_TYPES,
  PROJECT_PERMISSION_CODES,
  PROJECT_PERMISSION_DESCRIPTIONS,
  PROJECT_POSITION_CODES,
  PROJECT_ROLE_CODES,
  PROJECT_ROLE_DISPLAY_NAMES,
  PROJECT_POSITION_ALLOWED_ROLES,
  PROJECT_ROLE_PERMISSIONS,
  STAFF_POSITION_DEFAULT_ROLE,
  isProjectPositionRoleAllowed,
  listProjectPositionRoleAllowedEdges,
  PARTY_ACCESS_HOME,
  PARTY_ACCESS_ARCHIVE,
  PARTY_ACCESS_EVENT,
  PARTY_ACCESS_MAX,
  PARTY_ACCESS_PERMISSION_CODES,
  projectPermissionsForPartyAccess,
  TENANT_BASIC_PERMISSION_CODES,
  TENANT_PERMISSION_CODES,
  TENANT_PERMISSION_DESCRIPTIONS,
  TENANT_ROLE_CODES,
  TENANT_ROLE_DISPLAY_NAMES,
  TENANT_ROLE_PERMISSIONS,
  listAllPermissionRecords,
  listAllRoleRecords,
  listProjectPermissionRecords,
  listProjectRolePermissionEdges,
  listProjectRoleRecords,
  listTenantPermissionRecords,
  listTenantRolePermissionEdges,
  listTenantRoleRecords,
  projectReadOnlyPermissions,
} from './access-catalog.ts';
export type {
  PartyType,
  ProjectPermissionCode,
  ProjectPermissionRecord,
  ProjectPositionCode,
  ProjectRoleCode,
  ProjectRolePermissionEdge,
  ProjectPositionRoleAllowedEdge,
  ProjectRoleRecord,
  TenantPermissionCode,
  TenantPermissionRecord,
  TenantRoleCode,
  TenantRolePermissionEdge,
  TenantRoleRecord,
} from './access-catalog.ts';
