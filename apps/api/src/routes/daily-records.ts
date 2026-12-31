import { createHash } from 'node:crypto';
import { formattingSchema } from '../data/formatting.ts';
/**
 * F-37 每日记录接口（项目级）。
 *
 * 修改或删除他人记录、修改本人待审批记录时，业务层还会校验 update_any。
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import {
  DAILY_RECORD_GROUP_CODES,
  DAILY_RECORD_STATUSES,
  buildDailyRecordSummary,
  disallowedDailyRecordTailItems,
  isDailyRecordSubType,
  parseDailyRecordContent,
  type DailyRecordTailWriteValues,
} from '../data/daily-records-catalog.ts';
import {
  DAILY_RECORD_WATERMARK_MAX_LENGTH,
  createDailyRecord,
  deleteDailyRecords,
  findDailyRecordById,
  findRecordRequest,
  RecordWriteConflict,
  listDailyRecords,
  dailyRecordOverview,
  updateDailyRecord,
} from '../data/daily-records.ts';
import {
  listHazardRecordOptions,
  listProjectContractorNames,
} from '../data/daily-record-hazard.ts';
import {
  listProjectUnitNames,
  type NoticeContactFormWriteInput,
} from '../data/notice-contact-forms.ts';
import { reportSource } from '../data/report-source.ts';
import { isValidWeeklyPeriod } from '../data/weekly-reports.ts';
import { isValidMonthlyPeriod } from '../data/monthly-reports.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { DataError, DATA_ERROR_CODES } from '../data/errors.ts';
import type { DailyRecordRecord } from '../data/daily-records.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import { scopeFromAccess } from '../permissions/scope.ts';
import { loadVoiceContext } from '../data/record-voice-context.ts';
import { checkRecordVoiceAccess } from '../data/record-voice.ts';
import { recordVoiceRequest, suggestRecord, VoiceError } from './record-voice.ts';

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

const actionSchema = z.enum(['draft', 'submit']);
const subTypeSchema = z.string().trim().min(1).max(50);

/** F-65 记录尾部水印；我方口径最多 100 字，空串按未填写落库。 */
const watermarkSchema = z
  .string()
  .refine(
    (value) => [...value].length <= DAILY_RECORD_WATERMARK_MAX_LENGTH,
    `水印内容最多 ${DAILY_RECORD_WATERMARK_MAX_LENGTH} 个字`,
  );

/** F-65 记录尾部「上传文件 / 上传图片」的 id 列表；具体上限在业务层按槽位校验。 */
const attachmentIdsSchema = z.array(z.string().uuid()).max(50);

/** F-71 表单专用上传：字段代码 → id 列表；字段与上限在业务层按子表单配置校验。 */
const formUploadsSchema = z.record(
  z.string().min(1).max(64),
  z.array(z.string().uuid()),
);

/**
 * F-56 公共尾部单据。选「是」时处理时间与事由必填（我方口径：立达必填规则未获取），
 * 其余字段可空，两个勾选框可为 false 但字段本身必须存在。
 */
const noticeContactFormBodySchema = z
  .object({
    processingTime: dateSchema,
    recipient: z.string().trim().max(500).nullable().optional(),
    cc: z.string().trim().max(500).nullable().optional(),
    formatting: formattingSchema.optional(),
    reason: z.string().trim().min(1).max(2000),
    content: z.string().trim().max(2000).nullable().optional(),
    archive: z.boolean(),
    isQuality: z.boolean(),
    isSafety: z.boolean(),
    // F-64：保存后该单据应有的全部图片 id；缺省表示不动图片。
    imageIds: z.array(z.string().uuid()).optional(),
  })
  .strict();

function toNoticeContactFormValues(
  value: z.infer<typeof noticeContactFormBodySchema> | null | undefined,
): NoticeContactFormWriteInput | null | undefined {
  if (value === null || value === undefined) return value;
  return {
    processingTime: value.processingTime,
    recipient: value.recipient ?? null,
    cc: value.cc ?? null,
    formatting: value.formatting,
    reason: value.reason,
    content: value.content ?? null,
    archive: value.archive,
    isQuality: value.isQuality,
    isSafety: value.isSafety,
    ...(value.imageIds === undefined ? {} : { imageIds: value.imageIds }),
  };
}

