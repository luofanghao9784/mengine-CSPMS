import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import multipart from '@fastify/multipart';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { DataError, DATA_ERROR_CODES } from '../data/errors.ts';
import {
  clearProjectSeal,
  findProjectSeal,
  setProjectSeal,
  type ProjectSealRecord,
} from '../data/project-seals.ts';
import { isProjectVisible, type ProjectListVisibility } from '../data/projects.ts';
import { findTenantMemberById } from '../data/tenant-members.ts';
import type { ApiEnv } from '../env.ts';
import {
  EmptyFileError,
  FileTooLargeError,
  StoragePathError,
  createProjectSealStorageKey,
  readStoredFile,
  removeStoredFile,
  stageArchiveFile,
  type StagedArchiveFile,
} from '../files/storage.ts';
import { ERROR_CODES, type ErrorCode, buildErrorBody } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import { scopeFromAccess, type TenantScope } from '../permissions/scope.ts';

/**
 * F-96e 项目电子章接口。
 *
 * 与 F-95e 成员电子签名形态一致，不新增业务规则：
 * - GET 权限 `company.project.view`；无章/项目不存在/他公司一律 404；
 * - PUT/DELETE 权限 `company.project.manage`，沿用现有「编辑项目」的状态规则；
 * - 上传只受 multipart 与 FILE_MAX_BYTES 基础设施上限约束，不校验类型/大小/扩展名；
 * - 读取时只有声明为安全位图类型才 inline，其余 attachment，并带 nosniff/sandbox/no-store。
 */

export interface ProjectSealRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
  readonly env: ApiEnv;
}

const projectIdParamSchema = z.object({ projectId: z.string().uuid() });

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

function parseProjectId(
  request: FastifyRequest,
  reply: FastifyReply,
): string | null {
  const parsed = projectIdParamSchema.safeParse(request.params);
  if (!parsed.success) {
    sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请求不合法');
    return null;
  }
  return parsed.data.projectId;
}

function isDatabaseUnavailable(
  error: unknown,
  request: FastifyRequest,
  reply: FastifyReply,
  deps: ProjectSealRoutesDeps,
): boolean {
  if (!isDbUnavailableError(error)) return false;
  deps.logger.warn(
    { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
    'database query failed',
  );
  databaseUnavailable(reply, request.id);
  return true;
}

/** 项目不存在与他公司项目统一 404；已结束沿用现有「编辑项目」的 409 口径。 */
function handleProjectSealDataError(
  error: unknown,
  reply: FastifyReply,
  requestId: string,
): boolean {
  if (!(error instanceof DataError)) {
    return false;
  }
  switch (error.code) {
    case DATA_ERROR_CODES.projectNotFound:
      sendError(reply, requestId, 404, ERROR_CODES.projectNotFound, '项目不存在');
      return true;
    case DATA_ERROR_CODES.projectClosed:
      sendError(reply, requestId, 409, ERROR_CODES.projectNotEditable, '已结束项目不可编辑');
      return true;
    default:
      return false;
  }
}

function statusCodeOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) {
    return undefined;
  }
  const code = (error as { statusCode?: unknown }).statusCode;
  return typeof code === 'number' ? code : undefined;
}

function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * 上传只沿用存储基础设施错误口径，不做任何类型白名单或更小的业务大小上限。
 * 413 来自现有 multipart/存储的 FILE_MAX_BYTES；空文件沿用 storage 的 EmptyFileError。
 */
function handleSealStorageError(
  error: unknown,
  reply: FastifyReply,
  requestId: string,
): boolean {
  if (errorCodeOf(error) === 'FST_FILES_LIMIT') {
    sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '一次只能上传一个文件');
    return true;
  }
  if (error instanceof FileTooLargeError || statusCodeOf(error) === 413) {
    sendError(reply, requestId, 413, ERROR_CODES.fileTooLarge, '文件超过大小上限');
    return true;
  }
  if (error instanceof EmptyFileError) {
    sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '文件内容为空');
    return true;
  }
  if (error instanceof StoragePathError) {
    sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '请求不合法');
    return true;
  }
  const clientStatus = statusCodeOf(error);
  if (clientStatus !== undefined && clientStatus >= 400 && clientStatus < 500 && clientStatus !== 413) {
    sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '请求不合法');
    return true;
  }
  return false;
}

/** 读取时的执行安全兜底，不是上传校验：只有安全位图类声明类型才原样输出。 */
const SEAL_SAFE_BITMAP_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

