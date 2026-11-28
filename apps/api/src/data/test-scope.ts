/**
 * 集成测试与种子数据用的范围构造（经 `scope.ts` 导出函数，非业务伪造品牌类型）。
 */
import {
  projectScopeForProvisioning,
  tenantScopeForProvisioning,
} from '../permissions/scope.ts';

export { projectScopeForProvisioning, tenantScopeForProvisioning };

/** 简写：`tenantScopeForProvisioning(tenantId)` */
export function tScope(tenantId: string) {
  return tenantScopeForProvisioning(tenantId);
}

/** 简写：`projectScopeForProvisioning(tenantId, projectId)` */
export function pScope(tenantId: string, projectId: string) {
  return projectScopeForProvisioning(tenantId, projectId);
}