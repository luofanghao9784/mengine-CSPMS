/**
 * 编译期用例：错误权限点字面量应无法通过 typecheck。
 * 仅由 tsconfig.typecheck.json 编译，不进入 dist。
 */

import type { RouteAccessDeclaration } from './access-config.ts';

// @ts-expect-error company.fake 不在访问目录
export const badTenant: RouteAccessDeclaration = {
  permission: 'company.fake.permission',
  scope: 'tenant',
};

// @ts-expect-error project.fake 不在访问目录
export const badProject: RouteAccessDeclaration = {
  permission: 'project.fake.permission',
  scope: 'project',
  projectParam: 'pid',
};