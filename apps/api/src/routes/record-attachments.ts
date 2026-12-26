/**
 * F-64 每日记录单据图片接口（项目级）。
 *
 * 上传/删除走 `project.record.create`；预览/下载走 `project.record.view`。
 * 暂存行只有上传人本人能看/删；已保存行按所属每日记录的可见性判断，
 * 看不到记录的人直链也拿不到（与 `findDailyRecordById` 同一套租户 + 项目范围）。
 * 文件不进资料归档 document_files，也不出现在单据预览与总监即时审批页。
 */

import { registerSitePhotoRoutes } from './site-photos.ts';
import { rm } from 'node:fs/promises';

import multipart from '@fastify/multipart';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { isOfficeDocument, type OfficePreviews } from '../files/office-preview.ts';
import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { findDailyRecordById } from '../data/daily-records.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import {
  RECORD_ATTACHMENT_ERROR_CODES,
  RECORD_ATTACHMENT_SLOTS,
  RecordAttachmentError,
  createRecordAttachment,
  deleteStagedRecordAttachment,
  discardRecordAttachmentRecord,
  findRecordAttachmentById,
  findReturnedAttachment,
  type RecordAttachmentRecord,
  type RecordAttachmentSummary,
} from '../data/record-attachments.ts';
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

const attachmentParamSchema = z.object({
  pid: z.string().uuid(),
  id: z.string().uuid(),
});

const projectParamSchema = z.object({ pid: z.string().uuid() });

const uploadQuerySchema = z
  .object({ slot: z.enum(RECORD_ATTACHMENT_SLOTS) })
  .strict();

const IMAGE_ALLOWED_MESSAGE = '只允许上传 jpg、jpeg、png 图片';
const FILE_ALLOWED_MESSAGE = '只允许上传 rar、zip、doc、docx、pdf、jpg 文件';

