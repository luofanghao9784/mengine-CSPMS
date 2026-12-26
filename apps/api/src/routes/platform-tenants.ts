import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { redactPhone } from '@mengine/shared';

import '../session/session-types.ts';

import { passwordHashPolicyFrom } from '../auth/config.ts';
import { hashPassword } from '../auth/password.ts';
import { saveFollowup } from '../data/platform-customer-activity.ts';
import { changeCustomerService, readCustomerService } from '../data/platform-customer-service.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import {
  createPlatformTenant,
  deletePlatformTenant,
  findPlatformTenantById,
  getPlatformTenantOwner,
  transferPlatformTenantOwner,
  listPlatformTenants,
  setPlatformTenantActive,
  updatePlatformTenant,
  type PlatformTenantRecord,
} from '../data/platform-tenants.ts';
import type { PlatformWriteScope } from '../data/platform-system.ts';
import { platformAdminScopeOf } from '../data/platform-scope.ts';
import { findUserById } from '../data/users.ts';
import { generateInitialPassword } from '../db/tenant-create.ts';
import type { ApiEnv } from '../env.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import type { AppLogger } from '../logging.ts';

/**
 * F-88 平台级「监理公司（租户）管理」接口。
 *
 * 每个路由同时：
 *   1. 声明 `{ config: { access: { platformAdmin: true } } }`，由权限守卫强制平台标记；
 *   2. 在处理函数里复核 `users.is_platform_admin` 与 `is_active`（对齐 F-86 写法）。
 * 因此公司管理员令牌即使带 `X-Tenant-Id` 也只能拿到 403，不能借平台接口改他租户数据。
 */

export interface PlatformTenantsRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
  readonly env: ApiEnv;
}

/** 联系人电话与登录页同口径：去掉首尾空白后 3–20 位，且不得含任何空白（含内部空格）。 */
const phoneSchema = z
  .string()
  .trim()
  .min(3)
  .max(20)
  .refine((value) => !/\s/u.test(value), { message: '联系人电话不能包含空格' });

const listQuerySchema = z.object({
  lifecycle: z.literal('1').optional().transform((value) => value === '1'),
  stage: z.enum(['activation','project','record','using','paused','ended']).optional(),
  state: z.enum(['active', 'inactive']).optional(),
  q: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(10),
});

const tenantBodySchema = z.object({
  name: z.string().trim().min(1).max(100),
  contactName: z.string().trim().min(1).max(50),
  contactPhone: phoneSchema,
  remark: z.string().trim().max(200).optional(),
  isActive: z.boolean().default(true),
});

const serviceQuery = z.object({
  project: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  historyPage: z.coerce.number().int().min(1).max(1_000_000).default(1),
});
const change = z.object({ version: z.string().regex(/^\d{1,20}$/u), reason: z.string().trim().min(1).max(300) });
const projectChange = change.extend({ projectId: z.uuid(), reviewVersion: z.uuid() });
const serviceBody = z.discriminatedUnion('action', [
  change.extend({ action: z.literal('renewal_review'), reviewOn: z.iso.date() }).strict(),
  change.extend({ action: z.literal('renew'), until: z.iso.date() }).strict(),
  change.extend({ action: z.literal('terminate') }).strict(),
  change.extend({ action: z.literal('restore') }).strict(),
  projectChange.extend({ action: z.literal('retain'), until: z.iso.date() }).strict(),
  projectChange.extend({ action: z.literal('release') }).strict(),
]);

const followupBody = z.object({
  revision: z.uuid().nullable(),
  assignmentRevision: z.uuid().nullable().optional(),
  technicalSummary: z.string().trim().min(1).max(300).optional(),
  signals: z.array(z.enum(['login','project','unused','inactive','low','limited','solo','decline','longIdle'])).max(10),
  cause: z.enum(['preparation','suspended','staff','training','technical','other']),
  note: z.string().trim().min(1).max(500),
  outcome: z.enum(['scheduled','resolved','confirmed']),
  reviewOn: z.iso.date().optional(),
}).strict().refine((input) => (input.outcome === 'scheduled') === Boolean(input.reviewOn))
  .refine((input) => !input.technicalSummary || (input.cause === 'technical' && input.outcome === 'scheduled'));

