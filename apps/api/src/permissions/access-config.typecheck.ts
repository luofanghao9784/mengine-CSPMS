/**
 * 编译期用例：错误权限点字面量应无法通过 typecheck。
 * 本文件不加入 vitest 入口；由 typecheck job 编译即可。
 */

import type { RouteAccessDeclaration } from './access-config.ts';

// @ts-expect-error company.fake 不在访问目录
const _badTenant: RouteAccessDeclaration = {
  permission: 'company.fake.permission',
  scope: 'tenant',
};

// @ts-expect-error project.fake 不在访问目录
const _badProject: RouteAccessDeclaration = {
  permission: 'project.fake.permission',
  scope: 'project',
  projectParam: 'pid',
};