import { changeWorkbook } from '../data/payment-changes.ts';
import { lockWritableProject } from '../data/daily-records.ts';
/**
 * F-44 资料归档接口（项目级）。
 *
 * 查看/下载/预览走 `project.archive.view`；上传与删除走 `project.archive.upload`。
 * 「内部」文件的可见性由 data/archive-files.ts 的统一判断决定：
 * 列表看不到的文件，直链下载/预览同样拿不到（404，不泄露存在性）。
 */

import { isOfficeDocument, type OfficePreviews, setPreviewSize } from '../files/office-preview.ts';
import { rm } from 'node:fs/promises';

import multipart from '@fastify/multipart';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import {
  ARCHIVE_PUBLICATIONS,
  archiveParties,
  archiveViewer,
  changeArchivePublication,
  ARCHIVE_VISIBILITY,
  ArchiveFileError,
  ARCHIVE_FILE_ERROR_CODES,
  canDeleteArchiveFile,
  createArchiveFile,
  deleteArchiveFile,
  discardArchiveFileRecord,
  findArchiveFileById,
  incrementArchiveDownloadCount,
  listArchiveFiles,
  listArchivePreviewFiles,
  listArchiveFolderCounts,
  type ArchiveFileRecord,
} from '../data/archive-files.ts';
import {
  archiveFolderMatchCodes,
  archiveFolderTree,
  isArchiveFolderCode,
  isLeafArchiveFolderCode,
  type ArchiveFolderNode,
} from '../data/archive-catalog.ts';
import type { Db } from '../data/db.ts';
import { archiveDownloadName } from '../files/archive-batch.ts';
import { archiveText, stagedText } from '../files/archive-text.ts';
import { HOME_PHOTO_FOLDER_CODE } from '../data/project-home.ts';
import { suggestArchiveFolder } from '../data/archive-suggestion.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import {
  ARCHIVE_EXTENSION_MIME,
  KNOWLEDGE_EXTENSION_MIME,
  knowledgeFileMagicMatches,
  normalizeKnowledgeExtension,
  archiveHeaderMatches,
  defaultArchiveFileName,
  isArchivePreviewable,
  normalizeArchiveExtension,
} from '../files/file-types.ts';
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

const projectParamSchema = z.object({ pid: z.string().uuid() });
const publicationSchema = z.object({
  publication: z.enum(ARCHIVE_PUBLICATIONS),
  sharedPartyIds: z.array(z.string().uuid()).max(50),
}).strict();
const fileParamSchema = z.object({
  pid: z.string().uuid(),
  fileId: z.string().uuid(),
});

const listQuerySchema = z
  .object({
    folder: z.string().trim().min(1).max(64),
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(10),
  })
  .strict()
  .refine((value) => value.from === undefined || value.to === undefined || value.from <= value.to, {
    message: '开始日期不得晚于结束日期',
  });

export interface ArchiveRoutesDeps {
  readonly previews: OfficePreviews;
  readonly db: Db | null;
  readonly logger: AppLogger;
  readonly fileStorageDir: string;
  readonly fileMaxBytes: number;
}

interface FolderWithCount {
  readonly code: string;
  readonly name: string;
  readonly count: number;
  readonly children?: readonly FolderWithCount[];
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

function statusCodeOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) {
    return undefined;
  }
  const code = (error as { statusCode?: unknown }).statusCode;
  return typeof code === 'number' ? code : undefined;
}

function handleArchiveError(error: unknown, reply: FastifyReply, requestId: string): boolean {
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
  if (!(error instanceof ArchiveFileError)) {
    return false;
  }
  switch (error.code) {
    case ARCHIVE_FILE_ERROR_CODES.notFound:
      sendError(reply, requestId, 404, ERROR_CODES.fileNotFound, '资料文件不存在');
      return true;
    case ARCHIVE_FILE_ERROR_CODES.recipients:
      sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, error.message);
      return true;
    case ARCHIVE_FILE_ERROR_CODES.forbidden:
      sendError(reply, requestId, 403, ERROR_CODES.forbidden, error.message);
      return true;
    case ARCHIVE_FILE_ERROR_CODES.projectNotFound:
      sendError(reply, requestId, 404, ERROR_CODES.projectNotFound, '项目不存在');
      return true;
    case ARCHIVE_FILE_ERROR_CODES.projectNotWritable:
      sendError(reply, requestId, 409, ERROR_CODES.projectNotWritable, '当前项目状态不允许上传或删除资料');
      return true;
    default:
      return false;
  }
}

