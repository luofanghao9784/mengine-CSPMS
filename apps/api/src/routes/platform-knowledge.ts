/**
 * F-92 平台知识管理库接口。
 *
 * 只有 `users.is_platform_admin` 可读写平台知识库；权限由路由声明
 * `{ platformAdmin: true }` 在服务端强制校验，公司管理员令牌一律 403。
 * 平台文件独立存放（见 `platform_knowledge_files`），国标共享与定向发文分开处理。
 *
 * 上传类型白名单与文件头校验沿用 F-49/F-44，不放宽。
 */

import { isOfficeDocument, type OfficePreviews } from '../files/office-preview.ts';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';

import multipart from '@fastify/multipart';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import {
  isKnowledgeFolderCode,
  knowledgeFolderName,
  KNOWLEDGE_FOLDERS,
} from '../data/knowledge-catalog.ts';
import {
  KNOWLEDGE_PUBLICATIONS,
  type KnowledgePublication,
} from '../data/knowledge-files.ts';
import { IssueError, issuedOriginal, issueHistory, publishIssue, updateDelivery, withdrawIssue } from '../data/knowledge-issues.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import {
  createPlatformKnowledgeFile,
  deletePlatformKnowledgeFile,
  deliveryCompanies,
  findPlatformKnowledgeFileById,
  incrementPlatformKnowledgeDownloadCount,
  listPlatformKnowledgeFiles,
  listPlatformKnowledgeFolderCounts,
  type PlatformKnowledgeFileRecord,
} from '../data/platform-knowledge-files.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import {
  defaultArchiveFileName,
  isArchivePreviewable,
  KNOWLEDGE_EXTENSION_MIME,
  KNOWLEDGE_FILE_ALLOWED_MESSAGE,
  knowledgeFileContentMatches,
  normalizeKnowledgeExtension,
} from '../files/file-types.ts';
import {
  EmptyFileError,
  FileTooLargeError,
  readStoredFile,
  resolveStoragePath,
  stageArchiveFile,
  StoragePathError,
  type StagedArchiveFile,
} from '../files/storage.ts';
import type { AppLogger } from '../logging.ts';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const PLATFORM_PATH = '/platform/knowledge';

function isCalendarDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const dateSchema = z
  .string()
  .regex(DATE_PATTERN, '日期格式应为 YYYY-MM-DD')
  .refine(isCalendarDate, '日期不存在');

const fileParamSchema = z.object({ fileId: z.string().uuid() });

const MAX_RECIPIENTS = 1000;
const issueSchema = z.object({
  tenantIds: z.array(z.string().uuid()).min(1).max(MAX_RECIPIENTS),
  latestId: z.string().uuid().nullable(),
  revision: z.string().regex(/^[0-9a-f]{64}$/u),
  replace: z.boolean(),
  dueOn: dateSchema.optional(),
  recipientCount: z.number().int().positive().optional(),
}).strict();
const deliverySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('supplement'), tenantIds: issueSchema.shape.tenantIds, dueOn: dateSchema.optional() }).strict(),
  z.object({ action: z.literal('follow'), tenantId: z.uuid(), revision: z.string().regex(/^\d{1,20}$/u).nullable(),
    note: z.string().trim().min(1).max(300), reviewOn: dateSchema }).strict(),
]);
const issueParamSchema = z.object({ issueId: z.string().uuid() });

const listQuerySchema = z
  .object({
    folder: z.string().trim().min(1).max(64),
    tenantId: z.uuid().optional(),
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    keyword: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(10),
  })
  .strict()
  .refine((value) => value.from === undefined || value.to === undefined || value.from <= value.to, {
    message: '开始日期不得晚于结束日期',
  });

export interface PlatformKnowledgeRoutesDeps {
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
    sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '有字段未填写或格式错误！');
    return undefined;
  }
  return parsed.data;
}

function statusCodeOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) {
    return undefined;
  }
  const code = (error as { statusCode?: unknown }).statusCode;
  return typeof code === 'number' ? code : undefined;
}

