/**
 * F-49 公司知识库与项目「规范查询」接口。
 *
 * 公司级：`company.knowledge.view` 查看，`company.knowledge.manage` 上传/删除；
 * 项目级：`project.standard.view` 查看同一批知识库文件，有 `project.archive.upload`
 * 的人只能上传到「项目上报文件」，只能删除本人上传的文件，其余删除需公司级 manage。
 *
 * 「平台知识库（国标）」由平台级（F-92）维护，公司/项目端只读，可查看、预览、下载
 * 平台下发的文件，不接受公司或项目上传。
 * 公开方式只做展示、查看和上传时的选择，可见性语义立达未获取（我方口径），不参与过滤。
 */

import { isOfficeDocument, type OfficePreviews } from '../files/office-preview.ts';
import { rm } from 'node:fs/promises';

import multipart from '@fastify/multipart';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import { tenantPermissionsForMember } from '../permissions/tenant-permissions.ts';
import type { ProjectScope, TenantScope } from '../permissions/scope.ts';
import { scopeFromAccess, tenantScopeOf } from '../permissions/scope.ts';
import {
  KNOWLEDGE_PLATFORM_FOLDER_CODE,
  KNOWLEDGE_PROJECT_UPLOAD_FOLDER_CODE,
  isKnowledgeFolderCode,
  isKnowledgeUploadFolder,
  knowledgeFolderName,
  KNOWLEDGE_FOLDERS,
} from '../data/knowledge-catalog.ts';
import {
  createKnowledgeFile,
  createProjectKnowledgeFile,
  deleteKnowledgeFile,
  findKnowledgeFileById,
  incrementKnowledgeDownloadCount,
  KNOWLEDGE_FILE_ERROR_CODES,
  KNOWLEDGE_PUBLICATIONS,
  KnowledgeFileError,
  listKnowledgeFiles,
  listKnowledgeFolderCounts,
  type KnowledgeFileRecord,
  type KnowledgePublication,
} from '../data/knowledge-files.ts';
import { INBOX, acknowledgeIssue, inboxCounts, inboxFiles, receivedIssue } from '../data/knowledge-issues.ts';
import {
  countPlatformKnowledgeFilesInFolder,
  findPlatformKnowledgeFileById,
  incrementPlatformKnowledgeDownloadCount,
  listPlatformKnowledgeFiles,
  type PlatformKnowledgeFileRecord,
} from '../data/platform-knowledge-files.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { findActiveTenantMemberForUser } from '../data/tenant-access.ts';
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
  createKnowledgeStorageKey,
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
const COMPANY_PATH = '/company/knowledge';
const PROJECT_PATH = '/projects/:pid/standards';

function isCalendarDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const dateSchema = z
  .string()
  .regex(DATE_PATTERN, '日期格式应为 YYYY-MM-DD')
  .refine(isCalendarDate, '日期不存在');

const companyFileParamSchema = z.object({ fileId: z.string().uuid() });
const projectFileParamSchema = z.object({ pid: z.string().uuid(), fileId: z.string().uuid() });
const projectParamSchema = z.object({ pid: z.string().uuid() });

