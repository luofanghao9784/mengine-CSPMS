/**
 * F-54 项目首页（工程管理-数据看板）接口（项目级）。
 *
 * 看板、工程概况读取、天气历史用 `project.home.view`；
 * 工程概况保存与形象进度比例用 `project.record.update_any`（我方口径：总监级，立达未获取）；
 * 天气填写与修改用 `project.record.create`。
 * 外部单位只有 `project.home.view`，所有编辑入口在接口层独立校验并返回 403。
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import type { Db } from '../data/db.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import { DataError, DATA_ERROR_CODES } from '../data/errors.ts';
import {
  SUBPART_PROJECT_NAME_OPTIONS,
  WEATHER_ERROR_CODES,
  WEATHER_OPTIONS,
  WeatherError,
  createWeatherRecord,
  findProjectProfile,
  findWeatherByDate,
  getProjectHomeData,
  listWeatherRecords,
  localDateInUtc8,
  saveProjectProfile,
  updatePhysicalProgressRatio,
  updateWeatherRecord,
  type ProjectProfileInput,
  type ProjectProfileRecord,
  type SubpartProjectRow,
  type WeatherRecord,
} from '../data/project-home.ts';
import { findTenantMemberById } from '../data/tenant-members.ts';
import { ERROR_CODES, buildErrorBody, type ErrorCode } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import { scopeFromAccess, tenantScopeOf } from '../permissions/scope.ts';
import { redactPhone } from '@mengine/shared';

const projectParamSchema = z.object({ pid: z.string().uuid() });
const weatherParamSchema = z.object({
  pid: z.string().uuid(),
  weatherId: z.string().uuid(),
});

const pageQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(10),
  })
  .strict();

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((value) => (value === undefined || value === null || value === '' ? null : value));

const subpartSchema = z
  .object({
    subpartProjectName: z.enum(SUBPART_PROJECT_NAME_OPTIONS),
    quantityOfWork: optionalText(200),
    budgetAmount: optionalText(200),
    plannedStartTime: optionalText(20),
    plannedCompletionTime: optionalText(20),
    actualStartTime: optionalText(20),
    actualCompletionTime: optionalText(20),
    settlementAmount: optionalText(200),
    remark: optionalText(1000),
  })
  .strict();

const profileBodySchema = z
  .object({
    constructionUnit: optionalText(500),
    agentConstructionUnit: optionalText(500),
    constructionPurpose: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.null()]),
    designUnit: optionalText(500),
    constructionSite: optionalText(500),
    surveyUnit: optionalText(500),
    generalConstructionUnit: optionalText(500),
    auditUnit: optionalText(500),
    totalInvestmentScale: optionalText(500),
    testingUnit: optionalText(500),
    buildingInstallationInvestment: optionalText(500),
    buildingUnit: optionalText(500),
    provisionalSum: optionalText(500),
    startTime: optionalText(20),
    endTime: optionalText(20),
    structuralType: optionalText(500),
    basicType: optionalText(500),
    numberOfLayers: optionalText(500),
    buildingHeight: optionalText(500),
    floorArea: optionalText(500),
    undergroundArea: optionalText(500),
    civilAirDefenseLevel: optionalText(500),
    seismicFortificationCategory: optionalText(500),
    subpartProjects: z.array(subpartSchema).max(200).default([]),
  })
  .strict();

const ratioBodySchema = z
  .object({
    ratio: z.union([z.string(), z.number()]).nullable(),
  })
  .strict();

const weatherBodySchema = z
  .object({
    weather: z.enum(WEATHER_OPTIONS),
    windPower: z.number().int().min(0).max(17),
    maximumTemperature: z.number().finite().min(-99.9).max(99.9),
    minimumTemperature: z.number().finite().min(-99.9).max(99.9),
  })
  .strict();

export interface ProjectHomeRoutesDeps {
  readonly db: Db | null;
  readonly logger: AppLogger;
}

interface RequestScope {
  readonly scope: ProjectScope;
  readonly userId: string;
  readonly memberId: string | undefined;
  readonly permissions: readonly string[];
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

function requestScopeOf(request: FastifyRequest, reply: FastifyReply): RequestScope | null {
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
  return {
    scope,
    userId: access.userId,
    memberId: access.memberId,
    permissions: access.permissions,
  };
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

function handleKnownError(error: unknown, reply: FastifyReply, requestId: string): boolean {
  if (error instanceof WeatherError) {
    switch (error.code) {
      case WEATHER_ERROR_CODES.notFound:
        sendError(reply, requestId, 404, ERROR_CODES.weatherNotFound, '天气记录不存在');
        return true;
      case WEATHER_ERROR_CODES.alreadyExists:
        sendError(reply, requestId, 409, ERROR_CODES.weatherAlreadyExists, '本日天气已填写');
        return true;
      case WEATHER_ERROR_CODES.notToday:
        sendError(reply, requestId, 400, ERROR_CODES.weatherNotToday, '仅限于修改本日');
        return true;
      default:
        return false;
    }
  }
  if (error instanceof DataError && error.code === DATA_ERROR_CODES.projectNotFound) {
    sendError(reply, requestId, 404, ERROR_CODES.projectNotFound, '项目不存在');
    return true;
  }
  return false;
}

function presentWeather(record: WeatherRecord) {
  return {
    id: record.id,
    recordDate: record.recordDate,
    weather: record.weather,
    windPower: record.windPower,
    maximumTemperature: record.maximumTemperature,
    minimumTemperature: record.minimumTemperature,
  };
}

function presentProfile(profile: ProjectProfileRecord) {
  return {
    projectName: profile.projectName,
    supervisionUnit: profile.supervisionUnit,
    constructionUnit: profile.constructionUnit,
    agentConstructionUnit: profile.agentConstructionUnit,
    constructionPurpose: profile.constructionPurpose,
    designUnit: profile.designUnit,
    constructionSite: profile.constructionSite,
    surveyUnit: profile.surveyUnit,
    generalConstructionUnit: profile.generalConstructionUnit,
    auditUnit: profile.auditUnit,
    totalInvestmentScale: profile.totalInvestmentScale,
    testingUnit: profile.testingUnit,
    buildingInstallationInvestment: profile.buildingInstallationInvestment,
    buildingUnit: profile.buildingUnit,
    provisionalSum: profile.provisionalSum,
    startTime: profile.startTime,
    endTime: profile.endTime,
    structuralType: profile.structuralType,
    basicType: profile.basicType,
    numberOfLayers: profile.numberOfLayers,
    buildingHeight: profile.buildingHeight,
    floorArea: profile.floorArea,
    undergroundArea: profile.undergroundArea,
    civilAirDefenseLevel: profile.civilAirDefenseLevel,
    seismicFortificationCategory: profile.seismicFortificationCategory,
    subpartProjects: profile.subpartProjects,
    physicalProgressRatio: profile.physicalProgressRatio,
    updatedAt: profile.updatedAt?.toISOString() ?? null,
    updatedByUserName: profile.updatedByUserName,
  };
}

/** 形象进度比例：0～100、最多两位小数；返回统一两位小数字符串或 null。 */
function normalizeRatio(value: string | number | null): string | null | undefined {
  if (value === null) return null;
  const text = typeof value === 'number' ? String(value) : value.trim();
  if (text.length === 0) return null;
  if (!/^\d{1,3}(?:\.\d{1,2})?$/u.test(text)) return undefined;
  const numeric = Number(text);
  if (!Number.isFinite(numeric) || numeric < 0 || numeric > 100) return undefined;
  return numeric.toFixed(2);
}

