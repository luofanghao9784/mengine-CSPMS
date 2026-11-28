import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { ERROR_CODES, buildErrorBody } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import { buildMeResponse } from '../permissions/me.ts';
import { resolveProjectAccess } from '../permissions/resolve.ts';
import { createAuthenticatePreHandler, type AuthenticateDeps } from '../session/authenticate.ts';

const FORBIDDEN_MESSAGE = '无权访问';

export interface AccessRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
  readonly authenticateDeps: AuthenticateDeps | null;
}

function databaseUnavailable(reply: FastifyReply, requestId: string): void {
  reply
    .code(503)
    .type('application/json; charset=utf-8')
    .send(buildErrorBody(ERROR_CODES.databaseUnavailable, '数据库不可用，服务未就绪', requestId));
}

function forbidden(reply: FastifyReply, requestId: string): void {
  reply
    .code(403)
    .type('application/json; charset=utf-8')
    .send(buildErrorBody(ERROR_CODES.forbidden, FORBIDDEN_MESSAGE, requestId));
}

async function runWithDb<T>(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: AccessRoutesDeps,
  fn: (db: Db) => Promise<T | 'unavailable'>,
): Promise<T | undefined> {
  if (deps.db === null) {
    databaseUnavailable(reply, request.id);
    return undefined;
  }
  try {
    const result = await fn(deps.db);
    if (result === 'unavailable') {
      databaseUnavailable(reply, request.id);
      return undefined;
    }
    return result;
  } catch (error) {
    if (isDbUnavailableError(error)) {
      deps.logger.warn(
        { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
        'database query failed',
      );
      databaseUnavailable(reply, request.id);
      return undefined;
    }
    throw error;
  }
}

export function registerAccessRoutes(app: FastifyInstance, deps: AccessRoutesDeps): void {
  const authPre =
    deps.db === null
      ? async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
          databaseUnavailable(reply, request.id);
        }
      : createAuthenticatePreHandler(deps.authenticateDeps!);

  app.get('/auth/me', { preHandler: authPre }, async (request, reply) => {
    if (request.session === undefined) {
      return;
    }

    const me = await runWithDb(request, reply, deps, async (db) => buildMeResponse(db, request.session!.userId));
    if (me === undefined) {
      return;
    }
    if (me === null) {
      reply
        .code(401)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.unauthenticated, '未认证', request.id));
      return;
    }

    reply.type('application/json; charset=utf-8').send(me);
  });

  const projectIdParamSchema = z.object({
    pid: z.string().uuid(),
  });

  app.get('/projects/:pid/access', { preHandler: authPre }, async (request, reply) => {
    if (request.session === undefined) {
      return;
    }

    const parsed = projectIdParamSchema.safeParse(request.params);
    if (!parsed.success) {
      reply
        .code(400)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.invalidRequest, '请求不合法', request.id));
      return;
    }

    const access = await runWithDb(request, reply, deps, async (db) =>
      resolveProjectAccess(db, request.session!.userId, parsed.data.pid),
    );
    if (access === undefined) {
      return;
    }
    if (access === null) {
      forbidden(reply, request.id);
      return;
    }

    reply.type('application/json; charset=utf-8').send(access);
  });
}