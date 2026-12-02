import 'fastify';

/** 认证通过后挂在请求上的会话摘要（不含业务权限）。 */
export interface RequestSession {
  readonly userId: string;
  readonly tokenVersion: number;
  /** 当前令牌对应的服务端会话 id；登出按此吊销。 */
  readonly sessionId: string;
  /** F-94：未完成强制改密时，守卫只放行改密/登出/me。 */
  readonly mustChangePassword: boolean;
  /**
   * 原访问令牌的有效期，值取令牌载荷的 `exp - iat`（秒）。
   *
   * 只由鉴权时校验通过的令牌推导，供强制改密重签时判断「记住登录」：
   * 等于 `TOKEN_REMEMBER_TTL_SECONDS` 才沿用记住登录时长，否则按普通时长。
   * 不能从请求参数或请求头构造，避免客户端自行延长会话。
   */
  readonly tokenTtlSeconds: number;
}

declare module 'fastify' {
  interface FastifyRequest {
    session?: RequestSession;
  }
}