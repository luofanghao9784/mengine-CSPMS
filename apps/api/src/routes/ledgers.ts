/**
 * F-45 台账查询接口（项目级，权限 `project.ledger.view`）。
 *
 * 汇总明细从每日记录实时查询，不复制业务数据；台账目录里的文件继续走
 * F-44 的 `GET /projects/:pid/archive/files?folder=ledger.<code>`，本文件不另写文件接口。
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import { ARCHIVE_VISIBILITY } from '../data/archive-files.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import {
  LEDGER_RECORD_STATUSES,
  LEDGER_VIEW_PERMISSION,
  findLedgerDefinition,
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
      throw error;
    }
  }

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
        listLedgerSummaries(db, projectScopeOf(request), canSeeInternal(request)),
      );
      if (summaries === undefined) return;

      reply.type('application/json; charset=utf-8').send({ items: summaries.map(presentSummary) });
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
      if (source.kind === 'records') {
        if (query.subType !== undefined && !source.subTypes.includes(query.subType)) {
          sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '子类型不属于该台账来源');
          return;
        }

        const result = await runWithDb(request, reply, async (db) =>
          listLedgerRecords(db, projectScopeOf(request), source, {
            subType: query.subType,
            from: query.from,
            to: query.to,
            status: query.status,
            page: query.page,
            pageSize: query.pageSize,
          }),
        );
        if (result === undefined) return;

        reply.type('application/json; charset=utf-8').send({
          items: result.items.map(presentRecord),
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
        total: result.total,
        page: query.page,
        pageSize: query.pageSize,
        projectName: result.projectName,
      });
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
          canSeeInternal(request),
        ),
      );
      if (downloadCount === undefined) return;

      reply.code(201).type('application/json; charset=utf-8').send({ downloadCount });
    },
  );
}