function presentFile(file: ArchiveFileRecord, request: FastifyRequest) {
  const access = request.access;
  const canDelete = access !== undefined && !file.closedHazard && canDeleteArchiveFile(file, access);
  return {
    id: file.id,
    folderCode: file.folderCode,
    fileName: file.fileName,
    originalName: file.originalName,
    extension: file.extension,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    publication: file.publication,
    remark: file.remark,
    keywords: file.keywords,
    uploadedByUserId: file.uploadedByUserId,
    uploadedByName: file.uploadedByName,
    uploadedAt: file.createdAt,
    downloadCount: file.downloadCount,
    canDelete,
    canChangePublication: file.canChangePublication && canDelete,
    sharedPartyIds: canSeeInternal(request) ? file.sharedPartyIds : [],
  };
}

function charLength(value: string): number {
  return [...value].length;
}

function parseKeywords(values: readonly string[]): string[] | null {
  let items: readonly string[] = values;
  if (values.length === 1) {
    const single = values[0]?.trim() ?? '';
    if (single.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(single);
        if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
          return null;
        }
        items = parsed as string[];
      } catch (error) {
        if (error instanceof SyntaxError) return null;
        throw error;
      }
    }
  }

  const result: string[] = [];
  for (const item of items) {
    const keyword = item.trim();
    if (charLength(keyword) < 1 || charLength(keyword) > 20) return null;
    if (!result.includes(keyword)) result.push(keyword);
  }
  if (result.length > 10) return null;
  return result;
}

function asciiFallbackName(name: string, extension: string): string {
  const sanitized = [...name]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      if (code < 0x20 || code > 0x7e || character === '"' || character === '\\') {
        return '_';
      }
      return character;
    })
    .join('')
    .trim();
  return sanitized.length > 0 ? sanitized : `archive.${extension}`;
}