function declaredSealTypeIsSafe(contentType: string): boolean {
  if (/[\r\n]/u.test(contentType)) {
    return false;
  }
  const base = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return SEAL_SAFE_BITMAP_TYPES.has(base);
}

function sendSealHeaders(
  reply: FastifyReply,
  record: ProjectSealRecord,
  sizeBytes: number,
): void {
  const safeBitmap = declaredSealTypeIsSafe(record.contentType);
  reply
    .header('X-Content-Type-Options', 'nosniff')
    .header('Content-Type', safeBitmap ? record.contentType : 'application/octet-stream')
    .header('Content-Disposition', `${safeBitmap ? 'inline' : 'attachment'}; filename="seal"`)
    .header('Content-Security-Policy', 'sandbox')
    .header('Cache-Control', 'private, no-store')
    .header('Content-Length', String(sizeBytes));
}

/** 清理旧/失败文件只记日志，不回滚已成功的数据库写入（沿用既有孤儿文件清理口径）。 */
async function removeSealFile(
  deps: ProjectSealRoutesDeps,
  request: FastifyRequest,
  storageKey: string,
  message: string,
): Promise<void> {
  try {
    await removeStoredFile(deps.env.FILE_STORAGE_DIR, storageKey);
  } catch (error) {
    deps.logger.warn(
      {
        requestId: request.id,
        errorName: error instanceof Error ? error.name : 'unknown',
        errorCode: errorCodeOf(error),
      },
      message,
    );
  }
}

function projectSealNotFound(reply: FastifyReply, requestId: string): void {
  sendError(reply, requestId, 404, ERROR_CODES.projectNotFound, '项目不存在');
}

/** 当前请求成员的项目可见范围；与项目列表/详情 GET 同口径。 */
async function sealVisibilityFrom(
  db: Db,
  request: FastifyRequest,
  reply: FastifyReply,
  scope: TenantScope,
): Promise<ProjectListVisibility | null> {
  const access = request.access;
  if (access === undefined) {
    sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
    return null;
  }
  const member =
    access.memberId === undefined ? null : await findTenantMemberById(db, scope, access.memberId);
  if (member === null) {
    sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
    return null;
  }
  return { userId: access.userId, kind: member.kind, roleCode: member.roleCode };
}

/**
 * 电子章读取与写入前都先确认项目对当前成员可见：
 * 非在册、不存在、他公司一律 404；已结束项目仍由数据层返回 409。
 */
async function ensureProjectVisible(
  db: Db,
  request: FastifyRequest,
  reply: FastifyReply,
  scope: TenantScope,
  projectId: string,
): Promise<boolean> {
  const visibility = await sealVisibilityFrom(db, request, reply, scope);
  if (visibility === null) return false;
  if (!(await isProjectVisible(db, scope, projectId, visibility))) {
    projectSealNotFound(reply, request.id);
    return false;
  }
  return true;
}

