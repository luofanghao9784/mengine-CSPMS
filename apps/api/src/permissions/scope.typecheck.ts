import type { ProjectScope, SelfScope, TenantScope } from './scope.ts';
import { scopeFromActiveMembership } from './scope.ts';

/**
 * 编译期用例：业务代码不能手拼范围对象（无品牌字段）。
 * 本文件参与 `tsconfig.typecheck.json` 独立编译。
 */

// @ts-expect-error 缺少品牌字段，不得当作 TenantScope
const _badTenant: TenantScope = { kind: 'tenant', tenantId: '00000000-0000-0000-0000-000000000001' };

// @ts-expect-error 缺少品牌字段，不得当作 ProjectScope
const _badProject: ProjectScope = {
  kind: 'project',
  tenantId: '00000000-0000-0000-0000-000000000001',
  projectId: '00000000-0000-0000-0000-000000000002',
};

// @ts-expect-error 缺少品牌字段，不得当作 SelfScope
const _badSelf: SelfScope = {
  kind: 'self',
  tenantId: '00000000-0000-0000-0000-000000000001',
  memberId: '00000000-0000-0000-0000-000000000003',
};

// @ts-expect-error 未校验的成员记录不得派生范围
scopeFromActiveMembership({ tenantId: 'arbitrary-string' });

void _badTenant;
void _badProject;
void _badSelf;