function handlePlatformKnowledgeError(
  error: unknown,
  reply: FastifyReply,
  requestId: string,
): boolean {
  if (error instanceof IssueError) {
    const code = error.status === 404 ? ERROR_CODES.fileNotFound
      : error.status === 403 ? ERROR_CODES.forbidden : ERROR_CODES.invalidRequest;
    sendError(reply, requestId, error.status, code, error.message);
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
    sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '有字段未填写或格式错误！');
    return true;
  }
  const clientStatus = statusCodeOf(error);
  if (clientStatus !== undefined && clientStatus >= 400 && clientStatus < 500) {
    sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '有字段未填写或格式错误！');
    return true;
  }
  return false;
}

function presentPlatformKnowledgeFile(file: PlatformKnowledgeFileRecord) {
  return {
    id: file.id,
    folderCode: file.folderCode,
    folderName: knowledgeFolderName(file.folderCode) ?? file.folderCode,
    fileName: file.fileName,
    originalName: file.originalName,
    extension: file.extension,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    publication: file.publication,
    keywords: file.keywords,
    uploadedByUserId: file.uploadedByUserId,
    uploadedByName: file.uploadedByName,
    sourceProjectId: file.sourceProjectId,
    uploadedAt: file.createdAt,
    downloadCount: file.downloadCount,
    canDelete: !file.issue,
    issue: file.issue,
  };
}

function charLength(value: string): number {
  return [...value].length;
}

function asciiFallbackName(file: PlatformKnowledgeFileRecord): string {
  const sanitized = [...file.originalName]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      if (code < 0x20 || code > 0x7e || character === '"' || character === '\\') {
        return '_';
      }
      return character;
    })
    .join('')
    .trim();
  return sanitized.length > 0 ? sanitized : `knowledge.${file.extension}`;
}