export function registerProjectSealRoutes(
  app: FastifyInstance,
  deps: ProjectSealRoutesDeps,
): void {
  app.get(
    '/company/projects/:projectId/seal',
    { config: { access: { permission: 'company.project.view', scope: 'tenant' } } },
    async (request, reply) => {
      if (deps.db === null) {
        databaseUnavailable(reply, request.id);
        return;
      }
      const scope = tenantScopeFrom(request, reply);
      const projectId = parseProjectId(request, reply);
      if (scope === null || projectId === null) {
        return;
      }
      try {
        if (!(await ensureProjectVisible(deps.db, request, reply, scope, projectId))) {
          return;
        }
        const record = await findProjectSeal(deps.db, scope, projectId);
        if (record === null) {
          projectSealNotFound(reply, request.id);
          return;
        }
        let content: Buffer;
        try {
          content = await readStoredFile(deps.env.FILE_STORAGE_DIR, record.storageKey);
        } catch (error) {
          deps.logger.warn(
            { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
            'project seal missing on disk',
          );
          projectSealNotFound(reply, request.id);
          return;
        }
        sendSealHeaders(reply, record, content.length);
        reply.send(content);
      } catch (error) {
        if (isDatabaseUnavailable(error, request, reply, deps)) {
          return;
        }
        throw error;
      }
    },
  );

  app.delete(
    '/company/projects/:projectId/seal',
    { config: { access: { permission: 'company.project.manage', scope: 'tenant' } } },
    async (request, reply) => {
      if (deps.db === null) {
        databaseUnavailable(reply, request.id);
        return;
      }
      const scope = tenantScopeFrom(request, reply);
      const projectId = parseProjectId(request, reply);
      if (scope === null || projectId === null) {
        return;
      }
      try {
        if (!(await ensureProjectVisible(deps.db, request, reply, scope, projectId))) {
          return;
        }
        const previousStorageKey = await clearProjectSeal(deps.db, scope, projectId);
        if (previousStorageKey !== null) {
          await removeSealFile(deps, request, previousStorageKey, 'project seal deletion skipped');
        }
        reply
          .type('application/json; charset=utf-8')
          .send({ id: projectId, hasSeal: false });
      } catch (error) {
        if (handleProjectSealDataError(error, reply, request.id)) {
          return;
        }
        if (isDatabaseUnavailable(error, request, reply, deps)) {
          return;
        }
        throw error;
      }
    },
  );

  void app.register(async (sealScope) => {
    await sealScope.register(multipart, {
      limits: {
        fileSize: deps.env.FILE_MAX_BYTES,
        files: 1,
        fields: 20,
        fieldSize: 4096,
        parts: 24,
      },
    });

    sealScope.put(
      '/company/projects/:projectId/seal',
      { config: { access: { permission: 'company.project.manage', scope: 'tenant' } } },
      async (request, reply) => {
        if (deps.db === null) {
          databaseUnavailable(reply, request.id);
          return;
        }
        const scope = tenantScopeFrom(request, reply);
        const projectId = parseProjectId(request, reply);
        if (scope === null || projectId === null) {
          return;
        }
        if (!request.isMultipart()) {
          sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请使用 multipart 上传文件');
          return;
        }
        if (request.access === undefined) {
          throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
        }

        const storageKey = createProjectSealStorageKey(scope.tenantId);
        let staged: StagedArchiveFile | undefined;
        let committed = false;

        try {
          if (!(await ensureProjectVisible(deps.db, request, reply, scope, projectId))) {
            return;
          }
          let contentType = 'application/octet-stream';
          for await (const part of request.parts()) {
            if (part.type !== 'file') {
              continue;
            }
            if (staged !== undefined) {
              part.file.resume();
              sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '一次只能上传一个文件');
              return;
            }
            // 客户端声明类型只记录，不做任何白名单/文件头校验；用户文件名也不进路径。
            contentType = part.mimetype.length > 0 ? part.mimetype : 'application/octet-stream';
            staged = await stageArchiveFile({
              rootDir: deps.env.FILE_STORAGE_DIR,
              storageKey,
              stream: part.file,
              maxBytes: deps.env.FILE_MAX_BYTES,
            });
            if (part.file.truncated) {
              await staged.abort();
              staged = undefined;
              sendError(reply, request.id, 413, ERROR_CODES.fileTooLarge, '文件超过大小上限');
              return;
            }
          }

          if (staged === undefined) {
            sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请选择要上传的文件');
            return;
          }
          const stagedFile = staged;
          const sizeBytes = stagedFile.sizeBytes;

          try {
            await stagedFile.commit();
          } catch (error) {
            deps.logger.error(
              {
                requestId: request.id,
                errorName: error instanceof Error ? error.name : 'unknown',
                errorCode: errorCodeOf(error),
              },
              'project seal commit failed',
            );
            sendError(reply, request.id, 500, ERROR_CODES.internalError, '服务器内部错误');
            return;
          }
          committed = true;

          let outcome;
          try {
            outcome = await setProjectSeal(deps.db, scope, projectId, {
              storageKey,
              sizeBytes,
              contentType,
            });
          } catch (error) {
            // 数据库未写入：删除刚落盘的新文件，旧电子章保持原样。
            await removeSealFile(
              deps,
              request,
              storageKey,
              'project seal write failed cleanup skipped',
            );
            if (handleProjectSealDataError(error, reply, request.id)) {
              return;
            }
            if (isDatabaseUnavailable(error, request, reply, deps)) {
              return;
            }
            throw error;
          }

          if (outcome.previousStorageKey !== null) {
            await removeSealFile(
              deps,
              request,
              outcome.previousStorageKey,
              'project seal old file cleanup skipped',
            );
          }
          reply
            .type('application/json; charset=utf-8')
            .send({ id: projectId, hasSeal: true });
        } catch (error) {
          if (handleSealStorageError(error, reply, request.id)) {
            return;
          }
          if (isDatabaseUnavailable(error, request, reply, deps)) {
            return;
          }
          throw error;
        } finally {
          if (staged !== undefined && !committed) {
            try {
              await staged.abort();
            } catch (error) {
              deps.logger.warn(
                { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
                'project seal temp file cleanup failed',
              );
            }
          }
        }
      },
    );
  });
}