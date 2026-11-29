import 'fastify';

/** 认证通过后挂在请求上的会话摘要（不含业务权限）。 */
export interface RequestSession {
  readonly userId: string;
  readonly tokenVersion: number;
  /** 当前令牌对应的服务端会话 id；登出按此吊销。 */
  readonly sessionId: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    session?: RequestSession;
  }
}