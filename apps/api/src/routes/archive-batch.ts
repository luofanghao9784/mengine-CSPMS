/**
 * F-46 资料归档批量下载。
 *
 * 权限点 `project.archive.view`；可见性复用 F-44 的 archiveVisibilitySql：
 * 任一文件不存在、跨项目/跨公司或当前用户不可见，整批 404 `FILE_NOT_FOUND`，不打包。
 * 打包前先按元数据校验总大小（我方口径 500 MiB），再在事务里统一加下载量，最后流式返回 zip。
 */

import { stat } from 'node:fs/promises';
import type { Readable } from 'node:stream';

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import { ARCHIVE_VISIBILITY, findArchiveFilesByIds, incrementArchiveDownloadCounts } from '../data/archive-files.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import {
  archiveBatchAsciiFallback,
  archiveBatchFileName,
  batchContentDisposition,
  createArchiveZipStream,
  sanitizeZipEntryName,
  uniqueZipEntryName,
  type ArchiveBatchZipEntry,
} from '../files/archive-batch.ts';
import { resolveStoragePath, StoragePathError } from '../files/storage.ts';
import type { AppLogger } from '../logging.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import { scopeFromAccess } from '../permissions/scope.ts';

const projectParamSchema = z.object({ pid: z.string().uuid() });

const batchBodySchema = z
  .object({
    fileIds: z.array(z.string().uuid()).min(1).max(50),
  })
  .strict();

type PrepareBatchResult =
  | { readonly entries: readonly ArchiveBatchZipEntry[] }
  | 'not-found'
  | 'too-large';

export interface ArchiveBatchRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
  readonly fileStorageDir: string;
  readonly batchMaxBytes: number;
  /** 测试注入点：观察批量下载是否按顺序走流式打开。 */
  readonly openReadStream?: (absolutePath: string) => Readable;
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

function databaseUnavailable(reply: FastifyReply, requestId: string): void {
  reply
    .code(503)
    .type('application/json; charset=utf-8')
    .send(buildErrorBody(ERROR_CODES.databaseUnavailable, '数据库不可用，服务未就绪', requestId));
}

function projectScopeOf(request: FastifyRequest): ProjectScope {
  if (request.access === undefined) {
    throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
  }
  const scope = scopeFromAccess(request.access);
  if (scope.kind !== 'project') {
    throw new Error('资料归档接口须在项目范围上下文执行');
  }
  return scope;
}

function canSeeInternal(request: FastifyRequest): boolean {
  return request.access?.permissions.includes(ARCHIVE_VISIBILITY.internalPermission) ?? false;
}

function isNotFoundError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false;
  return (error as { code?: unknown }).code === 'ENOENT';
}

export function registerArchiveBatchRoutes(
  app: FastifyInstance,
  deps: ArchiveBatchRoutesDeps,
): void {
  app.post(
    '/projects/:pid/archive/files/batch-download',
    {
      config: {
        access: { permission: ARCHIVE_VISIBILITY.viewPermission, scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = projectParamSchema.safeParse(request.params);
      const body = batchBodySchema.safeParse(request.body);
      if (!params.success || !body.success) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请求不合法');
        return;
      }
      if (deps.db === null) {
        databaseUnavailable(reply, request.id);
        return;
      }

      const ids = [...new Set(body.data.fileIds)];
      const scope = projectScopeOf(request);
      const db = deps.db;

      let prepared: PrepareBatchResult;
      try {
        prepared = await prepareBatch(db, deps, request, scope, ids);
      } catch (error) {
        if (!isDbUnavailableError(error)) throw error;
        deps.logger.warn(
          { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
          'database query failed',
        );
        databaseUnavailable(reply, request.id);
        return;
      }

      if (prepared === 'not-found') {
        sendError(reply, request.id, 404, ERROR_CODES.fileNotFound, '资料文件不存在');
        return;
      }
      if (prepared === 'too-large') {
        sendError(reply, request.id, 413, ERROR_CODES.batchTooLarge, '批量下载总大小超过上限');
        return;
      }

      const now = new Date();
      const displayName = archiveBatchFileName(now);
      const archive = createArchiveZipStream(
        prepared.entries,
        deps.openReadStream === undefined ? {} : { openReadStream: deps.openReadStream },
      );
      // 客户端在响应完成前断开时，主动销毁 zip 输出流与当前读取流；之后懒加载
      // 回调不会再打开新的文件句柄。正常结束时 writableEnded 为 true，不做处理。
      reply.raw.once('close', () => {
        if (!reply.raw.writableEnded) {
          archive.destroy();
        }
      });
      archive.stream.on('error', (error) => {
        deps.logger.warn(
          { requestId: request.id, errorName: error.name },
          'archive batch zip stream failed',
        );
      });
      // 流式响应必须把 reply.send(...) 作为处理函数返回值：Fastify 5 在 async
      // 处理函数返回 undefined 时会提前结束响应，zip 内容会变成空。
      return reply
        .code(200)
        .header('Content-Type', 'application/zip')
        .header('Content-Disposition', batchContentDisposition(displayName, archiveBatchAsciiFallback(now)))
        .header('X-Content-Type-Options', 'nosniff')
        // 批量 zip 可能超过代理缓冲：让 Nginx 不缓冲，边收边发（F-47）。
        .header('X-Accel-Buffering', 'no')
        .send(archive.stream);
    },
  );

  async function prepareBatch(
    db: Db,
    deps: ArchiveBatchRoutesDeps,
    request: FastifyRequest,
    scope: ProjectScope,
    ids: readonly string[],
  ): Promise<PrepareBatchResult> {
    const files = await findArchiveFilesByIds(db, scope, ids, canSeeInternal(request));
    if (files.length !== ids.length) return 'not-found';

    const totalBytes = files.reduce((sum, file) => sum + file.sizeBytes, 0);
    if (totalBytes > deps.batchMaxBytes) return 'too-large';

    const usedNames = new Set<string>();
    const entries: ArchiveBatchZipEntry[] = [];
    for (const file of files) {
      let absolutePath: string;
      try {
        absolutePath = resolveStoragePath(deps.fileStorageDir, file.storageKey);
        await stat(absolutePath);
      } catch (error) {
        if (error instanceof StoragePathError || isNotFoundError(error)) {
          deps.logger.warn({ requestId: request.id }, 'archive file missing on disk');
          return 'not-found';
        }
        throw error;
      }
      entries.push({
        entryName: uniqueZipEntryName(
          sanitizeZipEntryName(`${file.fileName}.${file.extension}`),
          usedNames,
        ),
        absolutePath,
        mtime: file.createdAt,
      });
    }

    // 全部文件确认可读后，才开始写流；下载量在同一个事务里一次 +1。
    await incrementArchiveDownloadCounts(db, scope, ids);
    return { entries };
  }
}