const ownerTransferSchema = z.object({
  fromMemberId: z.string().uuid(),
  toMemberId: z.string().uuid(),
  reason: z.string().trim().min(1).max(300),
}).strict().refine((input) => input.fromMemberId !== input.toMemberId);

const takeover = z.object({
  fromMemberId: z.uuid(), reason: z.string().trim().min(1).max(300),
  authorization: z.string().trim().min(1).max(300), verified: z.literal(true),
});
const transferBody = z.union([
  ownerTransferSchema,
  takeover.extend({ toMemberId: z.uuid() }).strict().refine((input) => input.fromMemberId !== input.toMemberId),
  takeover.extend({ newOwner: z.object({ displayName: z.string().trim().min(1).max(50), phone: phoneSchema }).strict() }).strict(),
]);

const tenantIdSchema = z.object({ tenantId: z.string().uuid() });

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

function forbidden(reply: FastifyReply, requestId: string): void {
  sendError(reply, requestId, 403, ERROR_CODES.forbidden, '无权访问');
}

function tenantNotFound(reply: FastifyReply, requestId: string): void {
  sendError(reply, requestId, 404, ERROR_CODES.tenantNotFound, '公司不存在');
}

function invalidRequest(reply: FastifyReply, requestId: string): void {
  sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '请求不合法');
}

function isUniqueViolationError(error: unknown): error is { readonly code: '23505' } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { readonly code?: unknown }).code === '23505'
  );
}

/** 登录手机号冲突：只回冲突事实，不回显他公司/他账号的任何信息。 */
function tenantPhoneExists(reply: FastifyReply, requestId: string): void {
  sendError(reply, requestId, 409, ERROR_CODES.tenantPhoneExists, '该手机号已被使用，请更换联系人电话');
}

function tenantNameExists(reply: FastifyReply, requestId: string): void {
  sendError(reply, requestId, 409, ERROR_CODES.tenantNameExists, '公司名称已存在');
}

