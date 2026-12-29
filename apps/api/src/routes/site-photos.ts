import { dailyRecordVisibility } from '../data/daily-record-visibility.ts';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import multipart, { type MultipartFile } from '@fastify/multipart';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { ArchiveFileError, createArchiveFileInTransaction } from '../data/archive-files.ts';
import { resolveHazardSnapshot } from '../data/daily-record-hazard.ts';
import { DAILY_RECORD_WRITABLE_PROJECT_STATUSES, dailyRecordUploadFields } from '../data/daily-records-catalog.ts';
import { lockWritableProject } from '../data/daily-records.ts';
import type { Db } from '../data/db.ts';
import { DataError } from '../data/errors.ts';
import { findWeatherByDate, HOME_PHOTO_FOLDER_CODE, localDateInUtc8 } from '../data/project-home.ts';
import {
  createRecordAttachment,
  findRecordAttachmentById,
  RecordAttachmentError,
  RECORD_ATTACHMENT_MAX_FILES,
  RECORD_FORM_SLOT_OF_KIND,
  type RecordAttachmentSlot,
  type RecordAttachmentSummary,
} from '../data/record-attachments.ts';
import { buildErrorBody, ERROR_CODES } from '../errors.ts';
import { markSitePhoto, PhotoError } from '../files/site-photo-watermark.ts';
import { eventImageHeaderMatches } from '../files/event-attachment-types.ts';
import {
  createStorageKey,
  EmptyFileError,
  FileTooLargeError,
  readStoredFile,
  resolveStoragePath,
  stageArchiveFile,
  type StagedArchiveFile,
} from '../files/storage.ts';
import { scopeFromAccess, type ProjectScope } from '../permissions/scope.ts';
import type { RecordAttachmentRoutesDeps } from './record-attachments.ts';

const batchSchema = z
  .object({
    id: z.string().uuid(),
    category: z.enum([
      'photo',
      'inspection.safety',
      'inspection.quality',
      'inspection.hazard',
      'side_station.safety',
      'side_station.quality',
      'side_station.hazard',
      'material_inspection.material',
      'material_inspection.component',
      'material_inspection.equipment',
      'sampling.witness',
      'sampling.parallel',
      'acceptance.equipment_entry',
      'acceptance.safety',
      'acceptance.hazard',
      'acceptance.inspection_lot',
      'acceptance.division',
      'acceptance.unit',
      'check.periodic',
      'check.special',
      'check.external',
      'check.migrant_worker',
      'meeting.first_site',
      'meeting.regular',
      'meeting.topic',
    ]),
    part: z.string().trim().max(100),
    subject: z.string().trim().max(100),
    extra: z.string().trim().max(100).default(''),
    fieldCode: z
      .enum(['', 'external_check_record', 'sign_in_photos', 'spot_check_form', 'other_check_record'])
      .default(''),
    hazardId: z.string().uuid().optional(),
    photos: z
      .array(
        z
          .object({
            source: z.enum(['camera', 'album']),
            capturedAt: z.iso.datetime(),
            location: z.string().max(100),
          })
          .strict(),
      )
      .min(1)
      .max(12),
  })
  .strict();

const sceneSchema = batchSchema.pick({
  category: true,
  part: true,
  subject: true,
  extra: true,
  fieldCode: true,
  hazardId: true,
});

const singleFields = sceneSchema.extend({
  id: z.string().uuid(),
  position: z.number().int().min(0).max(11),
});
const singleSchema = z.discriminatedUnion('source', [
  singleFields.extend({ source: z.literal('album') }).strict(),
  singleFields.extend({
    source: z.literal('camera'),
    capturedAt: z.iso.datetime(),
    location: z.string().trim().max(100).default(''),
  }).strict(),
]);

const selection = z
  .object({
    ids: z.array(z.string().uuid()).min(1).max(12),
    action: z.enum(['attach', 'archive']),
  })
  .strict();

interface PhotoRow {
  id: string;
  batch_id: string;
  position: number;
  category: string;
  part: string;
  subject: string;
  extra: string;
  field_code: string;
  hazard_id: string | null;
  attachment_id: string | null;
  archive_id: string | null;
  storage_key: string;
  original_storage_key: string;
  size_bytes: string;
  sha256: string;
}

function matchesScene(photo: PhotoRow, scene: z.infer<typeof sceneSchema>) {
  return (
    photo.category === scene.category &&
    photo.part === scene.part &&
    photo.subject === scene.subject &&
    photo.extra === scene.extra &&
    photo.field_code === scene.fieldCode &&
    photo.hazard_id === (scene.hazardId ?? null)
  );
}