function contentDisposition(disposition: 'attachment' | 'inline', file: PlatformKnowledgeFileRecord): string {
  const encoded = encodeURIComponent(file.originalName).replace(
    /['()*]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${asciiFallbackName(file)}"; filename*=UTF-8''${encoded}`;
}

function fileResponseHeaders(
  reply: FastifyReply,
  file: PlatformKnowledgeFileRecord,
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

/** 平台文件存储键：`platform/kb/<随机 UUID>`，与公司/项目目录分开。 */
function createPlatformKnowledgeStorageKey(): string {
  return `platform/kb/${randomUUID()}`;
}

function parseUploadFields(
  fields: ReadonlyMap<string, string[]>,
  reply: FastifyReply,
  requestId: string,
): { folderCode: string; publication: KnowledgePublication } | undefined {
  const folderCode = fields.get('folderCode')?.[0]?.trim() ?? '';
  if (!isKnowledgeFolderCode(folderCode)) {
    sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '归档目录不存在');
    return undefined;
  }
  const publicationRaw = fields.get('publication')?.[0]?.trim() ?? 'kb_normal';
  if (!(KNOWLEDGE_PUBLICATIONS as readonly string[]).includes(publicationRaw)) {
    sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '公开方式不合法');
    return undefined;
  }
  return { folderCode, publication: publicationRaw as KnowledgePublication };
}

export function registerPlatformKnowledgeRoutes(
  app: FastifyInstance,
  deps: PlatformKnowledgeRoutesDeps,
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
      if (handlePlatformKnowledgeError(error, reply, request.id)) return undefined;
      throw error;
    }
  }

  async function sendFolders(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const result = await runWithDb(request, reply, async (db) => ({
      counts: await listPlatformKnowledgeFolderCounts(db), delivery: await deliveryCompanies(db),
    }));
    if (!result) return;
    const { counts, delivery } = result;
    const countByCode = new Map(counts.map((item) => [item.folderCode, item.count]));
    reply.type('application/json; charset=utf-8').send({
      delivery,
      folders: KNOWLEDGE_FOLDERS.map((folder) => ({
        code: folder.code,
        name: folder.name,
        count: countByCode.get(folder.code) ?? 0,
        readOnly: false,
      })),
    });
  }

  async function sendFiles(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const query = parseOrReply(listQuerySchema, request.query, reply, request.id);
    if (query === undefined) return;
    const delivery = ['issued','pending','follow'] as const;
    const view = delivery.find((item) => item === query.folder);
    if (!view && (query.tenantId || !isKnowledgeFolderCode(query.folder))) {
      sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '归档目录不存在');
      return;
    }
    const listed = await runWithDb(request, reply, async (db) =>
      listPlatformKnowledgeFiles(db, {
        delivery: view,
        tenantId: query.tenantId,
        folderCodes: view ? KNOWLEDGE_FOLDERS.map((item) => item.code) : [query.folder],
        from: query.from,
        to: query.to,
        keyword:
          query.keyword === undefined || query.keyword.length === 0 ? undefined : query.keyword,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    if (listed === undefined) return;
    reply.type('application/json; charset=utf-8').send({
      items: listed.items.map(presentPlatformKnowledgeFile),
      total: listed.total,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  async function sendDetail(
    request: FastifyRequest,
    reply: FastifyReply,
    fileId: string,
  ): Promise<void> {
    const file = await runWithDb(request, reply, async (db) =>
      findPlatformKnowledgeFileById(db, fileId),
    );
    if (file === undefined) return;
    if (file === null) {
      sendError(reply, request.id, 404, ERROR_CODES.fileNotFound, '文件不存在');
      return;
    }
    reply.type('application/json; charset=utf-8').send(presentPlatformKnowledgeFile(file));
  }

  async function sendDownload(
    request: FastifyRequest,
    reply: FastifyReply,
    fileId: string,
    history = false,
  ): Promise<void> {
    const loaded = await runWithDb(request, reply, async (db) => {
      const file = history ? await issuedOriginal(db, fileId) : await findPlatformKnowledgeFileById(db, fileId);
      if (file === null) return { kind: 'not-found' as const };
      let content: Buffer;
      try {
        content = await readStoredFile(deps.fileStorageDir, file.storageKey);
      } catch (error) {
        deps.logger.warn(
          { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
          'platform knowledge file missing on disk',
        );
        return { kind: 'not-found' as const };
      }
      if (!history) await incrementPlatformKnowledgeDownloadCount(db, file.id);
      return { kind: 'ok' as const, file, content };
    });
    if (loaded === undefined) return;
    if (loaded.kind === 'not-found') {
      sendError(reply, request.id, 404, ERROR_CODES.fileNotFound, '文件不存在');
      return;
    }
    fileResponseHeaders(reply, loaded.file, 'attachment', loaded.content.length);
    reply.send(loaded.content);
  }

  async function sendPreview(
    request: FastifyRequest,
    reply: FastifyReply,
    fileId: string,
  ): Promise<void> {
    const lookup = () => runWithDb(request, reply, async (db) => {
      return findPlatformKnowledgeFileById(db, fileId);
    });
    const file = await lookup();
    if (file === undefined) return;
    if (!file) {
      sendError(reply, request.id, 404, ERROR_CODES.fileNotFound, '文件不存在');
      return;
    }
    if (isOfficeDocument(file.extension)) {
      await deps.previews.send(reply, file, lookup);
      return;
    }
    if (!isArchivePreviewable(file.extension)) {
      sendError(reply, request.id, 400, ERROR_CODES.previewNotSupported, '该文件类型不支持预览');
      return;
    }
    let content: Buffer;
    try {
      content = await readStoredFile(deps.fileStorageDir, file.storageKey);
    } catch (error) {
      deps.logger.warn(
        { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
        'platform knowledge file missing on disk',
      );
      sendError(reply, request.id, 404, ERROR_CODES.fileNotFound, '文件不存在');
      return;
    }
    fileResponseHeaders(reply, file, 'inline', content.length);
    reply.send(content);
  }

  function removeStoredFile(request: FastifyRequest, reply: FastifyReply, storageKey: string): void {
    let absolutePath: string;
    try {
      absolutePath = resolveStoragePath(deps.fileStorageDir, storageKey);
    } catch (error) {
      if (error instanceof StoragePathError) {
        deps.logger.warn({ requestId: request.id }, 'platform knowledge storage key rejected');
        reply.code(204).send();
        return;
      }
      throw error;
    }
    void rm(absolutePath).catch((error: unknown) => {
      const errorCode =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code)
          : undefined;
      deps.logger.warn(
        {
          requestId: request.id,
          errorName: error instanceof Error ? error.name : 'unknown',
          errorCode: errorCode === 'ENOENT' ? 'missing' : errorCode,
        },
        'platform knowledge file deletion skipped',
      );
    });
  }

  app.get(
    `${PLATFORM_PATH}/folders`,
    { config: { access: { platformAdmin: true } } },
    sendFolders,
  );

  app.get(
    `${PLATFORM_PATH}/files`,
    { config: { access: { platformAdmin: true } } },
    sendFiles,
  );

  app.get(
    `${PLATFORM_PATH}/files/:fileId`,
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const params = parseOrReply(fileParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      await sendDetail(request, reply, params.fileId);
    },
  );

  app.get(
    `${PLATFORM_PATH}/files/:fileId/download`,
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const params = parseOrReply(fileParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      await sendDownload(request, reply, params.fileId);
    },
  );

  app.get(
    `${PLATFORM_PATH}/files/:fileId/preview`,
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const params = parseOrReply(fileParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      await sendPreview(request, reply, params.fileId);
    },
  );

  app.get(
    `${PLATFORM_PATH}/files/:fileId/issues`,
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const params = parseOrReply(fileParamSchema, request.params, reply, request.id);
      if (!params) return;
      const result = await runWithDb(request, reply, (db) => issueHistory(db, params.fileId));
      if (result) reply.header('Cache-Control', 'no-store').send(result);
    },
  );

  app.get(
    `${PLATFORM_PATH}/issues/:issueId/download`,
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const params = parseOrReply(issueParamSchema, request.params, reply, request.id);
      if (params) await sendDownload(request, reply, params.issueId, true);
    },
  );

  app.post(
    `${PLATFORM_PATH}/files/:fileId/issues`,
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const params = parseOrReply(fileParamSchema, request.params, reply, request.id);
      if (!params) return;
      const input = parseOrReply(issueSchema, request.body, reply, request.id);
      if (!input) return;
      const result = await runWithDb(request, reply, (db) =>
        publishIssue(db, params.fileId, request.session!, input, deps.fileStorageDir));
      if (result) reply.code(201).send(result);
    },
  );

  app.post(
    `${PLATFORM_PATH}/files/:fileId/issues/:issueId/delivery`,
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const params = parseOrReply(fileParamSchema.merge(issueParamSchema), request.params, reply, request.id);
      if (!params) return;
      const input = parseOrReply(deliverySchema, request.body, reply, request.id);
      if (!input) return;
      const result = await runWithDb(request, reply, (db) =>
        updateDelivery(db, params.fileId, params.issueId, request.session!, input, deps.fileStorageDir));
      if (result) reply.send(result);
    },
  );

  app.post(
    `${PLATFORM_PATH}/files/:fileId/issues/:issueId/withdraw`,
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const params = parseOrReply(fileParamSchema.merge(issueParamSchema), request.params, reply, request.id);
      if (!params) return;
      const result = await runWithDb(request, reply, async (db) => {
        await withdrawIssue(db, params.fileId, params.issueId, request.session!);
        return { withdrawn: true };
      });
      if (result) reply.send(result);
    },
  );

  app.delete(
    `${PLATFORM_PATH}/files/:fileId`,
    { config: { access: { platformAdmin: true } } },
    async (request, reply) => {
      const params = parseOrReply(fileParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const deleted = await runWithDb(request, reply, async (db) =>
        deletePlatformKnowledgeFile(db, params.fileId),
      );
      if (deleted === undefined) return;
      if (deleted === null) {
        sendError(reply, request.id, 404, ERROR_CODES.fileNotFound, '文件不存在');
        return;
      }
      removeStoredFile(request, reply, deleted.storageKey);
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

    async function uploadFile(request: FastifyRequest, reply: FastifyReply, replaceId?: string) {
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

      const storageKey = createPlatformKnowledgeStorageKey();
      let staged: StagedArchiveFile | undefined;
      let committed = false;

      try {
        const fields = new Map<string, string[]>();
        let originalName: string | undefined;

        try {
          // 换版时每家公司各占一个字段，另外有版本、校验值、换版标记、接收数、截止日期和一个文件。
          const parts = replaceId
            ? request.parts({
                limits: {
                  fileSize: deps.fileMaxBytes, files: 1, fieldSize: 4096,
                  fields: MAX_RECIPIENTS + 5, parts: MAX_RECIPIENTS + 6,
                },
              })
            : request.parts();
          for await (const part of parts) {
            if (part.type === 'file') {
              if (staged !== undefined) {
                part.file.resume();
                sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '只能上传一个文件');
                return;
              }
              originalName = part.filename;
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
          if (handlePlatformKnowledgeError(error, reply, request.id)) return;
          throw error;
        }

        if (staged === undefined || originalName === undefined) {
          sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请选择文件');
          return;
        }
        const stagedFile = staged;
        if (charLength(originalName) < 1 || charLength(originalName) > 255) {
          sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '原文件名长度须在 1～255 字');
          return;
        }

        const extension = normalizeKnowledgeExtension(originalName);
        if (extension === null) {
          sendError(
            reply,
            request.id,
            400,
            ERROR_CODES.fileTypeNotAllowed,
            KNOWLEDGE_FILE_ALLOWED_MESSAGE,
          );
          return;
        }

        const fileNameValue = fields.get('fileName')?.[0];
        const fileName =
          fileNameValue === undefined
            ? defaultArchiveFileName(originalName).trim()
            : fileNameValue.trim();
        if (fileNameValue !== undefined && fileNameValue.trim().length === 0) {
          sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '文件名称不能为空');
          return;
        }
        if (charLength(fileName) < 1 || charLength(fileName) > 120) {
          sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '文件名称长度须在 1～120 字');
          return;
        }

        if (!(await knowledgeFileContentMatches(extension, stagedFile))) {
          sendError(reply, request.id, 400, ERROR_CODES.fileTypeNotAllowed, '文件内容与扩展名不符');
          return;
        }

        if (replaceId) {
          const input = parseOrReply(issueSchema, {
            latestId: fields.get('latestId')?.[0],
            revision: fields.get('revision')?.[0],
            tenantIds: fields.get('tenantId'),
            dueOn: fields.get('dueOn')?.[0],
            recipientCount: fields.has('recipientCount') ? Number(fields.get('recipientCount')?.[0]) : undefined,
            replace: z.stringbool({ truthy: ['true'], falsy: ['false'] }).safeParse(fields.get('replace')?.[0]).data,
          }, reply, request.id);
          if (!input) return;
          const result = await runWithDb(request, reply, (tx) =>
            publishIssue(tx, replaceId, request.session!, input, deps.fileStorageDir, {
              staged: stagedFile, originalName, extension, mimeType: KNOWLEDGE_EXTENSION_MIME[extension],
            }));
          if (result) {
            committed = true;
            reply.code(201).send(result);
          }
          return;
        }

        const upload = parseUploadFields(fields, reply, request.id);
        if (upload === undefined) return;

        const created = await runWithDb(request, reply, async (tx) =>
          createPlatformKnowledgeFile(tx, {
            folderCode: upload.folderCode,
            fileName,
            originalName,
            extension,
            mimeType: KNOWLEDGE_EXTENSION_MIME[extension],
            sizeBytes: stagedFile.sizeBytes,
            sha256: stagedFile.sha256,
            storageKey,
            publication: upload.publication,
            keywords: [],
            uploadedByUserId: access.userId,
          }),
        );
        if (created === undefined) return;

        try {
          await stagedFile.commit();
        } catch (error) {
          await db.query(`DELETE FROM platform_knowledge_files WHERE id = $1`, [created.id]);
          deps.logger.error(
            {
              requestId: request.id,
              errorName: error instanceof Error ? error.name : 'unknown',
              errorCode:
                typeof error === 'object' && error !== null && 'code' in error
                  ? String((error as { code?: unknown }).code)
                  : undefined,
            },
            'platform knowledge file commit failed',
          );
          sendError(reply, request.id, 500, ERROR_CODES.internalError, '服务器内部错误');
          return;
        }
        committed = true;
        await deps.previews.prepare(created);
        reply
          .code(201)
          .type('application/json; charset=utf-8')
          .send(presentPlatformKnowledgeFile(created));
      } catch (error) {
        if (handlePlatformKnowledgeError(error, reply, request.id)) return;
        throw error;
      } finally {
        if (staged !== undefined && !committed) {
          try {
            await staged.abort();
          } catch (error) {
            deps.logger.warn(
              { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
              'platform knowledge temp file cleanup failed',
            );
          }
        }
      }
    }

    scope.post(
      `${PLATFORM_PATH}/files`,
      { config: { access: { platformAdmin: true } } },
      (request, reply) => uploadFile(request, reply),
    );
    scope.post(
      `${PLATFORM_PATH}/files/:fileId/revisions`,
      { config: { access: { platformAdmin: true } } },
      async (request, reply) => {
        const params = parseOrReply(fileParamSchema, request.params, reply, request.id);
        if (params) await uploadFile(request, reply, params.fileId);
      },
    );
  });
}