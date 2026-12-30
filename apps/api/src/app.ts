import { registerXiaomengRoutes } from './routes/xiaomeng.ts';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Readable } from 'node:stream';

import Fastify, { type FastifyInstance } from 'fastify';

import { registerOfficeEditor } from './routes/office-editor.ts';
import { OfficePreviews } from './files/office-preview.ts';
import type { ApiEnv } from './env.ts';
import { trustProxyForFastify } from './env/trust-proxy.ts';
import { type DatabaseProbe, createDatabaseProbe } from './db/probe.ts';
import type { Db } from './data/db.ts';
import { ERROR_CODES, buildErrorBody } from './errors.ts';
import { registerPermissionGuard } from './permissions/guard.ts';
import './permissions/request-access.ts';
import { registerAccessRoutes } from './routes/access.ts';
import { registerApprovalRoutes } from './routes/approvals.ts';
import { registerArchiveBatchRoutes } from './routes/archive-batch.ts';
import { registerArchiveRoutes } from './routes/archive.ts';
import { registerCompanyMemberRoutes } from './routes/company-members.ts';
import { registerCompanyOverviewRoutes } from './routes/company-overview.ts';
import { registerConstructionWorkerRoutes } from './routes/construction-workers.ts';
import { createTokenServiceFromEnv, registerAuthRoutes } from './routes/auth.ts';
import { registerDailyRecordRoutes } from './routes/daily-records.ts';
import { registerEventAttachmentRoutes } from './routes/event-attachments.ts';
import { registerEventRoutes } from './routes/events.ts';
import { registerHazardRoutes } from './routes/hazards.ts';
import { registerInstantApprovalRoutes } from './routes/instant-approvals.ts';
import { registerLedgerRoutes } from './routes/ledgers.ts';
import { registerKnowledgeRoutes } from './routes/knowledge.ts';
import { registerMonthlyReportRoutes } from './routes/monthly-reports.ts';
import { registerPartyRoutes } from './routes/parties.ts';
import { registerPartyAccountRoutes } from './routes/party-accounts.ts';
import { registerPlatformHomeStatsRoutes } from './routes/platform-home-stats.ts';
import { registerPlatformPartyRegionRoutes } from './routes/platform-party-regions.ts';
import { registerPlatformKnowledgeRoutes } from './routes/platform-knowledge.ts';
import { registerPlatformPartyAccountRoutes } from './routes/platform-party-accounts.ts';
import { registerPlatformPartyAccountWriteRoutes } from './routes/platform-party-account-writes.ts';
import { registerPlatformPartyAccountStateRoutes } from './routes/platform-party-account-state.ts';
import { registerPlatformPartyAccountEditRoutes } from './routes/platform-party-account-edit.ts';
import { registerPlatformPartyAccountReadRoutes } from './routes/platform-party-account-reads.ts';
import { registerPlatformSystem } from './routes/platform-system.ts';
import { registerPlatformRoutes } from './routes/platform.ts';
import { registerPlatformProjectBillingRoutes } from './routes/platform-project-approvals.ts';
import { registerPlatformTenantRoutes } from './routes/platform-tenants.ts';
import { registerPlatformUserRoutes } from './routes/platform-users.ts';
import { registerPlatformUserBatchDeleteRoutes } from './routes/platform-user-batch-delete.ts';
import { registerPlatformUserCreateRoutes } from './routes/platform-user-create.ts';
import { registerPlatformUserResetRoutes } from './routes/platform-user-reset.ts';
import { registerPlatformUserStateRoutes } from './routes/platform-user-state.ts';
import { registerPlatformUserEditRoutes } from './routes/platform-user-edit.ts';
import { registerProjectHomeRoutes } from './routes/project-home.ts';
import { registerProjectSealRoutes } from './routes/project-seals.ts';
import { registerProjectRoutes } from './routes/projects.ts';
import { registerProjectStaffRoutes } from './routes/project-staff.ts';
import { registerProjectTeamRoutes } from './routes/project-team.ts';
import { registerQualificationPersonnelRoutes } from './routes/qualification-personnel.ts';
import { registerRecordAttachmentRoutes } from './routes/record-attachments.ts';
import { registerSearchRoutes } from './routes/search.ts';
import { registerWeeklyReportRoutes } from './routes/weekly-reports.ts';
import {
  type AppLogger,
  type LogSink,
  buildAccessLog,
  buildErrorLog,
  createLogger,
  sanitizeUrl,
} from './logging.ts';
import { REQUEST_ID_HEADER, resolveRequestId } from './request-id.ts';

