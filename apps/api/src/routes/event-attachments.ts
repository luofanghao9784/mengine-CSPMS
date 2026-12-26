/**
 * F-63 事件提醒附件接口（项目级）。
 *
 * 查看/下载/预览走 `project.event.view`；上传与删除走 `project.event.manage`。
 * 附件属于事件，事件已完成（1）时上传、删除一律 409 `EVENT_ALREADY_COMPLETED`。
 * 列表/详情/下载/预览用同一套租户 + 项目 + 事件条件，看不到事件的人直链也拿不到。
 * 文件不进资料归档 document_files。
 */

import { rm } from 'node:fs/promises';

import multipart from '@fastify/multipart';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { isOfficeDocument, type OfficePreviews } from '../files/office-preview.ts';
import '../session/session-types.ts';

import {
  EVENT_ATTACHMENT_ERROR_CODES,
  EventAttachmentError,
  createEventAttachment,
  deleteEventAttachment,
  discardEventAttachmentRecord,
  findEventAttachmentById,
  type EventAttachmentKind,
  type EventAttachmentRecord,
} from '../data/event-attachments.ts';
import type { Db } from '../data/db.ts';
import { RectificationError } from '../data/rectifications.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import {
  eventImageHeaderMatches,
  eventImageMime,
  eventReplyFileHeaderMatches,
  eventReplyFileMime,
  isEventAttachmentPreviewable,
  normalizeEventImageExtension,
  normalizeEventReplyFileExtension,
} from '../files/event-attachment-types.ts';
import {
  createStorageKey,
  EmptyFileError,
  FileTooLargeError,
  readStoredFile,
  resolveStoragePath,
  stageArchiveFile,
  StoragePathError,
  type StagedArchiveFile,
} from '../files/storage.ts';
import type { AppLogger } from '../logging.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import { scopeFromAccess } from '../permissions/scope.ts';

const eventParamSchema = z.object({
  pid: z.string().uuid(),
  id: z.string().uuid(),
});

const attachmentParamSchema = z.object({
  pid: z.string().uuid(),
  id: z.string().uuid(),
  attachmentId: z.string().uuid(),
});

const uploadQuerySchema = z
  .object({ kind: z.enum(['reply_file', 'image']) })
  .strict();

const REPLY_FILE_ALLOWED_MESSAGE = '只允许上传 rar、zip、doc、docx、pdf、jpg 文件';
const IMAGE_ALLOWED_MESSAGE = '只允许上传 jpg、jpeg、png 图片';

export interface EventAttachmentRoutesDeps {
  readonly previews: OfficePreviews;
  readonly db: Db | null;
  readonly logger: AppLogger;
  readonly fileStorageDir: string;
  readonly fileMaxBytes: number;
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

function projectScopeOf(request: FastifyRequest, reply: FastifyReply): ProjectScope | null {
  const access = request.access;
  if (access === undefined) {
    sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
    return null;
  }
  const scope = scopeFromAccess(access);
  if (scope.kind !== 'project') {
    sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
    return null;
  }
  return scope;
}

function statusCodeOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) {
    return undefined;
  }
  const code = (error as { statusCode?: unknown }).statusCode;
  return typeof code === 'number' ? code : undefined;
}

function handleAttachmentError(
  error: unknown,
  reply: FastifyReply,
  requestId: string,
): boolean {
  if (error instanceof RectificationError) {
    sendError(reply, requestId, error.status, ERROR_CODES.projectNotWritable, error.message);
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
  if (clientStatus !== undefined && clientStatus >= 400 && clientStatus < 500) {
    sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '请求不合法');
    return true;
  }
  if (!(error instanceof EventAttachmentError)) {
    return false;
  }
  switch (error.code) {
    case EVENT_ATTACHMENT_ERROR_CODES.eventNotFound:
      sendError(reply, requestId, 404, ERROR_CODES.eventNotFound, error.message);
      return true;
    case EVENT_ATTACHMENT_ERROR_CODES.eventCompleted:
      sendError(reply, requestId, 409, ERROR_CODES.eventAlreadyCompleted, error.message);
      return true;
    case EVENT_ATTACHMENT_ERROR_CODES.limitExceeded:
      sendError(reply, requestId, 409, ERROR_CODES.eventAttachmentLimitExceeded, error.message);
      return true;
    case EVENT_ATTACHMENT_ERROR_CODES.notFound:
      sendError(reply, requestId, 404, ERROR_CODES.eventAttachmentNotFound, error.message);
      return true;
    case EVENT_ATTACHMENT_ERROR_CODES.conflict:
      sendError(reply, requestId, 409, ERROR_CODES.eventAttachmentConflict, error.message);
      return true;
    default:
      return false;
  }
}

function asciiFallbackName(file: EventAttachmentRecord): string {
  const sanitized = [...file.fileName]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      if (code < 0x20 || code > 0x7e || character === '"' || character === '\\') {
        return '_';
      }
      return character;
    })
    .join('')
    .trim();
  return sanitized.length > 0 ? sanitized : `event-attachment`;
}