const reportSourceSchema = z.object({
  kind: z.enum(['weekly', 'monthly', 'periodic']),
  from: dateSchema,
  to: dateSchema,
}).strict();

const listQuerySchema = z
  .object({
    groupCode: z.enum(DAILY_RECORD_GROUP_CODES),
    subType: subTypeSchema.optional(),
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    status: z.enum(DAILY_RECORD_STATUSES).optional(),
    view: z.enum(['reported', 'mineReturned']).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(10),
  })
  .strict();

const overviewQuerySchema = listQuerySchema.extend({
  groupCode: z.enum(DAILY_RECORD_GROUP_CODES).optional(),
  view: z.enum(['reported', 'mineReturned', 'mineDraft', 'mine', 'acceptance']).optional(),
  q: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).max(1000000).default(1),
}).refine(
  (q) => !q.subType || (!!q.groupCode && isDailyRecordSubType(q.groupCode, q.subType)),
  '子类型不属于该分组',
).refine((q) => !q.from || !q.to || q.from <= q.to, '开始日期不能晚于结束日期');

const requestKeySchema = z.string().uuid();

const createBodySchema = z
  .object({
    groupCode: z.enum(DAILY_RECORD_GROUP_CODES),
    subType: subTypeSchema,
    recordDate: dateSchema,
    formatting: formattingSchema.optional(),
    content: z.unknown(),
    action: actionSchema,
    contactForm: noticeContactFormBodySchema.nullable().optional(),
    notice: noticeContactFormBodySchema.nullable().optional(),
    fileIds: attachmentIdsSchema.optional(),
    imageIds: z.array(z.string().uuid()).optional(),
    watermark: watermarkSchema.nullable().optional(),
    formUploads: formUploadsSchema.optional(),
  })
  .strict();

const updateBodySchema = z
  .object({
    expectedUpdatedAt: z.string().datetime().optional(),
    groupCode: z.enum(DAILY_RECORD_GROUP_CODES).optional(),
    subType: subTypeSchema.optional(),
    recordDate: dateSchema,
    formatting: formattingSchema.optional(),
    content: z.unknown(),
    action: actionSchema,
    contactForm: noticeContactFormBodySchema.nullable().optional(),
    notice: noticeContactFormBodySchema.nullable().optional(),
    fileIds: attachmentIdsSchema.optional(),
    imageIds: z.array(z.string().uuid()).optional(),
    watermark: watermarkSchema.nullable().optional(),
    formUploads: formUploadsSchema.optional(),
  })
  .strict();

const batchDeleteBodySchema = z
  .object({
    ids: z.array(z.string().uuid()).min(1).max(50),
  })
  .strict();

const recordIdParamSchema = z.object({ rid: z.string().uuid() });

export interface DailyRecordRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
  /** F-68 提交时归档尾部附件用的存储根目录。 */
  readonly fileStorageDir: string;
  readonly fileMaxBytes: number;
}