export interface BuildAppOptions {
  readonly env: ApiEnv;
  /** 日志输出目标；测试里传入内存 sink，生产走 stdout。 */
  readonly sink?: LogSink;
  /**
   * 数据库探针；不传时按 `env.DATABASE_URL` 决定用真探针还是「未配置」探针。
   * 测试里可以注入假探针，不必连库。
   */
  readonly database?: DatabaseProbe;
  /** 应用数据库访问；不传表示未接库（鉴权接口返回 503）。 */
  readonly db?: Db | null;
  /**
   * 是否注册全局权限守卫并在 `ready` 时校验路由声明。
   * 仅少量不挂业务声明的单元测试场景设为 `false`。
   */
  readonly accessGuardEnabled?: boolean;
  /** 批量下载的流式打开函数注入点；仅测试使用，默认走 `fs.createReadStream`。 */
  readonly archiveBatchOpenReadStream?: (absolutePath: string) => Readable;
}

export interface AppHandle {
  readonly app: FastifyInstance;
  readonly logger: AppLogger;
  /** 数据库探针；入口在关闭应用时一并释放连接池。 */
  readonly database: DatabaseProbe;
  /** 业务数据库；与探针可共用同一连接串。 */
  readonly appDb: Db | null;
}

const STDOUT_SINK: LogSink = {
  write: (chunk) => {
    process.stdout.write(chunk);
  },
};

/** Fastify 自身抛出的 4xx（坏 JSON、体积超限等）统一收成「请求非法」，不把内部细节回给客户端。 */
const CLIENT_ERROR_STATUS_MIN = 400;
const CLIENT_ERROR_STATUS_MAX = 499;

function isClientErrorStatus(statusCode: unknown): statusCode is number {
  return (
    typeof statusCode === 'number' &&
    statusCode >= CLIENT_ERROR_STATUS_MIN &&
    statusCode <= CLIENT_ERROR_STATUS_MAX
  );
}

/**
 * 创建 Fastify 实例（不调用 `listen`，也不主动 `ready`）。
 *
 * 统一负责：请求 ID 的沿用与校验、访问日志、404 与异常的统一错误响应。
 * 本骨架不连数据库、不做鉴权，也不注册任何业务接口。
 */