/** 温度统一一位小数写入 numeric(5,1)。 */
function normalizeTemperature(value: number): string {
  return value.toFixed(1);
}

function weatherInputOf(body: z.infer<typeof weatherBodySchema>) {
  return {
    weather: body.weather,
    windPower: body.windPower,
    maximumTemperature: normalizeTemperature(body.maximumTemperature),
    minimumTemperature: normalizeTemperature(body.minimumTemperature),
  };
}

function profileInputOf(body: z.infer<typeof profileBodySchema>): ProjectProfileInput {
  return {
    constructionUnit: body.constructionUnit,
    agentConstructionUnit: body.agentConstructionUnit,
    constructionPurpose: body.constructionPurpose,
    designUnit: body.designUnit,
    constructionSite: body.constructionSite,
    surveyUnit: body.surveyUnit,
    generalConstructionUnit: body.generalConstructionUnit,
    auditUnit: body.auditUnit,
    totalInvestmentScale: body.totalInvestmentScale,
    testingUnit: body.testingUnit,
    buildingInstallationInvestment: body.buildingInstallationInvestment,
    buildingUnit: body.buildingUnit,
    provisionalSum: body.provisionalSum,
    startTime: body.startTime,
    endTime: body.endTime,
    structuralType: body.structuralType,
    basicType: body.basicType,
    numberOfLayers: body.numberOfLayers,
    buildingHeight: body.buildingHeight,
    floorArea: body.floorArea,
    undergroundArea: body.undergroundArea,
    civilAirDefenseLevel: body.civilAirDefenseLevel,
    seismicFortificationCategory: body.seismicFortificationCategory,
    subpartProjects: body.subpartProjects satisfies readonly SubpartProjectRow[],
  };
}

