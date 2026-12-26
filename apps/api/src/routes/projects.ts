import { Readable } from 'node:stream';

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import { companyProjectPrices } from '../data/project-fees.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { DataError, DATA_ERROR_CODES } from '../data/errors.ts';
import { PROJECT_STAFF_POSITIONS } from '../data/project-members.ts';
import {
  ProjectStatusError,
  PROJECT_STATUS_ERROR_CODES,
  BILLED_PROJECT_DELETE_MESSAGE,
  RETAINED_PROJECT_DELETE_MESSAGE,
  deleteProject,
  transitionProjectStatus,
} from '../data/project-status.ts';
import {
  PROJECT_COST_MAX_CENTS,
  createProjectWithGeneratedCode,
  findProjectById,
  getProjectDetail,
  listProjectsPage,
  parseSupervisionFeeProgress,
  updateProjectWithChief,
  updateSupervisionFeeProgress,
  updateContractAmount,
} from '../data/projects.ts';
import type { ProjectRecord, ProjectStatus } from '../data/types.ts';
import {
  findTenantMemberById,
  listActiveStaffMemberOptions,
} from '../data/tenant-members.ts';
import { ERROR_CODES, type ErrorCode, buildErrorBody } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import { scopeFromAccess } from '../permissions/scope.ts';

export interface ProjectRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
}

const STATUS_VALUES = [
  'in_progress',
  'closing',
  'closed',
] as const satisfies readonly ProjectStatus[];

const STATUS_LABELS: Readonly<Record<ProjectStatus, string>> = {
  in_progress: '进行中',
  closing: '结束申请中',
  closed: '已结束',
};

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

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
  name: z.string().trim().max(120).optional(),
  status: z.enum(STATUS_VALUES).optional(),
});

const chiefIdSchema = z.string().uuid();

/**
 * 使用费用：整数分、非负，上限取 `projects.cost` 列 NUMERIC(12,2) 的最大值。
 * 只接受 JSON 数字，字符串、负数、小数分都由 Zod 拒绝（400）。
 */
const costSchema = z.number().int().min(0).max(PROJECT_COST_MAX_CENTS);

const createBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    startDate: dateSchema,
    endDate: dateSchema.nullish(),
    chiefMemberId: chiefIdSchema.nullish(),
    staff: z.array(z.object({
      tenantMemberId: z.string().uuid(),
      position: z.enum(PROJECT_STAFF_POSITIONS),
    }).strict()).optional(),
    cost: costSchema.nullish(),
  })
  .strict();

const updateBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    startDate: dateSchema.optional(),
    endDate: dateSchema.nullable().optional(),
    chiefMemberId: chiefIdSchema.nullable().optional(),
    /** 省略 = 不改；null = 清空。 */
    cost: costSchema.nullable().optional(),
  })
  .strict();

/**
 * 监理费进度款：字符串/JSON 数字/null；严格单字段，缺字段或多字段均 400。
 * 具体十进制校验在 `parseSupervisionFeeProgress` 中完成（字符串比较，无浮点换算）。
 */
const supervisionFeeProgressBodySchema = z
  .object({
    supervisionFeeProgress: z.union([z.string(), z.number(), z.null()]),
  })
  .strict();

