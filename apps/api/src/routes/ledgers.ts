/**
 * F-45 台账查询接口（项目级，权限 `project.ledger.view`）。
 *
 * 汇总明细从每日记录实时查询，不复制业务数据；台账目录里的文件继续走
 * F-44 的 `GET /projects/:pid/archive/files?folder=ledger.<code>`，本文件不另写文件接口。
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import { archiveViewer, ARCHIVE_VISIBILITY, ArchiveFileError, ARCHIVE_FILE_ERROR_CODES } from '../data/archive-files.ts';
import { decidePaymentChange, listPaymentChanges, changeWorkbook, requestPaymentChange } from '../data/payment-changes.ts';
import { lockWritableProject } from '../data/daily-records.ts';
import { formattingSchema } from '../data/formatting.ts';
import { DataError, DATA_ERROR_CODES } from '../data/errors.ts';
import { sourceRows, requestSourceChange } from '../data/ledger-change-sources.ts';
import { batchContentDisposition } from '../files/archive-batch.ts';
import { KNOWLEDGE_EXTENSION_MIME } from '../files/file-types.ts';
import type { OfficePreviews } from '../files/office-preview.ts';
import { FileTooLargeError } from '../files/storage.ts';
import { LedgerImageError } from '../files/ledger-images.ts';
import { LedgerCapacityError } from '../files/ledger-workbook.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import {
  LEDGER_RECORD_STATUSES,
  LEDGER_VIEW_PERMISSION,
  findLedgerDefinition,
  listLedgerPhotos,
  listLedgerRecords,
  listLedgerSummaries,
  recordLedgerExport,
  type LedgerDefinition,
  type LedgerRecord,
  type LedgerSummary,
} from '../data/ledgers.ts';
import { listNoticeLedgerRows } from '../data/ledger-notices.ts';
import { listNonconformityLedgerRows } from '../data/ledger-nonconformity.ts';
import { listPersonnelLedgerRows } from '../data/ledger-personnel.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import type { ProjectScope } from '../permissions/scope.ts';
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

const projectParamSchema = z.object({ pid: z.string().uuid() });
const ledgerParamSchema = z.object({
  pid: z.string().uuid(),
  code: z.string().trim().min(1).max(64),
});

const templateQuerySchema = z.object({ preview: z.literal('1').optional() });
const archiveBodySchema = z.object({
  subType: z.string().trim().min(1).max(50).optional(),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
}).strict().refine((data) => !data.from || !data.to || data.from <= data.to);

const recordsQuerySchema = z
  .object({
    subType: z.string().trim().min(1).max(50).optional(),
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    status: z.enum(LEDGER_RECORD_STATUSES).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(200).default(20),
  })
  .strict()
  .refine((value) => value.from === undefined || value.to === undefined || value.from <= value.to, {
    message: '开始日期不得晚于结束日期',
  });

export interface LedgerRoutesDeps {
  readonly previews: OfficePreviews;
  readonly fileStorageDir: string;
  readonly fileMaxBytes: number;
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

function projectScopeOf(request: FastifyRequest): ProjectScope {
  if (request.access === undefined) {
    throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
  }
  const scope = scopeFromAccess(request.access);
  if (scope.kind !== 'project') {
    throw new Error('台账接口须在项目范围上下文执行');
  }
  return scope;
}

function canSeeInternal(request: FastifyRequest): boolean {
  return request.access?.permissions.includes(ARCHIVE_VISIBILITY.internalPermission) ?? false;
}

function presentSummary(summary: LedgerSummary) {
  return {
    code: summary.code,
    name: summary.name,
    folderCode: summary.folderCode,
    source: summary.source,
    ...(summary.pendingReason === undefined ? {} : { pendingReason: summary.pendingReason }),
    ...(summary.groupCode === undefined ? {} : { groupCode: summary.groupCode }),
    subTypes: summary.subTypes,
    recordCount: summary.recordCount,
    approvedCount: summary.approvedCount,
    fileCount: summary.fileCount,
    latestUpdatedAt: summary.latestUpdatedAt,
    downloadCount: summary.downloadCount,
  };
}

function presentRecord(record: LedgerRecord) {
  return {
    id: record.id,
    groupCode: record.groupCode,
    subType: record.subType,
    recordDate: record.recordDate,
    content: record.content,
    contractName: record.contractName,
    summary: record.summary,
    status: record.status,
    createdByName: record.createdByName,
    submittedAt: record.submittedAt,
    decidedAt: record.decidedAt,
  };
}

/** 未收录代码 404；文件类或汇总待接入的台账查询明细/导出 400。 */
function resolveRecordsDefinition(
  code: string,
  reply: FastifyReply,
  requestId: string,
): LedgerDefinition | undefined {
  const definition = findLedgerDefinition(code);
  if (definition === undefined) {
    sendError(reply, requestId, 404, ERROR_CODES.ledgerNotFound, '台账不存在');
    return undefined;
  }
  if (definition.source.kind === 'files' || definition.source.kind === 'pending') {
    sendError(reply, requestId, 400, ERROR_CODES.ledgerNoRecords, '该台账没有每日记录汇总');
    return undefined;
  }
  return definition;
}

