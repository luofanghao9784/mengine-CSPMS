import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { redactPhone } from '@mengine/shared';
import { z } from 'zod';

import '../session/session-types.ts';

import { hashPassword } from '../auth/password.ts';
import { MAX_PASSWORD_CHARS } from '../auth/constants.ts';
import { findCredentialById, updatePasswordHash } from '../data/users.ts';
import { passwordHashPolicyFrom } from '../auth/config.ts';
import {
  describeRegionCodes,
  listRegionChildren,
  regionDirectoryMeta,
  regionLevel,
  resolveRegionPath,
} from '../data/authority-regions.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { DataError, DATA_ERROR_CODES } from '../data/errors.ts';
import {
  createParty,
  findPartyById,
  findPartyWithProjects,
  listParties,
  lockPartyForEdit,
  syncPartyProjects,
  updateParty,
} from '../data/parties.ts';
import { revokePartyAccountSessions } from '../data/party-account-sessions.ts';
import { openPartyAccount } from '../data/party-accounts.ts';
import { findPartyDetail } from '../data/party-detail.ts';
import {
  activateParty,
  deactivateParty,
  partyDeleteReasonMessage,
  softDeleteParty,
} from '../data/party-state.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import type { ApiEnv } from '../env.ts';
import type { AppLogger } from '../logging.ts';
import { scopeFromAccess } from '../permissions/scope.ts';
import type { PartyListItem } from '../data/types.ts';
import { accountContactPhoneSchema } from './party-accounts.ts';

const CREDIT_CODE_PATTERN = /^[0-9A-HJ-NPQRTUWXY]{18}$/u;
const PHONE_PATTERN = /^[0-9+\-() ]{5,30}$/u;

const partyTypeSchema = z.enum(['authority', 'owner', 'contractor']);

const nullableText = (max: number) => z.string().trim().max(max).nullish();

/**
 * F-97-9：新建单位时可携带首联系人并同一事务开户。
 * 联系电话字段复用联系人接口的校验（拒掩码、拒内部空白），不接受表单指定口令或 mode。
 */
const firstContactSchema = z
  .object({
    name: z.string().trim().min(1).max(50),
    phone: accountContactPhoneSchema,
    projectIds: z
      .array(z.string().uuid().transform((value) => value.toLowerCase()))
      .max(200)
      .optional(),
    partyAccess: z.number().int().min(0).max(7).optional(),
  })
  .strict();

export const createPartyBodySchema = z.object({
  type: partyTypeSchema,
  name: z.string().trim().min(1).max(120),
  creditCode: nullableText(64),
  region: nullableText(200),
  regionCodes: z.array(z.string()).max(3).nullish(),
  contactName: nullableText(60),
  contactPhone: nullableText(30),
  remark: nullableText(1000),
  isActive: z.boolean().optional(),
  projectIds: z.array(z.string().uuid()).max(200).optional(),
  firstContact: firstContactSchema.optional(),
});

// 仅公司侧新建单位时允许为首联系人设置初始密码，其他开户和编辑入口保留原约束。
const companyCreateSchema = createPartyBodySchema.extend({
  firstContact: firstContactSchema.extend({
    initialPassword: z.string().min(8).max(MAX_PASSWORD_CHARS).refine(value => value.trim().length >= 8).optional(),
  }).optional(),
});

export const patchPartyBodySchema = z.object({
  type: partyTypeSchema.optional(),
  name: z.string().trim().min(1).max(120).optional(),
  creditCode: nullableText(64),
  region: nullableText(200),
  regionCodes: z.array(z.string()).max(3).nullish(),
  contactName: nullableText(60),
  contactPhone: nullableText(30),
  remark: nullableText(1000),
  isActive: z.boolean().optional(),
  projectIds: z.array(z.string().uuid()).max(200).optional(),
});

const listQuerySchema = z.object({
  type: partyTypeSchema,
  search: z.string().trim().max(100).optional().default(''),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(10),
});

const partyIdParamSchema = z.object({ partyId: z.string().uuid() });

/** 单资源详情 / 编辑 / 删除必须显式带类型；不保留无类型别名。 */
const partyTypeQuerySchema = z.object({ type: partyTypeSchema });

/** F-97-10：地区选项接口只接受省级(2 位)或市级(4 位)代码作为 parent。 */
const regionQuerySchema = z.object({ parent: z.string().optional() });
/** F-90-4 平台侧选项接口复用同一 parent 规则，避免两边格式口径漂移。 */
export const REGION_PARENT_PATTERN = /^(?:\d{2}|\d{4})$/u;