/** RFC 5987 `filename*=UTF-8''…` + ASCII 兜底名。 */
function contentDisposition(
  disposition: 'attachment' | 'inline',
  file: EventAttachmentRecord,
): string {
  const encoded = encodeURIComponent(file.fileName).replace(
    /['()*]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${asciiFallbackName(file)}"; filename*=UTF-8''${encoded}`;
}

function fileResponseHeaders(
  reply: FastifyReply,
  file: EventAttachmentRecord,
  disposition: 'attachment' | 'inline',
  sizeBytes: number,
): void {
  reply
    .header('Content-Type', file.mimeType)
    .header('Content-Length', String(sizeBytes))
    .header('X-Content-Type-Options', 'nosniff')
    .header('Content-Disposition', contentDisposition(disposition, file));
  if (disposition === 'inline') {
    reply.header('Content-Security-Policy', 'sandbox');
  }
}

function charLength(value: string): number {
  return [...value].length;
}

export function registerEventAttachmentRoutes(
  app: FastifyInstance,
  deps: EventAttachmentRoutesDeps,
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
      if (handleAttachmentError(error, reply, request.id)) {
        return undefined;
      }
      throw error;
    }
  }

  app.get(
    '/projects/:pid/events/:id/attachments/:attachmentId/download',
    {
      config: {
        access: { permission: 'project.event.view', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(attachmentParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const scope = projectScopeOf(request, reply);
      if (scope === null) return;

      const loaded = await runWithDb(request, reply, async (db) => {
        const file = await findEventAttachmentById(db, scope, params.id, params.attachmentId);
        if (file === null) return { kind: 'not-found' as const };
        try {
          return { kind: 'ok' as const, file, content: await readStoredFile(deps.fileStorageDir, file.storageKey) };
        } catch (error) {
          deps.logger.warn(
            { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
            'event attachment missing on disk',
          );
          return { kind: 'not-found' as const };
        }
      });
      if (loaded === undefined) return;
      if (loaded.kind === 'not-found') {
        sendError(reply, request.id, 404, ERROR_CODES.eventAttachmentNotFound, '事件附件不存在');
        return;
      }
      fileResponseHeaders(reply, loaded.file, 'attachment', loaded.content.length);
      reply.send(loaded.content);
    },
  );

  app.get(
    '/projects/:pid/events/:id/attachments/:attachmentId/preview',
    {
      config: {
        access: { permission: 'project.event.view', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(attachmentParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const scope = projectScopeOf(request, reply);
      if (scope === null) return;

      const lookup = () => runWithDb(request, reply, async (db) => {
        const file = await findEventAttachmentById(db, scope, params.id, params.attachmentId);
        if (!file) return null;
        return { ...file, extension: normalizeEventReplyFileExtension(file.fileName) ?? '' };
      });
      const file = await lookup();
      if (file === undefined) return;
      const missing = () => sendError(reply, request.id, 404, ERROR_CODES.eventAttachmentNotFound, '事件附件不存在');
      if (!file) return missing();
      if (isOfficeDocument(file.extension)) {
        await deps.previews.send(reply, file, lookup);
        return;
      }
      if (!isEventAttachmentPreviewable(file.fileName)) {
        sendError(reply, request.id, 400, ERROR_CODES.previewNotSupported, '该文件类型不支持预览');
        return;
      }
      let content: Buffer;
      try {
        content = await readStoredFile(deps.fileStorageDir, file.storageKey);
      } catch (error) {
        deps.logger.warn(
          { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
          '事件附件读取失败',
        );
        return missing();
      }
      fileResponseHeaders(reply, file, 'inline', content.length);
      reply.send(content);
    },
  );

  app.delete(
    '/projects/:pid/events/:id/attachments/:attachmentId',
    {
      config: {
        access: { permission: 'project.event.manage', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(attachmentParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const scope = projectScopeOf(request, reply);
      if (scope === null) return;

      const deleted = await runWithDb(request, reply, async (db) =>
        deleteEventAttachment(db, scope, params.id, params.attachmentId));
      if (deleted === undefined) return;

      let absolutePath: string;
      try {
        absolutePath = resolveStoragePath(deps.fileStorageDir, deleted.storageKey);
      } catch (error) {
        if (error instanceof StoragePathError) {
          deps.logger.warn({ requestId: request.id }, 'event attachment storage key rejected');
          reply.code(204).send();
          return;
        }
        throw error;
      }
      try {
        await rm(absolutePath);
      } catch (error) {
        const errorCode =
          typeof error === 'object' && error !== null && 'code' in error
            ? String((error as { code?: unknown }).code)
            : undefined;
        // 库行已删，物理文件删不掉只记日志，不回滚（沿用 F-52 的写法与日志口径）。
        deps.logger.warn(
          {
            requestId: request.id,
            errorName: error instanceof Error ? error.name : 'unknown',
            errorCode: errorCode === 'ENOENT' ? 'missing' : errorCode,
          },
          'event attachment deletion skipped',
        );
      }
      reply.code(204).send();
    },
  );

  void app.register(async (scope) => {
    await scope.register(multipart, {
      limits: {
        fileSize: deps.fileMaxBytes,
        files: 1,
        fields: 20,
        fieldSize: 4096,
        parts: 24,
      },
    });

    scope.post(
      '/projects/:pid/events/:id/attachments',
      {
        config: {
          access: { permission: 'project.event.manage', scope: 'project', projectParam: 'pid' },
        },
      },
      async (request, reply) => {
        const params = parseOrReply(eventParamSchema, request.params, reply, request.id);
        const query = parseOrReply(uploadQuerySchema, request.query, reply, request.id);
        if (params === undefined || query === undefined) return;
        if (!request.isMultipart()) {
          sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请使用 multipart 上传文件');
          return;
        }

        const access = request.access;
        if (access === undefined) {
          throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
        }
        const db = deps.db;
        if (db === null) {
          databaseUnavailable(reply, request.id);
          return;
        }
        const scopeValue = projectScopeOf(request, reply);
        if (scopeValue === null) return;
        const storageKey = createStorageKey(scopeValue.tenantId, scopeValue.projectId);
        const kind: EventAttachmentKind = query.kind;
        let staged: StagedArchiveFile | undefined;
        let committed = false;
        let createdId: string | undefined;

        try {
          let originalName: string | undefined;
          try {
            for await (const part of request.parts()) {
              if (part.type !== 'file') continue;
              if (staged !== undefined) {
                part.file.resume();
                sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '一次只能上传一个文件');
                return;
              }
              originalName = (part.filename.split(/[\\/]/u).pop() ?? part.filename).trim();
              staged = await stageArchiveFile({
                rootDir: deps.fileStorageDir,
                storageKey,
                stream: part.file,
                maxBytes: deps.fileMaxBytes,
              });
              if (part.file.truncated) {
                await staged.abort();
                staged = undefined;
                sendError(reply, request.id, 413, ERROR_CODES.fileTooLarge, '文件超过大小上限');
                return;
              }
            }
          } catch (error) {
            if (handleAttachmentError(error, reply, request.id)) return;
            throw error;
          }

          if (staged === undefined || originalName === undefined) {
            sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请选择要上传的文件');
            return;
          }
          const stagedFile = staged;
          if (charLength(originalName) < 1 || charLength(originalName) > 255) {
            sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '文件名长度须在 1～255 字');
            return;
          }

          let mimeType: string;
          if (kind === 'reply_file') {
            const extension = normalizeEventReplyFileExtension(originalName);
            if (extension === null) {
              sendError(reply, request.id, 400, ERROR_CODES.fileTypeNotAllowed, REPLY_FILE_ALLOWED_MESSAGE);
              return;
            }
            const head = await stagedFile.readHead(8);
            if (!eventReplyFileHeaderMatches(extension, head)) {
              sendError(reply, request.id, 400, ERROR_CODES.fileTypeNotAllowed, '文件内容与扩展名不符');
              return;
            }
            mimeType = eventReplyFileMime(extension);
          } else {
            const extension = normalizeEventImageExtension(originalName);
            if (extension === null) {
              sendError(reply, request.id, 400, ERROR_CODES.fileTypeNotAllowed, IMAGE_ALLOWED_MESSAGE);
              return;
            }
            const head = await stagedFile.readHead(8);
            if (!eventImageHeaderMatches(extension, head)) {
              sendError(reply, request.id, 400, ERROR_CODES.fileTypeNotAllowed, '文件内容与扩展名不符');
              return;
            }
            mimeType = eventImageMime(extension);
          }

          const created = await runWithDb(request, reply, async (appDb) =>
            createEventAttachment(appDb, scopeValue, params.id, {
              kind,
              fileName: originalName,
              storageKey,
              sizeBytes: stagedFile.sizeBytes,
              sha256: stagedFile.sha256,
              mimeType,
              uploadedByUserId: access.userId,
            }));
          if (created === undefined) return;
          createdId = created.id;

          try {
            await stagedFile.commit();
          } catch (error) {
            await discardEventAttachmentRecord(db, scopeValue, created.id);
            createdId = undefined;
            deps.logger.error(
              {
                requestId: request.id,
                errorName: error instanceof Error ? error.name : 'unknown',
                errorCode:
                  typeof error === 'object' && error !== null && 'code' in error
                    ? String((error as { code?: unknown }).code)
                    : undefined,
              },
              'event attachment commit failed',
            );
            sendError(reply, request.id, 500, ERROR_CODES.internalError, '服务器内部错误');
            return;
          }
          committed = true;
          const extension = normalizeEventReplyFileExtension(originalName);
          if (extension && isOfficeDocument(extension)) {
            await deps.previews.prepare({ extension, storageKey, sha256: stagedFile.sha256 });
          }
          reply
            .code(201)
            .type('application/json; charset=utf-8')
            .send(created);
        } catch (error) {
          if (handleAttachmentError(error, reply, request.id)) return;
          throw error;
        } finally {
          if (staged !== undefined && !committed) {
            try {
              await staged.abort();
            } catch (error) {
              deps.logger.warn(
                { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
                'event attachment temp file cleanup failed',
              );
            }
          }
          if (createdId !== undefined && !committed) {
            await discardEventAttachmentRecord(db, scopeValue, createdId);
          }
        }
      },
    );
  });
}