const path = '/projects/:pid/site-photos';
const view = { access: { permission: 'project.record.view', scope: 'project', projectParam: 'pid' } } as const;
const write = { access: { permission: 'project.record.create', scope: 'project', projectParam: 'pid' } } as const;

async function context(db: Db, scope: ProjectScope, actor: string, date = localDateInUtc8()) {
  const [project, conditions] = await Promise.all([
    db.query<{ project: string; author: string; status: string }>(
      `SELECT p.name AS project, p.status, u.display_name AS author FROM projects p JOIN users u ON u.id=$3
       WHERE p.tenant_id=$1 AND p.id=$2`,
      [scope.tenantId, scope.projectId, actor],
    ),
    findWeatherByDate(db, scope, date),
  ]);
  const weather = conditions
    ? `${conditions.weather} ${Number(conditions.minimumTemperature)}～${Number(conditions.maximumTemperature)}℃ 风力${conditions.windPower}级`
    : '';
  const row = project.rows[0];
  if (!row || !DAILY_RECORD_WRITABLE_PROJECT_STATUSES.some((status) => status === row.status)) {
    throw new PhotoError('当前项目状态不允许新增照片');
  }
  return { project: row.project, author: row.author, weather };
}



// 只接受拍摄用途，实际附件类型和数量上限由服务端表单定义决定。
function photoSlot(category: string, fieldCode: string, count: number): RecordAttachmentSlot {
  if (category === 'check.external' || category === 'check.migrant_worker') {
    const field = dailyRecordUploadFields('check', category.split('.')[1]!).find(
      (item) => item.code === fieldCode,
    );
    if (!field) throw new PhotoError('请选择对应的附件栏');
    if (count > field.max) throw new PhotoError(`${field.label}最多 ${field.max} 个`);
    return RECORD_FORM_SLOT_OF_KIND[field.kind];
  }
  if (fieldCode) throw new PhotoError('照片用途与附件栏不匹配');
  if (category.startsWith('material_inspection.')) {
    if (count > RECORD_ATTACHMENT_MAX_FILES) throw new PhotoError('报验文件最多 3 个');
    return 'record_file';
  }
  return 'record_image';
}