export function buildApp(options: BuildAppOptions): AppHandle {
  const logger = createLogger(options.env.LOG_LEVEL, options.sink ?? STDOUT_SINK);
  const database = options.database ?? createDatabaseProbe(options.env.DATABASE_URL);
  const appDb = options.db ?? null;
  const previews = new OfficePreviews(options.env.FILE_STORAGE_DIR, logger);
  const tokenService = createTokenServiceFromEnv(options.env);
  const accessGuardEnabled = options.accessGuardEnabled ?? true;
  if (accessGuardEnabled === false && options.env.APP_ENV !== 'test') {
    throw new Error('accessGuardEnabled=false 仅允许在 APP_ENV=test 时使用');
  }

  const app: FastifyInstance = Fastify({
    // 日志由本模块统一输出（字段脱敏后再写），不复用 Fastify 的 pino 实例。
    logger: false,
    // 仅在本机 nginx（127.0.0.1）反代时采用 X-Forwarded-For 里的客户端 IP；见 TRUST_PROXY。
    trustProxy: trustProxyForFastify(options.env.TRUST_PROXY),
    // 合法的客户端 ID 直接沿用；未传或不合法时由服务端生成，避免超长/含控制字符的值进日志。
    genReqId: (request: IncomingMessage) => {
      const raw = request.headers[REQUEST_ID_HEADER];
      const resolution = resolveRequestId(typeof raw === 'string' ? raw : undefined);
      return resolution.kind === 'given' ? resolution.value : randomUUID();
    },
  });

  if (appDb) app.addHook('onReady', async () => previews.start(appDb));
  app.addHook('onClose', async () => previews.close());
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header(REQUEST_ID_HEADER, request.id);
    return payload;
  });

  // 客户端传了不合法的 request id 时直接 400；响应里用的是服务端生成的 id，
  // 不把客户端那个超长/含非法字符的原值回显出去。
  app.addHook('onRequest', async (request, reply) => {
    const resolution = resolveRequestId(request.headers[REQUEST_ID_HEADER] as string | undefined);
    if (resolution.kind !== 'invalid') {
      return;
    }
    reply
      .code(400)
      .type('application/json; charset=utf-8')
      .send(
        buildErrorBody(
          ERROR_CODES.invalidRequestId,
          '请求 ID 不合法：长度需在 1-64 之间，且只允许字母、数字、点、下划线、短横线',
          request.id,
        ),
      );
  });

  app.addHook('onResponse', async (request, reply) => {
    logger.info(
      buildAccessLog({
        requestId: request.id,
        method: request.method,
        url: request.url,
        statusCode: reply.statusCode,
        durationMs: Math.round(reply.elapsedTime),
        headers: request.headers,
        remoteAddress: request.ip,
      }),
      'request completed',
    );
  });

  app.setNotFoundHandler((request, reply) => {
    reply
      .code(404)
      .type('application/json; charset=utf-8')
      .send(
        buildErrorBody(
          ERROR_CODES.notFound,
          // URL 先进日志脱敏函数处理，避免把 `?token=…` 原样回显给客户端。
          `未找到路由：${request.method} ${sanitizeUrl(request.url)}`,
          request.id,
        ),
      );
  });

  app.setErrorHandler((error: unknown, request, reply) => {
    const statusCode =
      typeof error === 'object' && error !== null && 'statusCode' in error
        ? (error as { statusCode?: unknown }).statusCode
        : undefined;
    if (isClientErrorStatus(statusCode)) {
      // 坏 JSON、请求体过大等由 Fastify 判定的客户端错误：记录摘要，回统一的请求非法。
      logger.warn(buildErrorLog(error, request.id), 'request rejected');
      reply
        .code(statusCode)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.invalidRequest, '有字段未填写或格式错误！', request.id));
      return;
    }

    // 未预期异常：记录完整堆栈（字段脱敏后），回 500 且不泄露内部信息。
    logger.error(buildErrorLog(error, request.id), 'unhandled error');
    reply
      .code(500)
      .type('application/json; charset=utf-8')
      .send(buildErrorBody(ERROR_CODES.internalError, '服务器内部错误', request.id));
  });

  if (accessGuardEnabled) {
    registerPermissionGuard(app, {
      db: appDb,
      tokenService,
      logger,
    });
  }

  registerPlatformSystem(app, appDb, options.env, previews, logger);

  app.get('/healthz', {
    config: { access: { public: true } },
  }, async (request, reply) => {
    reply.type('application/json; charset=utf-8').send({
      status: 'ok',
      checks: { process: 'up' },
      requestId: request.id,
    });
  });

  // 数据库连通检查（F-13）：连得上才 200；连不上或未配置时 503，
  // 响应沿用统一错误格式，且只报枚举原因，不回显连接串/驱动错误原文。
  app.get('/readyz', {
    config: { access: { public: true } },
  }, async (request, reply) => {
    const result = await database.ping();
    if (!result.ok) {
      logger.warn(
        { requestId: request.id, databaseReason: result.reason },
        'readiness check failed',
      );
      reply
        .code(503)
        .type('application/json; charset=utf-8')
        .send(
          buildErrorBody(
            ERROR_CODES.databaseUnavailable,
            result.reason === 'not-configured'
              ? '数据库未配置，服务未就绪'
              : '数据库不可用，服务未就绪',
            request.id,
          ),
        );
      return;
    }

    reply.type('application/json; charset=utf-8').send({
      status: 'ready',
      checks: { process: 'up', database: 'up' },
      requestId: request.id,
    });
  });

  registerAuthRoutes(app, { env: options.env, db: appDb, logger, tokenService });

  registerCompanyMemberRoutes(app, { db: appDb, logger, env: options.env });

  registerAccessRoutes(app, {
    db: appDb,
    logger,
    authenticateDeps:
      appDb !== null
        ? {
          tokenService,
          db: appDb,
          logger,
        }
        : null,
  });

  registerOfficeEditor(app, appDb, options.env, previews, logger);
  registerXiaomengRoutes(app, appDb);
  registerCompanyOverviewRoutes(app, { db: appDb, logger });
  registerPlatformRoutes(app, { db: appDb, logger });
  registerPlatformKnowledgeRoutes(app, {
    previews,
    db: appDb,
    logger,
    fileStorageDir: options.env.FILE_STORAGE_DIR,
    fileMaxBytes: options.env.FILE_MAX_BYTES,
  });
  registerPlatformHomeStatsRoutes(app, { db: appDb, logger });
  registerPlatformPartyRegionRoutes(app, { db: appDb, logger });
  registerPlatformTenantRoutes(app, { db: appDb, logger, env: options.env });
  registerPlatformPartyAccountRoutes(app, { db: appDb, logger });
  registerPlatformPartyAccountWriteRoutes(app, { db: appDb, logger, env: options.env });
  registerPlatformPartyAccountStateRoutes(app, { db: appDb, logger, env: options.env });
  registerPlatformPartyAccountEditRoutes(app, { db: appDb, logger, env: options.env });
  registerPlatformPartyAccountReadRoutes(app, { db: appDb, logger, env: options.env });
  registerPlatformUserRoutes(app, { db: appDb, logger });
  registerPlatformUserBatchDeleteRoutes(app, { db: appDb, logger });
  registerPlatformUserCreateRoutes(app, { db: appDb, logger, env: options.env });
  registerPlatformUserResetRoutes(app, { db: appDb, logger, env: options.env });
  registerPlatformUserStateRoutes(app, { db: appDb, logger });
  registerPlatformUserEditRoutes(app, { db: appDb, logger });
  registerPlatformProjectBillingRoutes(app, { db: appDb, logger });
  registerProjectRoutes(app, { db: appDb, logger });
  registerProjectSealRoutes(app, { db: appDb, logger, env: options.env });
  registerProjectStaffRoutes(app, { db: appDb, logger });
  registerProjectTeamRoutes(app, { db: appDb, logger });
  registerProjectHomeRoutes(app, { db: appDb, logger });
  registerPartyRoutes(app, { db: appDb, logger, env: options.env });
  registerPartyAccountRoutes(app, { db: appDb, logger, env: options.env });
  registerConstructionWorkerRoutes(app, { db: appDb, logger });
  registerDailyRecordRoutes(app, {
    fileMaxBytes: options.env.FILE_MAX_BYTES,
    db: appDb,
    logger,
    fileStorageDir: options.env.FILE_STORAGE_DIR,
  });
  registerQualificationPersonnelRoutes(app, { db: appDb, logger });
  registerLedgerRoutes(app, {
    previews,
    db: appDb,
    logger,
    fileStorageDir: options.env.FILE_STORAGE_DIR,
    fileMaxBytes: options.env.FILE_MAX_BYTES,
  });
  registerWeeklyReportRoutes(app, { db: appDb, logger });
  registerMonthlyReportRoutes(app, { db: appDb, logger });
  registerApprovalRoutes(app, {
    db: appDb,
    logger,
    fileStorageDir: options.env.FILE_STORAGE_DIR,
    fileMaxBytes: options.env.FILE_MAX_BYTES,
  });
  registerInstantApprovalRoutes(app, {
    db: appDb,
    logger,
    fileStorageDir: options.env.FILE_STORAGE_DIR,
    fileMaxBytes: options.env.FILE_MAX_BYTES,
  });
  registerEventRoutes(app, {
    db: appDb,
    logger,
    fileStorageDir: options.env.FILE_STORAGE_DIR,
    fileMaxBytes: options.env.FILE_MAX_BYTES,
  });
  registerEventAttachmentRoutes(app, {
    previews,
    db: appDb,
    logger,
    fileStorageDir: options.env.FILE_STORAGE_DIR,
    fileMaxBytes: options.env.FILE_MAX_BYTES,
  });
  registerRecordAttachmentRoutes(app, {
    previews,
    db: appDb,
    logger,
    fileStorageDir: options.env.FILE_STORAGE_DIR,
    fileMaxBytes: options.env.FILE_MAX_BYTES,
  });
  registerHazardRoutes(app, {
    previews,
    db: appDb,
    logger,
    fileStorageDir: options.env.FILE_STORAGE_DIR,
    fileMaxBytes: options.env.FILE_MAX_BYTES,
  });
  registerArchiveRoutes(app, {
    previews,
    db: appDb,
    logger,
    fileStorageDir: options.env.FILE_STORAGE_DIR,
    fileMaxBytes: options.env.FILE_MAX_BYTES,
  });
  registerArchiveBatchRoutes(app, {
    db: appDb,
    logger,
    fileStorageDir: options.env.FILE_STORAGE_DIR,
    batchMaxBytes: options.env.FILE_BATCH_MAX_BYTES,
    ...(options.archiveBatchOpenReadStream === undefined
      ? {}
      : { openReadStream: options.archiveBatchOpenReadStream }),
  });
  registerSearchRoutes(app, { db: appDb, logger });
  registerKnowledgeRoutes(app, {
    previews,
    db: appDb,
    logger,
    fileStorageDir: options.env.FILE_STORAGE_DIR,
    fileMaxBytes: options.env.FILE_MAX_BYTES,
  });

  return { app, logger, database, appDb };
}
