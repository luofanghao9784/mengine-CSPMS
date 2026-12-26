/**
 * F-58 项目级「施工人员管理」接口。
 *
 * 人员来自人员资格审查记录首次提交时的同步结果；本接口只读列表、修改与批量删除。
 * 修改/删除的权限口径：有 `project.record.update_any` 可操作全部；否则需
 * `project.record.update_own` 且来源记录由本人创建。路由先按 update_own 放行，
 * 再由数据层按来源记录归属二次校验（与每日记录一致）。
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { DataError, DATA_ERROR_CODES } from '../data/errors.ts';
import {
  batchDeleteQualificationPersonnel,
  canModifyQualificationPersonnel,
  listQualificationPersonnel,
  updateQualificationPersonnel,
  type QualificationPersonnelActor,
  type QualificationPersonnelPatch,
  type QualificationPersonnelRecord,
} from '../data/qualification-personnel.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import { scopeFromAccess } from '../permissions/scope.ts';

const DATE_TEXT_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u;
const ID_CARD_PATTERN = /^([0-9]{15}|[0-9]{17}[0-9X])$/u;

function isCalendarDate(value: string): boolean {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const dateTextSchema = z
  .string()
  .trim()
  .refine(
    (value) => value.length === 0 || (DATE_TEXT_PATTERN.test(value) && isCalendarDate(value)),
    '日期须为 YYYY-MM-DD',
  );

const nullableText = (max: number) => z.string().trim().max(max).nullish();

// 空串按「未填写」处理；非空值须为 15 位数字或 17 位数字 + 数字/X，大小写不敏感，存大写。
const idCardSchema = z
  .string()
  .trim()
  .max(18)
  .transform((value) => value.toUpperCase())
  .refine(
    (value) => value.length === 0 || ID_CARD_PATTERN.test(value),
    '身份证号须为 15 位数字或 17 位数字加数字/X',
  );

const updateBodySchema = z
  .object({
    position: nullableText(500),
    name: z.string().trim().min(1).max(50).optional(),
    phone: nullableText(20),
    idCard: idCardSchema.nullish(),
    certName: nullableText(500),
    certNo: nullableText(50),
    validUntil: dateTextSchema.nullish(),
    handlingStatus: nullableText(500),
    leaveTime: dateTextSchema.nullish(),
  })
  .strict();

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(10),
});

const personnelIdParamSchema = z.object({ id: z.string().uuid() });
const batchDeleteBodySchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(100),
});

type UpdateBody = z.infer<typeof updateBodySchema>;

export interface QualificationPersonnelRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
}

interface RequestContext {
  readonly scope: ProjectScope;
  readonly actor: QualificationPersonnelActor;
}

function databaseUnavailable(reply: FastifyReply, requestId: string): void {
  reply
    .code(503)
    .type('application/json; charset=utf-8')
    .send(buildErrorBody(ERROR_CODES.databaseUnavailable, '数据库不可用，服务未就绪', requestId));
}

function sendError(
  reply: FastifyReply,
  requestId: string,
  status: number,
  code: ErrorCode,
  message: string,
): void {
  reply.code(status).type('application/json; charset=utf-8').send(buildErrorBody(code, message, requestId));
}

function personnelNotFound(reply: FastifyReply, requestId: string): void {
  sendError(reply, requestId, 404, ERROR_CODES.personnelNotFound, '施工人员不存在');
}

function parseOrReply<T>(
  schema: z.ZodType<T>,
  value: unknown,
  reply: FastifyReply,
  requestId: string,
): T | undefined {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '请求不合法');
    return undefined;
  }
  return parsed.data;
}

function requestContextOf(
  request: FastifyRequest,
  reply: FastifyReply,
): RequestContext | null {
  const access = request.access;
  if (access === undefined) {
    sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
    return null;
  }
  const scope = scopeFromAccess(access);
  if (scope.kind !== 'project') {
    sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
    return null;
  }
  return {
    scope,
    actor: { userId: access.userId, permissions: access.permissions },
  };
}

function normalized(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** 人员资格资格审查同步来的字段完整返回；内部成员可看完整电话与身份证号。 */
function present(record: QualificationPersonnelRecord, actor: QualificationPersonnelActor) {
  return {
    id: record.id,
    sourceRecordId: record.sourceRecordId,
    position: record.position,
    name: record.name,
    phone: record.phone,
    idCard: record.idCard,
    certName: record.certName,
    certNo: record.certNo,
    validUntil: record.validUntil,
    handlingStatus: record.handlingStatus,
    leaveTime: record.leaveTime,
    canEdit: canModifyQualificationPersonnel(record, actor),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function bodyToPatch(body: UpdateBody): QualificationPersonnelPatch {
  const patch: {
    position?: string | null;
    name?: string;
    phone?: string | null;
    idCard?: string | null;
    certName?: string | null;
    certNo?: string | null;
    validUntil?: string | null;
    handlingStatus?: string | null;
    leaveTime?: string | null;
  } = {};
  if (body.position !== undefined) patch.position = normalized(body.position);
  if (body.name !== undefined) patch.name = body.name;
  if (body.phone !== undefined) patch.phone = normalized(body.phone);
  if (body.idCard !== undefined) patch.idCard = normalized(body.idCard);
  if (body.certName !== undefined) patch.certName = normalized(body.certName);
  if (body.certNo !== undefined) patch.certNo = normalized(body.certNo);
  if (body.validUntil !== undefined) patch.validUntil = normalized(body.validUntil);
  if (body.handlingStatus !== undefined) patch.handlingStatus = normalized(body.handlingStatus);
  if (body.leaveTime !== undefined) patch.leaveTime = normalized(body.leaveTime);
  return patch;
}

function handleKnownError(error: unknown, reply: FastifyReply, requestId: string): boolean {
  if (!(error instanceof DataError)) {
    return false;
  }
  if (error.code === DATA_ERROR_CODES.personnelNotFound) {
    personnelNotFound(reply, requestId);
    return true;
  }
  if (error.code === DATA_ERROR_CODES.projectNotWritable) {
    sendError(reply, requestId, 409, ERROR_CODES.projectNotWritable, error.message);
    return true;
  }
  if (error.code === DATA_ERROR_CODES.permissionDenied) {
    sendError(reply, requestId, 403, ERROR_CODES.forbidden, '无权操作该人员');
    return true;
  }
  return false;
}

export function registerQualificationPersonnelRoutes(
  app: FastifyInstance,
  deps: QualificationPersonnelRoutesDeps,
): void {
  async function runWithDb<T>(
    request: FastifyRequest,
    reply: FastifyReply,
    fn: (db: Db) => Promise<T>,
  ): Promise<T | undefined> {
    if (deps.db === null) {
      databaseUnavailable(reply, request.id);
      return undefined;
    }
    try {
      return await fn(deps.db);
    } catch (error) {
      if (isDbUnavailableError(error)) {
        deps.logger.warn(
          { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
          'database query failed',
        );
        databaseUnavailable(reply, request.id);
        return undefined;
      }
      if (handleKnownError(error, reply, request.id)) {
        return undefined;
      }
      throw error;
    }
  }

  app.get(
    '/projects/:pid/qualification-personnel',
    { config: { access: { permission: 'project.record.view', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const query = parseOrReply(listQuerySchema, request.query, reply, request.id);
      if (query === undefined) return;
      const context = requestContextOf(request, reply);
      if (context === null) return;

      const result = await runWithDb(request, reply, async (db) =>
        listQualificationPersonnel(db, context.scope, query, context.actor.userId));
      if (result === undefined) return;

      reply.type('application/json; charset=utf-8').send({
        items: result.items.map((item) => present(item, context.actor)),
        total: result.total,
        page: query.page,
        pageSize: query.pageSize,
      });
    },
  );

  app.patch(
    '/projects/:pid/qualification-personnel/:id',
    { config: { access: { permission: 'project.record.update_own', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const params = parseOrReply(personnelIdParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const body = parseOrReply(updateBodySchema, request.body, reply, request.id);
      if (body === undefined) return;
      const context = requestContextOf(request, reply);
      if (context === null) return;

      const record = await runWithDb(request, reply, async (db) =>
        updateQualificationPersonnel(db, context.scope, params.id, bodyToPatch(body), context.actor));
      if (record === undefined) return;

      reply.type('application/json; charset=utf-8').send(present(record, context.actor));
    },
  );

  app.post(
    '/projects/:pid/qualification-personnel/batch-delete',
    { config: { access: { permission: 'project.record.update_own', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const body = parseOrReply(batchDeleteBodySchema, request.body, reply, request.id);
      if (body === undefined) return;
      const context = requestContextOf(request, reply);
      if (context === null) return;

      const deleted = await runWithDb(request, reply, async (db) =>
        batchDeleteQualificationPersonnel(db, context.scope, body.ids, context.actor));
      if (deleted === undefined) return;

      reply.type('application/json; charset=utf-8').send({ deleted });
    },
  );
}