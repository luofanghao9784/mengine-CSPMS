/**
 * F-50 危大工程接口（项目级）。
 *
 * 查看类型字典、列表、详情走 `project.hazard.view`；
 * 新增、修改、状态切换、附件上传走 `project.hazard.manage`。
 * 附件复用资料域 `document_files`，归档目录与上传项映射见 data/hazard-upload-items.ts。
 */

import multipart from '@fastify/multipart';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { stagedText } from '../files/archive-text.ts';
import { z } from 'zod';

import { type OfficePreviews } from '../files/office-preview.ts';
import '../session/session-types.ts';

import {
  ArchiveFileError,
  createArchiveFile,
  discardArchiveFileRecord,
  type ArchiveFileRecord,
} from '../data/archive-files.ts';
import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { findHazardType, HAZARD_TYPES, isHazardContentInCategory } from '../data/hazard-catalog.ts';
import {
  createHazardProject,
  findHazardProjectById,
  HAZARD_ERROR_CODES,
  HazardError,
  listHazardProjects,
  updateHazardProject,
  updateHazardProjectStatus,
  type HazardAttachmentRecord,
  type HazardProjectInput,
  type HazardProjectRecord,
  type HazardProjectSummary,
  type HazardStatus,
} from '../data/hazard-projects.ts';
import { closeHazard, hazardWorkflow } from '../data/hazard-workflow.ts';
import { findHazardUploadItem } from '../data/hazard-upload-items.ts';
import {
  deleteHazardStagedUpload,
  markHazardUploadStaging,
  takeExpiredProjectHazardUploads,
} from '../data/hazard-upload-staging.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import {
  ARCHIVE_EXTENSION_MIME,
  archiveHeaderMatches,
  defaultArchiveFileName,
  normalizeArchiveExtension,
} from '../files/file-types.ts';
import {
  createStorageKey,
  EmptyFileError,
  FileTooLargeError,
  stageArchiveFile,
  StoragePathError,
  removeStoredFile,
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

const optionalDateSchema = z
  .union([dateSchema, z.literal(''), z.null()])
  .optional()
  .transform((value) => (value === undefined || value === null || value === '' ? null : value));

function optionalText(max: number) {
  return z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((value) => (value === undefined || value === null || value === '' ? null : value));
}

const projectParamSchema = z.object({ pid: z.string().uuid() });
const hazardParamSchema = z.object({
  pid: z.string().uuid(),
  hazardId: z.string().uuid(),
});

const uploadParamSchema = z.object({
  pid: z.string().uuid(),
  fileId: z.string().uuid(),
});

const listQuerySchema = z
  .object({
    category: z.coerce.number().int().min(0).max(7).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(10),
  })
  .strict();

const statusSchema = z.union([z.literal(0), z.literal(1), z.literal(2)]);

const attachmentSchema = z
  .object({
    uploadItem: z.string().trim().min(1).max(64),
    documentFileId: z.string().uuid(),
  })
  .strict();

const hazardBodySchema = z
  .object({
    category: z.number().int().min(0).max(7),
    content: z.string().trim().min(1).max(1000),
    part: z.string().trim().min(1).max(200),
    isSuperDanger: z.boolean(),
    description: optionalText(2000),
    constructionPlanName: optionalText(200),
    approvalUnit: optionalText(200),
    approvalTime: optionalDateSchema,
    reviewer: optionalText(100),
    auditConclusion: optionalText(500),
    argumentSituation: optionalText(500),
    reviewStatus: optionalText(200),
    declarationDate: dateSchema,
    isPass: z
      .boolean()
      .nullish()
      .transform((value) => value ?? null),
    passingTime: optionalDateSchema,
    status: statusSchema.default(0),
    attachments: z
      .array(attachmentSchema)
      .max(8)
      .default([])
      .refine(
        (items) => new Set(items.map((item) => item.uploadItem)).size === items.length,
        '同一上传项只能有一个附件',
      ),
  })
  .strict();

const statusBodySchema = z.object({ status: statusSchema }).strict();

export interface HazardRoutesDeps {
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

function projectScopeOf(request: FastifyRequest): ProjectScope {
  if (request.access === undefined) {
    throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
  }
  const scope = scopeFromAccess(request.access);
  if (scope.kind !== 'project') {
    throw new Error('危大工程接口须在项目范围上下文执行');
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

function handleHazardError(error: unknown, reply: FastifyReply, requestId: string): boolean {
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
  if (!(error instanceof HazardError)) {
    return false;
  }
  switch (error.code) {
    case HAZARD_ERROR_CODES.notFound:
      sendError(reply, requestId, 404, ERROR_CODES.hazardNotFound, '危大工程记录不存在');
      return true;
    case HAZARD_ERROR_CODES.projectNotFound:
      sendError(reply, requestId, 404, ERROR_CODES.projectNotFound, '项目不存在');
      return true;
    case HAZARD_ERROR_CODES.projectNotWritable:
      sendError(
        reply,
        requestId,
        409,
        ERROR_CODES.projectNotWritable,
        '当前项目状态不允许编辑危大工程记录',
      );
      return true;
    case HAZARD_ERROR_CODES.workflow:
      sendError(reply, requestId, 409, ERROR_CODES.invalidRequest, error.message);
      return true;
    case HAZARD_ERROR_CODES.invalidAttachment:
      sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, error.message);
      return true;
    case HAZARD_ERROR_CODES.attachmentConflict:
      sendError(reply, requestId, 409, ERROR_CODES.hazardAttachmentConflict, error.message);
      return true;
    default:
      return false;
  }
}

function categoryNameOf(category: number): string {
  return findHazardType(category)?.name ?? '';
}

function presentSummary(row: HazardProjectSummary, index: number) {
  return {
    id: row.id,
    index,
    category: row.category,
    categoryName: categoryNameOf(row.category),
    content: row.content,
    part: row.part,
    declarationDate: row.declarationDate,
    isSuperDanger: row.isSuperDanger,
    status: row.status,
    closedAt: row.closedAt,
  };
}

function presentAttachment(attachment: HazardAttachmentRecord) {
  return {
    uploadItem: attachment.uploadItem,
    fileId: attachment.fileId,
    fileName: attachment.fileName,
    originalName: attachment.originalName,
    extension: attachment.extension,
    sizeBytes: attachment.sizeBytes,
    uploadedAt: attachment.uploadedAt.toISOString(),
  };
}

function presentDetail(record: HazardProjectRecord) {
  return {
    id: record.id,
    category: record.category,
    categoryName: categoryNameOf(record.category),
    content: record.content,
    part: record.part,
    isSuperDanger: record.isSuperDanger,
    description: record.description,
    constructionPlanName: record.constructionPlanName,
    approvalUnit: record.approvalUnit,
    approvalTime: record.approvalTime,
    reviewer: record.reviewer,
    auditConclusion: record.auditConclusion,
    argumentSituation: record.argumentSituation,
    reviewStatus: record.reviewStatus,
    declarationDate: record.declarationDate,
    isPass: record.isPass,
    passingTime: record.passingTime,
    status: record.status,
    closedAt: record.closedAt,
    attachments: record.attachments.map(presentAttachment),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function presentUploadedFile(file: ArchiveFileRecord, uploadItem: string) {
  return {
    id: file.id,
    uploadItem,
    fileName: file.fileName,
    originalName: file.originalName,
    extension: file.extension,
    sizeBytes: file.sizeBytes,
    uploadedAt: file.createdAt.toISOString(),
  };
}

/** 项目级路由守卫声明。 */
const VIEW_ACCESS = {
  permission: 'project.hazard.view',
  scope: 'project',
  projectParam: 'pid',
} as const;

const MANAGE_ACCESS = {
  permission: 'project.hazard.manage',
  scope: 'project',
  projectParam: 'pid',
} as const;

export function registerHazardRoutes(app: FastifyInstance, deps: HazardRoutesDeps): void {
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
      if (handleHazardError(error, reply, request.id)) {
        return undefined;
      }
      throw error;
    }
  }

  /** 删除过期/取消附件对应的存储文件；失败只记日志，不回滚已提交的库行。 */
  async function removeHazardUploadFiles(
    requestId: string,
    uploads: readonly { readonly storageKey: string }[],
  ): Promise<void> {
    for (const upload of uploads) {
      try {
        await removeStoredFile(deps.fileStorageDir, upload.storageKey);
      } catch (error) {
        deps.logger.warn(
          { requestId, errorName: error instanceof Error ? error.name : 'unknown' },
          'hazard upload storage deletion failed',
        );
      }
    }
  }

  app.get('/projects/:pid/hazards/types', { config: { access: VIEW_ACCESS } }, async (request, reply) => {
    const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
    if (params === undefined) return;

    reply.type('application/json; charset=utf-8').send({
      categories: HAZARD_TYPES.map((type) => ({
        value: type.value,
        name: type.name,
        items: type.children.map((item) => ({
          content: item.name,
          isSuperDanger: item.is_super_danger,
        })),
      })),
    });
  });

  app.get('/projects/:pid/hazards', { config: { access: VIEW_ACCESS } }, async (request, reply) => {
    const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
    const query = parseOrReply(listQuerySchema, request.query, reply, request.id);
    if (params === undefined || query === undefined) return;

    const result = await runWithDb(request, reply, async (db) =>
      listHazardProjects(db, projectScopeOf(request), {
        category: query.category,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    if (result === undefined) return;

    const offset = (query.page - 1) * query.pageSize;
    reply.type('application/json; charset=utf-8').send({
      items: result.items.map((item, index) => presentSummary(item, offset + index + 1)),
      total: result.total,
      page: query.page,
      pageSize: query.pageSize,
    });
  });

  app.get(
    '/projects/:pid/hazards/:hazardId',
    { config: { access: VIEW_ACCESS } },
    async (request, reply) => {
      const params = parseOrReply(hazardParamSchema, request.params, reply, request.id);
      if (params === undefined) return;

      const record = await runWithDb(request, reply, async (db) =>
        findHazardProjectById(db, projectScopeOf(request), params.hazardId),
      );
      if (record === undefined) return;
      if (record === null) {
        sendError(reply, request.id, 404, ERROR_CODES.hazardNotFound, '危大工程记录不存在');
        return;
      }
      reply.type('application/json; charset=utf-8').send(presentDetail(record));
    },
  );

  app.get('/projects/:pid/hazards/:hazardId/workflow', { config: { access: VIEW_ACCESS } }, async (request, reply) => {
    const params = parseOrReply(hazardParamSchema, request.params, reply, request.id);
    if (!params) return;
    return runWithDb(request, reply, (db) => hazardWorkflow(db, projectScopeOf(request), params.hazardId, request.access!));
  });

  app.post('/projects/:pid/hazards/:hazardId/close', { config: { access: MANAGE_ACCESS } }, async (request, reply) => {
    const params = parseOrReply(hazardParamSchema, request.params, reply, request.id);
    const body = parseOrReply(z.object({ note: z.string().trim().min(1).max(1000) }).strict(), request.body, reply, request.id);
    if (!params || !body) return;
    const actor = actorOf(request);
    return runWithDb(request, reply, (db) => closeHazard(db, projectScopeOf(request), params.hazardId, body.note, {
      actorUserId: actor, storageDir: deps.fileStorageDir, maxBytes: deps.fileMaxBytes,
    }));
  });

  function actorOf(request: FastifyRequest): string {
    if (!request.access) throw new Error('未取得当前用户');
    return request.access.userId;
  }

  function parsedInputOrReply(
    body: unknown,
    reply: FastifyReply,
    requestId: string,
  ): HazardProjectInput | undefined {
    const parsed = parseOrReply(hazardBodySchema, body, reply, requestId);
    if (parsed === undefined) return undefined;
    if (!isHazardContentInCategory(parsed.category, parsed.content)) {
      sendError(reply, requestId, 400, ERROR_CODES.invalidRequest, '危大工程内容与所选类别不匹配');
      return undefined;
    }
    return parsed;
  }

  app.post('/projects/:pid/hazards', { config: { access: MANAGE_ACCESS } }, async (request, reply) => {
    const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
    if (params === undefined) return;
    const input = parsedInputOrReply(request.body, reply, request.id);
    if (input === undefined) return;
    const access = request.access;
    if (access === undefined) {
      throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
    }

    const created = await runWithDb(request, reply, async (db) =>
      createHazardProject(db, projectScopeOf(request), input, access.userId),
    );
    if (created === undefined) return;
    reply.code(201).type('application/json; charset=utf-8').send(presentDetail(created));
  });

  app.put(
    '/projects/:pid/hazards/:hazardId',
    { config: { access: MANAGE_ACCESS } },
    async (request, reply) => {
      const params = parseOrReply(hazardParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const input = parsedInputOrReply(request.body, reply, request.id);
      if (input === undefined) return;

      const updated = await runWithDb(request, reply, async (db) =>
        updateHazardProject(db, projectScopeOf(request), params.hazardId, input, actorOf(request)),
      );
      if (updated === undefined) return;
      reply.type('application/json; charset=utf-8').send(presentDetail(updated));
    },
  );

  app.patch(
    '/projects/:pid/hazards/:hazardId/status',
    { config: { access: MANAGE_ACCESS } },
    async (request, reply) => {
      const params = parseOrReply(hazardParamSchema, request.params, reply, request.id);
      const body = parseOrReply(statusBodySchema, request.body, reply, request.id);
      if (params === undefined || body === undefined) return;

      const updated = await runWithDb(request, reply, async (db) =>
        updateHazardProjectStatus(
          db,
          projectScopeOf(request),
          params.hazardId,
          body.status as HazardStatus,
          actorOf(request),
        ),
      );
      if (updated === undefined) return;
      reply.type('application/json; charset=utf-8').send(presentDetail(updated));
    },
  );

  app.delete(
    '/projects/:pid/hazards/uploads/:fileId',
    { config: { access: MANAGE_ACCESS } },
    async (request, reply) => {
      const params = parseOrReply(uploadParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const access = request.access;
      if (access === undefined) {
        throw new Error('缺少 request.access：路由应声明权限并由守卫校验');
      }

      const deleted = await runWithDb(request, reply, async (db) => {
        try {
          return await deleteHazardStagedUpload(db, projectScopeOf(request), params.fileId, {
            userId: access.userId,
            permissions: access.permissions,
          });
        } catch (error) {
          // 非本人上传、已转正、归档页直传等一律 404，不区分原因。
          if (error instanceof ArchiveFileError) return null;
          throw error;
        }
      });
      if (deleted === undefined) return;
      if (deleted === null) {
        sendError(reply, request.id, 404, ERROR_CODES.fileNotFound, '资料文件不存在');
        return;
      }

      await removeHazardUploadFiles(request.id, [deleted]);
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
      '/projects/:pid/hazards/attachments',
      { config: { access: MANAGE_ACCESS } },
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
        const projectScope = projectScopeOf(request);
        // F-52：每次上传先清理本项目超过 24 小时的未保存附件；清理失败不阻塞上传。
        try {
          const expired = await takeExpiredProjectHazardUploads(db, projectScope);
          await removeHazardUploadFiles(request.id, expired);
        } catch (error) {
          deps.logger.warn(
            { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
            'hazard upload expired cleanup failed',
          );
        }
        const storageKey = createStorageKey(projectScope.tenantId, projectScope.projectId);
        let staged: StagedArchiveFile | undefined;
        let committed = false;
        let createdId: string | undefined;

        try {
          const fields = new Map<string, string>();
          let originalName: string | undefined;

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
                if (part.file.truncated) {
                  await staged.abort();
                  staged = undefined;
                  sendError(reply, request.id, 413, ERROR_CODES.fileTooLarge, '文件超过大小上限');
                  return;
                }
                continue;
              }
              const value =
                typeof part.value === 'string'
                  ? part.value
                  : part.value instanceof Buffer
                    ? part.value.toString('utf8')
                    : String(part.value);
              fields.set(part.fieldname, value);
            }
          } catch (error) {
            if (handleHazardError(error, reply, request.id)) return;
            throw error;
          }

          if (staged === undefined || originalName === undefined) {
            sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '请选择要上传的文件');
            return;
          }
          const stagedFile = staged;

          const uploadItemKey = fields.get('uploadItem')?.trim() ?? '';
          const uploadItem = findHazardUploadItem(uploadItemKey);
          if (uploadItem === undefined) {
            sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '附件上传项不存在');
            return;
          }
          const fileNameValue = fields.get('fileName');
          const fileName = (
            fileNameValue === undefined ? defaultArchiveFileName(originalName) : fileNameValue
          ).trim();
          if ([...fileName].length < 1 || [...fileName].length > 120) {
            sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '文件名称长度须在 1～120 字');
            return;
          }
          if ([...originalName].length < 1 || [...originalName].length > 255) {
            sendError(reply, request.id, 400, ERROR_CODES.invalidRequest, '原文件名长度须在 1～255 字');
            return;
          }

          const extension = normalizeArchiveExtension(originalName);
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

          const head = await stagedFile.readHead(8);
          if (!archiveHeaderMatches(extension, head)) {
            sendError(reply, request.id, 400, ERROR_CODES.fileTypeNotAllowed, '文件内容与扩展名不符');
            return;
          }

          const created = await runWithDb(request, reply, async (runDb) =>
            createArchiveFile(
              runDb,
              projectScope,
              {
                folderCode: uploadItem.folderCode as string,
                fileName,
                originalName,
                extension,
                mimeType: ARCHIVE_EXTENSION_MIME[extension],
                sizeBytes: stagedFile.sizeBytes,
                sha256: stagedFile.sha256,
                contentText: await stagedText(extension, stagedFile),
                storageKey,
                // 我方口径：危大附件公开方式固定「内部」；立达口径未获取。
                publication: 'internal',
                keywords: [],
                uploadedByUserId: access.userId,
              },
              {
                // F-52：document_files 与 staging 同一事务，任一失败整体回滚。
                afterInsert: async (tx, file) => {
                  await markHazardUploadStaging(tx, projectScope, file.id, access.userId);
                },
              },
            ),
          );
          if (created === undefined) return;
          createdId = created.id;

          try {
            await stagedFile.commit();
          } catch (error) {
            await discardArchiveFileRecord(db, projectScope, created.id);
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
              'hazard attachment commit failed',
            );
            sendError(reply, request.id, 500, ERROR_CODES.internalError, '服务器内部错误');
            return;
          }
          committed = true;
          await deps.previews.prepare(created);
          reply
            .code(201)
            .type('application/json; charset=utf-8')
            .send(presentUploadedFile(created, uploadItemKey));
        } catch (error) {
          if (handleHazardError(error, reply, request.id)) return;
          throw error;
        } finally {
          if (staged !== undefined && !committed) {
            try {
              await staged.abort();
            } catch (error) {
              deps.logger.warn(
                { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
                'hazard attachment temp file cleanup failed',
              );
            }
          }
          if (createdId !== undefined && !committed) {
            await discardArchiveFileRecord(db, projectScope, createdId);
          }
        }
      },
    );
  });
}