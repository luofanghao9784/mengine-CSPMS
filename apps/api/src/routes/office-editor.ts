import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import type { Db } from '../data/db.ts';
import { recordIncident } from '../data/platform-operations.ts';
import { editableFile, replaceOfficeFile, type EditTarget, type Editor } from '../data/office-edit.ts';
import type { ApiEnv } from '../env.ts';
import { buildErrorBody, ERROR_CODES } from '../errors.ts';
import { stagedText } from '../files/archive-text.ts';
import { knowledgeFileContentMatches, normalizeKnowledgeExtension } from '../files/file-types.ts';
import type { OfficePreviews } from '../files/office-preview.ts';
import { createKnowledgeStorageKey, createStorageKey, readStoredFile, stageArchiveFile } from '../files/storage.ts';
import type { AppLogger } from '../logging.ts';
import type { RouteAccessDeclaration } from '../permissions/access-config.ts';

const actionSchema = z.object({
  fileId: z.uuid(),
  eventId: z.uuid().optional(),
  action: z.enum(['check', 'open', 'state', 'save']),
  key: z.uuid().optional(),
}).strict();

const callbackSchema = z.object({
  key: z.uuid(),
  status: z.number().int(),
  users: z.array(z.string()).optional(),
  filetype: z.string().optional(),
  url: z.string().optional(),
});

type Room = EditTarget & {
  id: string;
  actors: Editor[];
  storageKey: string;
  parentVersion: string;
  revision: number;
  failed: boolean;
};

const roomSql = `SELECT id, kind, file_id AS "fileId", tenant_id AS "tenantId",
       project_id AS "projectId", event_id AS "eventId", storage_key AS "storageKey",
       parent_version AS "parentVersion", actors, revision, failed
  FROM office_edit_rooms WHERE expires_at > now()`;

async function currentRoom(tx: Db, key: string) {
  return (await tx.query<Room>(roomSql + ' AND id=$1 FOR UPDATE', [key])).rows[0];
}

async function verifyRoom(tx: Db, room: Room) {
  // 协作保存包含所有参与者的修改。任一参与者权限失效都不能用他人身份继续回写。
  let file = null;
  for (const actor of room.actors) {
    file = await editableFile(tx, room, actor);
    if (!file || file.storageKey !== room.storageKey || file.parentVersion !== room.parentVersion) return null;
  }
  return file;
}

function matches(room: Room, target: EditTarget) {
  return room.fileId === target.fileId && room.kind === target.kind && room.tenantId === target.tenantId &&
    room.projectId === target.projectId && room.eventId === target.eventId;
}

async function join(tx: Db, target: EditTarget, actor: Editor) {
  // 锁定同一文件的首次进入，防止两个同时打开的窗口创建不同的协作键。
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [target.kind + ':' + target.fileId]);
  const old = (await tx.query<Room>(roomSql + ' AND kind=$1 AND file_id=$2 FOR UPDATE',
    [target.kind, target.fileId])).rows[0];
  const file = await editableFile(tx, target, actor);
  if (!file) return null;
  if (old && !matches(old, target)) return null;
  const reuse = old && await verifyRoom(tx, old);
  const id = reuse ? old.id : randomUUID();
  const actors = reuse ? old.actors : [];
  if (!actors.some(a => a.sessionId === actor.sessionId && a.projectId === actor.projectId)) actors.push(actor);
  const revision = reuse ? old.revision : 0;
  await tx.query(
    `INSERT INTO office_edit_rooms
      (id,kind,file_id,tenant_id,project_id,event_id,storage_key,parent_version,actors,revision,expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,now()+interval '8 hours')
     ON CONFLICT (kind,file_id) DO UPDATE SET id=excluded.id,actors=excluded.actors,expires_at=excluded.expires_at,
       tenant_id=excluded.tenant_id,project_id=excluded.project_id,event_id=excluded.event_id,
       storage_key=excluded.storage_key,parent_version=excluded.parent_version,revision=excluded.revision,failed=false`,
    [id, target.kind, target.fileId, target.tenantId, target.projectId, target.eventId, file.storageKey,
      file.parentVersion, JSON.stringify(actors), revision],
  );
  return { id, file, revision };
}

function origin(value: string) {
  const url = new URL(value);
  if (url.origin !== value || !['https:', 'http:'].includes(url.protocol)) throw new Error('ONLYOFFICE 地址配置错误');
  return url;
}

