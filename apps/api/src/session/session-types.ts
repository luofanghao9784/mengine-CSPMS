import 'fastify';

/** 认证通过后挂在请求上的会话摘要（不含业务权限）。 */
export interface RequestSession {
  readonly userId: string;
  readonly tokenVersion: number;
}

declare module 'fastify' {
  interface FastifyRequest {
    session?: RequestSession;
  }
}