async function handleDbError(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: PlatformTenantsRoutesDeps,
  error: unknown,
): Promise<boolean> {
  if (isDbUnavailableError(error)) {
    deps.logger.warn(
      { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
      'database query failed',
    );
    databaseUnavailable(reply, request.id);
    return true;
  }
  if (isUniqueViolationError(error)) {
    // 只记录约束码，不写 pg 的 DETAIL（可能含手机号等业务值）。
    deps.logger.warn(
      { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown', dbCode: '23505' },
      'unique constraint violation',
    );
    tenantPhoneExists(reply, request.id);
    return true;
  }
  return false;
}

/**
 * 处理函数内复核平台管理员身份。权限守卫已挡一次，这里按 F-86 约定再查一次，
 * 避免将来路由声明写漏时把平台写接口暴露给公司账号。
 */
async function requirePlatformAdmin(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: PlatformTenantsRoutesDeps,
): Promise<PlatformWriteScope | null> {
  if (deps.db === null) {
    databaseUnavailable(reply, request.id);
    return null;
  }
  const session = request.session;
  if (!session) {
    forbidden(reply, request.id);
    return null;
  }

  let user;
  try {
    user = await findUserById(deps.db, session.userId);
  } catch (error) {
    if (isDbUnavailableError(error)) {
      deps.logger.warn(
        { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
        'database query failed',
      );
      databaseUnavailable(reply, request.id);
      return null;
    }
    throw error;
  }

  if (user === null) {
    forbidden(reply, request.id);
    return null;
  }
  const scope = platformAdminScopeOf(user);
  if (scope === null) {
    forbidden(reply, request.id);
    return null;
  }
  return { ...scope, tokenVersion: session.tokenVersion };
}

function tenantResponse(tenant: PlatformTenantRecord, includeContactPhone: boolean) {
  return {
    ...(tenant.stage && { stage: tenant.stage, serviceUntil: tenant.serviceUntil, canDelete: tenant.canDelete }),
    id: tenant.id,
    name: tenant.name,
    contactName: tenant.contactName ?? '',
    contactPhoneMasked: redactPhone(tenant.contactPhone) ?? '',
    ...(includeContactPhone ? { contactPhone: tenant.contactPhone ?? '' } : {}),
    remark: tenant.remark,
    projectCount: tenant.projectCount,
    totalFee: tenant.totalFee,
    isActive: tenant.isActive,
    createdAt: tenant.createdAt.toISOString(),
  };
}

export function registerPlatformTenantRoutes(app: FastifyInstance, deps: PlatformTenantsRoutesDeps): void {
  app.get('/platform/tenants/:tenantId/service', { config: { access: { platformAdmin: true } } }, async (request, reply) => {
    const scope = await requirePlatformAdmin(request, reply, deps);
    if (!scope || !deps.db) return;
    const params = tenantIdSchema.safeParse(request.params);
    const query = serviceQuery.safeParse(request.query);
    if (!params.success || !query.success) return invalidRequest(reply, request.id);
    try {
      const detail = await readCustomerService(deps.db, scope, params.data.tenantId, query.data.page, query.data.historyPage, query.data.project, request.platformRole === 'operations');
      if (!detail) return tenantNotFound(reply, request.id);
      if (request.platformRole === 'operations') {
        const { id, name, isActive, projectCount, createdAt } = detail.tenant;
        if (!isActive) return forbidden(reply, request.id);
        return reply.send({
          activityOnly: true, activity: detail.activity, history: detail.history, pageSize: detail.pageSize,
          tenant: { id, name, isActive, projectCount, createdAt,
            contactName: detail.tenant.contactName, contactPhoneMasked: redactPhone(detail.tenant.contactPhone) ?? '' },
          info: {
            stage: detail.info.stage, today: detail.info.today, version: detail.info.version,
            serviceUntil: detail.info.serviceUntil, renewalDue: detail.info.renewalDue && (!detail.activity.responsibleId || detail.activity.mine),
            renewalReviewOn: detail.info.renewalReviewOn, renewalNote: detail.info.renewalNote,
          },
        });
      }
      const { phone, ...info } = detail.info;
      reply.send({
        ...detail, tenant: tenantResponse(detail.tenant, false),
        info: { ...info, ownerPhoneMasked: redactPhone(phone) ?? '' },
      });
    } catch (error) {
      if (!(await handleDbError(request, reply, deps, error))) throw error;
    }
  });

  app.post('/platform/tenants/:tenantId/service', { config: { access: { platformAdmin: true } } }, async (request, reply) => {
    const scope = await requirePlatformAdmin(request, reply, deps);
    if (!scope || !deps.db) return;
    const params = tenantIdSchema.safeParse(request.params);
    const body = serviceBody.safeParse(request.body);
    if (!params.success || !body.success) return invalidRequest(reply, request.id);
    try {
      const result = await changeCustomerService(deps.db, scope, params.data.tenantId, body.data, request.platformRole === 'operations');
      if (result.kind === 'forbidden') return forbidden(reply, request.id);
      if (result.kind === 'notFound') return tenantNotFound(reply, request.id);
      if (result.kind === 'conflict') return sendError(reply, request.id, 409, ERROR_CODES.projectTransitionNotAllowed, result.message);
      reply.code(204).send();
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === '55P03') {
        return sendError(reply, request.id, 409, ERROR_CODES.projectTransitionNotAllowed, '项目正在变更，请刷新后办理');
      }
      if (!(await handleDbError(request, reply, deps, error))) throw error;
    }
  });

  app.post('/platform/tenants/:tenantId/followups', { config: { access: { platformAdmin: true } } }, async (request, reply) => {
    const scope = await requirePlatformAdmin(request, reply, deps);
    if (!scope || !deps.db) return;
    const params = tenantIdSchema.safeParse(request.params);
    const body = followupBody.safeParse(request.body);
    if (!params.success || !body.success) return invalidRequest(reply, request.id);
    try {
      const result = await saveFollowup(deps.db, scope, params.data.tenantId, body.data, request.platformRole === 'operations');
      if (result === 'forbidden') return forbidden(reply, request.id);
      if (result === 'date') return sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '复核日期须晚于今天');
      if (result !== 'saved') {
        const messages = {
          technical: '技术运维正在处理，验证恢复后再回访',
          unavailable: '公司不存在或已停用',
          stale: '跟进记录或使用情况已变化，请刷新后办理',
          unresolved: '仍有异常或没有待复核记录，请重新核对',
        };
        return sendError(reply, request.id, 409, ERROR_CODES.memberUpdateConflict, messages[result]);
      }
      reply.code(204).send();
    } catch (error) {
      if (!(await handleDbError(request, reply, deps, error))) throw error;
    }
  });

  app.get('/platform/tenants/:tenantId/owner', { config: { access: { platformAdmin: true } } }, async (request, reply) => {
    const scope = await requirePlatformAdmin(request, reply, deps);
    if (!scope || !deps.db) return;
    const params = tenantIdSchema.safeParse(request.params);
    if (!params.success) return invalidRequest(reply, request.id);
    try {
      const detail = await getPlatformTenantOwner(deps.db, scope, params.data.tenantId);
      if (!detail) return tenantNotFound(reply, request.id);
      const members = detail.members.map((member) => ({
        id: member.id,
        name: member.display_name,
        phoneMasked: redactPhone(member.phone) ?? '',
        isOwner: member.is_owner,
      }));
      reply.send({
        active: detail.active,
        owner: members.find((member) => member.isOwner) ?? null,
        candidates: detail.active ? members.filter((member) => !member.isOwner) : [],
        canTakeOver: detail.canTakeOver,
        staff: detail.staff.map((row) => ({ id: row.id, name: row.display_name, phoneMasked: redactPhone(row.phone) ?? '' })),
        history: detail.history,
      });
    } catch (error) {
      if (!(await handleDbError(request, reply, deps, error))) throw error;
    }
  });

  app.post('/platform/tenants/:tenantId/owner', { config: { access: { platformAdmin: true } } }, async (request, reply) => {
    const scope = await requirePlatformAdmin(request, reply, deps);
    if (!scope || !deps.db) return;
    const params = tenantIdSchema.safeParse(request.params);
    const body = transferBody.safeParse(request.body);
    if (!params.success || !body.success) return invalidRequest(reply, request.id);
    try {
      const input = body.data;
      const initialPassword = 'newOwner' in input ? generateInitialPassword() : undefined;
      const transfer = 'newOwner' in input
        ? { ...input, newOwner: { ...input.newOwner, passwordHash: await hashPassword(initialPassword!, passwordHashPolicyFrom(deps.env)) } }
        : input;
      const outcome = await transferPlatformTenantOwner(deps.db, scope, params.data.tenantId, transfer);
      if (outcome === 'phoneExists') return sendError(reply, request.id, 409, ERROR_CODES.tenantPhoneExists, '该手机号已被使用，请选择在职员工或更换手机号');
      if (outcome === 'forbidden') return forbidden(reply, request.id);
      if (outcome === 'unavailable') return sendError(reply, request.id, 409, ERROR_CODES.tenantDisabled, '公司不存在或已停用');
      if (outcome === 'conflict') {
        return sendError(reply, request.id, 409, ERROR_CODES.memberUpdateConflict, '管理员资格已变更，请重新打开后确认');
      }
      reply.header('Cache-Control', 'no-store').send({ ...outcome, initialPassword });
    } catch (error) {
      if (!(await handleDbError(request, reply, deps, error))) throw error;
    }
  });

  app.get(
    '/platform/tenants',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdmin(request, reply, deps);
      if (scope === null || deps.db === null) {
        return;
      }
      const parsed = listQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        invalidRequest(reply, request.id);
        return;
      }
      try {
        const result = await listPlatformTenants(deps.db, scope, parsed.data);
        reply.type('application/json; charset=utf-8').send({
          items: result.items.map((tenant) => tenantResponse(tenant, false)),
          total: result.total,
          page: parsed.data.page,
          pageSize: parsed.data.pageSize,
        });
      } catch (error) {
        if (await handleDbError(request, reply, deps, error)) {
          return;
        }
        throw error;
      }
    },
  );

  app.get(
    '/platform/tenants/:tenantId',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdmin(request, reply, deps);
      if (scope === null || deps.db === null) {
        return;
      }
      const params = tenantIdSchema.safeParse(request.params);
      if (!params.success) {
        tenantNotFound(reply, request.id);
        return;
      }
      try {
        const tenant = await findPlatformTenantById(deps.db, scope, params.data.tenantId);
        if (tenant === null) {
          tenantNotFound(reply, request.id);
          return;
        }
        // 编辑弹窗需要回填完整联系人电话；仅平台管理员可见，列表仍只给脱敏值。
        reply.type('application/json; charset=utf-8').send(tenantResponse(tenant, true));
      } catch (error) {
        if (await handleDbError(request, reply, deps, error)) {
          return;
        }
        throw error;
      }
    },
  );

  app.post(
    '/platform/tenants',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdmin(request, reply, deps);
      if (scope === null || deps.db === null) {
        return;
      }
      const parsed = tenantBodySchema.safeParse(request.body);
      if (!parsed.success) {
        invalidRequest(reply, request.id);
        return;
      }
      const input = parsed.data;

      // 初始口令只在本次响应里出现一次：不落库明文、不写日志/审计，列表与详情永不返回。
      // F-94（首登强制改密）尚未合并，先沿用现网做法；F-94 合并后改为首登强制改密。
      const initialPassword = generateInitialPassword();
      let passwordHash: string;
      try {
        passwordHash = await hashPassword(initialPassword, passwordHashPolicyFrom(deps.env));
      } catch (error) {
        deps.logger.error(
          { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
          'initial password hashing failed',
        );
        sendError(reply, request.id, 500, ERROR_CODES.internalError, '服务器内部错误');
        return;
      }

      try {
        const outcome = await createPlatformTenant(deps.db, scope, {
          name: input.name,
          contactName: input.contactName,
          contactPhone: input.contactPhone,
          remark: input.remark !== undefined && input.remark.length > 0 ? input.remark : null,
          isActive: input.isActive,
          ownerPasswordHash: passwordHash,
        });
        if (outcome.kind === 'forbidden') return forbidden(reply, request.id);
        if (outcome.kind === 'nameExists') {
          tenantNameExists(reply, request.id);
          return;
        }
        if (outcome.kind === 'phoneExists') {
          tenantPhoneExists(reply, request.id);
          return;
        }
        reply.code(201).type('application/json; charset=utf-8').send({
          tenant: tenantResponse(outcome.tenant, false),
          initialPassword,
        });
      } catch (error) {
        if (await handleDbError(request, reply, deps, error)) {
          return;
        }
        throw error;
      }
    },
  );

  app.patch(
    '/platform/tenants/:tenantId',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdmin(request, reply, deps);
      if (scope === null || deps.db === null) {
        return;
      }
      const params = tenantIdSchema.safeParse(request.params);
      const body = tenantBodySchema.extend({ profileOnly: z.boolean().optional() }).safeParse(request.body);
      if (!params.success || !body.success) {
        invalidRequest(reply, request.id);
        return;
      }
      const input = body.data;
      try {
        const outcome = await updatePlatformTenant(deps.db, scope, params.data.tenantId, {
          profileOnly: input.profileOnly === true,
          name: input.name,
          contactName: input.contactName,
          contactPhone: input.contactPhone,
          remark: input.remark !== undefined && input.remark.length > 0 ? input.remark : null,
          isActive: input.isActive,
        });
        if (outcome.kind === 'forbidden') return forbidden(reply, request.id);
        if (outcome.kind === 'statusChanged') return sendError(reply, request.id, 409, ERROR_CODES.tenantDisabled, '公司状态已变更，请重新打开后编辑');
        if (outcome.kind === 'ended') return sendError(reply, request.id, 409, ERROR_CODES.tenantDisabled, '已终止合作，请从客户详情恢复合作');
        if (outcome.kind === 'notFound') {
          tenantNotFound(reply, request.id);
          return;
        }
        if (outcome.kind === 'nameExists') {
          tenantNameExists(reply, request.id);
          return;
        }
        reply.type('application/json; charset=utf-8').send(tenantResponse(outcome.tenant, false));
      } catch (error) {
        if (await handleDbError(request, reply, deps, error)) {
          return;
        }
        throw error;
      }
    },
  );

  const setActive = (active: boolean) => async (request: FastifyRequest, reply: FastifyReply) => {
    const scope = await requirePlatformAdmin(request, reply, deps);
    if (scope === null || deps.db === null) {
      return;
    }
    const params = tenantIdSchema.safeParse(request.params);
    if (!params.success) {
      tenantNotFound(reply, request.id);
      return;
    }
    try {
      const outcome = await setPlatformTenantActive(deps.db, scope, params.data.tenantId, active);
      if (outcome.kind === 'forbidden') return forbidden(reply, request.id);
      if (outcome.kind === 'ended') return sendError(reply, request.id, 409, ERROR_CODES.tenantDisabled, '已终止合作，请从客户详情恢复合作');
      if (outcome.kind === 'notFound') {
        tenantNotFound(reply, request.id);
        return;
      }
      reply.type('application/json; charset=utf-8').send(tenantResponse(outcome.tenant, false));
    } catch (error) {
      if (await handleDbError(request, reply, deps, error)) {
        return;
      }
      throw error;
    }
  };

  app.post(
    '/platform/tenants/:tenantId/activate',
    { config: { access: { platformAdmin: true } } },
    setActive(true),
  );

  app.post(
    '/platform/tenants/:tenantId/deactivate',
    { config: { access: { platformAdmin: true } } },
    setActive(false),
  );

  app.delete(
    '/platform/tenants/:tenantId',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdmin(request, reply, deps);
      if (scope === null || deps.db === null) {
        return;
      }
      const params = tenantIdSchema.safeParse(request.params);
      if (!params.success) {
        tenantNotFound(reply, request.id);
        return;
      }
      try {
        const outcome = await deletePlatformTenant(deps.db, scope, params.data.tenantId);
        if (outcome.kind === 'forbidden') return forbidden(reply, request.id);
        if (outcome.kind === 'ended') return sendError(reply, request.id, 409, ERROR_CODES.tenantDisabled, '已终止合作的客户须保留服务记录');
        if (outcome.kind === 'notFound') {
          tenantNotFound(reply, request.id);
          return;
        }
        if (outcome.kind === 'hasHistory') {
          return sendError(reply, request.id, 409, ERROR_CODES.projectDeleteNotAllowed, '公司已使用，请在客户详情办理终止合作');
        }
        if (outcome.kind === 'hasRetention') {
          return sendError(reply, request.id, 409, ERROR_CODES.projectDeleteNotAllowed, '公司仍有项目处于资料保管期，不能删除');
        }
        if (outcome.kind === 'hasBilling') {
          sendError(reply, request.id, 409, ERROR_CODES.projectDeleteNotAllowed, '公司下有项目已登记平台收费，不能删除公司');
          return;
        }
        if (outcome.kind === 'hasUnfinishedProjects') {
          sendError(
            reply,
            request.id,
            409,
            ERROR_CODES.tenantHasUnfinishedProjects,
            '公司下仍有未结束项目，不能删除',
          );
          return;
        }
        reply.code(204).send();
      } catch (error) {
        if (await handleDbError(request, reply, deps, error)) {
          return;
        }
        throw error;
      }
    },
  );
}