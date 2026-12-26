import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { redactPhone } from '@mengine/shared';
import { z } from 'zod';

import '../session/session-types.ts';

import {
  createConstructionWorker,
  deleteConstructionWorkers,
  findConstructionWorkerById,
  listConstructionWorkers,
  updateConstructionWorker,
  type ConstructionWorkerInput,
  type ConstructionWorkerRecord,
} from '../data/construction-workers.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { lockContractorPartyForWorker } from '../data/parties.ts';
import { localDateInUtc8 } from '../data/project-home.ts';
import { lockEditableProject } from '../data/project-members.ts';
import { DataError, DATA_ERROR_CODES } from '../data/errors.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import { scopeFromAccess, type TenantScope } from '../permissions/scope.ts';

const DATE_TEXT_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u;

/** 校验 `YYYY-MM-DD` 是真实存在的日历日（如 2026-02-31 不通过）。 */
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

// 空串按「未填写」处理（提交前转成 null），非空值必须符合立达格式。
const idCardLast6Schema = z
  .string()
  .trim()
  .refine(
    (value) => value.length === 0 || /^[0-9]{6}$/u.test(value),
    '身份证后六位须为 6 位数字',
  );

const telSchema = z
  .string()
  .trim()
  .refine(
    (value) => value.length === 0 || /^[0-9]{11}$/u.test(value),
    '手机号须为 11 位数字',
  );

const workerBodySchema = z.object({
  name: z.string().trim().min(1).max(50),
  gender: z.enum(['male', 'female']).nullish(),
  idCardLast6: idCardLast6Schema.nullish(),
  hometown: nullableText(100),
  entryTime: dateTextSchema.nullish(),
  screenTime: dateTextSchema.nullish(),
  tel: telSchema.nullish(),
  partyId: z.string().uuid().nullish(),
  projectId: z.string().uuid().nullish(),
  position: nullableText(50),
  isMigrantWorker: z.boolean().optional(),
  isUnpaidWages: z.boolean().optional(),
  isSignAContract: z.boolean().optional(),
});

// 编辑时各字段均可省略；出现 `null` 表示清空该字段（手机号留空表示不修改由调用方处理）。
const workerPatchBodySchema = z.object({
  expectedProjectId: z.string().uuid().toLowerCase().nullish(),
  name: z.string().trim().min(1).max(50).optional(),
  gender: z.enum(['male', 'female']).nullish(),
  idCardLast6: idCardLast6Schema.nullish(),
  hometown: nullableText(100),
  entryTime: dateTextSchema.nullish(),
  screenTime: dateTextSchema.nullish(),
  tel: telSchema.nullish(),
  partyId: z.string().uuid().nullish(),
  projectId: z.string().uuid().nullish(),
  position: nullableText(50),
  isMigrantWorker: z.boolean().optional(),
  isUnpaidWages: z.boolean().optional(),
  isSignAContract: z.boolean().optional(),
});

const listQuerySchema = z.object({
  partyId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  onSite: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(10),
  name: z.string().trim().max(50).optional(),
});

const workerIdParamSchema = z.object({ workerId: z.string().uuid() });
const deleteBodySchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(100),
});

type WorkerBody = z.infer<typeof workerBodySchema>;

export interface ConstructionWorkerRoutesDeps {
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
  reply.code(status).type('application/json; charset=utf-8').send(buildErrorBody(code, message, requestId));
}

function invalidRequest(reply: FastifyReply, requestId: string, message = '有字段未填写或格式错误！'): void {
  sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, message);
}

function workerNotFound(reply: FastifyReply, requestId: string): void {
  sendError(reply, requestId, 404, ERROR_CODES.workerNotFound, '施工人员不存在');
}

function parseOrReply<T>(
  schema: z.ZodType<T>,
  value: unknown,
  reply: FastifyReply,
  requestId: string,
): T | undefined {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    invalidRequest(reply, requestId);
    return undefined;
  }
  return parsed.data;
}

function tenantScopeOf(request: FastifyRequest, reply: FastifyReply) {
  const access = request.access;
  if (access === undefined) {
    sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
    return null;
  }
  const scope = scopeFromAccess(access);
  if (scope.kind !== 'tenant') {
    sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
    return null;
  }
  return scope;
}

