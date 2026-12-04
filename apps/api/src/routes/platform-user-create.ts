import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import { passwordHashPolicyFrom } from '../auth/config.ts';
import { hashPassword } from '../auth/password.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { createPlatformUser } from '../data/platform-user-create.ts';
import type { PlatformAdminScope } from '../data/platform-scope.ts';
import { PLATFORM_USER_EDITABLE_ROLE_CODES } from '../data/platform-user-policy.ts';
import { findPlatformUserDetail } from '../data/platform-users.ts';
import { generateOneTimePassword } from '../data/users.ts';
import type { ApiEnv } from '../env.ts';
import { ERROR_CODES } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import {
  databaseUnavailable,
  invalidRequest,
  requirePlatformAdmin,
  sendError,
} from './platform-users.ts';

/**
 * F-91-2 平台管理员在明确选择的启用公司创建全新用户。
 *
 * 请求体只接收公司、手机号、真实姓名、三档公司角色、可选身份证后 6 位与成员启用状态；
 * 口令、平台标记、owner、company_admin 等一律不在白名单，多余字段直接 400。
 * 创建成功仅本次响应返回一次系统生成的一次性口令，后续详情/列表永不返回。
 *
 * 平台管理员正向可写；公司管理员、特殊/普通/只读、外部单位账号与未登录均被门闸拒绝。
 */

export interface PlatformUserCreateRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
  readonly env: ApiEnv;
}

/** 与平台开通/公司成员同口径：去首尾空白后 3–20 位，且不得含任何空白（含内部空格）。 */
export const platformUserCreatePhoneSchema = z
  .string()
  .trim()
  .min(3)
  .max(20)
  .refine((value) => !/\s/u.test(value), { message: '手机号不能包含空格' });

/** 姓名允许先通过 schema 去首尾空白，再由路由给出 PC-48 B4 的缺姓名提示。 */
export const platformUserCreateBodySchema = z
  .object({
    tenantId: z.string().uuid(),
    phone: platformUserCreatePhoneSchema,
    name: z.string().trim().max(50).optional(),
    roleCode: z.enum(PLATFORM_USER_EDITABLE_ROLE_CODES),
    idCardLast6: z
      .union([z.string().trim().regex(/^[0-9]{6}$/u), z.null()])
      .optional(),
    active: z.boolean().default(true),
  })
  .strict();

export function platformUserNameMissing(name: string | undefined): boolean {
  return name === undefined || name.length === 0;
}

function phoneExists(reply: FastifyReply, requestId: string): void {
  sendError(reply, requestId, 409, ERROR_CODES.memberPhoneExists, '手机号已存在');
}

/** 不存在与停用同一安全文案：不回显公司 ID、名称或联系人信息。 */
function tenantUnavailable(
  reply: FastifyReply,
  requestId: string,
  kind: 'tenantNotFound' | 'tenantInactive',
): void {
  if (kind === 'tenantNotFound') {
    sendError(reply, requestId, 404, ERROR_CODES.tenantNotFound, '公司不存在或已停用');
    return;
  }
  sendError(reply, requestId, 409, ERROR_CODES.tenantDisabled, '公司不存在或已停用');
}

export function registerPlatformUserCreateRoutes(
  app: FastifyInstance,
  deps: PlatformUserCreateRoutesDeps,
): void {
  app.post(
    '/platform/users',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope: PlatformAdminScope | null = await requirePlatformAdmin(request, reply, deps);
      if (scope === null || deps.db === null) {
        return;
      }

      const parsed = platformUserCreateBodySchema.safeParse(request.body);
      if (!parsed.success) {
        invalidRequest(reply, request.id);
        return;
      }
      const input = parsed.data;
      const name = input.name;
      if (name === undefined || platformUserNameMissing(name)) {
        sendError(
          reply,
          request.id,
          400,
          ERROR_CODES.invalidRequest,
          '用户添加失败,真实姓名未输入！',
        );
        return;
      }

      const temporaryPassword = generateOneTimePassword();
      let passwordHash: string;
      try {
        passwordHash = await hashPassword(temporaryPassword, passwordHashPolicyFrom(deps.env));
      } catch (error) {
        deps.logger.error(
          { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
          'platform user password hashing failed',
        );
        sendError(reply, request.id, 500, ERROR_CODES.internalError, '服务器内部错误');
        return;
      }

      try {
        const outcome = await createPlatformUser(deps.db, scope, {
          tenantId: input.tenantId,
          phone: input.phone,
          name,
          roleCode: input.roleCode,
          idCardLast6: input.idCardLast6 ?? null,
          isActive: input.active,
          passwordHash,
        });
        if (outcome.kind === 'phoneExists') {
          phoneExists(reply, request.id);
          return;
        }
        if (outcome.kind === 'tenantNotFound' || outcome.kind === 'tenantInactive') {
          tenantUnavailable(reply, request.id, outcome.kind);
          return;
        }

        const member = await findPlatformUserDetail(deps.db, scope, outcome.member.memberId);
        if (member === null) {
          throw new Error('创建平台用户后读回详情失败');
        }
        // 一次性口令只在此成功响应里出现一次；详情/列表与任何 GET 都不返回。
        reply.code(201).type('application/json; charset=utf-8').send({
          // `findPlatformUserDetail` 只构造 F-91-1 详情白名单字段；原样返回不扩大字段面。
          member,
          temporaryPassword,
        });
      } catch (error) {
        if (isDbUnavailableError(error)) {
          deps.logger.warn(
            { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
            'database query failed',
          );
          databaseUnavailable(reply, request.id);
          return;
        }
        throw error;
      }
    },
  );
}