/** 派生的地区字段只由服务端计算，请求体出现即视为伪造 level。 */
const FORBIDDEN_REGION_DERIVED_KEYS = [
  'level',
  'regionLevel',
  'regionPath',
  'regionNames',
] as const;

export function rawBodyHasKey(body: unknown, key: string): boolean {
  return (
    typeof body === 'object' &&
    body !== null &&
    Object.prototype.hasOwnProperty.call(body, key)
  );
}

export function hasDerivedRegionField(body: unknown): boolean {
  return FORBIDDEN_REGION_DERIVED_KEYS.some((key) => rawBodyHasKey(body, key));
}

/** 回读结构化路径：名称由目录推导，代码缺目录时退回代码本身。 */
function presentRegion(party: PartyListItem) {
  const regionCodes =
    party.regionCodes === null || party.regionCodes.length === 0 ? null : [...party.regionCodes];
  return {
    regionCodes,
    regionPath: regionCodes === null ? null : describeRegionCodes(regionCodes),
    level: regionCodes === null ? null : regionLevel(regionCodes),
  };
}

/** 对外响应里的联系电话一律脱敏（前 3 后 4）。 */
export function presentParty(party: PartyListItem) {
  return {
    ...party,
    ...presentRegion(party),
    contactPhone: redactPhone(party.contactPhone) ?? null,
  };
}

/** 详情里的单位资料只保留白名单字段，不返回租户内部列与时间戳。 */
export function presentPartyDetail(party: PartyListItem) {
  return {
    id: party.id,
    type: party.type,
    name: party.name,
    creditCode: party.creditCode,
    region: party.region,
    ...presentRegion(party),
    contactName: party.contactName,
    contactPhone: redactPhone(party.contactPhone) ?? null,
    remark: party.remark,
    isActive: party.isActive,
    projectIds: [...party.projectIds],
    projectCount: party.projectCount,
    workerCount: party.workerCount,
    accountStatus: party.accountStatus,
  };
}

/**
 * 「历史联系人文字」：parties.contact_name / contact_phone 旧文字，不是账号。
 * 两项都空返回 null；电话沿用公共脱敏工具。
 */
export function presentLegacyContact(party: PartyListItem) {
  const name =
    party.contactName === null || party.contactName.length === 0 ? null : party.contactName;
  const phone =
    party.contactPhone === null || party.contactPhone.length === 0 ? null : party.contactPhone;
  if (name === null && phone === null) {
    return null;
  }
  return { name, phoneMasked: phone === null ? null : (redactPhone(phone) ?? null) };
}

export interface PartyRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
  readonly env: ApiEnv;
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

export function handleKnownError(
  error: unknown,
  reply: FastifyReply,
  requestId: string,
): boolean {
  if (error instanceof DataError && error.code === DATA_ERROR_CODES.projectNotFound) {
    sendError(reply, requestId, 404, ERROR_CODES.partyProjectInvalid, error.message);
    return true;
  }
  if (error instanceof DataError && error.code === DATA_ERROR_CODES.memberPhoneExists) {
    sendError(reply, requestId, 409, ERROR_CODES.memberPhoneExists, '联系电话已存在');
    return true;
  }
  if (error instanceof DataError && error.code === DATA_ERROR_CODES.invalidPartyAccess) {
    sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '访问位必须是 0–7 的整数');
    return true;
  }
  if (error instanceof DataError && error.code === DATA_ERROR_CODES.memberInactive) {
    sendError(reply, requestId, 409, ERROR_CODES.accountDisabled, '该单位当前不可用');
    return true;
  }
  if (error instanceof DataError && error.code === DATA_ERROR_CODES.memberNotFound) {
    sendError(reply, requestId, 404, ERROR_CODES.notFound, '联系人不存在');
    return true;
  }
  if (isPgErrorCode(error, '23505')) {
    // 首联系人同时创建用户与单位：先区分全局手机号唯一约束，再落到单位重名。
    if (
      pgConstraintName(error) === 'users_phone_key' ||
      (error instanceof Error && error.message.includes('users_phone_key'))
    ) {
      sendError(reply, requestId, 409, ERROR_CODES.memberPhoneExists, '联系电话已存在');
      return true;
    }
    sendError(reply, requestId, 409, ERROR_CODES.partyNameExists, '同类型下单位名称已存在');
    return true;
  }
  if (isPgErrorCode(error, '23503')) {
    // 租户成员（外部联系人）挂靠与项目成员挂靠要返回不同错误码，不能一律报成项目占用。
    if (pgConstraintName(error) === 'tenant_members_party_fkey') {
      sendError(reply, requestId, 409, ERROR_CODES.partyInUse, '参建单位仍有成员挂靠，不能删除');
    } else {
      sendError(reply, requestId, 409, ERROR_CODES.partyProjectInUse, '关联项目仍有成员挂靠，不能移除');
    }
    return true;
  }
  return false;
}