export function registerProjectHomeRoutes(
  app: FastifyInstance,
  deps: ProjectHomeRoutesDeps,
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
      if (handleKnownError(error, reply, request.id)) return undefined;
      throw error;
    }
  }

  app.get(
    '/projects/:pid/home',
    { config: { access: { permission: 'project.home.view', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const context = requestScopeOf(request, reply);
      if (context === null) return;

      const result = await runWithDb(request, reply, async (db) => {
        const member =
          context.memberId === undefined
            ? null
            : await findTenantMemberById(
              db,
              tenantScopeOf(context.scope),
              context.memberId,
            );
        const isExternal = member?.kind === 'external';
        const home = await getProjectHomeData(db, context.scope, {
          canSeeInternal: context.permissions.includes('project.record.view'),
        });
        const chief = home.chief;
        return {
          ...home,
          chief:
            chief === null
              ? null
              : {
                displayName: chief.displayName,
                phone: isExternal ? (redactPhone(chief.phone) ?? null) : chief.phone,
              },
        };
      });
      if (result === undefined) return;

      const canCreateWeather = context.permissions.includes('project.record.create');
      // 监理日志、安全日志：立达口径未获取或依赖尚未实现的模块，统一显示「待接入」；
      // 质量/安全监理通知单按 F-59 我方口径显示「已完成数/总数份」。
      const dailyWorkItems = [
        { key: 'log', label: '监理日志', pending: true, value: '待接入' },
        { key: 'safetyLog', label: '安全日志', pending: true, value: '待接入' },
        {
          key: 'weekly',
          label: '周报',
          pending: false,
          value: `${result.dailyWork.weeklyReports}份`,
        },
        { key: 'monthly', label: '月报', pending: false, value: `${result.dailyWork.monthlyReports}份` },
        {
          key: 'qualityNotice',
          label: '质量监理通知单',
          pending: false,
          value: `${result.dailyWork.qualityNoticeCompleted}/${result.dailyWork.qualityNoticeTotal}份`,
        },
        {
          key: 'safetyNotice',
          label: '安全监理通知单',
          pending: false,
          value: `${result.dailyWork.safetyNoticeCompleted}/${result.dailyWork.safetyNoticeTotal}份`,
        },
        {
          key: 'specialCheck',
          label: '专项检查',
          pending: false,
          value: `${result.dailyWork.specialChecks}次`,
        },
        {
          key: 'externalCheck',
          label: '外部检查',
          pending: false,
          value: `${result.dailyWork.externalChecks}次`,
        },
      ];
      const danger = result.hazards.filter((item) => !item.isSuperDanger);
      const superDanger = result.hazards.filter((item) => item.isSuperDanger);
      reply.type('application/json; charset=utf-8').send({
        project: result.project,
        companyName: result.companyName,
        profile: presentProfile(result.profile),
        chief: result.chief,
        weather: {
          latest: result.latestWeather === null ? null : presentWeather(result.latestWeather),
          today: result.todayWeather === null ? null : presentWeather(result.todayWeather),
          canModifyToday: canCreateWeather && result.todayWeather !== null,
        },
        investment: result.investment,
        constructionProgress: result.progress,
        dailyWork: {
          title: '监理日常工作',
          items: dailyWorkItems,
        },
        photos: result.photos.map((file) => ({
          id: file.id,
          fileName: file.fileName,
          originalName: file.originalName,
          extension: file.extension,
          uploadedAt: file.createdAt.toISOString(),
        })),
        hazards: {
          title: '危大工程管理',
          columns: ['序号', '危大工程名称', '部位', '状态'],
          danger,
          superDanger,
        },
      });
    },
  );

  app.get(
    '/projects/:pid/home/profile',
    { config: { access: { permission: 'project.home.view', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const context = requestScopeOf(request, reply);
      if (context === null) return;
      const profile = await runWithDb(request, reply, async (db) =>
        findProjectProfile(db, context.scope));
      if (profile === undefined) return;
      if (profile === null) {
        sendError(reply, request.id, 404, ERROR_CODES.projectNotFound, '项目不存在');
        return;
      }
      reply.type('application/json; charset=utf-8').send(presentProfile(profile));
    },
  );

  app.put(
    '/projects/:pid/home/profile',
    {
      config: {
        access: { permission: 'project.record.update_any', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const body = parseOrReply(profileBodySchema, request.body, reply, request.id);
      if (body === undefined) return;
      const context = requestScopeOf(request, reply);
      if (context === null) return;
      const profile = await runWithDb(request, reply, async (db) =>
        saveProjectProfile(db, context.scope, profileInputOf(body), context.userId));
      if (profile === undefined) return;
      reply.type('application/json; charset=utf-8').send(presentProfile(profile));
    },
  );

  app.put(
    '/projects/:pid/home/progress-ratio',
    {
      config: {
        access: { permission: 'project.record.update_any', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const body = parseOrReply(ratioBodySchema, request.body, reply, request.id);
      if (body === undefined) return;
      const ratio = normalizeRatio(body.ratio);
      if (ratio === undefined) {
        sendError(
          reply,
          request.id,
          400,
          ERROR_CODES.invalidRequest,
          '形象进度完成比例须为 0～100，最多两位小数',
        );
        return;
      }
      const context = requestScopeOf(request, reply);
      if (context === null) return;
      const saved = await runWithDb(request, reply, async (db) =>
        updatePhysicalProgressRatio(db, context.scope, ratio, context.userId));
      if (saved === undefined) return;
      reply.type('application/json; charset=utf-8').send({ physicalProgressRatio: saved });
    },
  );

  app.get(
    '/projects/:pid/weather',
    { config: { access: { permission: 'project.home.view', scope: 'project', projectParam: 'pid' } } },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const query = parseOrReply(pageQuerySchema, request.query, reply, request.id);
      if (query === undefined) return;
      const context = requestScopeOf(request, reply);
      if (context === null) return;
      const result = await runWithDb(request, reply, async (db) =>
        listWeatherRecords(db, context.scope, query.page, query.pageSize));
      if (result === undefined) return;
      reply.type('application/json; charset=utf-8').send({
        items: result.items.map(presentWeather),
        total: result.total,
        page: query.page,
        pageSize: query.pageSize,
      });
    },
  );

  app.get(
    '/projects/:pid/weather/today',
    {
      config: {
        access: { permission: 'project.record.create', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const context = requestScopeOf(request, reply);
      if (context === null) return;
      const record = await runWithDb(request, reply, async (db) =>
        findWeatherByDate(db, context.scope, localDateInUtc8()));
      if (record === undefined) return;
      reply.type('application/json; charset=utf-8').send({
        filled: record !== null,
        record: record === null ? null : presentWeather(record),
      });
    },
  );

  app.post(
    '/projects/:pid/weather',
    {
      config: {
        access: { permission: 'project.record.create', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(projectParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const body = parseOrReply(weatherBodySchema, request.body, reply, request.id);
      if (body === undefined) return;
      const context = requestScopeOf(request, reply);
      if (context === null) return;
      const record = await runWithDb(request, reply, async (db) =>
        createWeatherRecord(db, context.scope, localDateInUtc8(), weatherInputOf(body), context.userId));
      if (record === undefined) return;
      reply.code(201).type('application/json; charset=utf-8').send(presentWeather(record));
    },
  );

  app.put(
    '/projects/:pid/weather/:weatherId',
    {
      config: {
        access: { permission: 'project.record.create', scope: 'project', projectParam: 'pid' },
      },
    },
    async (request, reply) => {
      const params = parseOrReply(weatherParamSchema, request.params, reply, request.id);
      if (params === undefined) return;
      const body = parseOrReply(weatherBodySchema, request.body, reply, request.id);
      if (body === undefined) return;
      const context = requestScopeOf(request, reply);
      if (context === null) return;
      const record = await runWithDb(request, reply, async (db) =>
        updateWeatherRecord(
          db,
          context.scope,
          params.weatherId,
          localDateInUtc8(),
          weatherInputOf(body),
        ));
      if (record === undefined) return;
      reply.type('application/json; charset=utf-8').send(presentWeather(record));
    },
  );
}