function contentDisposition(disposition: 'attachment' | 'inline', file: ArchiveFileRecord): string {
  const name = archiveDownloadName(file.originalName);
  const encoded = encodeURIComponent(name).replace(
    /['()*]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${asciiFallbackName(name, file.extension)}"; filename*=UTF-8''${encoded}`;
}

function fileResponseHeaders(
  reply: FastifyReply,
  file: ArchiveFileRecord,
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

export function registerArchiveRoutes(app: FastifyInstance, deps: ArchiveRoutesDeps): void {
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
      if (handleArchiveError(error, reply, request.id)) {
        return undefined;
      }
      throw error;
    }
  }

  app.get(
    '/projects/:pid/archive/folders',
    {
      config: {
        access: { permission: ARCHIVE_VISIBILITY.viewPermission, scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      if (params === undefined) return;

      const counts = await runWithDb(request, reply, async (db) =>
        listArchiveFolderCounts(db, projectScopeOf(request), archiveViewer(request.access)),
      );
      if (counts === undefined) return;

      const countByCode = new Map(counts.map((item) => [item.folderCode, item.count]));
      const presentFolder = (folder: ArchiveFolderNode): FolderWithCount => {
        if (folder.children === undefined) {
          return { code: folder.code, name: folder.name, count: countByCode.get(folder.code) ?? 0 };
        }
        const children = folder.children.map((child) => presentFolder(child));
        const count = children.reduce(
          (sum, child) => sum + child.count,
          countByCode.get(folder.code) ?? 0,
        );
        return { code: folder.code, name: folder.name, count, children };
      };
      const folders = archiveFolderTree().map(presentFolder);

      reply.type('application/json; charset=utf-8').send({ folders });
    },
  );

  app.get(
    '/projects/:pid/archive/files',
    {
      config: {
        access: { permission: ARCHIVE_VISIBILITY.viewPermission, scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      const query = parseOrReply(listQuerySchema, request.query, reply, request.id);
      if (params === undefined || query === undefined) return;
      if (!isArchiveFolderCode(query.folder)) {
        sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '归档目录不存在');
        return;
      }

      const result = await runWithDb(request, reply, async (db) =>
        listArchiveFiles(
          db,
          projectScopeOf(request),
          {
            folderCodes: archiveFolderMatchCodes(query.folder),
            from: query.from,
            to: query.to,
            page: query.page,
            pageSize: query.pageSize,
          },
          archiveViewer(request.access),
        ),
      );
      if (result === undefined) return;

      reply.type('application/json; charset=utf-8').send({
        items: result.items.map((item) => presentFile(item, request)),
        total: result.total,
        page: query.page,
        pageSize: query.pageSize,
      });
    },
  );


  const uploadAccess = {
    permission: ARCHIVE_VISIBILITY.uploadPermission, scope: 'project', projectParam: 'pid',
  } as const;
  app.route({
    method: ['GET', 'POST'],
    url: '/projects/:pid/archive/preview-cache',
    config: { access: { permission: 'project.approval.decide', scope: 'project', projectParam: 'pid' } },
    async handler(request, reply) {
      if (!parseOrReply(projectParamSchema, request.params, reply, request.id)) return;
      if (!request.access?.permissions.includes(ARCHIVE_VISIBILITY.viewPermission)) {
        sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权管理预览缓存');
        return;
      }
      const rows = await runWithDb(request, reply, db =>
        listArchivePreviewFiles(db, projectScopeOf(request), archiveViewer(request.access)));
      if (!rows) return;
      const files = rows.filter(file => isOfficeDocument(file.extension));
      reply.header('Cache-Control', 'private, no-store');
      if (request.method === 'GET') return reply.send(await deps.previews.inspect(files));
      const body = parseOrReply(z.object({
        action: z.enum(['warm', 'retry', 'clear']),
        fileId: z.string().uuid().optional(),
      }).strict(), request.body, reply, request.id);
      if (!body) return;
      const targets = body.fileId ? files.filter(file => file.id === body.fileId) : files;
      if (body.fileId && !targets.length) {
        sendError(reply, request.id, 404, ERROR_CODES.fileNotFound, '资料文件不存在');
        return;
      }
      if (body.action === 'clear') {
        const cleared = await deps.previews.clear(targets);
        return reply.send({ count: cleared, skipped: targets.length - cleared });
      }
      const count = await deps.previews.enqueue(targets, body.action === 'retry');
      return reply.send({ count, skipped: targets.length - count });
    },
  });

  app.get('/projects/:pid/archive/recipients', { config: { access: uploadAccess } }, async (request, reply) => {
    if (!parseOrReply(projectParamSchema, request.params, reply, request.id)) return;
    const items = await runWithDb(request, reply, (db) => archiveParties(db, projectScopeOf(request)));
    if (items) reply.send({ items });
  });

  app.patch('/projects/:pid/archive/files/:fileId/publication', { config: { access: uploadAccess } },
    async (request, reply) => {
      const params = parseOrReply(fileParamSchema, request.params, reply, request.id);
      if (!params) return;
      const body = parseOrReply(publicationSchema, request.body, reply, request.id);
      if (!body) return;
      const access = request.access;
      if (!access) throw new Error('缺少项目权限上下文');
      const result = await runWithDb(request, reply, (db) =>
        changeArchivePublication(db, projectScopeOf(request), params.fileId, access,
          body.publication, body.sharedPartyIds));
      if (result) reply.send(presentFile(result, request));
    },
  );

  // 施工单位只允许从首页收取发给本单位的资料，直链和普通资料库使用同一套校验。
  for (const inbox of [false, true]) {
    const prefix = inbox ? 'received-files' : 'archive/files';
    const permission = inbox ? 'project.home.view' : ARCHIVE_VISIBILITY.viewPermission;
    for (const operation of ['download', 'preview']) {
      const preview = operation === 'preview';
      app.get(`/projects/:pid/${prefix}/:fileId/${operation}`,
        { config: { access: { permission, scope: 'project', projectParam: 'pid' } } },
        async (request, reply) => {
          const params = parseOrReply(fileParamSchema, request.params, reply, request.id);
          if (!params) return;
          const scope = projectScopeOf(request);
          const memberId = request.access?.memberId;
          const viewer = inbox && memberId ? { memberId, inbox } : archiveViewer(request.access);
          const lookup = () => runWithDb(request, reply, async (db) => {
            if (inbox && !memberId) return null;
            return findArchiveFileById(db, scope, params.fileId, viewer);
          });
          const file = await lookup();
          if (file === undefined) return;
          const missing = () => sendError(reply, request.id, 404, ERROR_CODES.fileNotFound, '资料文件不存在');
          if (!file) return missing();
          const officePreview = preview && isOfficeDocument(file.extension);
          const textPreview = officePreview && !process.env.ONLYOFFICE_CONVERTER && ['docx', 'xlsx'].includes(file.extension);
          const progressPhoto = file.folderCode === HOME_PHOTO_FOLDER_CODE &&
            (file.extension === 'png' || file.extension === 'gif');
          if (preview && !officePreview && !progressPhoto && !isArchivePreviewable(file.extension)) {
            sendError(reply, request.id, 400, ERROR_CODES.previewNotSupported, '无法预览此文件，请下载原件查看');
            return;
          }
          const readContent = async (storageKey: string) => {
            try {
              return await readStoredFile(deps.fileStorageDir, storageKey);
            } catch (error) {
              deps.logger.warn(
                { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
                'archive file missing on disk',
              );
              return null;
            }
          };
          if (officePreview && !textPreview) {
            await deps.previews.send(reply, file, lookup);
            return;
          }
          let content = await readContent(file.storageKey);
          if (!content) return missing();
          if (textPreview) {
            const source = content;
            const text = await archiveText(file.extension, source.length, async () => source);
            if (!text) {
              sendError(reply, request.id, 400, ERROR_CODES.previewNotSupported, '无法预览此文件，请下载原件查看');
              return;
            }
            content = Buffer.from(text);
          }
          if (!preview) {
            await runWithDb(request, reply, (db) => incrementArchiveDownloadCount(db, scope, file.id));
            if (reply.sent) return;
          }
          if (preview && file.extension === 'pdf') await setPreviewSize(reply, content);
          fileResponseHeaders(reply, file, preview ? 'inline' : 'attachment', content.length);
          reply.header('Cache-Control', 'private, no-store');
          if (textPreview) reply.header('Content-Type', 'text/plain; charset=utf-8');
          reply.send(content);
        },
      );
    }
  }

  app.delete(
    '/projects/:pid/archive/files/:fileId',
    {
      config: {
        access: {
          permission: ARCHIVE_VISIBILITY.uploadPermission,
          scope: 'project',
          projectParam: 'pid',
        },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(fileParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const access = request.access;
      if (access === undefined) {
        throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
      }

      const deleted = await runWithDb(request, reply, async (db) =>
        deleteArchiveFile(
          db,
          projectScopeOf(request),
          params.fileId,
          { userId: access.userId, permissions: access.permissions },
          archiveViewer(request.access),
        ),
      );
      if (deleted === undefined) return;

      let absolutePath: string;
      try {
        absolutePath = resolveStoragePath(deps.fileStorageDir, deleted.storageKey);
      } catch (error) {
        if (error instanceof StoragePathError) {
          deps.logger.warn({ requestId: request.id }, 'archive storage key rejected');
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
        deps.logger.warn(
          {
            requestId: request.id,
            errorName: error instanceof Error ? error.name : 'unknown',
            // 文件已不存在只记 warn，不报错；其他删除失败同样不让已删库行回滚。
            errorCode: errorCode === 'ENOENT' ? 'missing' : errorCode,
          },
          'archive file deletion skipped',
        );
      }
      reply.code(204).send();
    },
  );

  app.post(
    '/projects/:pid/weather/export',
    {
      config: {
        access: { permission: ARCHIVE_VISIBILITY.uploadPermission, scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      if (!parseOrReply(projectParamSchema, request.params, reply, request.id)) return;
      const access = request.access;
      if (!access?.permissions.includes('project.home.view') || !canSeeInternal(request)
        || !access.permissions.includes(ARCHIVE_VISIBILITY.viewPermission)) {
        sendError(reply, request.id, 403, ERROR_CODES.forbidden, '无权导出天气台账');
        return;
      }
      const scope = projectScopeOf(request);
      const created = await runWithDb(request, reply, async (db) => {
        return db.transaction(async tx => {
          await lockWritableProject(tx,scope);
          const book = await changeWorkbook(tx,scope,deps,access.userId,{code:'weather',subType:'environment'},{},false);
          if (!book) sendError(reply,request.id,422,ERROR_CODES.invalidRequest,'暂无可导出的天气记录');
          return book;
        });
      });
      if (created) {
        await deps.previews.prepare(created);
        reply.code(201).send(presentFile(created, request));
      }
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
      '/projects/:pid/archive/files',
      {
        config: {
          access: {
            permission: ARCHIVE_VISIBILITY.uploadPermission,
            scope: 'project',
            projectParam: 'pid',
          },
        },
      },
      async (request, reply) => {
        const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
        if (params === undefined) return;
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
        const scope = projectScopeOf(request);
        const storageKey = createStorageKey(scope.tenantId, scope.projectId);
        let staged: StagedArchiveFile | undefined;
        let committed = false;
        let createdId: string | undefined;

        try {
          const fields = new Map<string, string[]>();
          let originalName: string | undefined;
          let fileTooLarge = false;

          try {
            for await (const part of request.parts()) {
              if (part.type === 'file') {
                if (staged !== undefined) {
                  part.file.resume();
                  sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '一次只能上传一个文件');
                  return;
                }
                originalName = part.filename;
                staged = await stageArchiveFile({
                  rootDir: deps.fileStorageDir,
                  storageKey,
                  stream: part.file,
                  maxBytes: deps.fileMaxBytes,
                });
                fileTooLarge = part.file.truncated;
                if (fileTooLarge) {
                  await staged.abort();
                  staged = undefined;
                  sendError(reply, request.id, 413, ERROR_CODES.fileTooLarge, '文件超过大小上限');
                  return;
                }
                continue;
              }
              const name = part.fieldname;
              const value =
                typeof part.value === 'string'
                  ? part.value
                  : part.value instanceof Buffer
                    ? part.value.toString('utf8')
                    : String(part.value);
              const existing = fields.get(name);
              if (existing === undefined) fields.set(name, [value]);
              else existing.push(value);
            }
          } catch (error) {
            if (request.raw.aborted && error instanceof Error && 'code' in error && error.code === 'ECONNRESET') {
              deps.logger.warn({ requestId: request.id }, '客户端已中断文件上传');
              return;
            }
            if (handleArchiveError(error, reply, request.id)) return;
            throw error;
          }

          if (staged === undefined || originalName === undefined) {
            sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请选择要上传的文件');
            return;
          }
          const stagedFile = staged;
          if (charLength(originalName) < 1 || charLength(originalName) > 255) {
            sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '原文件名长度须在 1～255 字');
            return;
          }

          const folderCode = fields.get('folderCode')?.[0]?.trim() ?? '';
          // 只为现场进度照片开放额外格式，普通资料和其他业务的上传规则保持不变。
          const photo = folderCode === HOME_PHOTO_FOLDER_CODE ? normalizeKnowledgeExtension(originalName) : null;
          const extension = photo === 'png' || photo === 'gif' ? photo : normalizeArchiveExtension(originalName);
          if (extension === null) {
            sendError(
              reply,
              request.id,
              400,
              ERROR_CODES.fileTypeNotAllowed,
              '只允许上传 rar、zip、doc、docx、pdf、jpg 文件',
            );
            return;
          }

          const fileNameValue = fields.get('fileName')?.[0];
          const fileName =
            fileNameValue === undefined ? defaultArchiveFileName(originalName).trim() : fileNameValue.trim();
          if (fileNameValue !== undefined && fileNameValue.trim().length === 0) {
            sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '文件名称不能为空');
            return;
          }
          if (charLength(fileName) < 1 || charLength(fileName) > 120) {
            sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '文件名称长度须在 1～120 字');
            return;
          }

          const head = await stagedFile.readHead(8);
          const extraImage = extension === 'png' || extension === 'gif';
          const validHeader = extraImage
            ? knowledgeFileMagicMatches(extension, head)
            : archiveHeaderMatches(extension, head);
          if (!validHeader) {
            sendError(
              reply,
              request.id,
              400,
              ERROR_CODES.fileTypeNotAllowed,
              '文件内容与扩展名不符',
            );
            return;
          }

          if (fields.get('analyze')?.[0] === 'true') {
            const contentText = await stagedText(extension, stagedFile);
            const duplicates = await runWithDb(request, reply, async (db) => db.query(
              `SELECT count(*) FILTER (WHERE file_name=$3)::int AS "sameName",
                      count(*) FILTER (WHERE sha256=$4)::int AS "sameContent"
               FROM document_files WHERE tenant_id=$1 AND project_id=$2 AND scope_kind='project'
                 AND ($5::boolean OR publication='public')`,
              [scope.tenantId, scope.projectId, fileName, stagedFile.sha256, canSeeInternal(request)],
            ));
            if (duplicates) reply.send({ ...suggestArchiveFolder(fileName, contentText), ...duplicates.rows[0] });
            return;
          }

          if (!isLeafArchiveFolderCode(folderCode)) {
            sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '归档目录不存在或不是叶子目录');
            return;
          }

          const recipientIds = fields.get('sharedPartyIds')?.[0];
          const sharing = parseOrReply(publicationSchema, {
            publication: fields.get('publication')?.[0]?.trim() ?? 'internal',
            sharedPartyIds: recipientIds ? recipientIds.split(',') : [],
          }, reply, request.id);
          if (!sharing) return;

          const remark = fields.get('remark')?.[0]?.trim() ?? '';
          if (remark.length > 500) {
            sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '备注最多 500 字');
            return;
          }
          const keywords = parseKeywords(fields.get('keywords') ?? []);
          if (keywords === null) {
            sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '关键词最多 10 个，每个 1～20 字');
            return;
          }

          const created = await runWithDb(request, reply, async (db) =>
            createArchiveFile(db, scope, {
              folderCode,
              fileName,
              originalName,
              extension,
              mimeType: extraImage ? KNOWLEDGE_EXTENSION_MIME[extension] : ARCHIVE_EXTENSION_MIME[extension],
              sizeBytes: stagedFile.sizeBytes,
              sha256: stagedFile.sha256,
              storageKey,
              ...sharing,
              contentText: await stagedText(extension, stagedFile),
              remark,
              keywords,
              uploadedByUserId: access.userId,
            }),
          );
          if (created === undefined) return;
          createdId = created.id;

          try {
            await stagedFile.commit();
          } catch (error) {
            await discardArchiveFileRecord(db, scope, created.id);
            createdId = undefined;
            // 不把 fs 错误原文（可能含服务器路径）交给全局错误处理写进日志。
            deps.logger.error(
              {
                requestId: request.id,
                errorName: error instanceof Error ? error.name : 'unknown',
                errorCode:
                  typeof error === 'object' && error !== null && 'code' in error
                    ? String((error as { code?: unknown }).code)
                    : undefined,
              },
              'archive file commit failed',
            );
            sendError(reply, request.id, 500, ERROR_CODES.internalError, '服务器内部错误');
            return;
          }
          committed = true;
          await deps.previews.prepare(created);
          reply
            .code(201)
            .type('application/json; charset=utf-8')
            .send(presentFile(created, request));
        } catch (error) {
          if (handleArchiveError(error, reply, request.id)) return;
          throw error;
        } finally {
          if (staged !== undefined && !committed) {
            try {
              await staged.abort();
            } catch (error) {
              deps.logger.warn(
                { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
                'archive temp file cleanup failed',
              );
            }
          }
          if (createdId !== undefined && !committed) {
            await discardArchiveFileRecord(db, scope, createdId);
          }
        }
      },
    );
  });
}