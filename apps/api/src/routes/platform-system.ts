import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { passwordHashPolicyFrom } from '../auth/config.ts';
import { hashPassword } from '../auth/password.ts';
import type { Db } from '../data/db.ts';
import { handleIncident, readHealth, readStorage, recordIncident } from '../data/platform-operations.ts';
import { allowed, assignCustomer, audit, listAssignees, listAudit, listOperators, platformRole, readContactPhone, roles, saveOperator, type PlatformRole } from '../data/platform-system.ts';
import { generateInitialPassword } from '../db/tenant-create.ts';
import type { ApiEnv } from '../env.ts';
import { buildErrorBody, ERROR_CODES } from '../errors.ts';
import type { OfficePreviews } from '../files/office-preview.ts';
import type { AppLogger } from '../logging.ts';

declare module 'fastify' {
  interface FastifyRequest {
    platformRole?: PlatformRole;
  }
}

const page = z.coerce.number().int().min(1).max(1000000).default(1);
const q = z.string().trim().max(100).default('');
const reason = z.string().trim().min(1).max(300);
const change = { id: z.uuid(), revision: z.uuid().nullable(), reason };
const accountBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), role: z.enum(roles), name: z.string().trim().min(1).max(50),
    phone: z.string().trim().regex(/^\S{3,20}$/u) }).strict(),
  z.object({ action: z.literal('update'), ...change, role: z.enum(roles), active: z.boolean(),
    successorId: z.uuid().optional(), customers: z.number().int().nonnegative().optional() }).strict(),
  z.object({ action: z.literal('reset'), ...change }).strict(),
]);
const incidentBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start'), revision: z.uuid() }).strict(),
  z.object({ action: z.literal('resolve'), revision: z.uuid(), verification: reason }).strict(),
]);

function reject(reply: FastifyReply, code: 400 | 403 | 409) {
  const [name, message] = ({
    400: [ERROR_CODES.invalidRequest, '请核对填写内容'],
    403: [ERROR_CODES.forbidden, '无权操作'],
    409: [ERROR_CODES.memberUpdateConflict, '状态已变化，请刷新后重试'],
  } as const)[code];
  return reply.code(code).send(buildErrorBody(name, message, reply.request.id));
}

function businessArea(path: string) {
  if (path.includes('/weather')) return '天气服务';
  if (path.includes('/office')) return '在线编辑';
  if (path.endsWith('/preview')) return '文档预览';
  if (path.includes('/export')) return '文件导出';
  if (path.includes('/ledgers') && path.endsWith('/archive')) return '台账归档';
  if (path.includes('/archive')) return '资料归档';
  if (path.includes('/ledgers')) return '台账生成';
  if (path.includes('/xiaomeng')) return '智能助手';
  if (path.startsWith('/auth/')) return '登录与认证';
  if (path.includes('/photos')) return '现场影像';
  if (path.startsWith('/platform/')) return '平台业务';
  return '业务接口';
}

const actions = new Map([
  ['activate','启用'],['deactivate','停用'],['status','变更状态'],['reset-password','重置密码'],
  ['batch-delete','批量删除'],['owner','交接主管理员'],['followups','服务跟进'],['assignment','分配跟进负责人'],
  ['delivery','发文跟进'],['issues','发布文件'],['withdraw','撤回发文'],['revisions','文件换版'],
  ['billing','调整收费'],['receipt','登记收款'],['refund','登记退款'],['contact','收款跟进'],
  ['retain','保管资料'],['release','解除保管'],['renew','续期'],['restore','恢复合作'],['terminate','终止合作'],
  ['office','在线编辑'],['download','下载文件'],['preview','预览文件'],
]);

