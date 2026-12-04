import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import { isDbUnavailableError } from '../data/db-unavailable.ts';
import {
  PlatformUserStateError,
  deletePlatformUserMember,
} from '../data/platform-user-state.ts';
import { ERROR_CODES, type ErrorCode } from '../errors.ts';
import {
  databaseUnavailable,
  invalidRequest,
  requirePlatformAdmin,
  type PlatformUsersRoutesDeps,
} from './platform-users.ts';

/**
 * F-91-6 平台批量删除选中成员（立达「删除选中」）。
 *
 * 口径：
 * - 请求体只接收 `memberIds`（UUID 字符串数组，1–50 个），未知字段一律 400；
 *   整批在写入任何数据前完成校验，空批/超限/非法 ID 不产生任何写入。
 * - 路由声明 `{ access: { platformAdmin: true } }`，处理函数再复核平台标记；
 *   非平台账号整批 403/401，不返回任何逐条结果，也不写数据。
 * - 按输入顺序逐条处理，每条单独一个事务，直接复用 F-91-4 的
 *   `deletePlatformUserMember`（自带资格复核、软删除与同事务全会话吊销）。
 *   **已成功的条目不回滚**：后续条目失败只影响该条；数据库不可用整批 503，
 *   未知异常不吞、交由全局 500（不返回部分成功的 200）。
 * - 同一个 ID 只执行一次（第一次出现的位置），之后每次再出现都明确失败；
 *   去重按规范化小写 UUID 判断，避免大小写绕过。
 * - 逐条结果只含白名单字段与安全文案，不泄露公司名、公司 ID、手机号、姓名、
 *   角色等他公司资料；不存在/平台管理员/外部单位成员统一为「成员不存在」。
 */

export type PlatformUserBatchDeleteRoutesDeps = PlatformUsersRoutesDeps;

/** 单批上限；与立达/F-95 批删口径一致。 */
export const PLATFORM_USER_BATCH_DELETE_MAX = 50;

/** 重复 ID 的固定安全文案；复用既有 `INVALID_REQUEST`，不新增错误码。 */
export const DUPLICATE_MEMBER_MESSAGE = '重复的成员，已忽略';

export const platformUserBatchDeleteBodySchema = z
  .object({
    memberIds: z
      .array(z.string().uuid())
      .min(1)
      .max(PLATFORM_USER_BATCH_DELETE_MAX),
  })
  .strict();

/** 去重键：UUID 大小写不敏感，统一转小写后再比较。 */
export function batchDeleteMemberKey(memberId: string): string {
  return memberId.toLowerCase();
}

export interface BatchDeleteFailure {
  readonly code: ErrorCode;
  readonly message: string;
}

/**
 * 把 F-91-4 的业务拒绝映射成逐条结果里的既有错误码与安全文案。
 *
 * 与单条删除路由同一 HTTP 语义：不存在 404、受保护目标 403、已停用/已删除 409。
 * 其余（含将来新增的业务码）一律兜底为 `INVALID_REQUEST` + 通用文案，绝不回显
 * 任何目标资料。
 */
export function batchDeleteFailureFor(error: PlatformUserStateError): BatchDeleteFailure {
  switch (error.code) {
    case 'memberNotFound':
      return { code: ERROR_CODES.notFound, message: '成员不存在' };
    case 'targetForbidden':
      return { code: ERROR_CODES.forbidden, message: '无权操作' };
    case 'memberInactive':
      return { code: ERROR_CODES.memberAlreadyInactive, message: '该成员已停用或已删除' };
    case 'memberActive':
      return { code: ERROR_CODES.memberAlreadyExists, message: '该成员已启用' };
    case 'accountActivationRequiresConfirmation':
      return { code: ERROR_CODES.accountDisabled, message: '该账号当前无法操作' };
    default:
      return { code: ERROR_CODES.invalidRequest, message: '请求不合法' };
  }
}

type BatchDeleteResult =
  | { readonly memberId: string; readonly ok: true }
  | {
      readonly memberId: string;
      readonly ok: false;
      readonly code: ErrorCode;
      readonly message: string;
    };

export function registerPlatformUserBatchDeleteRoutes(
  app: FastifyInstance,
  deps: PlatformUserBatchDeleteRoutesDeps,
): void {
  app.post(
    '/platform/users/batch-delete',
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const scope = await requirePlatformAdmin(request, reply, deps);
      if (scope === null || deps.db === null) {
        return;
      }

      // 整批先校验，失败时尚未写入任何数据。
      const parsed = platformUserBatchDeleteBodySchema.safeParse(request.body);
      if (!parsed.success) {
        invalidRequest(reply, request.id);
        return;
      }

      const results: BatchDeleteResult[] = [];
      const seen = new Set<string>();
      try {
        for (const memberId of parsed.data.memberIds) {
          const key = batchDeleteMemberKey(memberId);
          if (seen.has(key)) {
            // 重复 ID 不再调用删除，明确失败。
            results.push({
              memberId,
              ok: false,
              code: ERROR_CODES.invalidRequest,
              message: DUPLICATE_MEMBER_MESSAGE,
            });
            continue;
          }
          seen.add(key);

          try {
            await deletePlatformUserMember(deps.db, scope, memberId);
            results.push({ memberId, ok: true });
          } catch (error) {
            if (error instanceof PlatformUserStateError) {
              results.push({ memberId, ok: false, ...batchDeleteFailureFor(error) });
              continue;
            }
            // 非业务异常（含未知异常）不吞：交给外层，走全局 500。
            throw error;
          }
        }
      } catch (error) {
        if (isDbUnavailableError(error)) {
          deps.logger.warn(
            { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
            'database query failed',
          );
          // 已提交条目不回滚由数据层事务保证；这里只报告整批不可用。
          databaseUnavailable(reply, request.id);
          return;
        }
        throw error;
      }

      reply.type('application/json; charset=utf-8').send({ results });
    },
  );
}