interface RequestScope {
  readonly scope: ProjectScope;
  readonly userId: string;
  readonly permissions: readonly string[];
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

function requestScopeOf(
  request: FastifyRequest,
  reply: FastifyReply,
): RequestScope | null {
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
  return { scope, userId: access.userId, permissions: access.permissions };
}

function handleKnownError(
  error: unknown,
  reply: FastifyReply,
  requestId: string,
): boolean {
  if (error instanceof RecordWriteConflict) {
    sendError(reply, requestId, 409, ERROR_CODES.recordStatusConflict, error.message);
    return true;
  }
  if (!(error instanceof DataError)) {
    return false;
  }
  switch (error.code) {
    case DATA_ERROR_CODES.recordNotFound:
      sendError(reply, requestId, 404, ERROR_CODES.recordNotFound, '每日记录不存在');
      return true;
    case DATA_ERROR_CODES.recordLocked:
      sendError(reply, requestId, 409, ERROR_CODES.recordLocked, error.message);
      return true;
    case DATA_ERROR_CODES.recordStatusConflict:
      sendError(
        reply,
        requestId,
        409,
        ERROR_CODES.recordStatusConflict,
        '已提交或已退回的记录不能改回暂存，请修改后重新保存',
      );
      return true;
    case DATA_ERROR_CODES.projectNotWritable:
      sendError(
        reply,
        requestId,
        409,
        ERROR_CODES.projectNotWritable,
        '当前项目状态不允许写入每日记录',
      );
      return true;
    case DATA_ERROR_CODES.projectNotFound:
      sendError(reply, requestId, 404, ERROR_CODES.projectNotFound, '项目不存在');
      return true;
    case DATA_ERROR_CODES.permissionDenied:
      sendError(reply, requestId, 403, ERROR_CODES.forbidden, '无权操作该记录');
      return true;
    case DATA_ERROR_CODES.hazardReferenceInvalid:
      sendError(
        reply,
        requestId,
        400,
        ERROR_CODES.hazardReferenceInvalid,
        '危大工程不存在或不属于当前项目',
      );
      return true;
    case DATA_ERROR_CODES.noticeAlreadyDecided:
      sendError(
        reply,
        requestId,
        409,
        ERROR_CODES.noticeAlreadyDecided,
        '单据已审批，不能修改或删除',
      );
      return true;
    case DATA_ERROR_CODES.noticeConflict:
      sendError(
        reply,
        requestId,
        409,
        ERROR_CODES.noticeConflict,
        '单据已被并发修改，请刷新后重试',
      );
      return true;
    case DATA_ERROR_CODES.recordAttachmentInvalid:
      sendError(
        reply,
        requestId,
        400,
        ERROR_CODES.recordAttachmentInvalid,
        error.message,
      );
      return true;
    case DATA_ERROR_CODES.recordAttachmentLimitExceeded:
      sendError(
        reply,
        requestId,
        400,
        ERROR_CODES.recordAttachmentLimitExceeded,
        error.message,
      );
      return true;
    case DATA_ERROR_CODES.recordFormUploadNotAllowed:
      sendError(
        reply,
        requestId,
        400,
        ERROR_CODES.recordFormUploadNotAllowed,
        error.message,
      );
      return true;
    case DATA_ERROR_CODES.watermarkTooLong:
      sendError(reply, requestId, 400, ERROR_CODES.recordWatermarkTooLong, error.message);
      return true;
    default:
      return false;
  }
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

/**
 * F-70 立达部分子表单没有某一项公共尾部；请求传了非空值就整笔拒绝，不落库。
 * null / 空数组 / 空串 / 缺省都放行，历史数据可原样保留或清空。
 */
function rejectDisallowedTail(
  reply: FastifyReply,
  requestId: string,
  groupCode: string,
  subType: string,
  body: DailyRecordTailWriteValues,
): boolean {
  const items = disallowedDailyRecordTailItems(groupCode, subType, body);
  if (items.length === 0) return false;
  sendError(
    reply,
    requestId,
    400,
    ERROR_CODES.recordTailItemNotAllowed,
    `该记录表单不支持：${items.join('、')}`,
  );
  return true;
}

/** 对外响应不返回 tenant_id / project_id；记录已按项目范围校验。 */
function presentDailyRecord(record: DailyRecordRecord) {
  return {
    id: record.id,
    groupCode: record.groupCode,
    subType: record.subType,
    recordDate: record.recordDate,
    projectName: record.projectName,
    formatting: record.formatting,
    content: record.content,
    summary: record.summary,
    status: record.status,
    hasApprovedForm: record.hasApprovedForm,
    pendingChange: record.pendingChange,
    createdByUserId: record.createdByUserId,
    createdByName: record.createdByName,
    createdByMe: record.createdByMe,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    submittedAt: record.submittedAt,
    decidedAt: record.decidedAt,
    decidedByUserId: record.decidedByUserId,
    returnReason: record.returnReason,
    contactForm: record.contactForm ?? null,
    notice: record.notice ?? null,
  };
}

/** F-65 详情/新增/编辑响应额外带上记录尾部文件、图片与水印；列表接口不返回。 */
function presentDailyRecordDetail(record: DailyRecordRecord) {
  return {
    ...presentDailyRecord(record),
    files: record.files ?? [],
    images: record.images ?? [],
    watermark: record.watermark ?? null,
    formUploads: record.formUploads ?? {},
  };
}

export function registerDailyRecordRoutes(
  app: FastifyInstance,
  deps: DailyRecordRoutesDeps,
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
      if (handleKnownError(error, reply, request.id)) {
        return undefined;
      }
      throw error;
    }
  }