export function registerSitePhotoRoutes(app: FastifyInstance, deps: RecordAttachmentRoutesDeps) {
  function handler(
    task: (
      request: FastifyRequest,
      reply: FastifyReply,
      db: Db,
      scope: ProjectScope,
      user: string,
    ) => Promise<unknown>,
  ) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      const access = request.access;
      const scope = access && scopeFromAccess(access);
      if (!access || scope?.kind !== 'project' || !access.permissions.includes('project.record.view')) {
        return reply.code(403).send(buildErrorBody(ERROR_CODES.forbidden, '无权访问', request.id));
      }
      if (!deps.db)
        return reply.code(503).send(buildErrorBody(ERROR_CODES.databaseUnavailable, '数据库未就绪', request.id));
      try {
        return await task(request, reply, deps.db, scope, access.userId);
      } catch (error) {
        if (
          error instanceof DataError ||
          error instanceof PhotoError ||
          error instanceof RecordAttachmentError ||
          error instanceof ArchiveFileError
        ) {
          return reply
            .code(409)
            .send(buildErrorBody(ERROR_CODES.recordAttachmentConflict, error.message, request.id));
        }
        if (
          error instanceof FileTooLargeError ||
          (error instanceof Error && 'statusCode' in error && error.statusCode === 413)
        ) {
          return reply.code(413).send(buildErrorBody(ERROR_CODES.fileTooLarge, '照片过大或数量超限', request.id));
        }
        if (error instanceof z.ZodError || error instanceof EmptyFileError || error instanceof SyntaxError) {
          return reply
            .code(400)
            .send(buildErrorBody(ERROR_CODES.invalidRequest, '请检查照片及拍摄信息', request.id));
        }
        throw error;
      }
    };
  }

  app.get(
    path + '/context',
    { config: write },
    handler(async (_request, reply, db, scope, user) => {
      reply.header('Cache-Control', 'private, no-store');
      return { ...(await context(db, scope, user)), batchId: randomUUID() };
    }),
  );

  // 未绑定的照片仅本人可见，已绑定照片跟随记录权限。
  app.get(
    path + '/:id',
    { config: view },
    handler(async (request, reply, db, scope, user) => {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
      z.object({}).strict().parse(request.query);
      const file = (
        await db.query<{ storage_key: string }>(
          `SELECT p.storage_key FROM site_photos p
           LEFT JOIN record_attachments a ON a.id=p.attachment_id AND a.tenant_id=p.tenant_id AND a.project_id=p.project_id
           LEFT JOIN daily_records d ON d.id=a.daily_record_id AND d.tenant_id=p.tenant_id AND d.project_id=p.project_id
           WHERE p.tenant_id=$1 AND p.project_id=$2 AND p.id=$4
             AND ((a.daily_record_id IS NULL AND p.actor_id=$3)
               OR (a.payment_inactive IS NULL AND ${dailyRecordVisibility('$3', request.access!.permissions.includes('project.approval.view'))}))`,
          [scope.tenantId, scope.projectId, user, id],
        )
      ).rows[0];
      if (!file)
        return reply
          .code(404)
          .send(buildErrorBody(ERROR_CODES.recordAttachmentNotFound, '照片不存在', request.id));
      const bytes = await readStoredFile(deps.fileStorageDir, file.storage_key);
      return reply
        .header('Cache-Control', 'private, no-store')
        .header('X-Content-Type-Options', 'nosniff')
        .type('image/jpeg')
        .send(bytes);
    }),
  );

  async function stageImage(
    part: MultipartFile,
    scope: ProjectScope,
    staged: StagedArchiveFile[],
    original: boolean,
  ) {
    const file = await stageArchiveFile({
      rootDir: deps.fileStorageDir,
      storageKey: createStorageKey(scope.tenantId, scope.projectId),
      stream: part.file,
      maxBytes: deps.fileMaxBytes,
    });
    staged.push(file);
    if (part.file.truncated) throw new FileTooLargeError();
    const header = await file.readHead();
    const png = original && eventImageHeaderMatches('png', header);
    if (!png && !eventImageHeaderMatches('jpg', header)) throw new PhotoError('请选择 JPG 或 PNG 图片');
    return { file, mime: png ? 'image/png' : 'image/jpeg' };
  }

  void app.register(async (server) => {
    await server.register(multipart, {
      limits: { files: 24, fields: 1, parts: 26, fieldSize: 16384, fileSize: deps.fileMaxBytes },
    });
    server.post(
      path + '/single',
      { config: write },
      handler(async (request, reply, db, scope, user) => {
        if (!request.isMultipart()) throw new PhotoError('请选择照片');
        const staged: StagedArchiveFile[] = [];
        const committed: string[] = [];
        try {
          let metadata = '';
          let mime = '';
          for await (const part of request.parts({ limits: { files: 1 } })) {
            if (part.type === 'field' && part.fieldname === 'metadata') metadata = String(part.value);
            else if (part.type === 'file' && part.fieldname === 'original' && !mime) {
              mime = (await stageImage(part, scope, staged, true)).mime;
            } else throw new PhotoError('每次只能上传一张原图');
          }
          const original = staged[0];
          if (!original) throw new PhotoError('请选择照片');
          const item = singleSchema.parse(JSON.parse(metadata));
          photoSlot(item.category, item.fieldCode, 0);
          const bytes = await original.readHead(original.sizeBytes);
          const album = item.source === 'album';
          const capturedAt = album ? new Date().toISOString() : item.capturedAt;
          // 跨日续传也按拍摄当地业务日取天气，缺失时留空。
          const info = await context(db, scope, user, localDateInUtc8(new Date(capturedAt)));
          const location = album ? '' : item.location;
          const weather = album ? '' : info.weather;
          const markedBytes = await markSitePhoto(bytes, mime, { ...info, ...item, capturedAt, location, weather });
          const marked = await stageArchiveFile({
            rootDir: deps.fileStorageDir, storageKey: createStorageKey(scope.tenantId, scope.projectId),
            stream: Readable.from([markedBytes]), maxBytes: deps.fileMaxBytes,
          });
          staged.push(marked);
          const id = await db.transaction(async (tx) => {
            await lockWritableProject(tx, scope);
            const keys = [scope.tenantId, scope.projectId, user, item.id];
            const existing = await tx.query<PhotoRow & { source: string; captured_at: Date; location: string }>(
              `SELECT id, position, category, part, subject, extra, field_code, hazard_id,
                      original_storage_key, source, captured_at, location
                 FROM site_photos WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND batch_id=$4`, keys,
            );
            const previous = existing.rows.find((row) => row.position === item.position);
            if (previous) {
              const saved = await readStoredFile(deps.fileStorageDir, previous.original_storage_key);
              if (!saved.equals(bytes) || !matchesScene(previous, item) || previous.source !== item.source ||
                  previous.location !== location || (!album && previous.captured_at.getTime() !== Date.parse(capturedAt))) {
                throw new PhotoError('此序号已保存其他照片或拍摄信息，请重新打开相机');
              }
              return previous.id;
            }
            if (item.hazardId) await resolveHazardSnapshot(tx, scope, { hazardId: item.hazardId });
            const result = await tx.query<{ id: string }>(
              `INSERT INTO site_photos (tenant_id,project_id,actor_id,batch_id,position,photographer,project_name,
                  source,captured_at,location,weather,category,part,subject,hazard_id,original_storage_key,
                  original_mime,storage_key,size_bytes,sha256,extra,field_code,created_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,
                 COALESCE((SELECT min(created_at) FROM site_photos
                    WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND batch_id=$4), NOW()))
               RETURNING id`,
              [...keys, item.position, info.author, info.project, item.source, capturedAt, location, weather,
                item.category, item.part, item.subject, item.hazardId ?? null, original.storageKey, mime,
                marked.storageKey, marked.sizeBytes, marked.sha256, item.extra, item.fieldCode],
            );
            for (const file of staged) {
              await file.commit();
              committed.push(file.storageKey);
            }
            return result.rows[0]!.id;
          });
          return reply.code(201).send({ id });
        } catch (error) {
          await Promise.all(committed.map((key) => rm(resolveStoragePath(deps.fileStorageDir, key), { force: true })));
          throw error;
        } finally {
          await Promise.all(staged.map((file) => file.abort()));
        }
      }),
    );

    server.post(
      path,
      { config: write },
      handler(async (request, reply, db, scope, user) => {
        if (!request.isMultipart()) throw new PhotoError('请选择照片');
        const staged: StagedArchiveFile[] = [];
        const committed: string[] = [];
        const originals: string[] = [];
        let metadata = '';
        try {
          for await (const part of request.parts()) {
            if (part.type === 'field') {
              if (part.fieldname === 'metadata') metadata = String(part.value);
              continue;
            }
            const original = staged.length % 2 === 0;
            if (part.fieldname !== (original ? 'original' : 'marked')) throw new PhotoError('照片顺序不匹配');
            const { mime } = await stageImage(part, scope, staged, original);
            if (original) originals.push(mime);
          }
          const batch = batchSchema.parse(JSON.parse(metadata));
          photoSlot(batch.category, batch.fieldCode, 0);
          if (staged.length !== 2 * batch.photos.length) throw new PhotoError('原图和水印图数量不一致');
          const ids = await db.transaction(async (tx) => {
            await lockWritableProject(tx, scope);
            const keys = [scope.tenantId, scope.projectId, user, batch.id];
            const previous = await tx.query<{ id: string; sha256: string }>(
              `SELECT id,sha256 FROM site_photos WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND batch_id=$4 ORDER BY position`,
              keys,
            );
            if (previous.rows.length) {
              if (
                previous.rows.length !== batch.photos.length ||
                previous.rows.some((row, i) => row.sha256 !== staged[2 * i + 1]?.sha256)
              ) {
                throw new PhotoError('该批照片已保存，请勿重复上传');
              }
              return previous.rows.map((row) => row.id);
            }
            if (batch.hazardId) await resolveHazardSnapshot(tx, scope, { hazardId: batch.hazardId });
            const info = await context(tx, scope, user);
            const result: string[] = [];
            for (const [index, item] of batch.photos.entries()) {
              const original = staged[2 * index]!;
              const marked = staged[2 * index + 1]!;
              const saved = await tx.query<{ id: string }>(
                `INSERT INTO site_photos (tenant_id,project_id,actor_id,batch_id,position,photographer,project_name,
                source,captured_at,location,weather,category,part,subject,hazard_id,
                original_storage_key,original_mime,storage_key,size_bytes,sha256,extra,field_code)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22) RETURNING id`,
                [
                  ...keys,
                  index,
                  info.author,
                  info.project,
                  item.source,
                  item.capturedAt,
                  item.source === 'album' ? '' : item.location,
                  item.source === 'album' ? '' : info.weather,
                  batch.category,
                  batch.part,
                  batch.subject,
                  batch.hazardId ?? null,
                  original.storageKey,
                  originals[index],
                  marked.storageKey,
                  marked.sizeBytes,
                  marked.sha256,
                  batch.extra,
                  batch.fieldCode,
                ],
              );
              result.push(saved.rows[0]!.id);
            }
            for (const file of staged) {
              await file.commit();
              committed.push(file.storageKey);
            }
            return result;
          });
          return reply.code(201).send({ ids });
        } catch (error) {
          await Promise.all(
            committed.map((key) => rm(resolveStoragePath(deps.fileStorageDir, key), { force: true })),
          );
          throw error;
        } finally {
          await Promise.all(staged.map((file) => file.abort()));
        }
      }),
    );

    server.post(
      path + '/selection',
      { config: write },
      handler(async (request, reply, db, scope, user) => {
        const { ids, action } = selection.parse(request.body);
        if (action === 'archive' && !request.access?.permissions.includes('project.archive.upload')) {
          return reply.code(403).send(buildErrorBody(ERROR_CODES.forbidden, '无权归档照片', request.id));
        }
        const copies: string[] = [];
        try {
          return await db.transaction(async (tx) => {
            await lockWritableProject(tx, scope);
            const params = [scope.tenantId, scope.projectId, user, ids];
            const photos = (
              await tx.query<PhotoRow & { photo_time: string }>(
                `SELECT *, to_char(captured_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24"时"MI"分"SS"秒"') AS photo_time
                 FROM site_photos WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3
                 AND id=ANY($4::uuid[]) ORDER BY position FOR UPDATE`,
                params,
              )
            ).rows;
            if (photos.length !== ids.length || photos.some((p) => p.batch_id !== photos[0]?.batch_id)) {
              throw new PhotoError('请重新选择同一组内的照片');
            }
            const { category, field_code: fieldCode, hazard_id: hazardId } = photos[0]!;
            if (photos.some((photo) => photo.category !== category || photo.field_code !== fieldCode)) {
              throw new PhotoError('请分开选择不同用途的照片');
            }
            if (action === 'archive' && category !== 'photo') {
              throw new PhotoError('只有现场进度照片可上传至项目首页');
            }
            const slot = photoSlot(category, fieldCode, photos.length);
            if (category.endsWith('.hazard')) {
              if (!hazardId) throw new PhotoError('请选择危大工程');
              await resolveHazardSnapshot(tx, scope, { hazardId });
            }
            const images: RecordAttachmentSummary[] = [];
            for (const photo of photos) {
              if (photo.archive_id) {
                if (action === 'archive') continue;
                throw new PhotoError('照片已归档');
              }
              if (photo.attachment_id) {
                if (action === 'archive') throw new PhotoError('已带入记录的照片不能上传至项目首页');
                const existing = await findRecordAttachmentById(tx, scope, photo.attachment_id);
                if (!existing || existing.claimedAt || existing.uploadedByUserId !== user || existing.slot !== slot) {
                  throw new PhotoError('照片已用于记录，请刷新后查看');
                }
                images.push({
                  id: existing.id,
                  fileName: existing.fileName,
                  sizeBytes: existing.sizeBytes,
                  createdAt: existing.createdAt,
                });
                continue;
              }
              // 归档和记录各有删除规则，不能与相机水印图共用物理路径。
              const storageKey = createStorageKey(scope.tenantId, scope.projectId);
              const dest = resolveStoragePath(deps.fileStorageDir, storageKey);
              await mkdir(dirname(dest), { recursive: true });
              await copyFile(resolveStoragePath(deps.fileStorageDir, photo.storage_key), dest);
              copies.push(dest);
              const fileName = '现场照片 ' + photo.photo_time + ' 第' + (photo.position + 1) + '张.jpg';
              const file = {
                fileName,
                storageKey,
                uploadedByUserId: user,
                sizeBytes: Number(photo.size_bytes),
                sha256: photo.sha256,
                mimeType: 'image/jpeg',
              };
              if (action === 'archive') {
                const archive = await createArchiveFileInTransaction(
                  tx,
                  scope,
                  {
                    ...file,
                    folderCode: HOME_PHOTO_FOLDER_CODE,
                    originalName: fileName,
                    extension: 'jpg',
                    publication: 'internal',
                    keywords: [],
                  },
                  {},
                );
                await tx.query('UPDATE site_photos SET archive_id=$1 WHERE id=$2', [archive.id, photo.id]);
              } else {
                const image = await createRecordAttachment(tx, scope, { ...file, slot });
                await tx.query('UPDATE site_photos SET attachment_id=$1 WHERE id=$2', [image.id, photo.id]);
                images.push(image);
              }
            }
            return { images };
          });
        } catch (error) {
          await Promise.all(copies.map((file) => rm(file, { force: true })));
          throw error;
        }
      }),
    );
  });
}
