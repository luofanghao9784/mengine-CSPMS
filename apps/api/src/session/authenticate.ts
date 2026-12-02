import type { FastifyReply, FastifyRequest } from 'fastify';

import type { TokenService } from '../auth/token.ts';
import { TokenError } from '../auth/errors.ts';
import { findAuthSessionForUser } from '../data/auth-sessions.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { findUserById } from '../data/users.ts';
import { ERROR_CODES, buildErrorBody } from '../errors.ts';
import type { AppLogger } from '../logging.ts';

export interface AuthenticateDeps {
  readonly tokenService: TokenService;
  readonly db: Db;
  readonly logger: AppLogger;
}

function parseBearerToken(authorization: string | undefined): string | null {
  if (authorization === undefined) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/u.exec(authorization);
  if (match === null) {
    return null;
  }
  const token = match[1];
  return token === undefined || token.length === 0 ? null : token;
}

function authFailureCode(error: unknown, userMissing: boolean, inactive: boolean, versionMismatch: boolean): string {
  if (userMissing) {
    return 'USER_NOT_FOUND';
  }
  if (inactive) {
    return 'USER_INACTIVE';
  }
  if (versionMismatch) {
    return 'TOKEN_VERSION_MISMATCH';
  }
  if (error instanceof TokenError) {
    return error.code;
  }
  return 'AUTH_UNKNOWN';
}

/**
 * 从 `Authorization: Bearer` 解析并校验令牌，查库核对 `token_version`、账号状态与服务端会话。
 * 失败对外统一 401 `UNAUTHENTICATED`，内部原因写入日志字段 `authFailureCode`（不含令牌）。
 */
export async function authenticateRequest(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: AuthenticateDeps,
): Promise<boolean> {
  const token = parseBearerToken(request.headers.authorization);
  if (token === null) {
    deps.logger.warn({ requestId: request.id, authFailureCode: 'NO_BEARER' }, 'authentication failed');
    reply
      .code(401)
      .type('application/json; charset=utf-8')
      .send(buildErrorBody(ERROR_CODES.unauthenticated, '未认证', request.id));
    return false;
  }

  let payload;
  try {
    payload = await deps.tokenService.verify(token);
  } catch (error) {
    deps.logger.warn(
      { requestId: request.id, authFailureCode: authFailureCode(error, false, false, false) },
      'authentication failed',
    );
    reply
      .code(401)
      .type('application/json; charset=utf-8')
      .send(buildErrorBody(ERROR_CODES.unauthenticated, '未认证', request.id));
    return false;
  }

  let user;
  try {
    user = await findUserById(deps.db, payload.sub);
  } catch (error) {
    if (isDbUnavailableError(error)) {
      deps.logger.warn(
        { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
        'database query failed',
      );
      reply
        .code(503)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.databaseUnavailable, '数据库不可用，服务未就绪', request.id));
      return false;
    }
    throw error;
  }
  if (user === null) {
    deps.logger.warn({ requestId: request.id, authFailureCode: 'USER_NOT_FOUND' }, 'authentication failed');
    reply
      .code(401)
      .type('application/json; charset=utf-8')
      .send(buildErrorBody(ERROR_CODES.unauthenticated, '未认证', request.id));
    return false;
  }

  if (!user.isActive) {
    deps.logger.warn({ requestId: request.id, authFailureCode: 'USER_INACTIVE' }, 'authentication failed');
    reply
      .code(401)
      .type('application/json; charset=utf-8')
      .send(buildErrorBody(ERROR_CODES.unauthenticated, '未认证', request.id));
    return false;
  }

  if (user.tokenVersion !== payload.tv) {
    deps.logger.warn({ requestId: request.id, authFailureCode: 'TOKEN_VERSION_MISMATCH' }, 'authentication failed');
    reply
      .code(401)
      .type('application/json; charset=utf-8')
      .send(buildErrorBody(ERROR_CODES.unauthenticated, '未认证', request.id));
    return false;
  }

  let authSession;
  try {
    authSession = await findAuthSessionForUser(deps.db, payload.sid, user.id);
  } catch (error) {
    if (isDbUnavailableError(error)) {
      deps.logger.warn(
        { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
        'database query failed',
      );
      reply
        .code(503)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.databaseUnavailable, '数据库不可用，服务未就绪', request.id));
      return false;
    }
    throw error;
  }
  if (authSession === null) {
    deps.logger.warn({ requestId: request.id, authFailureCode: 'SESSION_NOT_FOUND' }, 'authentication failed');
    reply
      .code(401)
      .type('application/json; charset=utf-8')
      .send(buildErrorBody(ERROR_CODES.unauthenticated, '未认证', request.id));
    return false;
  }
  if (authSession.revokedAt !== null) {
    deps.logger.warn({ requestId: request.id, authFailureCode: 'SESSION_REVOKED' }, 'authentication failed');
    reply
      .code(401)
      .type('application/json; charset=utf-8')
      .send(buildErrorBody(ERROR_CODES.unauthenticated, '未认证', request.id));
    return false;
  }
  if (authSession.expiresAt.getTime() <= Date.now()) {
    deps.logger.warn({ requestId: request.id, authFailureCode: 'SESSION_EXPIRED' }, 'authentication failed');
    reply
      .code(401)
      .type('application/json; charset=utf-8')
      .send(buildErrorBody(ERROR_CODES.unauthenticated, '未认证', request.id));
    return false;
  }

  request.session = {
    userId: user.id,
    tokenVersion: user.tokenVersion,
    sessionId: authSession.id,
    mustChangePassword: user.mustChangePassword,
    // 原令牌有效期只从已验签的载荷推导（exp、iat 均为整数秒），不从请求参数取。
    tokenTtlSeconds: payload.exp - payload.iat,
  };
  return true;
}

export function createAuthenticatePreHandler(deps: AuthenticateDeps) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await authenticateRequest(request, reply, deps);
  };
}