function tenantScopeOf(request: FastifyRequest) {
  if (request.access === undefined) {
    throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
  }
  const scope = scopeFromAccess(request.access);
  if (scope.kind !== 'tenant') {
    throw new Error('参建单位接口须在公司租户范围上下文执行');
  }
  return scope;
}

export function normalized(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return value.length === 0 ? null : value;
}

export function validateCreditCode(value: string | null, required: boolean): string | null {
  if (value === null) {
    return required ? '建设单位必须填写统一社会信用代码' : null;
  }
  if (!CREDIT_CODE_PATTERN.test(value)) {
    return '统一社会信用代码须为 18 位数字或大写字母，不含 I、O、S、V、Z';
  }
  return null;
}

export function validatePhone(value: string | null): string | null {
  if (value !== null && !PHONE_PATTERN.test(value)) {
    return '联系电话格式不正确';
  }
  return null;
}

function parseOrReply<T>(
  schema: z.ZodType<T>,
  value: unknown,
  reply: FastifyReply,
  requestId: string,
): T | undefined {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '有字段未填写或格式错误！');
    return undefined;
  }
  return parsed.data;
}

export function registerPartyRoutes(app: FastifyInstance, deps: PartyRoutesDeps): void {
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

  app.get(
    '/company/party-regions',
    { config: { access: { permission: 'company.party.view', scope: 'tenant' } } },
    async (request, reply) => {
      const query = parseOrReply(regionQuerySchema, request.query, reply, request.id);
      if (query === undefined) {
        return;
      }
      const parent = query.parent;
      if (parent !== undefined && !REGION_PARENT_PATTERN.test(parent)) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '地区代码格式不正确');
        return;
      }
      const items = listRegionChildren(parent);
      if (items === null) {
        sendError(reply, request.id, 404, ERROR_CODES.notFound, '该地区不存在');
        return;
      }
      reply.type('application/json; charset=utf-8').send({
        meta: {
          version: regionDirectoryMeta.version,
          source: regionDirectoryMeta.source,
        },
        items,
      });
    },
  );

  app.get(
    '/company/parties',
    { config: { access: { permission: 'company.party.view', scope: 'tenant' } } },
    async (request, reply) => {
      const query = parseOrReply(listQuerySchema, request.query, reply, request.id);
      if (query === undefined) {
        return;
      }

      const result = await runWithDb(request, reply, async (db) => {
        const scope = tenantScopeOf(request);
        return listParties(db, scope, {
          type: query.type,
          search: query.search,
          page: query.page,
          pageSize: query.pageSize,
        });
      });
      if (result === undefined) {
        return;
      }

      reply
        .type('application/json; charset=utf-8')
        .send({
          items: result.items.map(presentParty),
          total: result.total,
          page: query.page,
          pageSize: query.pageSize,
        });
    },
  );

  app.get(
    '/company/parties/:partyId',
    { config: { access: { permission: 'company.party.view', scope: 'tenant' } } },
    async (request, reply) => {
      const params = parseOrReply(partyIdParamSchema, request.params, reply, request.id);
      if (params === undefined) {
        return;
      }
      const query = parseOrReply(partyTypeQuerySchema, request.query, reply, request.id);
      if (query === undefined) {
        return;
      }

      const detail = await runWithDb(request, reply, async (db) => {
        const scope = tenantScopeOf(request);
        return findPartyDetail(db, scope, params.partyId, query.type);
      });
      if (detail === undefined) {
        return;
      }
      if (detail === null) {
        sendError(reply, request.id, 404, ERROR_CODES.notFound, '该单位不存在');
        return;
      }

      reply.type('application/json; charset=utf-8').send({
        party: presentPartyDetail(detail.party),
        legacyContact: presentLegacyContact(detail.party),
        accounts: detail.accounts.map((account) => ({
          memberId: account.memberId,
          name: account.name,
          phoneMasked: redactPhone(account.phone) ?? null,
          isActive: account.isActive,
          partyAccess: account.partyAccess,
          projectIds: [...account.projectIds],
          accountStatus: 'opened' as const,
        })),
        projects: detail.projects.map((project) => ({ id: project.id, name: project.name })),
      });
    },
  );

  app.post(
    '/company/parties',
    { config: { access: { permission: 'company.party.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const body = parseOrReply(companyCreateSchema, request.body, reply, request.id);
      if (body === undefined) {
        return;
      }

      const creditCode = normalized(body.creditCode);
      const contactPhone = normalized(body.contactPhone);
      const projectIds = body.projectIds ?? [];

      if (hasDerivedRegionField(request.body)) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '不接受地区派生字段');
        return;
      }
      const regionCodesProvided = rawBodyHasKey(request.body, 'regionCodes');
      if (regionCodesProvided && body.type !== 'authority') {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '仅主管部门可设置地区路径');
        return;
      }
      let regionCodes: readonly string[] | null = null;
      if (body.regionCodes !== undefined && body.regionCodes !== null) {
        if (resolveRegionPath(body.regionCodes) === null) {
          sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '地区省市区路径不正确');
          return;
        }
        regionCodes = body.regionCodes;
      }

      if (body.type === 'authority' && projectIds.length > 0) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '主管部门不能关联项目');
        return;
      }

      const creditError = validateCreditCode(creditCode, body.type === 'owner');
      if (creditError !== null) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, creditError);
        return;
      }
      const phoneError = validatePhone(contactPhone);
      if (phoneError !== null) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, phoneError);
        return;
      }

      const created = await runWithDb(request, reply, async (db) => {
        const scope = tenantScopeOf(request);
        return db.transaction(async (tx) => {
          const party = await createParty(tx, scope, {
            type: body.type,
            name: body.name,
            creditCode,
            region: normalized(body.region),
            regionCodes,
            contactName: normalized(body.contactName),
            contactPhone,
            remark: normalized(body.remark),
            isActive: body.isActive ?? true,
          });
          await syncPartyProjects(tx, scope, party.id, projectIds);

          // F-97-9：首联系人与单位同一事务开户；任何一步失败整体回滚，不留孤立用户/成员。
          const account =
            body.firstContact === undefined
              ? null
              : await openPartyAccount(
                  tx,
                  scope,
                  {
                    partyId: party.id,
                    type: party.type,
                    name: body.firstContact.name,
                    phone: body.firstContact.phone,
                    ...(body.firstContact.projectIds === undefined
                      ? {}
                      : { projectIds: body.firstContact.projectIds }),
                    ...(body.firstContact.partyAccess === undefined
                      ? {}
                      : { partyAccess: body.firstContact.partyAccess }),
                  },
                  passwordHashPolicyFrom(deps.env),
                );

          const initialPassword = body.firstContact?.initialPassword;
          if (account && initialPassword !== undefined) {
            // 只更新本事务刚创建的用户，沿用强制首次改密标志。任一步失败与单位一并回滚。
            const user = await findCredentialById(tx, account.account.userId);
            const hash = await hashPassword(initialPassword, passwordHashPolicyFrom(deps.env));
            if (!user || !await updatePasswordHash(tx, user.id, user.passwordHash, hash)) {
              throw new Error('首联系人初始密码设置失败');
            }
          }
          const saved = await findPartyWithProjects(tx, scope, party.id, party.type);
          return { party: saved, account };
        });
      });
      if (created === undefined) {
        return;
      }
      if (created.party === null) {
        throw new Error('创建参建单位后未能读回');
      }

      const response = presentParty(created.party);
      if (created.account === null) {
        reply.code(201).type('application/json; charset=utf-8').send(response);
        return;
      }
      // 一次性口令只在此次响应出现一次；不写库、不进日志/审计。
      reply
        .header('cache-control', 'no-store')
        .code(201)
        .type('application/json; charset=utf-8')
        .send({
          ...response,
          account: {
            memberId: created.account.account.memberId,
            name: created.account.account.name,
            phoneMasked: redactPhone(created.account.account.phone) ?? null,
            isActive: created.account.account.isActive,
            partyAccess: created.account.account.partyAccess,
            projectIds: [...created.account.account.projectIds],
            accountStatus: 'opened' as const,
          },
          ...(body.firstContact?.initialPassword === undefined
            ? { temporaryPassword: created.account.temporaryPassword }
            : {}),
        });
    },
  );

  app.patch(
    '/company/parties/:partyId',
    { config: { access: { permission: 'company.party.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const params = parseOrReply(partyIdParamSchema, request.params, reply, request.id);
      if (params === undefined) {
        return;
      }
      const query = parseOrReply(partyTypeQuerySchema, request.query, reply, request.id);
      if (query === undefined) {
        return;
      }
      const body = parseOrReply(patchPartyBodySchema, request.body, reply, request.id);
      if (body === undefined) {
        return;
      }
      if (body.type !== undefined) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '参建单位类型不可修改');
        return;
      }
      if (hasDerivedRegionField(request.body)) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '不接受地区派生字段');
        return;
      }
      const regionCodesProvided = rawBodyHasKey(request.body, 'regionCodes');
      if (regionCodesProvided && query.type !== 'authority') {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '仅主管部门可设置地区路径');
        return;
      }
      let regionCodesUpdate: readonly string[] | null | undefined;
      if (body.regionCodes === undefined) {
        regionCodesUpdate = undefined;
      } else if (body.regionCodes === null) {
        regionCodesUpdate = null;
      } else {
        if (resolveRegionPath(body.regionCodes) === null) {
          sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '地区省市区路径不正确');
          return;
        }
        regionCodesUpdate = body.regionCodes;
      }

      const updated = await runWithDb(request, reply, async (db) => {
        const scope = tenantScopeOf(request);
        const existing = await findPartyById(db, scope, params.partyId, query.type);
        if (existing === null) {
          return 'not-found' as const;
        }

        const creditCode = normalized(body.creditCode);
        const contactPhone = normalized(body.contactPhone);
        if (body.creditCode !== undefined) {
          const creditError = validateCreditCode(creditCode, existing.type === 'owner');
          if (creditError !== null) {
            return { error: creditError } as const;
          }
        }
        if (body.contactPhone !== undefined) {
          const phoneError = validatePhone(contactPhone);
          if (phoneError !== null) {
            return { error: phoneError } as const;
          }
        }
        if (existing.type === 'authority' && (body.projectIds?.length ?? 0) > 0) {
          return { error: '主管部门不能关联项目' } as const;
        }

        return db.transaction(async (tx) => {
          if (!(await lockPartyForEdit(tx, scope, params.partyId, query.type))) {
            return null;
          }

          // 资料字段与状态位分开写：isActive 只走事务内状态服务，不直接 UPDATE parties。
          const saved = await updateParty(tx, scope, params.partyId, query.type, {
            name: body.name,
            creditCode: body.creditCode === undefined ? undefined : creditCode,
            region: body.region === undefined ? undefined : normalized(body.region),
            regionCodes: regionCodesUpdate,
            contactName:
              body.contactName === undefined ? undefined : normalized(body.contactName),
            contactPhone: body.contactPhone === undefined ? undefined : contactPhone,
            remark: body.remark === undefined ? undefined : normalized(body.remark),
          });
          // 预检之后类型/软删状态若有变化，写条件会拦下；此时不落状态与项目变更。
          if (saved === null) {
            return null;
          }

          if (body.isActive !== undefined) {
            const transition = body.isActive
              ? await activateParty(tx, scope, params.partyId, query.type)
              : await deactivateParty(tx, scope, params.partyId, query.type);
            if (transition === 'not-found') {
              // 与资料更新在同一事务：抛错让资料写入一起回滚，不能留下半更新。
              throw new Error('参建单位状态更新时已不存在');
            }
            if (transition.affectedUserIds.length > 0) {
              await revokePartyAccountSessions(tx, transition.affectedUserIds);
            }
          }

          if (body.projectIds !== undefined) {
            await syncPartyProjects(tx, scope, params.partyId, body.projectIds);
          }
          return findPartyWithProjects(tx, scope, params.partyId, query.type);
        });
      });
      if (updated === undefined) {
        return;
      }
      if (updated === 'not-found' || updated === null) {
        sendError(reply, request.id, 404, ERROR_CODES.notFound, '该单位不存在');
        return;
      }
      if ('error' in updated) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, updated.error);
        return;
      }

      reply.type('application/json; charset=utf-8').send(presentParty(updated));
    },
  );

  app.delete(
    '/company/parties/:partyId',
    { config: { access: { permission: 'company.party.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const params = parseOrReply(partyIdParamSchema, request.params, reply, request.id);
      if (params === undefined) {
        return;
      }
      const query = parseOrReply(partyTypeQuerySchema, request.query, reply, request.id);
      if (query === undefined) {
        return;
      }

      const result = await runWithDb(request, reply, async (db) => {
        const scope = tenantScopeOf(request);
        return db.transaction(async (tx) =>
          softDeleteParty(tx, scope, params.partyId, query.type),
        );
      });
      if (result === undefined) {
        return;
      }

      if (result.outcome === 'not-found') {
        sendError(reply, request.id, 404, ERROR_CODES.notFound, '该单位不存在');
        return;
      }
      if (result.outcome === 'in-use') {
        sendError(
          reply,
          request.id,
          409,
          ERROR_CODES.partyInUse,
          partyDeleteReasonMessage(result.reason),
        );
        return;
      }
      reply.code(204).send();
    },
  );

}