function normalized(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * 列表与详情都按现有成员管理口径脱敏：手机号保留前 3 后 4；
 * 身份证只存后六位，按立达口径全量显示（现有成员管理没有该字段的遮罩规则）。
 */
function presentWorker(worker: ConstructionWorkerRecord) {
  return {
    id: worker.id,
    name: worker.name,
    gender: worker.gender,
    // 库里只存身份证后六位；立达同样全量显示这六位，现有成员管理没有该字段的脱敏口径。
    idCardLast6: worker.idCardLast6,
    hometown: worker.hometown,
    entryTime: worker.entryTime,
    screenTime: worker.screenTime,
    telMasked: redactPhone(worker.tel) ?? null,
    partyId: worker.partyId,
    partyName: worker.partyName,
    projectId: worker.projectId,
    projectName: worker.projectName,
    previousProjects: worker.previousProjects,
    onSite: worker.onSite,
    position: worker.position,
    isMigrantWorker: worker.isMigrantWorker,
    isUnpaidWages: worker.isUnpaidWages,
    isSignAContract: worker.isSignAContract,
    createdAt: worker.createdAt.toISOString(),
  };
}

function isPgErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

function pgConstraintName(error: unknown): string | null {
  if (
    typeof error === 'object' &&
    error !== null &&
    'constraint' in error &&
    typeof (error as { constraint?: unknown }).constraint === 'string'
  ) {
    return (error as { constraint: string }).constraint;
  }
  return null;
}

/** 把数据库侧兜底约束翻成明确的 4xx，避免并发删除单位/项目后落成 500。 */
function handleConstraintError(error: unknown, reply: FastifyReply, requestId: string): boolean {
  if (isPgErrorCode(error, '23503')) {
    if (pgConstraintName(error) === 'construction_workers_party_fkey') {
      sendError(reply, requestId, 400, ERROR_CODES.workerPartyInvalid, '所属单位不存在或不是施工单位');
    } else {
      sendError(reply, requestId, 404, ERROR_CODES.workerProjectInvalid, '工作项目不存在或不属于当前公司');
    }
    return true;
  }
  if (isPgErrorCode(error, '23514')) {
    invalidRequest(reply, requestId);
    return true;
  }
  return false;
}

function bodyToInput(body: WorkerBody): ConstructionWorkerInput {
  return {
    name: body.name,
    gender: body.gender ?? null,
    idCardLast6: normalized(body.idCardLast6),
    hometown: normalized(body.hometown),
    entryTime: normalized(body.entryTime),
    screenTime: normalized(body.screenTime),
    tel: normalized(body.tel),
    partyId: body.partyId ?? null,
    projectId: body.projectId ?? null,
    position: normalized(body.position),
    isMigrantWorker: body.isMigrantWorker ?? false,
    isUnpaidWages: body.isUnpaidWages ?? false,
    isSignAContract: body.isSignAContract ?? false,
  };
}

async function writeWithWorkerParty<T>(
  db: Db,
  scope: TenantScope,
  partyId: string | null | undefined,
  write: (db: Db) => Promise<T>,
): Promise<T | 'party-invalid'> {
  return db.transaction(async (tx) => {
    if (partyId && !(await lockContractorPartyForWorker(tx, scope, partyId))) {
      return 'party-invalid';
    }
    return write(tx);
  });
}

export function registerConstructionWorkerRoutes(
  app: FastifyInstance,
  deps: ConstructionWorkerRoutesDeps,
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
      if (error instanceof DataError && error.code === DATA_ERROR_CODES.projectNotFound) {
        sendError(reply, request.id, 404, ERROR_CODES.workerProjectInvalid, '工作项目不存在或不属于当前公司');
        return undefined;
      }
      if (error instanceof DataError && error.code === DATA_ERROR_CODES.projectClosed) {
        sendError(reply, request.id, 409, ERROR_CODES.projectNotEditable, '不能调入已结束项目');
        return undefined;
      }
      if (handleConstraintError(error, reply, request.id)) {
        return undefined;
      }
      throw error;
    }
  }

  app.get(
    '/company/workers',
    { config: { access: { permission: 'company.worker.view', scope: 'tenant' } } },
    async (request, reply) => {
      const query = parseOrReply(listQuerySchema, request.query, reply, request.id);
      if (query === undefined) {
        return;
      }
      const result = await runWithDb(request, reply, async (db) => {
        const scope = tenantScopeOf(request, reply);
        if (scope === null) {
          return null;
        }
        return listConstructionWorkers(db, scope, {
          projectId: query.projectId,
          partyId: query.partyId,
          onSite: query.onSite === undefined ? undefined : query.onSite === 'true',
          ...(query.name !== undefined && query.name.length > 0 ? { name: query.name } : {}),
          page: query.page,
          pageSize: query.pageSize,
        });
      });
      if (result === undefined) {
        return;
      }
      if (result === null) {
        return;
      }
      reply
        .type('application/json; charset=utf-8')
        .send({
          items: result.items.map(presentWorker),
          total: result.total,
          page: query.page,
          pageSize: query.pageSize,
          viewer: {
            canManage: request.access?.permissions.includes('company.worker.manage') ?? false,
          },
        });
    },
  );

  app.get(
    '/company/workers/:workerId',
    { config: { access: { permission: 'company.worker.view', scope: 'tenant' } } },
    async (request, reply) => {
      const params = parseOrReply(workerIdParamSchema, request.params, reply, request.id);
      if (params === undefined) {
        return;
      }
      const worker = await runWithDb(request, reply, async (db) => {
        const scope = tenantScopeOf(request, reply);
        if (scope === null) {
          return 'forbidden' as const;
        }
        return findConstructionWorkerById(db, scope, params.workerId);
      });
      if (worker === undefined) {
        return;
      }
      if (worker === 'forbidden') {
        return;
      }
      if (worker === null) {
        workerNotFound(reply, request.id);
        return;
      }
      reply.type('application/json; charset=utf-8').send(presentWorker(worker));
    },
  );

  app.post(
    '/company/workers',
    { config: { access: { permission: 'company.worker.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const body = parseOrReply(workerBodySchema, request.body, reply, request.id);
      if (body === undefined) {
        return;
      }
      const input = bodyToInput(body);
      if (input.screenTime !== null && input.entryTime !== null && input.screenTime < input.entryTime) {
        invalidRequest(reply, request.id, '出场时间不得早于进场时间');
        return;
      }

      const created = await runWithDb(request, reply, async (db) => {
        const scope = tenantScopeOf(request, reply);
        if (scope === null) {
          return null;
        }
        return writeWithWorkerParty(db, scope, input.partyId, async (writeDb) => {
          if (input.projectId !== null) {
            await lockEditableProject(writeDb, scope, input.projectId);
          }
          return createConstructionWorker(writeDb, scope, input);
        });
      });
      if (created === undefined || created === null) {
        return;
      }
      if (created === 'party-invalid') {
        sendError(reply, request.id, 400, ERROR_CODES.workerPartyInvalid, '所属单位不存在或不是施工单位');
        return;
      }
      reply.code(201).type('application/json; charset=utf-8').send(presentWorker(created));
    },
  );

  app.patch(
    '/company/workers/:workerId',
    { config: { access: { permission: 'company.worker.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const params = parseOrReply(workerIdParamSchema, request.params, reply, request.id);
      if (params === undefined) {
        return;
      }
      const body = parseOrReply(workerPatchBodySchema, request.body, reply, request.id);
      if (body === undefined) {
        return;
      }

      const updated = await runWithDb(request, reply, async (db) => {
        const scope = tenantScopeOf(request, reply);
        if (scope === null) {
          return 'forbidden' as const;
        }
        return writeWithWorkerParty(db, scope, body.partyId, async (writeDb) => {
          const existing = await findConstructionWorkerById(writeDb, scope, params.workerId, true);
          if (!existing) return 'not-found' as const;
          if (body.expectedProjectId !== undefined && body.expectedProjectId !== existing.projectId) {
            return 'project-changed' as const;
          }

          const projectId = body.projectId === undefined ? existing.projectId : body.projectId?.toLowerCase() ?? null;
          const moving = projectId !== existing.projectId;
          if (moving && projectId) {
            await lockEditableProject(writeDb, scope, projectId);
          }
          const today = localDateInUtc8();
          const entering = moving && projectId !== null;
          const entryTime = entering
            ? normalized(body.entryTime) ?? today
            : body.entryTime === undefined ? existing.entryTime : normalized(body.entryTime);
          const screenTime = body.screenTime === undefined && !entering
            ? existing.screenTime : normalized(body.screenTime);
          if (entryTime && screenTime && screenTime < entryTime) {
            return { error: '出场时间不得早于进场时间' } as const;
          }
          if (entering && entryTime && entryTime > today) {
            return { error: '调入日期不得晚于今天' } as const;
          }
          const previousEnd = existing.previousProjects[0]?.leftOn;
          if (projectId && previousEnd && (!entryTime || entryTime < previousEnd)) {
            return { error: `进场时间不得早于上一项目的出场日 ${previousEnd}` } as const;
          }
          if (moving && existing.projectId) {
            const started = existing.entryTime ?? localDateInUtc8(existing.createdAt);
            const transferDate = entering && entryTime ? entryTime : today;
            if (started > transferDate && entering) {
              return { error: '调入日期不得早于原项目进场时间' } as const;
            }
            const end = existing.screenTime && existing.screenTime < transferDate
              ? existing.screenTime : transferDate;
            if (end > started) {
              await writeDb.query(
                `INSERT INTO worker_project_periods (tenant_id, worker_id, project_id, entered_on, left_on)
                 VALUES ($1, $2, $3, $4, $5)`,
                [scope.tenantId, existing.id, existing.projectId, started, end],
              );
            }
          }

          const patch: {
            name?: ConstructionWorkerInput['name'];
            gender?: ConstructionWorkerInput['gender'];
            idCardLast6?: ConstructionWorkerInput['idCardLast6'];
            hometown?: ConstructionWorkerInput['hometown'];
            entryTime?: ConstructionWorkerInput['entryTime'];
            screenTime?: ConstructionWorkerInput['screenTime'];
            tel?: ConstructionWorkerInput['tel'];
            partyId?: ConstructionWorkerInput['partyId'];
            projectId?: ConstructionWorkerInput['projectId'];
            position?: ConstructionWorkerInput['position'];
            isMigrantWorker?: ConstructionWorkerInput['isMigrantWorker'];
            isUnpaidWages?: ConstructionWorkerInput['isUnpaidWages'];
            isSignAContract?: ConstructionWorkerInput['isSignAContract'];
          } = {};
          if (body.name !== undefined) patch.name = body.name;
          if (body.gender !== undefined) patch.gender = body.gender;
          if (body.idCardLast6 !== undefined) patch.idCardLast6 = normalized(body.idCardLast6);
          if (body.hometown !== undefined) patch.hometown = normalized(body.hometown);
          if (entering || body.entryTime !== undefined) patch.entryTime = entryTime;
          if (entering || body.screenTime !== undefined) patch.screenTime = screenTime;
          if (body.tel !== undefined) patch.tel = normalized(body.tel);
          if (body.partyId !== undefined) patch.partyId = body.partyId;
          if (body.projectId !== undefined) patch.projectId = body.projectId;
          if (body.position !== undefined) patch.position = normalized(body.position);
          if (body.isMigrantWorker !== undefined) patch.isMigrantWorker = body.isMigrantWorker;
          if (body.isUnpaidWages !== undefined) patch.isUnpaidWages = body.isUnpaidWages;
          if (body.isSignAContract !== undefined) patch.isSignAContract = body.isSignAContract;
          const record = await updateConstructionWorker(writeDb, scope, params.workerId, patch);
          return record ?? ('not-found' as const);
        });
      });
      if (updated === undefined) {
        return;
      }
      if (updated === 'forbidden') {
        return;
      }
      if (updated === 'not-found') {
        workerNotFound(reply, request.id);
        return;
      }
      if (updated === 'party-invalid') {
        sendError(reply, request.id, 400, ERROR_CODES.workerPartyInvalid, '所属单位不存在或不是施工单位');
        return;
      }
      if (updated === 'project-changed') {
        sendError(reply, request.id, 409, ERROR_CODES.workerProjectInvalid, '工作项目已变更，请刷新后重新操作');
        return;
      }
      if ('error' in updated) {
        invalidRequest(reply, request.id, updated.error);
        return;
      }
      reply.type('application/json; charset=utf-8').send(presentWorker(updated));
    },
  );

  app.post(
    '/company/workers/delete',
    { config: { access: { permission: 'company.worker.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const body = parseOrReply(deleteBodySchema, request.body, reply, request.id);
      if (body === undefined) {
        return;
      }
      const ids = [...new Set(body.ids)];
      const result = await runWithDb(request, reply, async (db) => {
        const scope = tenantScopeOf(request, reply);
        if (scope === null) {
          return null;
        }
        return deleteConstructionWorkers(db, scope, ids);
      });
      if (result === undefined || result === null) {
        return;
      }
      if (result === 'not-found') {
        // 跨公司或已删除的 ID 一律按不存在处理，不泄露别家数据。
        workerNotFound(reply, request.id);
        return;
      }
      reply.type('application/json; charset=utf-8').send({ deleted: ids.length });
    },
  );
}
