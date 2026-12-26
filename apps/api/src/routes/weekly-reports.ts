import { formattingSchema } from '../data/formatting.ts';
import { RECORD_ATTACHMENT_MAX_FILES, RecordAttachmentError } from '../data/record-attachments.ts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import {
  WEEKLY_REPORT_ERROR_CODES,
  WEEKLY_REPORT_REQUIRED_TEXT_KEYS,
  WEEKLY_REPORT_STATUSES,
  WeeklyReportError,
  createWeeklyReport,
  deleteWeeklyReports,
  findWeeklyReportById,
  listWeeklyReports,
  updateWeeklyReport,
  type WeeklyReportRecord,
  type WeeklyReportTextFields,
} from '../data/weekly-reports.ts';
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

const createBodySchema = z
  .object({
    action: z.enum(['draft', 'submit']),
    formatting: formattingSchema.optional(),
    fileIds: z.array(z.string().uuid()).max(RECORD_ATTACHMENT_MAX_FILES).optional(),
    periodStart: dateSchema,
    periodEnd: dateSchema,
    progressCompleted: textSchema,
    progressNextWeek: textSchema,
    progressComparison: textSchema,
    constructionSafetyReview: textSchema,
    progressQualityControl: textSchema,
    safetySupervision: textSchema,
    issueProgress: textSchema,
    issueQuality: textSchema,
    issueSafety: textSchema,
    issuePayment: textSchema,
    issueContract: textSchema,
    supervisionFocus: textSchema,
    internalManagement: textSchema,
  })
  .strict();

const patchBodySchema = z
  .object({
    action: z.enum(['draft', 'submit']).optional(),
    formatting: formattingSchema.optional(),
    fileIds: z.array(z.string().uuid()).max(RECORD_ATTACHMENT_MAX_FILES).optional(),
    periodStart: dateSchema.optional(),
    periodEnd: dateSchema.optional(),
    progressCompleted: textSchema,
    progressNextWeek: textSchema,
    progressComparison: textSchema,
    constructionSafetyReview: textSchema,
    progressQualityControl: textSchema,
    safetySupervision: textSchema,
    issueProgress: textSchema,
    issueQuality: textSchema,
    issueSafety: textSchema,
    issuePayment: textSchema,
    issueContract: textSchema,
    supervisionFocus: textSchema,
    internalManagement: textSchema,
  })
  .strict();