// 只从已注册的路由模板与白名单动作生成摘要，不记录请求、响应、密钥、查询串或文件内容。
async function track(db: Db, request: FastifyRequest, path: string, status: number) {
  const actor = request.session?.userId;
  if (!actor || !path.startsWith('/platform/')) return;
  const read = request.method === 'GET' || request.method === 'HEAD';
  const system = path.startsWith('/platform/system/');
  // 这些写入已在各自的业务事务内记录成功审计，拒绝和失败仍由这里记录。
  if (status < 400 && (system || (!read && (
    path === '/platform/projects/:projectId/fees' || path === '/platform/tenants' ||
    path === '/platform/tenants/:tenantId' || path === '/platform/tenants/:tenantId/activate' ||
    path === '/platform/tenants/:tenantId/deactivate' || path === '/platform/tenants/:tenantId/owner' ||
    path === '/platform/tenants/:tenantId/service' || path === '/platform/tenants/:tenantId/assignment' ||
    path === '/platform/tenants/:tenantId/followups' ||
    path === '/platform/knowledge/files/:fileId/issues' || path === '/platform/knowledge/files/:fileId/revisions' ||
    path === '/platform/knowledge/files/:fileId/issues/:issueId/delivery' ||
    path === '/platform/knowledge/files/:fileId/issues/:issueId/withdraw'
  )))) return;
  if (read && status < 400 && !/\/(download|preview|service|owner|:[^/]+)$/.test(path)) return;
  const params = request.params as Record<string, string>;
  const body = request.body as Record<string, unknown> | undefined;
  const section = path.split('/')[2];
  const resource = new Map([
    ['tenants','监理公司'],['projects','项目收费'],['users','内部员工'],['parties','参建单位'],
    ['knowledge','知识库'],['office','知识库'],['home','平台概览'],['system','系统管理'],
  ]).get(section ?? '') ?? '平台资料';
  let target = resource;
  const operation = path.split('/').at(-1) ?? '';
  if (!read && status < 400 && operation === 'office' && body?.action === 'check') return;
  const key = params?.projectId ?? params?.tenantId ?? params?.memberId ?? params?.partyId ?? params?.fileId ?? body?.fileId;
  const targetId = z.uuid().safeParse(key);
  if (targetId.success && request.platformRole) {
    const names = await db.query(
      `SELECT coalesce(
          (SELECT name FROM projects WHERE id=$1),
          (SELECT name FROM tenants WHERE id=$1),
          (SELECT u.display_name FROM tenant_members m JOIN users u ON u.id=m.user_id WHERE m.id=$1),
          (SELECT file_name FROM platform_knowledge_files WHERE id=$1),
          (SELECT name FROM parties WHERE id=$1)
        ) AS name`, [targetId.data],
    );
    target = names.rows[0]?.name ?? resource;
  }
  const verb = read ? '查看' : request.method === 'DELETE' ? '删除' : request.method === 'POST' ? '办理' : '修改';
  const action = read && !['download','preview'].includes(operation) ? verb + resource : actions.get(operation) ?? verb + resource;
  await audit(db, actor, {
    action, target, targetId: targetId.success ? targetId.data : null,
    result: status === 403 ? 'denied' : status >= 400 ? 'failed' : 'success',
  });
}