export interface RecordAttachmentRoutesDeps {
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

function handleRecordAttachmentError(
  error: unknown,
  reply: FastifyReply,
  requestId: string,
): boolean {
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
  if (!(error instanceof RecordAttachmentError)) {
    return false;
  }
  switch (error.code) {
    case RECORD_ATTACHMENT_ERROR_CODES.projectNotWritable:
      sendError(reply, requestId, 409, ERROR_CODES.projectNotWritable, error.message);
      return true;
    case RECORD_ATTACHMENT_ERROR_CODES.notFound:
      sendError(reply, requestId, 404, ERROR_CODES.recordAttachmentNotFound, error.message);
      return true;
    case RECORD_ATTACHMENT_ERROR_CODES.invalid:
      sendError(reply, requestId, 400, ERROR_CODES.recordAttachmentInvalid, error.message);
      return true;
    case RECORD_ATTACHMENT_ERROR_CODES.limitExceeded:
      sendError(reply, requestId, 400, ERROR_CODES.recordAttachmentLimitExceeded, error.message);
      return true;
    case RECORD_ATTACHMENT_ERROR_CODES.conflict:
      sendError(reply, requestId, 409, ERROR_CODES.recordAttachmentConflict, error.message);
      return true;
    default:
      return false;
  }
}

function asciiFallbackName(file: RecordAttachmentSummary): string {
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
  return sanitized.length > 0 ? sanitized : `record-attachment`;
}

/** RFC 5987 `filename*=UTF-8''…` + ASCII 兜底名。 */
function contentDisposition(
  disposition: 'attachment' | 'inline',
  file: RecordAttachmentSummary,
): string {
  const encoded = encodeURIComponent(file.fileName).replace(
    /['()*]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${asciiFallbackName(file)}"; filename*=UTF-8''${encoded}`;
}

function fileResponseHeaders(
  reply: FastifyReply,
  file: RecordAttachmentRecord,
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

export function registerRecordAttachmentRoutes(
  app: FastifyInstance,
  deps: RecordAttachmentRoutesDeps,
): void {
  registerSitePhotoRoutes(app, deps);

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
      if (handleRecordAttachmentError(error, reply, request.id)) {
        return undefined;
      }
      throw error;
    }
  }

  /** 暂存行只有上传人能看；已保存行按所属每日记录的可见性判断。 */
  async function loadVisible(
    db: Db,
    scope: ProjectScope,
    attachmentId: string,
    viewerUserId: string,
    canViewHistory: boolean,
  ): Promise<RecordAttachmentRecord | null> {
    const file = await findRecordAttachmentById(db, scope, attachmentId, { userId: viewerUserId, canReview: canViewHistory });
    if (file === null) {
      return canViewHistory ? findReturnedAttachment(db, scope, attachmentId) : null;
    }
    if (file.claimedAt === null) {
      return file.uploadedByUserId === viewerUserId ? file : null;
    }
    // 已转正且没有每日记录的文件，数据库限定只可挂在同项目周报或月报上。
    // 下载和预览已通过 project.record.view 校验，与周月报详情权限一致。
    if (file.dailyRecordId === null) return file.slot === 'record_file' ? file : null;
    const record = await findDailyRecordById(db, scope, file.dailyRecordId, viewerUserId, canViewHistory);
    return record === null ? null : file;
  }

  app.get(
    '/projects/:pid/record-attachments/:id/download',
    {
      config: {
        access: { permission: 'project.record.view', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(attachmentParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const scope = projectScopeOf(request, reply);
      if (scope === null) return;
      const access = request.access;
      if (access === undefined) {
        sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
        return;
      }

      const loaded = await runWithDb(request, reply, async (db) => {
        const file = await loadVisible(
          db, scope, params.id, access.userId, access.permissions.includes('project.approval.view'),
        );
        if (file === null) return { kind: 'not-found' as const };
        try {
          return {
            kind: 'ok' as const,
            file,
            content: await readStoredFile(deps.fileStorageDir, file.storageKey),
          };
        } catch (error) {
          deps.logger.warn(
            { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
            'record attachment missing on disk',
          );
          return { kind: 'not-found' as const };
        }
      });
      if (loaded === undefined) return;
      if (loaded.kind === 'not-found') {
        sendError(reply, request.id, 404, ERROR_CODES.recordAttachmentNotFound, '记录附件不存在');
        return;
      }
      fileResponseHeaders(reply, loaded.file, 'attachment', loaded.content.length);
      reply.send(loaded.content);
    },
  );

  app.get(
    '/projects/:pid/record-attachments/:id/preview',
    {
      config: {
        access: { permission: 'project.record.view', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(attachmentParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const scope = projectScopeOf(request, reply);
      if (scope === null) return;
      const access = request.access;
      if (access === undefined) {
        sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
        return;
      }

      const lookup = () => runWithDb(request, reply, async (db) => {
        const file = await loadVisible(
          db, scope, params.id, access.userId, access.permissions.includes('project.approval.view'),
        );
        if (!file) return null;
        return { ...file, extension: normalizeEventReplyFileExtension(file.fileName) ?? '' };
      });
      const file = await lookup();
      if (file === undefined) return;
      const missing = () => sendError(reply, request.id, 404, ERROR_CODES.recordAttachmentNotFound, '记录附件不存在');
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
          '记录附件读取失败',
        );
        return missing();
      }
      fileResponseHeaders(reply, file, 'inline', content.length);
      reply.send(content);
    },
  );

  app.delete(
    '/projects/:pid/record-attachments/:id',
    {
      config: {
        access: { permission: 'project.record.create', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(attachmentParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const scope = projectScopeOf(request, reply);
      if (scope === null) return;
      const access = request.access;
      if (access === undefined) {
        sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权访问');
        return;
      }

      const deleted = await runWithDb(request, reply, async (db) =>
        deleteStagedRecordAttachment(db, scope, params.id, access.userId));
      if (deleted === undefined) return;

      let absolutePath: string;
      try {
        absolutePath = resolveStoragePath(deps.fileStorageDir, deleted.storageKey);
      } catch (error) {
        if (error instanceof StoragePathError) {
          deps.logger.warn({ requestId: request.id }, 'record attachment storage key rejected');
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
        // 库行已删，物理文件删不掉只记日志，不回滚（沿用 F-52/F-63 的写法与日志口径）。
        deps.logger.warn(
          {
            requestId: request.id,
            errorName: error instanceof Error ? error.name : 'unknown',
            errorCode: errorCode === 'ENOENT' ? 'missing' : errorCode,
          },
          'record attachment deletion skipped',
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
      '/projects/:pid/record-attachments',
      {
        config: {
          access: { permission: 'project.record.create', scope: 'project', projectParam: 'pid' },
        },
      },
      async (request, reply) => {
        const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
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
            if (request.raw.aborted && error instanceof Error && 'code' in error && error.code === 'ECONNRESET') {
              deps.logger.warn({ requestId: request.id }, '客户端已中断文件上传');
              return;
            }
            if (handleRecordAttachmentError(error, reply, request.id)) return;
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
          // F-71：form_file 与尾部 record_file 同一白名单与文件头校验。
          if (query.slot === 'record_file' || query.slot === 'form_file') {
            const extension = normalizeEventReplyFileExtension(originalName);
            if (extension === null) {
              sendError(reply, request.id, 400, ERROR_CODES.fileTypeNotAllowed, FILE_ALLOWED_MESSAGE);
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
            createRecordAttachment(appDb, scopeValue, {
              slot: query.slot,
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
            await discardRecordAttachmentRecord(db, scopeValue, created.id);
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
              'record attachment commit failed',
            );
            sendError(reply, request.id, 500, ERROR_CODES.internalError, '服务器内部错误');
            return;
          }
          committed = true;
          const extension = normalizeEventReplyFileExtension(originalName);
          if (extension && isOfficeDocument(extension)) {
            await deps.previews.prepare({ extension, storageKey, sha256: stagedFile.sha256 });
          }
          reply.code(201).type('application/json; charset=utf-8').send(created);
        } catch (error) {
          if (handleRecordAttachmentError(error, reply, request.id)) return;
          throw error;
        } finally {
          if (staged !== undefined && !committed) {
            try {
              await staged.abort();
            } catch (error) {
              deps.logger.warn(
                { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
                'record attachment temp file cleanup failed',
              );
            }
          }
          if (createdId !== undefined && !committed) {
            await discardRecordAttachmentRecord(db, scopeValue, createdId);
          }
        }
      },
    );
  });
}