export function registerLedgerRoutes(app: FastifyInstance, deps: LedgerRoutesDeps): void {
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
      if (error instanceof DataError) {
        if (error.code === DATA_ERROR_CODES.permissionDenied) sendError(reply, request.id, 403, ERROR_CODES.forbidden, error.message);
        else if (error.code === DATA_ERROR_CODES.recordNotFound) sendError(reply, request.id, 404, ERROR_CODES.recordNotFound, error.message);
        else if (error.code === DATA_ERROR_CODES.projectNotWritable) sendError(reply, request.id, 409, ERROR_CODES.projectNotWritable, error.message);
        else sendError(reply, request.id, 409, ERROR_CODES.recordLocked, error.message);
        return undefined;
      }
      if (error instanceof FileTooLargeError) {
        sendError(reply, request.id, 413, ERROR_CODES.fileTooLarge, '台账文件超过大小上限，请缩小日期范围后重试');
        return undefined;
      }
      if (error instanceof LedgerImageError) {
        sendError(reply, request.id, 422, ERROR_CODES.invalidRequest, error.message);
        return undefined;
      }
      if (error instanceof LedgerCapacityError) {
        sendError(reply, request.id, 422, ERROR_CODES.invalidRequest, '明细及附件超过工作表行数上限，请分段归档');
        return undefined;
      }
      if (error instanceof ArchiveFileError && error.code === ARCHIVE_FILE_ERROR_CODES.projectNotWritable) {
        sendError(reply, request.id, 409, ERROR_CODES.projectNotWritable, '当前项目状态不允许归档');
        return undefined;
      }
      throw error;
    }
  }

  const readChanges = { permission: 'project.record.view', scope: 'project', projectParam: 'pid' } as const;
  const correctionPath = '/projects/:pid/payment-changes';
  app.get(correctionPath, { config: { access: readChanges } }, async (request, reply) => {
    if (!parseOrReply(projectParamSchema, request.params, reply, request.id)) return;
    const access = request.access!;
    const result = await runWithDb(request, reply, db => listPaymentChanges(db, projectScopeOf(request),
      access.userId, access.permissions.includes('project.approval.decide')));
    if (result) reply.header('Cache-Control', 'private, no-store').send(result);
  });

  const sourcePath = correctionPath + '/sources';
  const sourceQuery = z.object({ code: z.string().min(1).max(64) }).strict();
  const sourceInput = sourceQuery.extend({
    id: z.string().uuid(), updatedAt: z.string().datetime(), reason: z.string().trim().min(1).max(500),
    content: z.record(z.string(),z.string()).nullable(),
  });
  const writeSource = { ...readChanges,permission:'project.record.update_own' } as const;
  function sourceAllowed(request: FastifyRequest) {
    const permissions = request.access!.permissions;
    return canSeeInternal(request) && permissions.includes(LEDGER_VIEW_PERMISSION)
      && permissions.includes(ARCHIVE_VISIBILITY.viewPermission);
  }
  app.get(sourcePath, {config:{access:writeSource}}, async (request,reply) => {
    const query = parseOrReply(sourceQuery.extend({ id: z.string().uuid().optional() }),request.query,reply,request.id);
    if (!query) return;
    if (!sourceAllowed(request)) return sendError(reply,request.id,403,ERROR_CODES.forbidden,'无权读取台账来源');
    const access = request.access!;
    const items = await runWithDb(request,reply,db => sourceRows(db,projectScopeOf(request),access.userId,
      access.permissions.includes('project.approval.decide'),query.code,query.id));
    if (items) reply.header('Cache-Control','private, no-store').send({items});
  });
  app.post(sourcePath, {config:{access:writeSource}}, async (request,reply) => {
    const input = parseOrReply(sourceInput,request.body,reply,request.id);
    if (!input) return;
    if (!sourceAllowed(request)) return sendError(reply,request.id,403,ERROR_CODES.forbidden,'无权修改台账来源');
    const access = request.access!;
    const result = await runWithDb(request,reply,db => requestSourceChange(db,projectScopeOf(request),access.userId,
      access.permissions.includes('project.approval.decide'),input));
    if (result) reply.code(201).send(result);
  });

  const proposal = z.object({
    recordDate: dateSchema,
    content: z.record(z.string(), z.unknown()),
    formatting: formattingSchema.optional(),
    fileIds: z.array(z.string().uuid()).max(3).optional(),
    formUploads: z.record(z.string(),z.array(z.string().uuid())).optional(),
    imageIds: z.array(z.string().uuid()).optional(),
  }).strict();
  const requestSchema = z.object({
    recordId: z.string().uuid(), updatedAt: z.string().datetime(),
    reason: z.string().trim().min(1).max(500), proposed: proposal.nullable(),
  }).strict();
  app.post(correctionPath, { config: { access: { ...readChanges, permission: 'project.record.update_own' } } },
    async (request, reply) => {
      if (!parseOrReply(projectParamSchema, request.params, reply, request.id)) return;
      const body = parseOrReply(requestSchema, request.body, reply, request.id);
      if (!body) return;
      const access = request.access!;
      const result = await runWithDb(request, reply, db => requestPaymentChange(db, projectScopeOf(request),
        access.userId, access.permissions.includes('project.approval.decide'), body));
      if (result) reply.code(201).send(result);
    });

  const decisionSchema = z.object({
    id: z.string().uuid(), approve: z.boolean(), note: z.string().trim().max(500),
  }).strict().refine(body => body.approve || body.note.length > 0);
  app.post(correctionPath + '/decision', { config: { access: { ...readChanges, permission: 'project.approval.decide' } } },
    async (request, reply) => {
      if (!parseOrReply(projectParamSchema, request.params, reply, request.id)) return;
      const body = parseOrReply(decisionSchema, request.body, reply, request.id);
      if (!body) return;
      const result = await runWithDb(request, reply, db => decidePaymentChange(db, projectScopeOf(request), deps,
        request.access!.userId, body.id, body.approve, body.note));
      if (result) {
        await Promise.all(result.map(file => deps.previews.prepare(file)));
        reply.send({ generated: result.length });
      }
    });

  app.get(
    '/projects/:pid/ledgers',
    {
      config: {
        access: { permission: LEDGER_VIEW_PERMISSION, scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      if (params === undefined) return;

      const summaries = await runWithDb(request, reply, async (db) =>
        listLedgerSummaries(db, projectScopeOf(request), archiveViewer(request.access), request.access!),
      );
      if (summaries === undefined) return;

      reply.type('application/json; charset=utf-8').send({ items: summaries.map(presentSummary) });
    },
  );

  // 只使用已登记的台账代码定位空白模板，下载不计入业务数据导出量。
  app.get(
    '/projects/:pid/ledgers/:code/template',
    {
      config: {
        access: { permission: LEDGER_VIEW_PERMISSION, scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(ledgerParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const definition = findLedgerDefinition(params.code);
      if (!definition) {
        sendError(reply, request.id, 404, ERROR_CODES.ledgerNotFound, '台账不存在');
        return;
      }
      const query = parseOrReply(templateQuerySchema, request.query, reply, request.id);
      if (!query) return;
      const file = new URL(`../../templates/ledgers/${definition.code}.xlsx`, import.meta.url);
      const bytes = await readFile(file);
      if (query.preview) {
        const template = {
          storageKey: 'ledger-template/' + definition.code,
          extension: 'xlsx',
          sha256: createHash('sha256').update(bytes).digest('hex'),
          templateBytes: bytes,
        };
        await deps.previews.send(reply, template, async () => template);
        return;
      }
      const name = definition.name.replaceAll('/', '、') + '（空白模板）.xlsx';
      reply
        .type(KNOWLEDGE_EXTENSION_MIME.xlsx)
        .header('Content-Disposition', batchContentDisposition(name, `${definition.code}.xlsx`))
        .header('Cache-Control', 'private, no-store')
        .send(bytes);
    },
  );

  app.get(
    '/projects/:pid/ledgers/:code/records',
    {
      config: {
        access: { permission: LEDGER_VIEW_PERMISSION, scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(ledgerParamSchema, request.params, reply, request.id);
      const query = parseOrReply(recordsQuerySchema, request.query, reply, request.id);
      if (params === undefined || query === undefined) return;

      const definition = resolveRecordsDefinition(params.code, reply, request.id);
      if (definition === undefined) return;
      const source = definition.source;
      const access = request.access!;
      const canApply = access.permissions.includes('project.record.view')
        && access.permissions.includes('project.record.update_own');
      const canChange = (author: string | null) => canApply
        && (author === access.userId || access.permissions.includes('project.approval.decide'));
      if (source.kind === 'records') {
        if (query.subType !== undefined && !source.subTypes.includes(query.subType)) {
          sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '子类型不属于该台账来源');
          return;
        }

        const result = await runWithDb(request, reply, async (db) => {
          const scope = projectScopeOf(request);
          const records = await listLedgerRecords(db, scope, source, {
            includeContractName: canSeeInternal(request) && request.access?.permissions.includes(ARCHIVE_VISIBILITY.viewPermission) === true,
            subType: query.subType,
            from: query.from,
            to: query.to,
            status: query.status,
            page: query.page,
            pageSize: query.pageSize,
          }, access);
          const photos = await listLedgerPhotos(db, scope, records.items.map(item => item.id), access.permissions);
          return { ...records, photos };
        });
        if (result === undefined) return;

        reply.type('application/json; charset=utf-8').send({
          items: result.items.map(record => ({
            ...presentRecord(record),
            photos: result.photos.get(record.id),
            ...(definition.code !== 'weather' && record.status === 'approved' && canChange(record.createdByUserId)
              ? { canChange: true } : {}),
          })),
          total: result.total,
          page: query.page,
          pageSize: query.pageSize,
        });
        return;
      }

      // F-62 表格型台账没有子类型与状态筛选（前端隐藏）；日期筛选按签发日期/报审时间。
      if (query.subType !== undefined) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '该台账没有子类型');
        return;
      }
      const filter = {
        from: query.from,
        to: query.to,
        page: query.page,
        pageSize: query.pageSize,
      };
      const result = await runWithDb(request, reply, async (db) =>
        source.kind === 'notices'
          ? listNoticeLedgerRows(db, projectScopeOf(request), source, filter)
          : source.kind === 'reminder_events'
            ? listNonconformityLedgerRows(db, projectScopeOf(request), filter)
            : listPersonnelLedgerRows(db, projectScopeOf(request), filter, canSeeInternal(request)),
      );
      if (result === undefined) return;

      reply.type('application/json; charset=utf-8').send({
        columns: result.columns,
        rows: result.rows,
        ...(canApply && (source.kind === 'reminder_events' || sourceAllowed(request))
          ? { changeIds: result.changeTargets.map(target => canChange(target.author) ? target.id : null) }
          : {}),
        total: result.total,
        page: query.page,
        pageSize: query.pageSize,
        projectName: result.projectName,
      });
    },
  );

  app.post(
    '/projects/:pid/ledgers/:code/archive',
    {
      config: {
        access: { permission: ARCHIVE_VISIBILITY.uploadPermission, scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(ledgerParamSchema, request.params, reply, request.id);
      const filter = parseOrReply(archiveBodySchema, request.body, reply, request.id);
      if (!params || !filter) return;
      const access = request.access;
      if (!access?.permissions.includes(LEDGER_VIEW_PERMISSION) || !canSeeInternal(request)
        || !access.permissions.includes(ARCHIVE_VISIBILITY.viewPermission)) {
        sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权归档台账');
        return;
      }
      const definition = findLedgerDefinition(params.code);
      if (!definition) {
        sendError(reply, request.id, 404, ERROR_CODES.ledgerNotFound, '台账不存在');
        return;
      }
      const subtype = definition.subTypes.find((item) => item.code === filter.subType);
      if (definition.source.kind === 'records' ? !subtype : filter.subType !== undefined) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请选择该台账对应的子类型');
        return;
      }
      const scope = projectScopeOf(request);
      const file = await runWithDb(request, reply, async (db) => {
        const created = await db.transaction(async tx => {
          await lockWritableProject(tx,scope);
          return changeWorkbook(tx,scope,deps,access.userId,
            {code:definition.code, ...(subtype ? {subType:subtype.code} : {})},
            { ...(filter.from ? {from:filter.from} : {}), ...(filter.to ? {to:filter.to} : {}) },false,access.permissions);
        });
        if (!created) {
          sendError(reply,request.id,422,ERROR_CODES.invalidRequest,'当前筛选没有可归档的记录');
          return;
        }
        await deps.previews.prepare(created);
        return { id: created.id, fileName: created.originalName, total: created.total, reused: created.reused };
      });
      if (file) reply.code(201).send(file);
    },
  );

  app.post(
    '/projects/:pid/ledgers/:code/exports',
    {
      config: {
        access: { permission: LEDGER_VIEW_PERMISSION, scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(ledgerParamSchema, request.params, reply, request.id);
      if (params === undefined) return;

      const definition = resolveRecordsDefinition(params.code, reply, request.id);
      if (definition === undefined) return;
      const access = request.access;
      if (access === undefined) {
        throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
      }

      const downloadCount = await runWithDb(request, reply, async (db) =>
        recordLedgerExport(
          db,
          projectScopeOf(request),
          definition,
          access.userId,
          archiveViewer(request.access),
        ),
      );
      if (downloadCount === undefined) return;

      reply.code(201).type('application/json; charset=utf-8').send({ downloadCount });
    },
  );
}