export function registerPlatformSystem(app: FastifyInstance, db: Db | null, env: ApiEnv, previews: OfficePreviews, logger: AppLogger) {
  if (!db) return;
  app.addHook('preHandler', async (request, reply) => {
    const path = request.routeOptions.url ?? '';
    const platform = path.startsWith('/platform/');
    if (!platform && !path.startsWith('/xiaomeng/')) return;
    if (!request.session || !request.access) return reject(reply, 403);
    const role = await platformRole(db, request.session.userId, request.session.tokenVersion);
    if (!platform && role === null) return;
    if (!role || !allowed(role, request.method, path)) return reject(reply, 403);
    request.platformRole = role;
    if (path.startsWith('/platform/system/')) reply.header('Cache-Control', 'private, no-store');
  });

  // 旧业务路由会直接调用 reply.send。响应完成后再记录，避免异步等待覆盖原响应。
  const pending = new Set<Promise<void>>();
  app.addHook('onClose', async () => { await Promise.all(pending); });
  app.addHook('onResponse', async (request, reply) => {
    const path = request.routeOptions.url;
    const status = reply.statusCode;
    if (!path || (!path.startsWith('/platform/') && status < 500)) return;
    const write = async () => {
      try {
        if (status >= 500 && request.access) {
          await recordIncident(db, request.method + ' ' + path, businessArea(path), request.access.tenantId);
        }
        await track(db, request, path, status);
      } catch (error) {
        logger.error({ requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' }, '平台运行记录写入失败');
      }
    };
    const task = write();
    pending.add(task);
    await task;
    pending.delete(task);
  });

  const options = { config: { access: { platformAdmin: true } } } as const;
  app.get('/platform/tenants/:tenantId/contact-phone', options, async (request, reply) => {
    reply.header('Cache-Control','private, no-store');
    const params = z.object({ tenantId: z.uuid() }).safeParse(request.params);
    if (!params.success) return reject(reply,400);
    const { userId,tokenVersion } = request.session!;
    const result = await readContactPhone(db,{ kind: 'platform-admin',userId,tokenVersion },params.data.tenantId);
    if (!result) return reject(reply,403);
    return result;
  });

  app.get('/platform/assignees', options, async (request, reply) => {
    reply.header('Cache-Control','private, no-store');
    return { items: await listAssignees(db,request.session!.userId) };
  });

  app.post('/platform/tenants/:tenantId/assignment', options, async (request, reply) => {
    const params = z.object({ tenantId: z.uuid() }).safeParse(request.params);
    const input = z.object({ revision: z.uuid().nullable(), successorId: z.uuid(), reason }).strict().safeParse(request.body);
    if (!params.success || !input.success) return reject(reply,400);
    const { userId,tokenVersion } = request.session!;
    const result = await assignCustomer(db,{ kind: 'platform-admin',userId,tokenVersion },params.data.tenantId,input.data);
    if (result === 'forbidden') return reject(reply,403);
    if (result === 'conflict') return reject(reply,409);
    return reply.code(204).send();
  });

  app.get('/platform/system/operators', options, async (request, reply) => {
    const query = z.object({ page }).safeParse(request.query);
    if (!query.success) return reject(reply, 400);
    return listOperators(db, request.session!.userId, query.data.page);
  });

  app.post('/platform/system/operators', options, async (request, reply) => {
    const parsed = accountBody.safeParse(request.body);
    if (!parsed.success) return reject(reply, 400);
    const input = parsed.data;
    const { userId, tokenVersion } = request.session!;
    const password = input.action === 'update' ? null : generateInitialPassword();
    const hash = password && await hashPassword(password, passwordHashPolicyFrom(env));
    try {
      const result = await saveOperator(db, userId, tokenVersion,
        input.action === 'create' ? { ...input, passwordHash: hash! } : {
          id: input.id, revision: input.revision, reason: input.reason,
          change: input.action === 'reset' ? { passwordHash: hash!, ip: request.ip } : {
            role: input.role, active: input.active, successorId: input.successorId, customers: input.customers,
          },
        });
      if (result === 'forbidden') return reject(reply, 403);
      if (result === 'conflict') return reject(reply, 409);
      return { saved: true, ...(password && { initialPassword: password }) };
    } catch (error) {
      if (error instanceof Error && 'constraint' in error && error.constraint === 'users_phone_key') {
        return reply.code(409).send(buildErrorBody(ERROR_CODES.memberPhoneExists, '登录账号已被使用', request.id));
      }
      throw error;
    }
  });

  app.get('/platform/system/audit', options, async (request, reply) => {
    const query = z.object({ page, q, result: z.enum(['success','denied','failed','']).default('') }).safeParse(request.query);
    if (!query.success) return reject(reply, 400);
    return listAudit(db, query.data.page, query.data.q, query.data.result);
  });

  app.get('/platform/system/storage', options, async (request, reply) => {
    const query = z.object({ page, q }).safeParse(request.query);
    if (!query.success) return reject(reply, 400);
    return readStorage(db, env.FILE_STORAGE_DIR, query.data.page, query.data.q);
  });

  app.get('/platform/system/alerts', options, async () => {
    const result = await db.query('SELECT count(*)::int AS open FROM platform_incidents WHERE resolved_at IS NULL');
    return result.rows[0];
  });

  app.get('/platform/system/health', options, async (request, reply) => {
    const query = z.object({ page, state: z.enum(['open','resolved']).default('open') }).safeParse(request.query);
    if (!query.success) return reject(reply, 400);
    return { ...await readHealth(db, query.data.state === 'resolved', query.data.page), previews: previews.summary() };
  });

  app.post('/platform/system/incidents/:id', options, async (request, reply) => {
    const params = z.object({ id: z.uuid() }).safeParse(request.params);
    const input = incidentBody.safeParse(request.body);
    if (!input.success || !params.success) return reject(reply, 400);
    const { userId, tokenVersion } = request.session!;
    if (!await handleIncident(db, userId, tokenVersion, params.data.id, input.data)) return reject(reply, 409);
    return { saved: true };
  });
}