  const activeVoiceUsers = new Set<string>();
  app.post(
    '/projects/:pid/daily-records/voice-fill',
    {
      bodyLimit: 3 * 1024 * 1024,
      config: { access: { permission: 'project.record.view', scope: 'project', projectParam: 'pid' } },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const context = requestScopeOf(request, reply);
      if (!context) return;
      const body = parseOrReply(recordVoiceRequest, request.body, reply, request.id);
      if (!body) return;
      const allowed = await runWithDb(request, reply, async db => {
        await checkRecordVoiceAccess(db, context.scope, context, body);
        return db;
      });
      if (!allowed || reply.raw.destroyed) return;
      if (activeVoiceUsers.has(context.userId) || activeVoiceUsers.size >= 8) {
        sendError(reply, request.id, 429, ERROR_CODES.invalidRequest, '正在处理其他录音，请稍后再试');
        return;
      }
      const controller = new AbortController();
      const cancel = () => controller.abort();
      activeVoiceUsers.add(context.userId);
      reply.raw.once('close', cancel);
      try {
        const result = await suggestRecord(body, controller.signal,
          text => loadVoiceContext(allowed, context.scope, context, text, deps.fileStorageDir));
        if (!reply.raw.destroyed) return reply.send(result);
      } catch (error) {
        if (!(error instanceof VoiceError)) throw error;
        if (!reply.raw.destroyed) sendError(reply, request.id, error.status,
          error.status >= 500 ? ERROR_CODES.internalError : ERROR_CODES.invalidRequest, error.message);
      } finally {
        reply.raw.off('close', cancel);
        activeVoiceUsers.delete(context.userId);
      }
    },
  );

  app.get(
    '/projects/:pid/records/report-source',
    { config: { access: { permission: 'project.record.view', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const query = parseOrReply(reportSourceSchema, request.query, reply, request.id);
      if (!query) return;
      const context = requestScopeOf(request, reply);
      if (!context) return;
      const validPeriod = query.kind === 'weekly' ? isValidWeeklyPeriod : isValidMonthlyPeriod;
      if (!validPeriod(query.from, query.to)) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest,
          query.kind === 'weekly' ? '周报周期应为 1 至 7 天' : '结束日期不能早于开始日期');
        return;
      }
      const result = await runWithDb(request, reply, (db) => reportSource(db, context.scope, query));
      if (result) reply.send(result);
    },
  );

