import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { readProjectTeam, updateProjectTeam } from '../data/project-team.ts';
import { TeamError, teamChange } from '../data/project-team-rules.ts';
import { ERROR_CODES, buildErrorBody } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import { scopeFromAccess } from '../permissions/scope.ts';

export function registerProjectTeamRoutes(app: FastifyInstance, deps: { db: Db | null; logger: AppLogger }) {
  const unavailable = (reply: FastifyReply, id: string) => reply.code(503)
    .send(buildErrorBody(ERROR_CODES.databaseUnavailable, '数据库不可用，服务未就绪', id));

  const handle = async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('Cache-Control', 'private, no-store');
    if (!deps.db) return unavailable(reply, request.id);
    const { access, session } = request;
    if (!access?.memberId || !access.projectId || !session) {
      return reply.code(403).send(buildErrorBody(ERROR_CODES.forbidden, '无权查看项目团队', request.id));
    }
    const scope = scopeFromAccess(access);
    if (scope.kind !== 'project') {
      return reply.code(403).send(buildErrorBody(ERROR_CODES.forbidden, '无权查看项目团队', request.id));
    }
    const viewer = { memberId: access.memberId, userId: access.userId, sessionId: session.sessionId };
    try {
      if (request.method === 'GET' || request.method === 'HEAD') {
        return reply.send(await readProjectTeam(deps.db, scope, viewer));
      }
      const change = teamChange.safeParse(request.body);
      if (!change.success) throw new TeamError(400, '请检查团队信息');
      return reply.send(await updateProjectTeam(deps.db, scope, viewer, change.data));
    } catch (error) {
      if (error instanceof TeamError) {
        const code = error.status === 403 ? ERROR_CODES.forbidden
          : error.status === 409 ? ERROR_CODES.memberUpdateConflict : ERROR_CODES.invalidRequest;
        return reply.code(error.status).send(buildErrorBody(code, error.message, request.id));
      }
      if (!isDbUnavailableError(error)) throw error;
      deps.logger.warn({ requestId: request.id }, '项目团队查询失败');
      return unavailable(reply, request.id);
    }
  };

  const options = { config: { access: {
    permission: 'project.home.view', scope: 'project', projectParam: 'pid',
  } } } as const;
  app.get('/projects/:pid/team', options, handle);
  app.post('/projects/:pid/team', options, handle);
  app.patch('/projects/:pid/team', options, handle);
}
