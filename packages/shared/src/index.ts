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
  TENANT_BASIC_PERMISSION_CODES,
  TENANT_PERMISSION_CODES,
  TENANT_PERMISSION_DESCRIPTIONS,
  TENANT_ROLE_CODES,
  TENANT_ROLE_DISPLAY_NAMES,
  TENANT_ROLE_PERMISSIONS,
  listTenantPermissionRecords,
  listTenantRolePermissionEdges,
  listTenantRoleRecords,
} from './access-catalog.ts';
export type {
  TenantPermissionCode,
  TenantPermissionRecord,
  TenantRoleCode,
  TenantRolePermissionEdge,
  TenantRoleRecord,
} from './access-catalog.ts';