const listQuerySchema = z
  .object({
    folder: z.string().trim().min(1).max(64),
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

export interface KnowledgeRoutesDeps {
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

/** 公司级与项目级读接口共用：项目上下文取同租户的公司知识库范围。 */
function knowledgeTenantScope(request: FastifyRequest): TenantScope {
  const access = request.access;
  if (access === undefined) {
    throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
  }
  const scope = scopeFromAccess(access);
  return scope.kind === 'tenant' ? scope : tenantScopeOf(scope);
}

function projectScopeOfRequest(request: FastifyRequest): ProjectScope {
  const access = request.access;
  if (access === undefined) {
    throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
  }
  const scope = scopeFromAccess(access);
  if (scope.kind !== 'project') {
    throw new Error('规范查询接口须在项目范围上下文执行');
  }
  return scope;
}

/**
 * 国标在公司和项目内共享。定向发文仅在公司端按接收单位和有效版本读取。
 * 平台文件 id 不在公司 `document_files` 中，先查公司再查平台，避免跨表混用。
 */
async function findPlatformKnowledgeFileForCompany(
  db: Db,
  request: FastifyRequest,
  fileId: string,
): Promise<PlatformKnowledgeFileRecord | null> {
  const file = await findPlatformKnowledgeFileById(db, fileId);
  if (file?.folderCode === KNOWLEDGE_PLATFORM_FOLDER_CODE) return file;
  if (request.access?.projectId !== undefined) return null;
  return receivedIssue(db, knowledgeTenantScope(request), fileId);
}

function statusCodeOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) {
    return undefined;
  }
  const code = (error as { statusCode?: unknown }).statusCode;
  return typeof code === 'number' ? code : undefined;
}

function handleKnowledgeError(error: unknown, reply: FastifyReply, requestId: string): boolean {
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
  if (!(error instanceof KnowledgeFileError)) return false;
  switch (error.code) {
    case KNOWLEDGE_FILE_ERROR_CODES.notFound:
      sendError(reply, requestId, 404, ERROR_CODES.fileNotFound, '文件不存在');
      return true;
    case KNOWLEDGE_FILE_ERROR_CODES.forbidden:
      sendError(reply, requestId, 403, ERROR_CODES.forbidden, '无权删除该知识库文件');
      return true;
    default:
      return false;
  }
}

async function tenantCanManageKnowledge(db: Db, request: FastifyRequest): Promise<boolean> {
  const access = request.access;
  if (access === undefined) return false;
  if (access.permissions.includes('company.knowledge.manage')) return true;
  if (access.tenantId === undefined) return false;
  const member = await findActiveTenantMemberForUser(db, access.userId, access.tenantId);
  if (member === null) return false;
  return tenantPermissionsForMember(member.kind, member.roleCode).includes(
    'company.knowledge.manage',
  );
}

type PresentableKnowledgeFile = KnowledgeFileRecord | PlatformKnowledgeFileRecord;

function presentKnowledgeFile(
  file: PresentableKnowledgeFile,
  request: FastifyRequest,
  canManage: boolean,
  deletable = true,
) {
  const access = request.access;
  const canDelete =
    deletable &&
    access !== undefined &&
    (canManage ||
      (file.uploadedByUserId === access.userId &&
        access.permissions.includes('project.archive.upload')));
  return {
    id: file.id,
    folderCode: file.folderCode,
    folderName: file.folderCode === INBOX ? '平台来文' : knowledgeFolderName(file.folderCode) ?? file.folderCode,
    receipt: 'receipt' in file ? file.receipt : undefined,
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
    canDelete,
  };
}

function charLength(value: string): number {
  return [...value].length;
}

function asciiFallbackName(file: PresentableKnowledgeFile): string {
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

function contentDisposition(disposition: 'attachment' | 'inline', file: PresentableKnowledgeFile): string {
  const encoded = encodeURIComponent(file.originalName).replace(
    /['()*]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${asciiFallbackName(file)}"; filename*=UTF-8''${encoded}`;
}

function fileResponseHeaders(
  reply: FastifyReply,
  file: PresentableKnowledgeFile,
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

interface UploadFields {
  readonly folderCode: string;
  readonly publication: KnowledgePublication;
}

function parseCompanyUploadFields(
  fields: ReadonlyMap<string, string[]>,
  reply: FastifyReply,
  requestId: string,
): UploadFields | undefined {
  const folderCode = fields.get('folderCode')?.[0]?.trim() ?? '';
  if (!isKnowledgeFolderCode(folderCode)) {
    sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '归档目录不存在');
    return undefined;
  }
  if (!isKnowledgeUploadFolder(folderCode)) {
    sendError(
      reply,
      requestId,
      400,
      ERROR_CODES.invalidRequest,
      '「平台知识库（国标）」由平台维护，暂不支持上传',
    );
    return undefined;
  }
  const publicationRaw = fields.get('publication')?.[0]?.trim() ?? 'kb_normal';
  if (!(KNOWLEDGE_PUBLICATIONS as readonly string[]).includes(publicationRaw)) {
    sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '公开方式不合法');
    return undefined;
  }
  return { folderCode, publication: publicationRaw as KnowledgePublication };
}

export function registerKnowledgeRoutes(app: FastifyInstance, deps: KnowledgeRoutesDeps): void {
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
      if (handleKnowledgeError(error, reply, request.id)) return undefined;
      throw error;
    }
  }

  async function sendFolders(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const result = await runWithDb(request, reply, async (db) => ({
      counts: await listKnowledgeFolderCounts(db, knowledgeTenantScope(request)),
      platformCount: await countPlatformKnowledgeFilesInFolder(db, KNOWLEDGE_PLATFORM_FOLDER_CODE),
      inbox: request.access?.projectId ? null : await inboxCounts(db, knowledgeTenantScope(request)),
    }));
    if (result === undefined) return;
    const countByCode = new Map(result.counts.map((item) => [item.folderCode, item.count]));
    reply.type('application/json; charset=utf-8').send({
      folders: [
        ...(result.inbox?.count ? [{ code: INBOX, name: '平台来文', readOnly: true, ...result.inbox }] : []),
        ...KNOWLEDGE_FOLDERS.map((folder) => ({
          code: folder.code,
          name: folder.name,
          count:
            folder.code === KNOWLEDGE_PLATFORM_FOLDER_CODE
              ? result.platformCount
              : (countByCode.get(folder.code) ?? 0),
          readOnly: folder.code === KNOWLEDGE_PLATFORM_FOLDER_CODE,
        })),
      ],
    });
  }

  async function sendFiles(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const query = parseOrReply(listQuerySchema, request.query, reply, request.id);
    if (query === undefined) return;
    const inbox = query.folder === INBOX && !request.access?.projectId;
    if (!inbox && !isKnowledgeFolderCode(query.folder)) {
      sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '归档目录不存在');
      return;
    }
    const result = await runWithDb(request, reply, async (db) => {
      const scope = knowledgeTenantScope(request);
      const canManage = await tenantCanManageKnowledge(db, request);
      if (inbox) {
        const listed = await inboxFiles(db, scope, query);
        return { listed, canManage: false, platform: true as const };
      }
      if (query.folder === KNOWLEDGE_PLATFORM_FOLDER_CODE) {
        const listed = await listPlatformKnowledgeFiles(db, {
          folderCodes: [query.folder],
          from: query.from,
          to: query.to,
          keyword:
            query.keyword === undefined || query.keyword.length === 0 ? undefined : query.keyword,
          page: query.page,
          pageSize: query.pageSize,
        });
        return { listed, canManage, platform: true as const };
      }
      const listed = await listKnowledgeFiles(db, scope, {
        folderCodes: [query.folder],
        from: query.from,
        to: query.to,
        keyword:
          query.keyword === undefined || query.keyword.length === 0 ? undefined : query.keyword,
        page: query.page,
        pageSize: query.pageSize,
      });
      return { listed, canManage, platform: false as const };
    });
    if (result === undefined) return;
    reply.type('application/json; charset=utf-8').send({
      items: result.listed.items.map((item) =>
        result.platform
          ? presentKnowledgeFile(item as PlatformKnowledgeFileRecord, request, false, false)
          : presentKnowledgeFile(item as KnowledgeFileRecord, request, result.canManage),
      ),
      total: result.listed.total,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  async function sendDetail(
    request: FastifyRequest,
    reply: FastifyReply,
    fileId: string,
  ): Promise<void> {
    const result = await runWithDb(request, reply, async (db) => {
      const scope = knowledgeTenantScope(request);
      const file = await findKnowledgeFileById(db, scope, fileId);
      if (file !== null) {
        const canManage = await tenantCanManageKnowledge(db, request);
        return { kind: 'ok' as const, file, canManage, platform: false as const };
      }
      const platformFile = await findPlatformKnowledgeFileForCompany(db, request, fileId);
      if (platformFile !== null) {
        return { kind: 'ok' as const, file: platformFile, canManage: false, platform: true as const };
      }
      return { kind: 'not-found' as const };
    });
    if (result === undefined) return;
    if (result.kind === 'not-found') {
      sendError(reply, request.id, 404, ERROR_CODES.fileNotFound, '文件不存在');
      return;
    }
    reply
      .type('application/json; charset=utf-8')
      .send(presentKnowledgeFile(result.file, request, result.canManage, !result.platform));
  }

  async function sendDownload(
    request: FastifyRequest,
    reply: FastifyReply,
    fileId: string,
  ): Promise<void> {
    const loaded = await runWithDb(request, reply, async (db) => {
      const scope = knowledgeTenantScope(request);
      const companyFile = await findKnowledgeFileById(db, scope, fileId);
      const platformFile =
        companyFile === null ? await findPlatformKnowledgeFileForCompany(db, request, fileId) : null;
      const file = companyFile ?? platformFile;
      if (file === null) return { kind: 'not-found' as const };
      let content: Buffer;
      try {
        content = await readStoredFile(deps.fileStorageDir, file.storageKey);
      } catch (error) {
        deps.logger.warn(
          { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
          'knowledge file missing on disk',
        );
        return { kind: 'not-found' as const };
      }
      if (platformFile?.receipt) {
        const updated = await db.query(
          `UPDATE platform_knowledge_recipients r SET download_count=download_count+1
           FROM platform_knowledge_issues i WHERE r.issue_id=$1 AND r.tenant_id=$2 AND i.id=r.issue_id AND i.ended_at IS NULL`,
          [file.id, scope.tenantId],
        );
        if (!updated.rowCount) return { kind: 'not-found' as const };
      } else if (platformFile !== null) {
        await incrementPlatformKnowledgeDownloadCount(db, file.id);
      } else {
        await incrementKnowledgeDownloadCount(db, scope, file.id);
      }
      return { kind: 'ok' as const, file, content };
    });
    if (loaded === undefined) return;
    if (loaded.kind === 'not-found') {
      sendError(reply, request.id, 404, ERROR_CODES.fileNotFound, '文件不存在');
      return;
    }
    if (loaded.file.folderCode === INBOX) reply.header('Cache-Control', 'private, no-store');
    fileResponseHeaders(reply, loaded.file, 'attachment', loaded.content.length);
    reply.send(loaded.content);
  }

  async function sendPreview(
    request: FastifyRequest,
    reply: FastifyReply,
    fileId: string,
  ): Promise<void> {
    const lookup = () => runWithDb(request, reply, async (db) => {
      const scope = knowledgeTenantScope(request);
      const companyFile = await findKnowledgeFileById(db, scope, fileId);
      const platformFile =
        companyFile === null ? await findPlatformKnowledgeFileForCompany(db, request, fileId) : null;
      return companyFile ?? platformFile;
    });
    const file = await lookup();
    if (file === undefined) return;
    if (!file) {
      sendError(reply, request.id, 404, ERROR_CODES.fileNotFound, '文件不存在');
      return;
    }
    if (file.folderCode === INBOX) reply.header('Cache-Control', 'private, no-store');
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
        'knowledge file missing on disk',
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
        deps.logger.warn({ requestId: request.id }, 'knowledge storage key rejected');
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
        'knowledge file deletion skipped',
      );
    });
  }

  app.get(
    `${COMPANY_PATH}/folders`,
    { config: { access: { permission: 'company.knowledge.view', scope: 'tenant' } } },
    sendFolders,
  );

  app.get(
    `${COMPANY_PATH}/files`,
    { config: { access: { permission: 'company.knowledge.view', scope: 'tenant' } } },
    sendFiles,
  );

  app.get(
    `${COMPANY_PATH}/files/:fileId`,
    { config: { access: { permission: 'company.knowledge.view', scope: 'tenant' } } },
    async (request, reply) => {
      const params = parseOrReply(companyFileParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      await sendDetail(request, reply, params.fileId);
    },
  );

  app.get(
    `${COMPANY_PATH}/files/:fileId/download`,
    { config: { access: { permission: 'company.knowledge.view', scope: 'tenant' } } },
    async (request, reply) => {
      const params = parseOrReply(companyFileParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      await sendDownload(request, reply, params.fileId);
    },
  );

  app.get(
    `${COMPANY_PATH}/files/:fileId/preview`,
    { config: { access: { permission: 'company.knowledge.view', scope: 'tenant' } } },
    async (request, reply) => {
      const params = parseOrReply(companyFileParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      await sendPreview(request, reply, params.fileId);
    },
  );

  app.post(
    `${COMPANY_PATH}/files/:fileId/acknowledge`,
    { config: { access: { permission: 'company.knowledge.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const params = parseOrReply(companyFileParamSchema, request.params, reply, request.id);
      if (!params) return;
      const file = await runWithDb(request, reply, (db) =>
        acknowledgeIssue(db, knowledgeTenantScope(request), params.fileId, request.access!.userId));
      if (file === undefined) return;
      if (file === null) {
        sendError(reply, request.id, 404, ERROR_CODES.fileNotFound, '该版本已失效或无权查看');
        return;
      }
      reply.send(presentKnowledgeFile(file, request, false, false));
    },
  );

  app.delete(
    `${COMPANY_PATH}/files/:fileId`,
    { config: { access: { permission: 'company.knowledge.manage', scope: 'tenant' } } },
    async (request, reply) => {
      const params = parseOrReply(companyFileParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const access = request.access;
      if (access === undefined) {
        throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
      }
      const deleted = await runWithDb(request, reply, async (db) => {
        const platformFile = await findPlatformKnowledgeFileById(db, params.fileId);
        if (platformFile !== null) {
          throw new KnowledgeFileError(
            KNOWLEDGE_FILE_ERROR_CODES.forbidden,
            '平台知识库文件只能由平台管理员删除',
          );
        }
        return deleteKnowledgeFile(db, knowledgeTenantScope(request), params.fileId, {
          userId: access.userId,
          canManage: true,
          canDeleteOwn: true,
        });
      });
      if (deleted === undefined) return;
      removeStoredFile(request, reply, deleted.storageKey);
      reply.code(204).send();
    },
  );

  app.get(
    `${PROJECT_PATH}/folders`,
    {
      config: {
        access: { permission: 'project.standard.view', scope: 'project', projectParam: 'pid' },
      },
    },
    sendFolders,
  );

  app.get(
    `${PROJECT_PATH}/files`,
    {
      config: {
        access: { permission: 'project.standard.view', scope: 'project', projectParam: 'pid' },
      },
    },
    sendFiles,
  );

  app.get(
    `${PROJECT_PATH}/files/:fileId`,
    {
      config: {
        access: { permission: 'project.standard.view', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(projectFileParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      await sendDetail(request, reply, params.fileId);
    },
  );

  app.get(
    `${PROJECT_PATH}/files/:fileId/download`,
    {
      config: {
        access: { permission: 'project.standard.view', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(projectFileParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      await sendDownload(request, reply, params.fileId);
    },
  );

  app.get(
    `${PROJECT_PATH}/files/:fileId/preview`,
    {
      config: {
        access: { permission: 'project.standard.view', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(projectFileParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      await sendPreview(request, reply, params.fileId);
    },
  );

  app.delete(
    `${PROJECT_PATH}/files/:fileId`,
    {
      // 读取基线用查看权限；服务层再按「公司 manage 或 本人上传」精确校验删除。
      config: {
        access: { permission: 'project.standard.view', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(projectFileParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const access = request.access;
      if (access === undefined) {
        throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
      }
      const deleted = await runWithDb(request, reply, async (db) => {
        const platformFile = await findPlatformKnowledgeFileById(db, params.fileId);
        if (platformFile !== null) {
          throw new KnowledgeFileError(
            KNOWLEDGE_FILE_ERROR_CODES.forbidden,
            '平台知识库文件只能由平台管理员删除',
          );
        }
        const scope = tenantScopeOf(projectScopeOfRequest(request));
        const canManage = await tenantCanManageKnowledge(db, request);
        return deleteKnowledgeFile(db, scope, params.fileId, {
          userId: access.userId,
          canManage,
          canDeleteOwn: access.permissions.includes('project.archive.upload'),
        });
      });
      if (deleted === undefined) return;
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

    async function handleUpload(
      request: FastifyRequest,
      reply: FastifyReply,
      projectScope: ProjectScope | undefined,
    ): Promise<void> {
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
      const tenantId = projectScope?.tenantId ?? knowledgeTenantScope(request).tenantId;
      const storageKey = createKnowledgeStorageKey(tenantId);
      let staged: StagedArchiveFile | undefined;
      let committed = false;

      try {
        const fields = new Map<string, string[]>();
        let originalName: string | undefined;

        try {
          for await (const part of request.parts()) {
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
          if (handleKnowledgeError(error, reply, request.id)) return;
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

        let upload: UploadFields;
        if (projectScope === undefined) {
          const parsed = parseCompanyUploadFields(fields, reply, request.id);
          if (parsed === undefined) return;
          upload = parsed;
        } else {
          upload = {
            folderCode: KNOWLEDGE_PROJECT_UPLOAD_FOLDER_CODE,
            publication: 'kb_normal',
          };
        }

        if (!(await knowledgeFileContentMatches(extension, stagedFile))) {
          sendError(reply, request.id, 400, ERROR_CODES.fileTypeNotAllowed, '文件内容与扩展名不符');
          return;
        }

        const input = {
          folderCode: upload.folderCode,
          fileName,
          originalName,
          extension,
          mimeType: KNOWLEDGE_EXTENSION_MIME[extension],
          sizeBytes: stagedFile.sizeBytes,
          sha256: stagedFile.sha256,
          storageKey,
          publication: upload.publication,
          keywords: [] as string[],
          uploadedByUserId: access.userId,
        };
        const created = await runWithDb(request, reply, async (tx) =>
          projectScope === undefined
            ? createKnowledgeFile(tx, knowledgeTenantScope(request), input)
            : createProjectKnowledgeFile(tx, projectScope, input),
        );
        if (created === undefined) return;

        try {
          await stagedFile.commit();
        } catch (error) {
          await discardKnowledgeFileRecord(db, tenantId, created.id);
          deps.logger.error(
            {
              requestId: request.id,
              errorName: error instanceof Error ? error.name : 'unknown',
              errorCode:
                typeof error === 'object' && error !== null && 'code' in error
                  ? String((error as { code?: unknown }).code)
                  : undefined,
            },
            'knowledge file commit failed',
          );
          sendError(reply, request.id, 500, ERROR_CODES.internalError, '服务器内部错误');
          return;
        }
        committed = true;
        await deps.previews.prepare(created);
        reply
          .code(201)
          .type('application/json; charset=utf-8')
          .send(presentKnowledgeFile(created, request, projectScope === undefined));
      } catch (error) {
        if (handleKnowledgeError(error, reply, request.id)) return;
        throw error;
      } finally {
        if (staged !== undefined && !committed) {
          try {
            await staged.abort();
          } catch (error) {
            deps.logger.warn(
              { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
              'knowledge temp file cleanup failed',
            );
          }
        }
      }
    }

    scope.post(
      `${COMPANY_PATH}/files`,
      { config: { access: { permission: 'company.knowledge.manage', scope: 'tenant' } } },
      async (request, reply) => {
        await handleUpload(request, reply, undefined);
      },
    );

    scope.post(
      `${PROJECT_PATH}/files`,
      {
        config: {
          access: { permission: 'project.archive.upload', scope: 'project', projectParam: 'pid' },
        },
      },
      async (request, reply) => {
        const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
        if (params === undefined) return;
        await handleUpload(request, reply, projectScopeOfRequest(request));
      },
    );
  });
}

/** 存储提交失败时删掉刚插入的元数据行；知识库行按公司+id 定位。 */
async function discardKnowledgeFileRecord(db: Db, tenantId: string, id: string): Promise<void> {
  await db.query(
    `DELETE FROM document_files
     WHERE tenant_id = $1 AND scope_kind = 'tenant' AND id = $2`,
    [tenantId, id],
  );
}