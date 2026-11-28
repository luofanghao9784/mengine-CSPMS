import 'fastify';

import type { ProjectAccessVia } from './resolve.ts';

/** 权限校验通过后挂在请求上的访问上下文，供仓储与业务路由使用。 */
export interface RequestAccess {
  readonly userId: string;
  readonly tenantId?: string;
  readonly projectId?: string;
  /** 当前租户下用户对应的 `tenant_members.id`（租户/项目权限路由解析后填充）。 */
  readonly memberId?: string;
  readonly permissions: readonly string[];
  readonly via?: ProjectAccessVia;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: import('./access-config.ts').RouteAccessDeclaration;
  }

  interface FastifyRequest {
    access?: RequestAccess;
  }
}