  app.get(
    '/projects/:pid/records/overview',
    { config: { access: { permission: 'project.record.view', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const query = parseOrReply(overviewQuerySchema, request.query, reply, request.id);
      if (query === undefined) return;
      const context = requestScopeOf(request, reply);
      if (context === null) return;
      const result = await runWithDb(request, reply, async (db) =>
        dailyRecordOverview(db, context.scope, query, context.userId, context.permissions.includes('project.approval.view')));
      if (result === undefined) return;
      reply.send({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  app.get(
    '/projects/:pid/records',
    { config: { access: { permission: 'project.record.view', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const query = parseOrReply(listQuerySchema, request.query, reply, request.id);
      if (query === undefined) return;
      if (
        query.subType !== undefined
        && !isDailyRecordSubType(query.groupCode, query.subType)
      ) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '子类型不属于该分组');
        return;
      }
      if (query.from !== undefined && query.to !== undefined && query.from > query.to) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '开始日期不能晚于结束日期');
        return;
      }

      const context = requestScopeOf(request, reply);
      if (context === null) return;

      const result = await runWithDb(request, reply, async (db) =>
        listDailyRecords(
          db,
          context.scope,
          {
            groupCode: query.groupCode,
            subType: query.subType,
            from: query.from,
            to: query.to,
            status: query.status,
            view: query.view,
            page: query.page,
            pageSize: query.pageSize,
          },
          context.userId,
          context.permissions.includes('project.approval.view'),
        ));
      if (result === undefined) return;

      reply.type('application/json; charset=utf-8').send({
        items: result.items.map(presentDailyRecord),
        total: result.total,
        page: query.page,
        pageSize: query.pageSize,
      });
    },
  );

  app.get(
    '/projects/:pid/daily-records/hazard-options',
    { config: { access: { permission: 'project.record.create', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const context = requestScopeOf(request, reply);
      if (context === null) return;

      const result = await runWithDb(request, reply, async (db) =>
        listHazardRecordOptions(db, context.scope));
      if (result === undefined) return;

      reply.type('application/json; charset=utf-8').send({ items: result });
    },
  );

  app.get(
    '/projects/:pid/daily-records/contractor-options',
    { config: { access: { permission: 'project.record.create', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const context = requestScopeOf(request, reply);
      if (context === null) return;

      const result = await runWithDb(request, reply, async (db) =>
        listProjectContractorNames(db, context.scope));
      if (result === undefined) return;

      reply.type('application/json; charset=utf-8').send({ items: result });
    },
  );

  // F-56：工作联系单 / 通知单的「发文对象」「抄送单位」建议，取本项目全部参建单位。
  app.get(
    '/projects/:pid/daily-records/unit-options',
    { config: { access: { permission: 'project.record.create', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const context = requestScopeOf(request, reply);
      if (context === null) return;

      const result = await runWithDb(request, reply, async (db) =>
        listProjectUnitNames(db, context.scope));
      if (result === undefined) return;

      reply.type('application/json; charset=utf-8').send({ items: result });
    },
  );

  // 弱网超时后只允许填报人回查自己的请求，不暴露提交内容或摘要值。
  app.get(
    '/projects/:pid/records/by-request/:key',
    { config: { access: { permission: 'project.record.view', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const params = parseOrReply(z.object({ key: requestKeySchema }), request.params, reply, request.id);
      if (params === undefined) return;
      const context = requestScopeOf(request, reply);
      if (context === null) return;
      const found = await runWithDb(request, reply, async (db) =>
        findRecordRequest(db, context.scope, context.userId, params.key));
      if (found === undefined) return;
      reply.send({ id: found?.id ?? null });
    },
  );

  app.get(
    '/projects/:pid/records/:rid',
    { config: { access: { permission: 'project.record.view', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const params = parseOrReply(recordIdParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const context = requestScopeOf(request, reply);
      if (context === null) return;

      const record = await runWithDb(request, reply, async (db) =>
        findDailyRecordById(db, context.scope, params.rid, context.userId, context.permissions.includes('project.approval.view')));
      if (record === undefined) return;
      if (record === null) {
        sendError(reply, request.id, 404, ERROR_CODES.recordNotFound, '每日记录不存在');
        return;
      }

      const canReviewVoid = context.permissions.includes('project.approval.decide')
        && context.permissions.includes('project.approval.view');
      reply.type('application/json; charset=utf-8').send({
        ...presentDailyRecordDetail(record),
        ...(canReviewVoid && record.voidApplication ? { voidApplication: record.voidApplication } : {}),
      });
    },
  );

  app.post(
    '/projects/:pid/records',
    { config: { access: { permission: 'project.record.create', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const key = request.headers['idempotency-key'];
      if (key !== undefined && !requestKeySchema.safeParse(key).success) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '新增请求号无效');
        return;
      }
      const body = parseOrReply(createBodySchema, request.body, reply, request.id);
      if (body === undefined) return;
      if (!isDailyRecordSubType(body.groupCode, body.subType)) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '未知的分组或子类型');
        return;
      }
      const parsed = parseDailyRecordContent(body.groupCode, body.subType, body.content);
      if (!parsed.ok) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '填写内容不合法');
        return;
      }
      if (rejectDisallowedTail(reply, request.id, body.groupCode, body.subType, body)) {
        return;
      }

      const context = requestScopeOf(request, reply);
      if (context === null) return;

      const record = await runWithDb(request, reply, async (db) =>
        createDailyRecord(db, context.scope, {
          createRequest: typeof key === 'string'
            ? { id: key, hash: createHash('sha256').update(JSON.stringify(body)).digest('hex') }
            : undefined,
          groupCode: body.groupCode,
          subType: body.subType,
          recordDate: body.recordDate,
          formatting: body.formatting,
          content: parsed.content,
          summary: buildDailyRecordSummary(body.groupCode, body.subType, parsed.content),
          status: body.action === 'draft' ? 'draft' : 'submitted',
          createdByUserId: context.userId,
          actorPermissions: context.permissions,
          fileMaxBytes: deps.fileMaxBytes,
          contactForm: toNoticeContactFormValues(body.contactForm),
          notice: toNoticeContactFormValues(body.notice),
          ...(body.fileIds === undefined ? {} : { fileIds: body.fileIds }),
          ...(body.imageIds === undefined ? {} : { imageIds: body.imageIds }),
          ...(body.watermark === undefined ? {} : { watermark: body.watermark }),
          ...(body.formUploads === undefined ? {} : { formUploads: body.formUploads }),
          recordTailArchive: { storageDir: deps.fileStorageDir },
        }));
      if (record === undefined) return;

      reply.code(201).type('application/json; charset=utf-8').send(presentDailyRecordDetail(record));
    },
  );

  async function updateRecord(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const params = parseOrReply(recordIdParamSchema, request.params, reply, request.id);
    if (params === undefined) return;
    const body = parseOrReply(updateBodySchema, request.body, reply, request.id);
    if (body === undefined) return;
    const context = requestScopeOf(request, reply);
    if (context === null) return;

    if (request.method === 'POST' && !body.expectedUpdatedAt) {
      sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请先读取最新记录');
      return;
    }
    const existing = await runWithDb(request, reply, async (db) =>
      findDailyRecordById(db, context.scope, params.rid, context.userId, context.permissions.includes('project.approval.view')));
    if (existing === undefined) return;
    if (existing === null) {
      sendError(reply, request.id, 404, ERROR_CODES.recordNotFound, '每日记录不存在');
      return;
    }

    const groupCode = body.groupCode ?? existing.groupCode;
    const subType = body.subType ?? existing.subType;
    if (groupCode !== existing.groupCode || subType !== existing.subType) {
      sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '分组与子类型不可修改');
      return;
    }
    if (rejectDisallowedTail(reply, request.id, groupCode, subType, body)) {
      return;
    }
    const parsed = parseDailyRecordContent(groupCode, subType, body.content);
    if (!parsed.ok) {
      sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '填写内容不合法');
      return;
    }

    const record = await runWithDb(request, reply, async (db) =>
      updateDailyRecord(db, context.scope, params.rid, {
        expectedUpdatedAt: body.expectedUpdatedAt,
        recordDate: body.recordDate,
        formatting: body.formatting,
        content: parsed.content,
        summary: buildDailyRecordSummary(groupCode, subType, parsed.content),
        action: body.action,
        actorUserId: context.userId,
        actorPermissions: context.permissions,
        fileMaxBytes: deps.fileMaxBytes,
        contactForm: toNoticeContactFormValues(body.contactForm),
        notice: toNoticeContactFormValues(body.notice),
        ...(body.fileIds === undefined ? {} : { fileIds: body.fileIds }),
        ...(body.imageIds === undefined ? {} : { imageIds: body.imageIds }),
        ...(body.watermark === undefined ? {} : { watermark: body.watermark }),
        ...(body.formUploads === undefined ? {} : { formUploads: body.formUploads }),
        recordTailArchive: { storageDir: deps.fileStorageDir },
      }));
    if (record === undefined) return;

    reply.type('application/json; charset=utf-8').send(presentDailyRecordDetail(record));
  }

  const updateAccess = {
    config: { access: { permission: 'project.record.update_own', scope: 'project', projectParam: 'pid' } },
  } as const;
  app.patch('/projects/:pid/records/:rid', updateAccess, updateRecord);
  app.post('/projects/:pid/records/:rid/update', updateAccess, updateRecord);

  app.post(
    '/projects/:pid/records/batch-delete',
    { config: { access: { permission: 'project.record.update_own', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const body = parseOrReply(batchDeleteBodySchema, request.body, reply, request.id);
      if (body === undefined) return;
      const context = requestScopeOf(request, reply);
      if (context === null) return;

      const result = await runWithDb(request, reply, async (db) => {
        await deleteDailyRecords(db, context.scope, {
          ids: body.ids,
          actorUserId: context.userId,
          actorPermissions: context.permissions,
        });
        return true;
      });
      if (result === undefined) return;

      reply.code(204).send();
    },
  );
}
