# 权限守卫（F-20a）

服务端按路由显式声明访问要求；未声明的路由在 `ready()` 时失败，已声明路由由全局 `preHandler` 强制校验，默认拒绝。

## 声明方式

在 Fastify 路由选项 `config.access` 中设置：

| 形态 | 含义 |
| --- | --- |
| `{ public: true }` | 无需登录（仅 `/healthz`、`/readyz`、`POST /auth/login`） |
| `{ authenticated: true }` | 登录即可 |
| `{ permission, scope: 'tenant' }` | 公司级；租户来自 `X-Tenant-Id` |
| `{ permission, scope: 'project', projectParam }` | 项目级；租户由项目推出 |

权限点类型来自 `@mengine/shared` 访问目录字面量联合。

## 请求上下文 `request.access`

校验通过后挂载：

```typescript
request.access = {
  userId,
  tenantId?,      // 公司级、项目级均有
  projectId?,     // 项目级
  memberId?,      // 公司/项目权限路由解析后的 tenant_members.id
  permissions,    // 当前上下文有效权限点列表
  via?,           // 项目级：member | company_admin
};
```

租户级解析用 `resolveTenantAccess`，项目级用 `resolveProjectAccess`（F-18b），不在本模块重复业务规则。

## 业务层用法示例（F-16b 状态流转）

项目管理接口未在本任务实现；流转函数由调用方传入操作者权限点。推荐从守卫上下文取值，不重复查库：

```typescript
import type { FastifyRequest } from 'fastify';

import { scopeFromAccess } from './scope.ts';
import { transitionProjectStatus } from '../data/project-status.ts';

async function approveProjectHandler(
  request: FastifyRequest,
  db: Db,
  projectId: string,
  actorMemberId: string,
  toStatus: ProjectStatus,
) {
  const access = request.access;
  if (access === undefined) {
    throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
  }

  const scope = scopeFromAccess(access);
  if (scope.kind !== 'tenant') {
    throw new Error('状态流转须在公司租户范围上下文执行');
  }

  return transitionProjectStatus(db, scope, {
    projectId,
    actorMemberId,
    toStatus,
    actorPermissions: access.permissions,
  });
}
```

`transitionProjectStatus` 只校验传入的 `actorPermissions` 是否包含转换表要求的权限点，不算角色。