import { formattingSchema } from '../data/formatting.ts';
import { RECORD_ATTACHMENT_MAX_FILES, RecordAttachmentError } from '../data/record-attachments.ts';
/**
 * F-57 监理月报接口（项目级）。
 *
 * 查看用 `project.record.view`，新增用 `project.record.create`；
 * 修改与删除沿用周报口径：入口声明 `project.record.update_own`，
 * 他人/已提交/已退回的记录由业务层按 `update_any` 再校验。
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import {
  MONTHLY_REPORT_ERROR_CODES,
  MONTHLY_REPORT_REQUIRED_TEXT_KEYS,
  MONTHLY_REPORT_STATUSES,
  MonthlyReportError,
  createMonthlyReport,
  deleteMonthlyReports,
  findMonthlyReportById,
  listMonthlyReports,
  updateMonthlyReport,
  type MonthlyReportRecord,
  type MonthlyReportTextFields,
} from '../data/monthly-reports.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import { scopeFromAccess } from '../permissions/scope.ts';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

function isCalendarDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const dateSchema = z
  .string()
  .regex(DATE_PATTERN, '日期格式应为 YYYY-MM-DD')
  .refine(isCalendarDate, '日期不存在');

const textSchema = z.string().trim().max(2000).nullish();

const periodicFieldsSchema = z.object({
  periodProgress: z.string().trim().max(2000).nullable().transform(normalizeText),
  periodQuality: z.string().trim().max(2000).nullable().transform(normalizeText),
  completedPayment: z.string().trim().max(2000).nullable().transform(normalizeText),
  paymentControl: z.string().trim().max(2000).nullable().transform(normalizeText),
  workStatistics: z.string().trim().max(2000).nullable().transform(normalizeText),
}).strict();

const createBodySchema = z
  .object({
    action: z.enum(['draft', 'submit']),
    periodicFields: periodicFieldsSchema.optional(),
    formatting: formattingSchema.optional(),
    fileSections: z.record(z.string().max(64), z.array(z.string().uuid().toLowerCase()).min(1).max(RECORD_ATTACHMENT_MAX_FILES)).optional(),
    fileIds: z.array(z.string().uuid()).max(RECORD_ATTACHMENT_MAX_FILES).optional(),
    periodStart: dateSchema,
    periodEnd: dateSchema,
    finishedProgress: textSchema,
    nextMonthPlanProgress: textSchema,
    progressComparison: textSchema,
    safetyManagementReview: textSchema,
    progressControlWork: textSchema,
    qualityControlWork: textSchema,
    safetySupervisionWork: textSchema,
    progressControlProblem: textSchema,
    qualityControlProblem: textSchema,
    safetyManagementProblem: textSchema,
    measurementPaymentProblem: textSchema,
    contractManagementProblem: textSchema,
    supervisionEmphasis: textSchema,
    internalManagementEmphasis: textSchema,
  })
  .strict();

const patchBodySchema = z
  .object({
    action: z.enum(['draft', 'submit']).optional(),
    periodicFields: periodicFieldsSchema.optional(),
    formatting: formattingSchema.optional(),
    fileSections: z.record(z.string().max(64), z.array(z.string().uuid().toLowerCase()).min(1).max(RECORD_ATTACHMENT_MAX_FILES)).optional(),
    fileIds: z.array(z.string().uuid()).max(RECORD_ATTACHMENT_MAX_FILES).optional(),
    periodStart: dateSchema.optional(),
    periodEnd: dateSchema.optional(),
    finishedProgress: textSchema,
    nextMonthPlanProgress: textSchema,
    progressComparison: textSchema,
    safetyManagementReview: textSchema,
    progressControlWork: textSchema,
    qualityControlWork: textSchema,
    safetySupervisionWork: textSchema,
    progressControlProblem: textSchema,
    qualityControlProblem: textSchema,
    safetyManagementProblem: textSchema,
    measurementPaymentProblem: textSchema,
    contractManagementProblem: textSchema,
    supervisionEmphasis: textSchema,
    internalManagementEmphasis: textSchema,
  })
  .strict();

const listQuerySchema = z
  .object({
    periodic: z.enum(['true', 'all']).optional(),
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    status: z.enum(MONTHLY_REPORT_STATUSES).optional(),
    view: z.enum(['reported', 'mineReturned']).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(10),
  })
  .refine((value) => value.from === undefined || value.to === undefined || value.from <= value.to, {
    message: '开始日期不得晚于结束日期',
  });

const batchDeleteBodySchema = z
  .object({
    ids: z
      .array(z.string().uuid())
      .min(1)
      .max(50)
      .refine((ids) => new Set(ids).size === ids.length, 'ids 不能重复'),
  })
  .strict();

const projectParamSchema = z.object({ pid: z.string().uuid() });
const reportParamSchema = z.object({ pid: z.string().uuid(), mid: z.string().uuid() });

export interface MonthlyReportRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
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
  reply
    .code(status)
    .type('application/json; charset=utf-8')
    .send(buildErrorBody(code, message, requestId));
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

function normalizeText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function textFieldsFrom(
  body: Partial<Record<keyof MonthlyReportTextFields, string | null | undefined>>,
): MonthlyReportTextFields {
  return {
    finishedProgress: normalizeText(body.finishedProgress),
    nextMonthPlanProgress: normalizeText(body.nextMonthPlanProgress),
    progressComparison: normalizeText(body.progressComparison),
    safetyManagementReview: normalizeText(body.safetyManagementReview),
    progressControlWork: normalizeText(body.progressControlWork),
    qualityControlWork: normalizeText(body.qualityControlWork),
    safetySupervisionWork: normalizeText(body.safetySupervisionWork),
    progressControlProblem: normalizeText(body.progressControlProblem),
    qualityControlProblem: normalizeText(body.qualityControlProblem),
    safetyManagementProblem: normalizeText(body.safetyManagementProblem),
    measurementPaymentProblem: normalizeText(body.measurementPaymentProblem),
    contractManagementProblem: normalizeText(body.contractManagementProblem),
    supervisionEmphasis: normalizeText(body.supervisionEmphasis),
    internalManagementEmphasis: normalizeText(body.internalManagementEmphasis),
  };
}

function textPatchFrom(
  body: Partial<Record<keyof MonthlyReportTextFields, string | null | undefined>>,
): Partial<MonthlyReportTextFields> {
  const patch: { -readonly [K in keyof MonthlyReportTextFields]?: string | null } = {};
  const keys = Object.keys(textFieldsFrom(body)) as (keyof MonthlyReportTextFields)[];
  for (const key of keys) {
    const value = body[key];
    if (value !== undefined) {
      patch[key] = normalizeText(value);
    }
  }
  return patch;
}

function missingRequiredFields(fields: MonthlyReportTextFields): readonly string[] {
  return MONTHLY_REPORT_REQUIRED_TEXT_KEYS.filter((key) => fields[key] === null);
}

function presentReport(report: MonthlyReportRecord, userId: string) {
  return { ...report, isOwn: report.createdByUserId === userId };
}

function handleMonthlyReportError(
  error: unknown,
  reply: FastifyReply,
  requestId: string,
): boolean {
  if (error instanceof RecordAttachmentError) {
    sendError(reply, requestId, 400, ERROR_CODES.recordAttachmentInvalid, error.message);
    return true;
  }
  if (!(error instanceof MonthlyReportError)) {
    return false;
  }
  switch (error.code) {
    case MONTHLY_REPORT_ERROR_CODES.projectNotFound:
      sendError(reply, requestId, 404, ERROR_CODES.projectNotFound, '项目不存在');
      return true;
    case MONTHLY_REPORT_ERROR_CODES.projectNotWritable:
      sendError(reply, requestId, 409, ERROR_CODES.projectNotWritable, '当前项目状态不允许填写报告');
      return true;
    case MONTHLY_REPORT_ERROR_CODES.notFound:
      sendError(reply, requestId, 404, ERROR_CODES.notFound, '报告不存在');
      return true;
    case MONTHLY_REPORT_ERROR_CODES.locked:
      sendError(reply, requestId, 409, ERROR_CODES.reportLocked, '报告已通过审批，不能修改');
      return true;
    case MONTHLY_REPORT_ERROR_CODES.statusConflict:
      sendError(
        reply,
        requestId,
        409,
        ERROR_CODES.reportStatusConflict,
        '已提交或已退回的报告不能改回暂存，请修改后保存',
      );
      return true;
    case MONTHLY_REPORT_ERROR_CODES.forbidden:
      sendError(reply, requestId, 403, ERROR_CODES.forbidden, '无权访问');
      return true;
    case MONTHLY_REPORT_ERROR_CODES.notDeletable:
      // 与周报同一错误码，保持删除规则口径一致。
      sendError(reply, requestId, 409, ERROR_CODES.weeklyReportNotDeletable, '只能删除暂存状态的报告');
      return true;
    case MONTHLY_REPORT_ERROR_CODES.periodExists:
      // 与周报同一错误码，保持「同项目同周期唯一」口径一致。
      sendError(reply, requestId, 409, ERROR_CODES.weeklyReportPeriodExists, '该项目在此开始日期已有同类报告');
      return true;
    case MONTHLY_REPORT_ERROR_CODES.requiredMissing:
    case MONTHLY_REPORT_ERROR_CODES.invalidFields:
    case MONTHLY_REPORT_ERROR_CODES.invalidPeriod:
      sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, error.message);
      return true;
    default:
      return false;
  }
}

function projectScopeOf(request: FastifyRequest) {
  if (request.access === undefined) {
    throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
  }
  const scope = scopeFromAccess(request.access);
  if (scope.kind !== 'project') {
    throw new Error('月报接口须在项目范围上下文执行');
  }
  return scope;
}

export function registerMonthlyReportRoutes(
  app: FastifyInstance,
  deps: MonthlyReportRoutesDeps,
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
      if (handleMonthlyReportError(error, reply, request.id)) {
        return undefined;
      }
      throw error;
    }
  }

  app.get(
    '/projects/:pid/monthly-reports',
    { config: { access: { permission: 'project.record.view', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      const query = parseOrReply(listQuerySchema, request.query, reply, request.id);
      if (params === undefined || query === undefined) {
        return;
      }

      const result = await runWithDb(request, reply, async (db) => {
        const scope = projectScopeOf(request);
        return listMonthlyReports(db, scope, {
          periodic: query.periodic === 'all' ? null : query.periodic === 'true',
          from: query.from,
          to: query.to,
          status: query.status,
          reported: query.view === 'reported',
          returnedTo: query.view === 'mineReturned' ? request.access?.userId : undefined,
          page: query.page,
          pageSize: query.pageSize,
        });
      });
      if (result === undefined) {
        return;
      }
      const userId = request.access?.userId ?? '';
      reply.type('application/json; charset=utf-8').send({
        items: result.items.map((item) => ({
          ...item,
          isOwn: item.createdByUserId === userId,
        })),
        total: result.total,
        page: query.page,
        pageSize: query.pageSize,
      });
    },
  );

  app.get(
    '/projects/:pid/monthly-reports/:mid',
    { config: { access: { permission: 'project.record.view', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const params = parseOrReply(reportParamSchema, request.params, reply, request.id);
      if (params === undefined) {
        return;
      }
      const result = await runWithDb(request, reply, async (db) => {
        const scope = projectScopeOf(request);
        return findMonthlyReportById(db, scope, params.mid);
      });
      if (result === undefined) {
        return;
      }
      if (result === null) {
        sendError(reply, request.id, 404, ERROR_CODES.notFound, '报告不存在');
        return;
      }
      reply
        .type('application/json; charset=utf-8')
        .send(presentReport(result, request.access?.userId ?? ''));
    },
  );

  app.post(
    '/projects/:pid/monthly-reports',
    { config: { access: { permission: 'project.record.create', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      const body = parseOrReply(createBodySchema, request.body, reply, request.id);
      if (params === undefined || body === undefined) {
        return;
      }
      const fields = textFieldsFrom(body);
      if (body.action === 'submit' && missingRequiredFields(fields).length > 0) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '保存时必须填写工程监理的工作重点');
        return;
      }
      const userId = request.access?.userId;
      if (userId === undefined) {
        throw new Error('缺少 request.access.userId：路由应声明权限并由守卫校验');
      }

      const created = await runWithDb(request, reply, async (db) => {
        const scope = projectScopeOf(request);
        return createMonthlyReport(db, scope, {
          periodicFields: body.periodicFields,
          formatting: body.formatting,
          fileIds: body.fileIds,
          fileSections: body.fileSections,
          periodStart: body.periodStart,
          periodEnd: body.periodEnd,
          status: body.action === 'submit' ? 'submitted' : 'draft',
          createdByUserId: userId,
          ...fields,
        });
      });
      if (created === undefined) {
        return;
      }
      reply
        .code(201)
        .type('application/json; charset=utf-8')
        .send(presentReport(created, userId));
    },
  );

  app.patch(
    '/projects/:pid/monthly-reports/:mid',
    {
      config: {
        // 本人修改用 update_own，他人/已提交的修改由业务层按 update_any 再校验。
        access: {
          permission: 'project.record.update_own',
          scope: 'project',
          projectParam: 'pid',
        },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(reportParamSchema, request.params, reply, request.id);
      const body = parseOrReply(patchBodySchema, request.body, reply, request.id);
      if (params === undefined || body === undefined) {
        return;
      }
      const access = request.access;
      if (access === undefined) {
        throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
      }

      const updated = await runWithDb(request, reply, async (db) => {
        const scope = projectScopeOf(request);
        return updateMonthlyReport(db, scope, params.mid, {
          periodicFields: body.periodicFields,
          formatting: body.formatting,
          fileIds: body.fileIds,
          fileSections: body.fileSections,
          periodStart: body.periodStart,
          periodEnd: body.periodEnd,
          action: body.action,
          textPatch: textPatchFrom(body),
          actor: { userId: access.userId, permissions: access.permissions },
        });
      });
      if (updated === undefined) {
        return;
      }
      reply
        .type('application/json; charset=utf-8')
        .send(presentReport(updated, access.userId));
    },
  );

  app.post(
    '/projects/:pid/monthly-reports/batch-delete',
    {
      config: {
        // 本人删除用 update_own，他人 draft 的删除由业务层按 update_any 再校验。
        access: {
          permission: 'project.record.update_own',
          scope: 'project',
          projectParam: 'pid',
        },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      const body = parseOrReply(batchDeleteBodySchema, request.body, reply, request.id);
      if (params === undefined || body === undefined) {
        return;
      }
      const access = request.access;
      if (access === undefined) {
        throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
      }

      const result = await runWithDb(request, reply, async (db) => {
        const scope = projectScopeOf(request);
        return deleteMonthlyReports(db, scope, body.ids, {
          userId: access.userId,
          permissions: access.permissions,
        });
      });
      if (result === undefined) {
        return;
      }
      reply.code(204).send();
    },
  );
}