const transitionBodySchema = z
  .object({
    to: z.enum(STATUS_VALUES),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

const batchCloseBodySchema = z
  .object({
    ids: z.array(z.string().uuid()).min(1).max(50),
  })
  .strict();

const projectIdParamSchema = z.object({ projectId: z.string().uuid() });

const batchDeleteBodySchema = batchCloseBodySchema;

const BATCH_CLOSE_TARGET: ProjectStatus = 'closing';

/**
 * 批量结束的可操作来源状态：与 `project_status_transitions` 中
 * `from_status -> closing` 的规则一致（当前仅「进行中」）。
 */
const BATCH_CLOSE_SOURCE_STATUSES: ReadonlySet<ProjectStatus> = new Set(['in_progress']);

export interface ProjectCapabilities {
  readonly canClose: boolean;
  readonly canDelete: boolean;
  readonly deleteBlockedReason?: string;
}

/**
 * 按当前请求者的公司级权限、主管理员身份与该行状态计算可操作标记，不写库。
 * - canClose：有 `company.project.manage` 且状态允许转到批量结束目标；
 * - canDelete：有 `company.project.delete` 且当前成员 `is_owner=true` 且项目已结束，未登记平台收费。
 */
export function projectCapabilities(
  permissions: readonly string[],
  status: ProjectStatus,
  isOwner: boolean,
  hasBilling: boolean,
  hasRetention: boolean,
): ProjectCapabilities {
  const canDeleteClosed = permissions.includes('company.project.delete') && isOwner && status === 'closed';
  return {
    canClose:
      permissions.includes('company.project.manage') && BATCH_CLOSE_SOURCE_STATUSES.has(status),
    canDelete: canDeleteClosed && !hasBilling && !hasRetention,
    ...(canDeleteClosed && !hasBilling && hasRetention ? { deleteBlockedReason: RETAINED_PROJECT_DELETE_MESSAGE } : {}),
    ...(canDeleteClosed && hasBilling ? { deleteBlockedReason: BILLED_PROJECT_DELETE_MESSAGE } : {}),
  };
}

function withProjectCapabilities<T extends { readonly status: ProjectStatus; readonly hasBilling: boolean; readonly hasRetention: boolean }>(
  item: T,
  permissions: readonly string[],
  isOwner: boolean,
): Omit<T, 'hasBilling' | 'hasRetention'> & ProjectCapabilities {
  const { hasBilling, hasRetention, ...project } = item;
  return { ...project, ...projectCapabilities(permissions, item.status, isOwner, hasBilling, hasRetention) };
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

function isDatabaseUnavailable(
  error: unknown,
  request: FastifyRequest,
  reply: FastifyReply,
  deps: ProjectRoutesDeps,
): boolean {
  if (!isDbUnavailableError(error)) return false;
  deps.logger.warn(
    { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
    'database query failed',
  );
  databaseUnavailable(reply, request.id);
  return true;
}

function handleProjectError(
  error: unknown,
  reply: FastifyReply,
  requestId: string,
): boolean {
  if (error instanceof ProjectStatusError) {
    switch (error.code) {
      case PROJECT_STATUS_ERROR_CODES.projectNotFound:
        sendError(reply, requestId, 404, ERROR_CODES.projectNotFound, '项目不存在');
        return true;
      case PROJECT_STATUS_ERROR_CODES.transitionNotAllowed:
        sendError(reply, requestId, 409, ERROR_CODES.projectTransitionNotAllowed, '不允许的状态转换');
        return true;
      case PROJECT_STATUS_ERROR_CODES.staleStatus:
        sendError(reply, requestId, 409, ERROR_CODES.projectTransitionNotAllowed, error.message);
        return true;
      case PROJECT_STATUS_ERROR_CODES.alreadyClosed:
        sendError(reply, requestId, 409, ERROR_CODES.projectTransitionNotAllowed, '项目已结束');
        return true;
      case PROJECT_STATUS_ERROR_CODES.deleteNotAllowed:
        sendError(reply, requestId, 409, ERROR_CODES.projectDeleteNotAllowed, error.message);
        return true;
      case PROJECT_STATUS_ERROR_CODES.permissionDenied:
        sendError(reply, requestId, 403, ERROR_CODES.forbidden, '无权访问');
        return true;
      default:
        return false;
    }
  }

  if (error instanceof DataError) {
    switch (error.code) {
      case DATA_ERROR_CODES.permissionDenied:
        sendError(reply, requestId, 403, ERROR_CODES.forbidden, '无权访问');
        return true;
      case DATA_ERROR_CODES.projectNotFound:
        sendError(reply, requestId, 404, ERROR_CODES.projectNotFound, '项目不存在');
        return true;
      case DATA_ERROR_CODES.projectClosed:
        sendError(reply, requestId, 409, ERROR_CODES.projectNotEditable, '已结束项目不可编辑');
        return true;
      case DATA_ERROR_CODES.invalidDateRange:
        sendError(reply, requestId, 400, ERROR_CODES.projectDateRangeInvalid, '项目结束时间不能早于开始时间');
        return true;
      case DATA_ERROR_CODES.projectCodeConflict:
        sendError(reply, requestId, 409, ERROR_CODES.projectCodeConflict, '项目创建冲突，请重试');
        return true;
      case DATA_ERROR_CODES.memberHasActiveProjectPosition:
        sendError(
          reply,
          requestId,
          409,
          ERROR_CODES.projectChiefPositionConflict,
          '该成员在本项目已有其他岗位，请先停用原岗位后再指定为总监',
        );
        return true;
      case DATA_ERROR_CODES.staffInvalid:
        sendError(reply, requestId, 422, ERROR_CODES.projectStaffInvalid, error.message);
        return true;
      case DATA_ERROR_CODES.staffAlreadyActive:
        sendError(reply, requestId, 409, ERROR_CODES.projectStaffAlreadyExists, '同一成员不能重复担任项目岗位');
        return true;
      case DATA_ERROR_CODES.memberNotFound:
      case DATA_ERROR_CODES.memberInactive:
      case DATA_ERROR_CODES.userNotFound:
      case DATA_ERROR_CODES.userInactive:
      case DATA_ERROR_CODES.memberKindPositionMismatch:
      case DATA_ERROR_CODES.invalidPositionRole:
        sendError(reply, requestId, 422, ERROR_CODES.projectChiefInvalid, '总监必须是本公司在职内部员工');
        return true;
      default:
        return false;
    }
  }

  return false;
}

function parseBody<T>(
  schema: z.ZodType<T>,
  body: unknown,
): { readonly ok: true; readonly data: T } | { readonly ok: false } {
  const parsed = schema.safeParse(body);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false };
}

/**
 * 记录监理费进度款在原始 JSON 里的数字字面量。
 *
 * `JSON.parse` 会把 `1e3` 变成 1000、把大数变成丢精度的 double，路由拿不到原写法。
 * Node 22 的 `JSON.parse` 第三参数可在 reviver 里读到数字原文（`context.source`），
 * 这里在 `preParsing` 阶段缓存原文，供解析函数同时拒绝指数写法并保住大数精度。
 * 非数字（字符串/null）不缓存，直接使用正常解析后的 body。
 */
const SUPERVISION_FEE_PROGRESS_FIELD = 'supervisionFeeProgress';
const rawSupervisionFeeProgressByRequest = new WeakMap<object, string>();

const parseJsonWithSource = JSON.parse as (
  text: string,
  reviver: (key: string, value: unknown, context?: { readonly source?: string }) => unknown,
) => unknown;

function extractRawSupervisionFeeProgress(text: string): string | undefined {
  let raw: string | undefined;
  try {
    parseJsonWithSource(text, (key, value, context) => {
      if (key === SUPERVISION_FEE_PROGRESS_FIELD) {
        raw =
          typeof value === 'number' && typeof context?.source === 'string'
            ? context.source
            : undefined;
      }
      return value;
    });
  } catch (error) {
    // 坏 JSON 仍按统一 400 处理，不把解析器内部信息暴露给客户端。
    throw Object.assign(new Error('请求体不是合法 JSON'), { statusCode: 400, cause: error });
  }
  return raw;
}

/** 仅对 JSON 请求体缓存数字原文；返回重放流供 Fastify 正常解析。 */
async function captureRawSupervisionFeeProgress(
  request: FastifyRequest,
  payload: Readable,
): Promise<Readable> {
  const contentType = request.headers['content-type'];
  if (typeof contentType !== 'string' || !contentType.toLowerCase().includes('application/json')) {
    return payload;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of payload) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  const raw = extractRawSupervisionFeeProgress(text);
  if (raw === undefined) {
    rawSupervisionFeeProgressByRequest.delete(request);
  } else {
    rawSupervisionFeeProgressByRequest.set(request, raw);
  }
  return Readable.from([Buffer.from(text, 'utf8')]);
}

interface BatchItemFailure {
  readonly code: string;
  readonly message: string;
}

/**
 * 批量结束单项失败的口径：对外不暴露内部 `ALREADY_CLOSED`，
 * 已结束与普通非法转换统一返回 `TRANSITION_NOT_ALLOWED`。
 */
function batchCloseFailure(error: ProjectStatusError): BatchItemFailure {
  if (error.code === PROJECT_STATUS_ERROR_CODES.projectNotFound) {
    return { code: error.code, message: '项目不存在' };
  }
  if (error.code === PROJECT_STATUS_ERROR_CODES.alreadyClosed) {
    return { code: PROJECT_STATUS_ERROR_CODES.transitionNotAllowed, message: '项目已结束' };
  }
  return {
    code: error.code,
    message: `当前状态不可结束（目标：${STATUS_LABELS[BATCH_CLOSE_TARGET]}）`,
  };
}

/** 批量删除单项失败的口径：与单条删除一致，不泄露他公司/不存在项目。 */
function batchDeleteFailure(error: ProjectStatusError): BatchItemFailure | null {
  switch (error.code) {
    case PROJECT_STATUS_ERROR_CODES.projectNotFound:
      return { code: error.code, message: '项目不存在' };
    case PROJECT_STATUS_ERROR_CODES.deleteNotAllowed:
      return { code: error.code, message: error.message };
    case PROJECT_STATUS_ERROR_CODES.permissionDenied:
      return { code: error.code, message: '仅公司主管理员可删除项目' };
    default:
      return null;
  }
}

function serializeProject(project: ProjectRecord) {
  return {
    id: project.id,
    code: project.code,
    name: project.name,
    status: project.status,
    startDate: project.startDate,
    endDate: project.endDate,
  };
}

function tenantScopeFrom(request: FastifyRequest, reply: FastifyReply) {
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

function parseParam(
  request: FastifyRequest,
  reply: FastifyReply,
): string | null {
  const parsed = projectIdParamSchema.safeParse(request.params);
  if (!parsed.success) {
    sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '有字段未填写或格式错误！');
    return null;
  }
  return parsed.data.projectId;
}

export function registerProjectRoutes(app: FastifyInstance, deps: ProjectRoutesDeps): void {
  const requireDb = (request: FastifyRequest, reply: FastifyReply): Db | null => {
    if (deps.db === null) {
      databaseUnavailable(reply, request.id);
      return null;
    }
    return deps.db;
  };

  app.get(
    '/company/projects/chief-candidates',
    { config: { access: { permission: 'company.project.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const db = requireDb(request, reply);
      const scope = tenantScopeFrom(request, reply);
      if (db === null || scope === null) return;
      try {
        const members = await listActiveStaffMemberOptions(db, scope);
        reply.type('application/json; charset=utf-8').send({ members });
      } catch (error) {
        if (isDatabaseUnavailable(error, request, reply, deps)) return;
        throw error;
      }
    },
  );

  app.get(
    '/company/projects',
    { config: { access: { permission: 'company.project.view', scope: 'tenant' } } },
    async (request, reply) => {
      const db = requireDb(request, reply);
      const scope = tenantScopeFrom(request, reply);
      if (db === null || scope === null) return;

      const parsed = listQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '有字段未填写或格式错误！');
        return;
      }
      const access = request.access;
      if (access === undefined) return;

      const query = parsed.data;
      try {
        const member =
          access.memberId === undefined
            ? null
            : await findTenantMemberById(db, scope, access.memberId);
        if (member === null) {
          sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
          return;
        }
        const result = await listProjectsPage(
          db,
          scope,
          {
            page: query.page,
            pageSize: query.pageSize,
            name: query.name,
            status: query.status,
          },
          {
            userId: access.userId,
            kind: member.kind,
            roleCode: member.roleCode,
          },
        );
        reply.type('application/json; charset=utf-8').send({
          items: result.items.map((item) =>
            withProjectCapabilities(item, access.permissions, member.isOwner),
          ),
          total: result.total,
          page: query.page,
          pageSize: query.pageSize,
        });
      } catch (error) {
        if (isDatabaseUnavailable(error, request, reply, deps)) return;
        throw error;
      }
    },
  );

  // 详情路由注册在 /company/projects 与 /company/projects/chief-candidates 之后，避免与静态路径冲突。
  app.get(
    '/company/projects/:projectId',
    { config: { access: { permission: 'company.project.view', scope: 'tenant' } } },
    async (request, reply) => {
      const db = requireDb(request, reply);
      const scope = tenantScopeFrom(request, reply);
      const projectId = parseParam(request, reply);
      if (db === null || scope === null || projectId === null) return;

      const access = request.access;
      if (access === undefined) return;

      try {
        const member =
          access.memberId === undefined
            ? null
            : await findTenantMemberById(db, scope, access.memberId);
        if (member === null) {
          sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
          return;
        }
        const detail = await getProjectDetail(
          db,
          scope,
          projectId,
          {
            userId: access.userId,
            kind: member.kind,
            roleCode: member.roleCode,
          },
          {
            // 使用费用只对持有 company.project.manage 的账号返回；其他账号响应不含 cost 键。
            includeCost: access.permissions.includes('company.project.manage'),
          },
        );
        // 项目不存在、非在册成员、别家公司项目统一 404，不泄露项目存在性。
        if (detail === null) {
          sendError(reply, request.id, 404, ERROR_CODES.projectNotFound, '项目不存在');
          return;
        }
        reply
          .type('application/json; charset=utf-8')
          .send(withProjectCapabilities(detail, access.permissions, member.isOwner));
      } catch (error) {
        if (isDatabaseUnavailable(error, request, reply, deps)) return;
        throw error;
      }
    },
  );

  app.post(
    '/company/projects',
    { config: { access: { permission: 'company.project.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const db = requireDb(request, reply);
      const scope = tenantScopeFrom(request, reply);
      if (db === null || scope === null || request.access === undefined) return;

      const parsed = parseBody(createBodySchema, request.body);
      if (!parsed.ok) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '有字段未填写或格式错误！');
        return;
      }
      const body = parsed.data;
      const endDate = body.endDate ?? null;
      if (endDate !== null && endDate < body.startDate) {
        sendError(reply, request.id, 400, ERROR_CODES.projectDateRangeInvalid, '项目结束时间不能早于开始时间');
        return;
      }

      try {
        const project = await createProjectWithGeneratedCode(db, scope, {
          actorUserId: request.access.userId,
          name: body.name,
          startDate: body.startDate,
          endDate,
          chiefMemberId: body.chiefMemberId ?? null,
          staff: body.staff,
          costCents: body.cost ?? null,
        });
        reply.code(201).type('application/json; charset=utf-8').send(serializeProject(project));
      } catch (error) {
        if (handleProjectError(error, reply, request.id)) return;
        if (isDatabaseUnavailable(error, request, reply, deps)) return;
        throw error;
      }
    },
  );

  app.patch(
    '/company/projects/:projectId',
    { config: { access: { permission: 'company.project.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const db = requireDb(request, reply);
      const scope = tenantScopeFrom(request, reply);
      const projectId = parseParam(request, reply);
      if (db === null || scope === null || projectId === null) return;

      const parsed = parseBody(updateBodySchema, request.body);
      if (!parsed.ok) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '有字段未填写或格式错误！');
        return;
      }

      try {
        const project = await updateProjectWithChief(db, scope, {
          projectId,
          name: parsed.data.name,
          startDate: parsed.data.startDate,
          endDate: parsed.data.endDate,
          chiefMemberId: parsed.data.chiefMemberId,
          costCents: parsed.data.cost,
        });
        reply.type('application/json; charset=utf-8').send(serializeProject(project));
      } catch (error) {
        if (handleProjectError(error, reply, request.id)) return;
        if (isDatabaseUnavailable(error, request, reply, deps)) return;
        throw error;
      }
    },
  );

  app.get(
    '/company/projects/:projectId/prices',
    { config: { access: { permission: 'company.project.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const db = requireDb(request, reply);
      const scope = tenantScopeFrom(request, reply);
      const projectId = parseParam(request, reply);
      if (!db || !scope || !projectId) return;
      try {
        const data = await companyProjectPrices(db, scope, projectId);
        if (!data) {
          sendError(reply, request.id, 404, ERROR_CODES.projectNotFound, '项目不存在');
          return;
        }
        reply.send(data);
      } catch (error) {
        if (isDatabaseUnavailable(error, request, reply, deps)) return;
        throw error;
      }
    },
  );

  app.patch(
    '/company/projects/:projectId/contract-amount',
    { config: { access: { permission: 'company.project.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const db = requireDb(request, reply);
      const scope = tenantScopeFrom(request, reply);
      const projectId = parseParam(request, reply);
      if (!db || !scope || !projectId || !request.access) return;
      const body = z.object({ contractAmount: z.string().max(32).nullable() }).strict().safeParse(request.body);
      const amount = body.success ? parseSupervisionFeeProgress(body.data.contractAmount) : null;
      if (!amount?.ok) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '监理合同金额须为非负金额，最多两位小数');
        return;
      }
      try {
        await updateContractAmount(db, scope, projectId, amount.value, request.access.userId);
        reply.send({ contractAmount: amount.value });
      } catch (error) {
        if (handleProjectError(error, reply, request.id)) return;
        if (isDatabaseUnavailable(error, request, reply, deps)) return;
        throw error;
      }
    },
  );

  app.patch(
    '/company/projects/:projectId/supervision-fee-progress',
    {
      config: { access: { permission: 'company.project.manage', scope: 'tenant' } },
      preParsing: (request, _reply, payload) =>
        captureRawSupervisionFeeProgress(request, payload as Readable),
    },
    async (request, reply) => {
      const db = requireDb(request, reply);
      const scope = tenantScopeFrom(request, reply);
      const projectId = parseParam(request, reply);
      if (db === null || scope === null || projectId === null) return;

      const parsed = parseBody(supervisionFeeProgressBodySchema, request.body);
      if (!parsed.ok) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '有字段未填写或格式错误！');
        return;
      }
      // 数字输入优先用原始字面量，避免 `1e3` 被 JSON.parse 变成 1000、大数丢精度。
      const rawNumber = rawSupervisionFeeProgressByRequest.get(request);
      const parsedValue = parseSupervisionFeeProgress(
        rawNumber === undefined ? parsed.data.supervisionFeeProgress : rawNumber,
      );
      if (!parsedValue.ok) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '有字段未填写或格式错误！');
        return;
      }

      try {
        const supervisionFeeProgress = await updateSupervisionFeeProgress(
          db,
          scope,
          projectId,
          parsedValue.value,
        );
        reply
          .type('application/json; charset=utf-8')
          .send({ supervisionFeeProgress });
      } catch (error) {
        if (handleProjectError(error, reply, request.id)) return;
        if (isDatabaseUnavailable(error, request, reply, deps)) return;
        throw error;
      }
    },
  );

  app.post(
    '/company/projects/batch-close',
    { config: { access: { permission: 'company.project.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const db = requireDb(request, reply);
      const scope = tenantScopeFrom(request, reply);
      if (db === null || scope === null) return;

      const parsed = parseBody(batchCloseBodySchema, request.body);
      if (!parsed.ok) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '有字段未填写或格式错误！');
        return;
      }
      const access = request.access;
      if (access?.memberId === undefined) return;

      const results: {
        id: string;
        ok: boolean;
        status?: ProjectStatus;
        code?: string;
        message?: string;
      }[] = [];

      try {
        for (const id of parsed.data.ids) {
          try {
            const { project } = await transitionProjectStatus(db, scope, {
              projectId: id,
              toStatus: BATCH_CLOSE_TARGET,
              actorMemberId: access.memberId,
              actorPermissions: access.permissions,
              reason: '批量结束项目',
            });
            results.push({ id, ok: true, status: project.status });
          } catch (error) {
            if (!(error instanceof ProjectStatusError)) throw error;
            results.push({ id, ok: false, ...batchCloseFailure(error) });
          }
        }
        reply.type('application/json; charset=utf-8').send({ results });
      } catch (error) {
        if (isDatabaseUnavailable(error, request, reply, deps)) return;
        throw error;
      }
    },
  );

  app.post(
    '/company/projects/batch-delete',
    { config: { access: { permission: 'company.project.delete', scope: 'tenant' } } },
    async (request, reply) => {
      const db = requireDb(request, reply);
      const scope = tenantScopeFrom(request, reply);
      if (db === null || scope === null) return;

      const parsed = parseBody(batchDeleteBodySchema, request.body);
      if (!parsed.ok) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '有字段未填写或格式错误！');
        return;
      }
      const access = request.access;
      if (access?.memberId === undefined) return;

      const results: {
        id: string;
        ok: boolean;
        code?: string;
        message?: string;
      }[] = [];

      try {
        const member = await findTenantMemberById(db, scope, access.memberId);
        // PC-1：批量删除与单条一致，仅本租户主管理员可操作；整批在进入逐项处理前拒绝。
        if (member === null || member.isOwner !== true) {
          sendError(reply, request.id, 403, ERROR_CODES.forbidden, '仅公司主管理员可删除项目');
          return;
        }

        for (const id of parsed.data.ids) {
          try {
            await deleteProject(db, scope, {
              projectId: id,
              actorMemberId: access.memberId,
              actorPermissions: access.permissions,
            });
            results.push({ id, ok: true });
          } catch (error) {
            if (!(error instanceof ProjectStatusError)) throw error;
            const failure = batchDeleteFailure(error);
            if (failure === null) throw error;
            results.push({ id, ok: false, ...failure });
          }
        }
        reply.type('application/json; charset=utf-8').send({ results });
      } catch (error) {
        if (isDatabaseUnavailable(error, request, reply, deps)) return;
        throw error;
      }
    },
  );

  app.post(
    '/company/projects/:projectId/transitions',
    { config: { access: { permission: 'company.project.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const db = requireDb(request, reply);
      const scope = tenantScopeFrom(request, reply);
      const projectId = parseParam(request, reply);
      if (db === null || scope === null || projectId === null) return;

      const parsed = parseBody(transitionBodySchema, request.body);
      if (!parsed.ok) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '有字段未填写或格式错误！');
        return;
      }
      const access = request.access;
      if (access?.memberId === undefined) return;

      try {
        const current = await findProjectById(db, scope, projectId);
        if (current === null) {
          sendError(reply, request.id, 404, ERROR_CODES.projectNotFound, '项目不存在');
          return;
        }

        const { project, event } = await transitionProjectStatus(db, scope, {
          projectId,
          toStatus: parsed.data.to,
          actorMemberId: access.memberId,
          actorPermissions: access.permissions,
          reason: parsed.data.reason,
          // 按预读状态校验，防止并发操作改变本次流转的含义。
          expectedFromStatus: current.status,
        });
        reply.type('application/json; charset=utf-8').send({
          project: serializeProject(project),
          event: {
            id: event.id,
            fromStatus: event.fromStatus,
            toStatus: event.toStatus,
            actorMemberId: event.actorMemberId,
            reason: event.reason,
            at: event.at,
          },
        });
      } catch (error) {
        if (handleProjectError(error, reply, request.id)) return;
        if (isDatabaseUnavailable(error, request, reply, deps)) return;
        throw error;
      }
    },
  );

  app.delete(
    '/company/projects/:projectId',
    { config: { access: { permission: 'company.project.delete', scope: 'tenant' } } },
    async (request, reply) => {
      const db = requireDb(request, reply);
      const scope = tenantScopeFrom(request, reply);
      const projectId = parseParam(request, reply);
      if (db === null || scope === null || projectId === null) return;
      const access = request.access;
      if (access?.memberId === undefined) return;

      try {
        await deleteProject(db, scope, {
          projectId,
          actorMemberId: access.memberId,
          actorPermissions: access.permissions,
        });
        reply.code(204).send();
      } catch (error) {
        if (
          error instanceof ProjectStatusError &&
          error.code === PROJECT_STATUS_ERROR_CODES.permissionDenied
        ) {
          sendError(reply, request.id, 403, ERROR_CODES.forbidden, '仅公司主管理员可删除项目');
          return;
        }
        if (handleProjectError(error, reply, request.id)) return;
        if (isDatabaseUnavailable(error, request, reply, deps)) return;
        throw error;
      }
    },
  );
}