export function registerOfficeEditor(app: FastifyInstance, db: Db | null, env: ApiEnv, previews: OfficePreviews, logger: AppLogger) {
  const { ONLYOFFICE_URL, ONLYOFFICE_CALLBACK_ORIGIN, ONLYOFFICE_JWT_SECRET } = process.env;
  if (!db || !ONLYOFFICE_URL || !ONLYOFFICE_CALLBACK_ORIGIN || !ONLYOFFICE_JWT_SECRET) return;
  if (ONLYOFFICE_JWT_SECRET.length < 32) throw new Error('ONLYOFFICE 密钥长度不足');
  const secret = new TextEncoder().encode(ONLYOFFICE_JWT_SECRET);
  const server = origin(ONLYOFFICE_URL).origin;
  const callback = origin(ONLYOFFICE_CALLBACK_ORIGIN);
  const port = Number(process.env.ONLYOFFICE_CALLBACK_PORT || callback.port);
  if (!port) throw new Error('未指定 ONLYOFFICE 回调监听端口');
  const sign = (value: Record<string, unknown>) => new SignJWT(value).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('5m').sign(secret);

  function route(path: string, kind: EditTarget['kind'], access: RouteAccessDeclaration) {
    app.post(path, { config: { access } }, async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      const input = actionSchema.safeParse(request.body);
      if (!input.success || (kind === 'event') !== !!input.data.eventId) {
        return reply.code(400).send(buildErrorBody(ERROR_CODES.invalidRequest, '请选择有效文档', request.id));
      }
      const { fileId, action, key, eventId } = input.data;
      const denied = () => reply.code(403).send(buildErrorBody(ERROR_CODES.forbidden,
        '当前文档只读、版本已变化或编辑权限已失效，请刷新后查看。', request.id));
      if (!request.session || !request.access || !db) return denied();
      const { userId, sessionId, tokenVersion } = request.session;
      const projectId = request.access.projectId ?? null;
      const actor = { userId, sessionId, tokenVersion, projectId };
      const target: EditTarget = {
        kind, fileId, tenantId: request.access.tenantId ?? null,
        projectId: kind === 'knowledge' ? null : projectId, eventId: eventId ?? null,
      };
      if (action === 'check') {
        const file = await db.transaction(tx => editableFile(tx, target, actor));
        return { editable: !!file };
      }
      if (action === 'open') {
        const result = await db.transaction(tx => join(tx, target, actor));
        if (!result) return denied();
        const { id, file, revision } = result;
        const config = {
          documentType: file.extension.startsWith('xls') ? 'cell' : file.extension.startsWith('ppt') ? 'slide' : 'word',
          document: {
            key: id, fileType: file.extension, title: file.name,
            url: callback.origin + '/source/' + id,
            permissions: { edit: true, download: false, print: false, review: true, comment: true },
          },
          editorConfig: {
            callbackUrl: callback.origin + '/save', lang: 'zh-CN', mode: 'edit',
            user: { id: userId, name: file.displayName },
            coEditing: { mode: 'fast', change: false },
            customization: { forcesave: true, autosave: true, plugins: false },
          },
        };
        return { server, revision, config: { ...config, token: await sign(config) } };
      }
      if (!key) return denied();
      const room = await db.transaction(async tx => {
        const current = await currentRoom(tx, key);
        if (!current || !matches(current, target) ||
          !current.actors.some(a => a.sessionId === sessionId && a.projectId === projectId)) return null;
        const file = await verifyRoom(tx, current);
        if (!file) return null;
        return {
          revision: current.revision, failed: current.failed,
          file: { fileName: file.name, sizeBytes: file.sizeBytes },
        };
      });
      if (!room) return denied();
      if (action === 'state') return room;
      const command = { c: 'forcesave', key };
      const response = await fetch(server + '/command', {
        method: 'POST', body: JSON.stringify(command), redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await sign({ payload: command }) },
      });
      const commandResult = z.object({ error: z.number() }).parse(await response.json());
      return { revision: room.revision, error: commandResult.error };
    });
  }

  route('/platform/office', 'platform', { platformAdmin: true });
  route('/company/office', 'knowledge', { scope: 'tenant', permission: 'company.knowledge.manage' });
  route('/projects/:pid/office/knowledge', 'knowledge', { scope: 'project', projectParam: 'pid', permission: 'project.standard.view' });
  route('/projects/:pid/office/record', 'record', { scope: 'project', projectParam: 'pid', permission: 'project.record.view' });
  route('/projects/:pid/office/hazard', 'hazard', { scope: 'project', projectParam: 'pid', permission: 'project.hazard.manage' });
  route('/projects/:pid/office/event', 'event', { scope: 'project', projectParam: 'pid', permission: 'project.event.manage' });

  // 回调监听器独立于用户 API，只接受文档服务签发的请求，不放宽主服务的公开路由白名单。
  const internal = Fastify({ logger: false, bodyLimit: 4 * 1024 * 1024 });
  app.addHook('onReady', async () => {
    // 上传件可在保存表单前被移除。服务中断后不再保留这类无文件的失败会话。
    await db.query(`DELETE FROM office_edit_rooms r WHERE expires_at <= now()
      OR (failed AND kind='record' AND NOT EXISTS (SELECT 1 FROM record_attachments a WHERE a.id=r.file_id))
      OR (failed AND kind='hazard' AND NOT EXISTS (SELECT 1 FROM hazard_upload_staging h WHERE h.document_file_id=r.file_id))`);
    await internal.listen({ host: '127.0.0.1', port });
  });
  app.addHook('onClose', async () => { await internal.close(); });
  async function signedPayload(request: FastifyRequest) {
    const bearer = request.headers.authorization;
    if (!bearer?.startsWith('Bearer ')) return null;
    try {
      const { payload } = await jwtVerify(bearer.slice(7), secret, { algorithms: ['HS256'], requiredClaims: ['exp'] });
      return payload.payload;
    } catch (error) {
      logger.warn({ errorName: error instanceof Error ? error.name : 'JWT' }, '文档服务签名无效');
      return null;
    }
  }
  internal.get('/source/:key', async (request, reply) => {
    const params = z.object({ key: z.uuid() }).safeParse(request.params);
    const signed = z.object({ url: z.string() }).safeParse(await signedPayload(request));
    if (!params.success || !signed.success || signed.data.url !== callback.origin + '/source/' + params.data.key) {
      return reply.code(403).send({ error: 1 });
    }
    const file = await db.transaction(async tx => {
      const room = await currentRoom(tx, params.data.key);
      return room && await verifyRoom(tx, room);
    });
    if (!file) return reply.code(403).send({ error: 1 });
    return reply.header('Cache-Control', 'private, no-store').type('application/octet-stream')
      .send(await readStoredFile(env.FILE_STORAGE_DIR, file.storageKey));
  });

  internal.post('/save', async (request, reply) => {
    const parsed = callbackSchema.safeParse(await signedPayload(request));
    if (!parsed.success) return reply.code(403).send({ error: 1 });
    const { key, status, users, url, filetype } = parsed.data;
    try {
      const result = await db.transaction(async tx => {
        const room = await currentRoom(tx, key);
        if (!room) return null;
        if (status === 3 || status === 7) throw new Error('文档服务保存失败');
        if (users?.some(id => !room.actors.some(a => a.userId === id))) return null;
        if (status === 4) {
          await tx.query('DELETE FROM office_edit_rooms WHERE id=$1', [key]);
          return { ok: true };
        }
        if (status === 1) return await verifyRoom(tx, room) ? { ok: true } : null;
        if ((status !== 2 && status !== 6) || !url || !users?.length) return null;
        const location = new URL(url);
        if (location.origin !== server || !location.pathname.startsWith('/cache/files/') ||
          location.username || location.password) throw new Error('文档保存地址不匹配');
        const response = await fetch(location, { signal: AbortSignal.timeout(20000), redirect: 'error' });
        if (!response.ok || !response.body) throw new Error('无法取回编辑结果');
        const storageKey = room.kind === 'platform' ? 'platform/kb/' + randomUUID()
          : room.projectId ? createStorageKey(room.tenantId!, room.projectId) : createKnowledgeStorageKey(room.tenantId!);
        const staged = await stageArchiveFile({
          rootDir: env.FILE_STORAGE_DIR, storageKey, maxBytes: env.FILE_MAX_BYTES,
          stream: response.body,
        });
        try {
          const current = await verifyRoom(tx, room);
          if (!current) {
            // 最后一位协作者已退出，原件已移除或锁定。作废编辑会话并拒绝本次回写。
            if (status === 2) await tx.query('DELETE FROM office_edit_rooms WHERE id=$1', [key]);
            return null;
          }
          const extension = filetype ? normalizeKnowledgeExtension('edited.' + filetype) : current.extension;
          if (!extension || (extension !== current.extension && extension !== current.extension + 'x') ||
              !await knowledgeFileContentMatches(extension, staged)) throw new Error('文档格式校验失败');
          const text = room.kind === 'hazard' ? await stagedText(extension, staged) : undefined;
          await staged.commit();
          await replaceOfficeFile(tx, room, room.storageKey, staged, extension, text);
          if (status === 2) await tx.query('DELETE FROM office_edit_rooms WHERE id=$1', [key]);
          else await tx.query(
            'UPDATE office_edit_rooms SET storage_key=$1, revision=revision+1, failed=false WHERE id=$2', [storageKey, key]);
          return { ok: true, file: { storageKey, extension, sha256: staged.sha256 } };
        } finally {
          await staged.abort();
        }
      });
      if (!result) throw new Error('文档已锁定或会话失效');
      if (result.file) void previews.prepare(result.file).catch(() => logger.warn({}, '编辑结果预览准备失败'));
      return { error: 0 };
    } catch (error) {
      logger.warn({ status, errorName: error instanceof Error ? error.name : 'Error' }, '文档编辑结果未写入');
      const failed = await db.query('UPDATE office_edit_rooms SET failed=true WHERE id=$1 RETURNING tenant_id', [key]);
      if (failed.rows[0]) {
        await recordIncident(db, 'office-save', '在线文档保存', failed.rows[0].tenant_id).catch(() => {
          logger.error({}, '文档保存异常登记失败');
        });
      }
      return { error: 1 };
    }
  });
}