const listQuerySchema = z
  .object({
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    status: z.enum(WEEKLY_REPORT_STATUSES).optional(),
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
const reportParamSchema = z.object({ pid: z.string().uuid(), wid: z.string().uuid() });

export interface WeeklyReportRoutesDeps {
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

function textFieldsFrom(body: {
  readonly progressCompleted?: string | null;
  readonly progressNextWeek?: string | null;
  readonly progressComparison?: string | null;
  readonly constructionSafetyReview?: string | null;
  readonly progressQualityControl?: string | null;
  readonly safetySupervision?: string | null;
  readonly issueProgress?: string | null;
  readonly issueQuality?: string | null;
  readonly issueSafety?: string | null;
  readonly issuePayment?: string | null;
  readonly issueContract?: string | null;
  readonly supervisionFocus?: string | null;
  readonly internalManagement?: string | null;
}): WeeklyReportTextFields {
  return {
    progressCompleted: normalizeText(body.progressCompleted),
    progressNextWeek: normalizeText(body.progressNextWeek),
    progressComparison: normalizeText(body.progressComparison),
    constructionSafetyReview: normalizeText(body.constructionSafetyReview),
    progressQualityControl: normalizeText(body.progressQualityControl),
    safetySupervision: normalizeText(body.safetySupervision),
    issueProgress: normalizeText(body.issueProgress),
    issueQuality: normalizeText(body.issueQuality),
    issueSafety: normalizeText(body.issueSafety),
    issuePayment: normalizeText(body.issuePayment),
    issueContract: normalizeText(body.issueContract),
    supervisionFocus: normalizeText(body.supervisionFocus),
    internalManagement: normalizeText(body.internalManagement),
  };
}

function textPatchFrom(
  body: Partial<Record<keyof WeeklyReportTextFields, string | null | undefined>>,
): Partial<WeeklyReportTextFields> {
  const patch: { -readonly [K in keyof WeeklyReportTextFields]?: string | null } = {};
  const keys = Object.keys(textFieldsFrom(body)) as (keyof WeeklyReportTextFields)[];
  for (const key of keys) {
    const value = body[key];
    if (value !== undefined) {
      patch[key] = normalizeText(value);
    }
  }
  return patch;
}

function missingRequiredFields(fields: WeeklyReportTextFields): readonly string[] {
  return WEEKLY_REPORT_REQUIRED_TEXT_KEYS.filter((key) => fields[key] === null);
}

function presentReport(report: WeeklyReportRecord, userId: string) {
  return { ...report, isOwn: report.createdByUserId === userId };
}

function handleWeeklyReportError(
  error: unknown,
  reply: FastifyReply,
  requestId: string,
): boolean {
  if (error instanceof RecordAttachmentError) {
    sendError(reply, requestId, 400, ERROR_CODES.recordAttachmentInvalid, error.message);
    return true;
  }
  if (!(error instanceof WeeklyReportError)) {
    return false;
  }
  switch (error.code) {
    case WEEKLY_REPORT_ERROR_CODES.projectNotFound:
      sendError(reply, requestId, 404, ERROR_CODES.projectNotFound, '项目不存在');
      return true;
    case WEEKLY_REPORT_ERROR_CODES.projectNotWritable:
      sendError(reply, requestId, 409, ERROR_CODES.projectNotWritable, '当前项目状态不允许填写周报');
      return true;
    case WEEKLY_REPORT_ERROR_CODES.notFound:
      sendError(reply, requestId, 404, ERROR_CODES.notFound, '周报不存在');
      return true;
    case WEEKLY_REPORT_ERROR_CODES.locked:
      sendError(reply, requestId, 409, ERROR_CODES.reportLocked, '周报已通过审批，不能修改');
      return true;
    case WEEKLY_REPORT_ERROR_CODES.statusConflict:
      sendError(
        reply,
        requestId,
        409,
        ERROR_CODES.reportStatusConflict,
        '已提交或已退回的周报不能改回暂存，请修改后保存',
      );
      return true;
    case WEEKLY_REPORT_ERROR_CODES.forbidden:
      sendError(reply, requestId, 403, ERROR_CODES.forbidden, '无权访问');
      return true;
    case WEEKLY_REPORT_ERROR_CODES.notDeletable:
      sendError(reply, requestId, 409, ERROR_CODES.weeklyReportNotDeletable, '只能删除暂存状态的周报');
      return true;
    case WEEKLY_REPORT_ERROR_CODES.periodExists:
      sendError(reply, requestId, 409, ERROR_CODES.weeklyReportPeriodExists, '同项目同周期已有周报');
      return true;
    case WEEKLY_REPORT_ERROR_CODES.requiredMissing:
    case WEEKLY_REPORT_ERROR_CODES.invalidPeriod:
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
    throw new Error('周报接口须在项目范围上下文执行');
  }
  return scope;
}

export function registerWeeklyReportRoutes(
  app: FastifyInstance,
  deps: WeeklyReportRoutesDeps,
): void {
  async function runWithDb<T>(
    request: FastifyRequest,
    reply: FastifyReply,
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
      if (handleWeeklyReportError(error, reply, request.id)) {
        return undefined;
      }
      throw error;
    }
  }

  app.get(
    '/projects/:pid/weekly-reports',
    { config: { access: { permission: 'project.record.view', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      const query = parseOrReply(listQuerySchema, request.query, reply, request.id);
      if (params === undefined || query === undefined) {
        return;
      }

      const result = await runWithDb(request, reply, async (db) => {
        const scope = projectScopeOf(request);
        return listWeeklyReports(db, scope, {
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
    '/projects/:pid/weekly-reports/:wid',
    { config: { access: { permission: 'project.record.view', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const params = parseOrReply(reportParamSchema, request.params, reply, request.id);
      if (params === undefined) {
        return;
      }
      const result = await runWithDb(request, reply, async (db) => {
        const scope = projectScopeOf(request);
        return findWeeklyReportById(db, scope, params.wid);
      });
      if (result === undefined) {
        return;
      }
      if (result === null) {
        sendError(reply, request.id, 404, ERROR_CODES.notFound, '周报不存在');
        return;
      }
      reply
        .type('application/json; charset=utf-8')
        .send(presentReport(result, request.access?.userId ?? ''));
    },
  );

  app.post(
    '/projects/:pid/weekly-reports',
    { config: { access: { permission: 'project.record.create', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      const body = parseOrReply(createBodySchema, request.body, reply, request.id);
      if (params === undefined || body === undefined) {
        return;
      }
      const fields = textFieldsFrom(body);
      if (body.action === 'submit' && missingRequiredFields(fields).length > 0) {
        sendError(
          reply,
          request.id,
          400,
          ERROR_CODES.invalidRequest,
          '保存时必须填写截止本周末完成形象进度、下周计划完成形象进度与工程监理的工作重点',
        );
        return;
      }
      const userId = request.access?.userId;
      if (userId === undefined) {
        throw new Error('缺少 request.access.userId：路由应声明权限并由守卫校验');
      }

      const created = await runWithDb(request, reply, async (db) => {
        const scope = projectScopeOf(request);
        return createWeeklyReport(db, scope, {
          formatting: body.formatting,
          fileIds: body.fileIds,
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
    '/projects/:pid/weekly-reports/:wid',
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
        return updateWeeklyReport(db, scope, params.wid, {
          formatting: body.formatting,
          fileIds: body.fileIds,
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
    '/projects/:pid/weekly-reports/batch-delete',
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
        return deleteWeeklyReports(db, scope, body.ids, {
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