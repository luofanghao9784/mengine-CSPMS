import { dailyRecordVisibility, type RecordReader } from './daily-record-visibility.ts';
/**
 * F-54 项目首页（工程管理-数据看板）仓储。
 *
 * 工程概况表与天气按项目存库；投资指标、建设进度、监理日常工作、现场进度照片、
 * 危大工程都只读既有模块，不修改它们的表与接口行为。
 * 所有查询同时带 `tenant_id` 与 `project_id`，跨项目/跨公司一律查不到。
 */

import type { ProjectScope, TenantScope } from '../permissions/scope.ts';
import { tenantScopeOf } from '../permissions/scope.ts';
import { type ArchiveViewer, archiveVisibilitySql, listArchiveImageFiles, type ArchiveFileRecord } from './archive-files.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import { findHazardType } from './hazard-catalog.ts';

/** 立达天气 10 个选项，顺序即显示顺序。 */
export const WEATHER_OPTIONS = [
  '晴',
  '阴',
  '小雨',
  '中雨',
  '大雨',
  '雨夹雪',
  '冰雹',
  '小雪',
  '大雪',
  '凝冻',
] as const;

export const FORECAST_CONDITIONS = [
  '多云', '少云', '晴间多云', '晴转多云', '阵雨', '强阵雨',
  '雷阵雨', '强雷阵雨', '雷阵雨伴有冰雹', '极端降雨', '毛毛雨', '细雨',
  '毛毛雨/细雨', '暴雨', '大暴雨', '特大暴雨', '冻雨', '小到中雨',
  '中到大雨', '大到暴雨', '暴雨到大暴雨', '大暴雨到特大暴雨', '雨', '中雪',
  '暴雪', '雨雪天气', '阵雨夹雪', '阵雪', '小到中雪', '中到大雪',
  '大到暴雪', '雪', '薄雾', '雾', '霾', '扬沙',
  '浮尘', '沙尘暴', '强沙尘暴', '浓雾', '强浓雾', '中度霾',
  '重度霾', '严重霾', '大雾', '特强浓雾', '热', '冷',
] as const;

export type WeatherOption = (typeof WEATHER_OPTIONS)[number] | (typeof FORECAST_CONDITIONS)[number];

/** 立达建设用途 0～3。 */
export const CONSTRUCTION_PURPOSE_OPTIONS = [
  { value: 0, label: '工业' },
  { value: 1, label: '住宅' },
  { value: 2, label: '公建' },
  { value: 3, label: '市政' },
] as const;

/** 立达「分部项目工程情况」的 17 个工程名称选项。 */
export const SUBPART_PROJECT_NAME_OPTIONS = [
  '土石方工程',
  '桩基（独基）工程',
  '基础工程（含地梁、承台、底板及地下室）',
  '主体工程',
  '钢结构工程',
  '二次结构',
  '室外装修（含屋面防水、外墙装饰）',
  '室内装饰工程',
  '消防工程',
  '给排水工程',
  '暖通工程',
  '电气工程',
  '外电工程',
  '智能化工程',
  '室外工程',
  '暂列金额项',
  '其他',
] as const;

/** 首页「现场进度照片」固定目录：立达目录 id=21。 */
export const HOME_PHOTO_FOLDER_CODE = 'f21';
export const HOME_PHOTO_EXTENSIONS = ['jpg', 'png', 'gif'] as const;
export const HOME_PHOTO_LIMIT = 10;

/** 天气提交值；路由已把温度规范化成至多一位小数的字符串。 */
export interface WeatherInput {
  readonly weather: WeatherOption;
  readonly windPower: number;
  readonly maximumTemperature: string;
  readonly minimumTemperature: string;
}

export interface WeatherRecord extends WeatherInput {
  readonly attributions?: readonly string[];
  readonly id: string;
  readonly recordDate: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface SubpartProjectRow {
  readonly subpartProjectName: string;
  readonly quantityOfWork: string | null;
  readonly budgetAmount: string | null;
  readonly plannedStartTime: string | null;
  readonly plannedCompletionTime: string | null;
  readonly actualStartTime: string | null;
  readonly actualCompletionTime: string | null;
  readonly settlementAmount: string | null;
  readonly remark: string | null;
}

export interface ProjectProfileInput {
  readonly constructionUnit: string | null;
  readonly agentConstructionUnit: string | null;
  readonly constructionPurpose: number | null;
  readonly designUnit: string | null;
  readonly constructionSite: string | null;
  readonly surveyUnit: string | null;
  readonly generalConstructionUnit: string | null;
  readonly auditUnit: string | null;
  readonly totalInvestmentScale: string | null;
  readonly testingUnit: string | null;
  readonly buildingInstallationInvestment: string | null;
  readonly buildingUnit: string | null;
  readonly provisionalSum: string | null;
  readonly startTime: string | null;
  readonly endTime: string | null;
  readonly structuralType: string | null;
  readonly basicType: string | null;
  readonly numberOfLayers: string | null;
  readonly buildingHeight: string | null;
  readonly floorArea: string | null;
  readonly undergroundArea: string | null;
  readonly civilAirDefenseLevel: string | null;
  readonly seismicFortificationCategory: string | null;
  readonly subpartProjects: readonly SubpartProjectRow[];
}

export interface ProjectProfileRecord extends ProjectProfileInput {
  readonly projectName: string;
  readonly supervisionUnit: string;
  readonly physicalProgressRatio: string | null;
  readonly updatedAt: Date | null;
  readonly updatedByUserName: string | null;
}

/** 立达 profile_fields_in_order 中除工程名称、建设用途、监理单位之外的可编辑文本字段。 */
const PROFILE_TEXT_COLUMNS = [
  ['constructionUnit', 'construction_unit'],
  ['agentConstructionUnit', 'agent_construction_unit'],
  ['designUnit', 'design_unit'],
  ['constructionSite', 'construction_site'],
  ['surveyUnit', 'survey_unit'],
  ['generalConstructionUnit', 'general_construction_unit'],
  ['auditUnit', 'audit_unit'],
  ['totalInvestmentScale', 'total_investment_scale'],
  ['testingUnit', 'testing_unit'],
  ['buildingInstallationInvestment', 'building_installation_investment'],
  ['buildingUnit', 'building_unit'],
  ['provisionalSum', 'provisional_sum'],
  ['startTime', 'start_time'],
  ['endTime', 'end_time'],
  ['structuralType', 'structural_type'],
  ['basicType', 'basic_type'],
  ['numberOfLayers', 'number_of_layers'],
  ['buildingHeight', 'building_height'],
  ['floorArea', 'floor_area'],
  ['undergroundArea', 'underground_area'],
  ['civilAirDefenseLevel', 'civil_air_defense_level'],
  ['seismicFortificationCategory', 'seismic_fortification_category'],
] as const satisfies readonly (readonly [keyof ProjectProfileInput, string])[];

interface ProfileRow {
  project_name: string;
  company_name: string;
  construction_unit: string | null;
  agent_construction_unit: string | null;
  construction_purpose: number | null;
  design_unit: string | null;
  construction_site: string | null;
  survey_unit: string | null;
  general_construction_unit: string | null;
  audit_unit: string | null;
  total_investment_scale: string | null;
  testing_unit: string | null;
  building_installation_investment: string | null;
  building_unit: string | null;
  provisional_sum: string | null;
  start_time: string | null;
  end_time: string | null;
  structural_type: string | null;
  basic_type: string | null;
  number_of_layers: string | null;
  building_height: string | null;
  floor_area: string | null;
  underground_area: string | null;
  civil_air_defense_level: string | null;
  seismic_fortification_category: string | null;
  subpart_projects: unknown;
  physical_progress_ratio: string | null;
  updated_at: Date | null;
  updated_by_display_name: string | null;
}

interface StoredSubpartRow {
  subpart_project_name?: unknown;
  quantity_of_work?: unknown;
  budget_amount?: unknown;
  planned_start_time?: unknown;
  planned_completion_time?: unknown;
  actual_start_time?: unknown;
  actual_completion_time?: unknown;
  settlement_amount?: unknown;
  remark?: unknown;
}

function nullableText(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function toSubpartRows(value: unknown): SubpartProjectRow[] {
  if (!Array.isArray(value)) return [];
  return value.map((raw) => {
    const row = (typeof raw === 'object' && raw !== null ? raw : {}) as StoredSubpartRow;
    return {
      subpartProjectName: nullableText(row.subpart_project_name) ?? '',
      quantityOfWork: nullableText(row.quantity_of_work),
      budgetAmount: nullableText(row.budget_amount),
      plannedStartTime: nullableText(row.planned_start_time),
      plannedCompletionTime: nullableText(row.planned_completion_time),
      actualStartTime: nullableText(row.actual_start_time),
      actualCompletionTime: nullableText(row.actual_completion_time),
      settlementAmount: nullableText(row.settlement_amount),
      remark: nullableText(row.remark),
    };
  });
}

function toStoredSubpart(row: SubpartProjectRow) {
  return {
    subpart_project_name: row.subpartProjectName,
    quantity_of_work: row.quantityOfWork,
    budget_amount: row.budgetAmount,
    planned_start_time: row.plannedStartTime,
    planned_completion_time: row.plannedCompletionTime,
    actual_start_time: row.actualStartTime,
    actual_completion_time: row.actualCompletionTime,
    settlement_amount: row.settlementAmount,
    remark: row.remark,
  };
}

const PROFILE_SELECT = `
  SELECT p.name AS project_name, t.name AS company_name,
         pp.construction_unit, pp.agent_construction_unit, pp.construction_purpose,
         pp.design_unit, pp.construction_site, pp.survey_unit,
         pp.general_construction_unit, pp.audit_unit, pp.total_investment_scale,
         pp.testing_unit, pp.building_installation_investment, pp.building_unit,
         pp.provisional_sum, pp.start_time, pp.end_time, pp.structural_type,
         pp.basic_type, pp.number_of_layers, pp.building_height, pp.floor_area,
         pp.underground_area, pp.civil_air_defense_level,
         pp.seismic_fortification_category, pp.subpart_projects,
         pp.physical_progress_ratio, pp.updated_at,
         u.display_name AS updated_by_display_name
  FROM projects p
  INNER JOIN tenants t ON t.id = p.tenant_id
  LEFT JOIN project_profiles pp ON pp.tenant_id = p.tenant_id AND pp.project_id = p.id
  LEFT JOIN users u ON u.id = pp.updated_by_user_id
  WHERE p.tenant_id = $1 AND p.id = $2`;

/** 工程概况；项目不存在时返回 null（跨项目/跨公司不泄露存在性）。 */
export async function findProjectProfile(
  db: Db,
  scope: ProjectScope,
): Promise<ProjectProfileRecord | null> {
  const result = await db.query<ProfileRow>(PROFILE_SELECT, [scope.tenantId, scope.projectId]);
  const row = result.rows[0];
  if (row === undefined) return null;
  return {
    projectName: row.project_name,
    supervisionUnit: row.company_name,
    constructionUnit: row.construction_unit,
    agentConstructionUnit: row.agent_construction_unit,
    constructionPurpose: row.construction_purpose,
    designUnit: row.design_unit,
    constructionSite: row.construction_site,
    surveyUnit: row.survey_unit,
    generalConstructionUnit: row.general_construction_unit,
    auditUnit: row.audit_unit,
    totalInvestmentScale: row.total_investment_scale,
    testingUnit: row.testing_unit,
    buildingInstallationInvestment: row.building_installation_investment,
    buildingUnit: row.building_unit,
    provisionalSum: row.provisional_sum,
    startTime: row.start_time,
    endTime: row.end_time,
    structuralType: row.structural_type,
    basicType: row.basic_type,
    numberOfLayers: row.number_of_layers,
    buildingHeight: row.building_height,
    floorArea: row.floor_area,
    undergroundArea: row.underground_area,
    civilAirDefenseLevel: row.civil_air_defense_level,
    seismicFortificationCategory: row.seismic_fortification_category,
    subpartProjects: toSubpartRows(row.subpart_projects),
    physicalProgressRatio: row.physical_progress_ratio,
    updatedAt: row.updated_at,
    updatedByUserName: row.updated_by_display_name,
  };
}

export function canEditProjectHome(status: string): boolean {
  return status === 'in_progress' || status === 'closing';
}

// 和办结、重新启动串行，避免旧页面在状态变化后改写看板。
export function writeProjectHome<T>(
  db: Db,
  scope: Pick<ProjectScope, 'tenantId' | 'projectId'>,
  save: (tx: Db) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    const project = await tx.query<{ status: string }>(
      `SELECT status FROM projects WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
      [scope.tenantId, scope.projectId],
    );
    const row = project.rows[0];
    if (!row) throw new DataError(DATA_ERROR_CODES.projectNotFound, '项目不存在');
    if (!canEditProjectHome(row.status)) {
      throw new DataError(DATA_ERROR_CODES.projectNotWritable, '当前项目状态不允许修改工程概况、进度或天气');
    }
    return save(tx);
  });
}

/** 保存工程概况（新增或更新同一行），分部项目顺序按传入数组保留。 */
export async function saveProjectProfile(
  db: Db,
  scope: ProjectScope,
  input: ProjectProfileInput,
  actorUserId: string,
): Promise<ProjectProfileRecord> {
  const columns = PROFILE_TEXT_COLUMNS.map(([, column]) => column);
  const textValues = PROFILE_TEXT_COLUMNS.map(([key]) => input[key]);
  const placeholders = columns.map((_, index) => `$${index + 6}`);
  const updates = columns.map((column) => `${column} = EXCLUDED.${column}`);
  return writeProjectHome(db, scope, async (tx) => {
    await tx.query(
      `INSERT INTO project_profiles (
         tenant_id, project_id, construction_purpose, subpart_projects, updated_by_user_id,
         ${columns.join(', ')}
       ) VALUES ($1, $2, $3, $4::jsonb, $5, ${placeholders.join(', ')})
       ON CONFLICT (tenant_id, project_id) DO UPDATE SET
         construction_purpose = EXCLUDED.construction_purpose,
         subpart_projects = EXCLUDED.subpart_projects,
         updated_by_user_id = EXCLUDED.updated_by_user_id,
         ${updates.join(', ')}`,
      [
        scope.tenantId,
        scope.projectId,
        input.constructionPurpose,
        JSON.stringify(input.subpartProjects.map(toStoredSubpart)),
        actorUserId,
        ...textValues,
      ],
    );
    const profile = await findProjectProfile(tx, scope);
    if (profile === null) {
      throw new DataError(DATA_ERROR_CODES.projectNotFound, '项目不存在');
    }
    return profile;
  });
}

/** 形象进度完成比例；传 null 表示清空。不动工程概况其他字段。 */
export async function updatePhysicalProgressRatio(
  db: Db,
  scope: ProjectScope,
  ratio: string | null,
  actorUserId: string,
): Promise<string | null> {
  return writeProjectHome(db, scope, async (tx) => {
    const result = await tx.query<{ physical_progress_ratio: string | null }>(
      `INSERT INTO project_profiles (
         tenant_id, project_id, physical_progress_ratio, updated_by_user_id
       ) VALUES ($1, $2, $3::numeric, $4)
       ON CONFLICT (tenant_id, project_id) DO UPDATE SET
         physical_progress_ratio = EXCLUDED.physical_progress_ratio,
         updated_by_user_id = EXCLUDED.updated_by_user_id
       RETURNING physical_progress_ratio`,
      [scope.tenantId, scope.projectId, ratio, actorUserId],
    );
    return result.rows[0]?.physical_progress_ratio ?? null;
  });
}

/** UTC+8 自然日（YYYY-MM-DD），天气录入按 Asia/Shanghai 取当天。 */
export function localDateInUtc8(now: Date = new Date()): string {
  return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

interface WeatherRow {
  id: string;
  record_date: string;
  weather: WeatherOption;
  forecast_attributions?: string[] | null;
  wind_power: number;
  maximum_temperature: string;
  minimum_temperature: string;
  created_at: Date;
  updated_at: Date;
}

const WEATHER_SELECT = `
  SELECT id, record_date, weather, wind_power, maximum_temperature, minimum_temperature,
         created_at, updated_at, forecast_attributions
  FROM (SELECT * FROM project_weather WHERE NOT ledger_void) AS active_weather`;

function toWeatherRecord(row: WeatherRow): WeatherRecord {
  return {
    id: row.id,
    recordDate: row.record_date,
    weather: row.weather,
    ...(row.forecast_attributions ? { attributions: row.forecast_attributions } : {}),
    windPower: row.wind_power,
    maximumTemperature: row.maximum_temperature,
    minimumTemperature: row.minimum_temperature,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export const WEATHER_ERROR_CODES = {
  notFound: 'WEATHER_NOT_FOUND',
  alreadyExists: 'WEATHER_ALREADY_EXISTS',
  notToday: 'WEATHER_NOT_TODAY',
} as const;

export type WeatherErrorCode = (typeof WEATHER_ERROR_CODES)[keyof typeof WEATHER_ERROR_CODES];

export class WeatherError extends Error {
  readonly code: WeatherErrorCode;

  constructor(code: WeatherErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'WeatherError';
    this.code = code;
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

export async function findWeatherByDate(
  db: Db,
  scope: ProjectScope,
  recordDate: string,
): Promise<WeatherRecord | null> {
  const result = await db.query<WeatherRow>(
    `${WEATHER_SELECT}
     WHERE tenant_id = $1 AND project_id = $2 AND record_date = $3::date`,
    [scope.tenantId, scope.projectId, recordDate],
  );
  const row = result.rows[0];
  return row === undefined ? null : toWeatherRecord(row);
}

/** 最近一条天气（首页卡片）。 */
export async function findLatestWeather(
  db: Db,
  scope: ProjectScope,
): Promise<WeatherRecord | null> {
  const result = await db.query<WeatherRow>(
    `${WEATHER_SELECT}
     WHERE tenant_id = $1 AND project_id = $2
     ORDER BY record_date DESC, id
     LIMIT 1`,
    [scope.tenantId, scope.projectId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toWeatherRecord(row);
}

export interface WeatherListResult {
  readonly items: readonly WeatherRecord[];
  readonly total: number;
}

export async function listWeatherRecords(
  db: Db,
  scope: ProjectScope,
  page: number,
  pageSize: number,
): Promise<WeatherListResult> {
  const countResult = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM project_weather
     WHERE NOT ledger_void AND tenant_id = $1 AND project_id = $2`,
    [scope.tenantId, scope.projectId],
  );
  const result = await db.query<WeatherRow>(
    `${WEATHER_SELECT}
     WHERE tenant_id = $1 AND project_id = $2
     ORDER BY record_date DESC, id
     LIMIT $3 OFFSET $4`,
    [scope.tenantId, scope.projectId, pageSize, (page - 1) * pageSize],
  );
  return {
    items: result.rows.map(toWeatherRecord),
    total: countResult.rows[0]?.total ?? 0,
  };
}

/** 新增本日天气；同一天已有记录时抛 `alreadyExists`（路由转 409）。 */
export async function createWeatherRecord(
  db: Db,
  scope: ProjectScope,
  recordDate: string,
  input: WeatherInput,
  actorUserId: string,
): Promise<WeatherRecord> {
  try {
    return await writeProjectHome(db, scope, async (tx) => {
      const result = await tx.query<WeatherRow>(
        `INSERT INTO project_weather (
           tenant_id, project_id, record_date, weather, wind_power,
           maximum_temperature, minimum_temperature, created_by_user_id
         ) VALUES ($1, $2, $3::date, $4, $5, $6::numeric, $7::numeric, $8)
         RETURNING id, record_date, weather, wind_power, maximum_temperature,
                   minimum_temperature, created_at, updated_at`,
        [
          scope.tenantId,
          scope.projectId,
          recordDate,
          input.weather,
          input.windPower,
          input.maximumTemperature,
          input.minimumTemperature,
          actorUserId,
        ],
      );
      const row = result.rows[0];
      if (row === undefined) throw new Error('新增天气失败：没有返回行');
      return toWeatherRecord(row);
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new WeatherError(WEATHER_ERROR_CODES.alreadyExists, '本日天气已填写');
    }
    throw error;
  }
}

/**
 * 修改天气：只允许本日那条；查记录与更新在同一个事务里，
 * 不是本日一律抛 `notToday`（路由转 400「仅限于修改本日」）。
 */
export async function updateWeatherRecord(
  db: Db,
  scope: ProjectScope,
  id: string,
  today: string,
  input: WeatherInput,
): Promise<WeatherRecord> {
  return writeProjectHome(db, scope, async (tx) => {
    const loaded = await tx.query<{ record_date: string }>(
      `SELECT record_date FROM project_weather
       WHERE NOT ledger_void AND tenant_id = $1 AND project_id = $2 AND id = $3
       FOR UPDATE`,
      [scope.tenantId, scope.projectId, id],
    );
    const existing = loaded.rows[0];
    if (existing === undefined) {
      throw new WeatherError(WEATHER_ERROR_CODES.notFound, '天气记录不存在');
    }
    if (existing.record_date !== today) {
      throw new WeatherError(WEATHER_ERROR_CODES.notToday, '仅限于修改本日');
    }
    const result = await tx.query<WeatherRow>(
      `UPDATE project_weather
       SET weather = $4, wind_power = $5, maximum_temperature = $6::numeric,
           minimum_temperature = $7::numeric, forecast_attributions = NULL
       WHERE tenant_id = $1 AND project_id = $2 AND id = $3
       RETURNING id, record_date, weather, wind_power, maximum_temperature,
                 minimum_temperature, created_at, updated_at`,
      [
        scope.tenantId,
        scope.projectId,
        id,
        input.weather,
        input.windPower,
        input.maximumTemperature,
        input.minimumTemperature,
      ],
    );
    const row = result.rows[0];
    if (row === undefined) throw new WeatherError(WEATHER_ERROR_CODES.notFound, '天气记录不存在');
    return toWeatherRecord(row);
  });
}

interface PaymentTotalsRow {
  approved_value: string;
  payable_amount: string;
  actual_paid_amount: string;
  payment_gap: string;
}

interface ProjectApprovedValueRow {
  project_id: string;
  approved_value: string;
}

/**
 * 公司总览批量取「累计完成产值」：一次查询按项目分组，不随项目数产生 N+1。
 * 口径与 `getProjectPaymentTotals` 的 approvedValue 完全一致。
 */
export async function getProjectApprovedValues(
  db: Db,
  scope: TenantScope,
  projectIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (projectIds.length === 0) return new Map();
  const result = await db.query<ProjectApprovedValueRow>(
    `SELECT project_id,
            COALESCE(SUM(NULLIF(content->>'supervisorApprovedValue', '')::numeric), 0)
              ::numeric(20, 2)::text AS approved_value
     FROM daily_records
     WHERE tenant_id = $1 AND project_id = ANY($2::uuid[])
       AND group_code = 'payment_claim'
       AND sub_type = 'construction_payment'
       AND status NOT IN ('draft','voided')
     GROUP BY project_id`,
    [scope.tenantId, projectIds],
  );
  return new Map(result.rows.map((row) => [row.project_id, row.approved_value] as const));
}

/**
 * 投资指标口径（我方口径，立达计算规则未获取）：
 * 本项目非暂存「施工款项支付情况」（payment_claim / construction_payment）记录的
 * supervisorApprovedValue / payableAmount / actualPaidAmount 分别求和。
 * 金额全部在 PostgreSQL numeric 上计算并以字符串返回，不用浮点。
 */
export async function getProjectPaymentTotals(
  db: Db,
  scope: ProjectScope,
  reader: RecordReader,
): Promise<{ approvedValue: string; payableAmount: string; actualPaidAmount: string; paymentGap: string }> {
  const result = await db.query<PaymentTotalsRow>(
    `WITH totals AS (
       SELECT COALESCE(SUM(NULLIF(content->>'supervisorApprovedValue', '')::numeric), 0)::numeric(20, 2) AS approved,
              COALESCE(SUM(NULLIF(content->>'payableAmount', '')::numeric), 0)::numeric(20, 2) AS payable,
              COALESCE(SUM(NULLIF(content->>'actualPaidAmount', '')::numeric), 0)::numeric(20, 2) AS paid
       FROM daily_records d
       WHERE tenant_id = $1 AND project_id = $2
         AND group_code = 'payment_claim' AND sub_type = 'construction_payment'
         AND status NOT IN ('draft','voided') AND ${dailyRecordVisibility('$3', reader.permissions.includes('project.approval.view'))}
     )
     SELECT approved::text AS approved_value, payable::text AS payable_amount, paid::text AS actual_paid_amount,
            (payable - paid)::text AS payment_gap FROM totals`,
    [scope.tenantId, scope.projectId, reader.userId],
  );
  const row = result.rows[0];
  return {
    approvedValue: row?.approved_value ?? '0.00',
    payableAmount: row?.payable_amount ?? '0.00',
    actualPaidAmount: row?.actual_paid_amount ?? '0.00',
    paymentGap: row?.payment_gap ?? '0.00',
  };
}

interface MoneyDecimal {
  readonly value: bigint;
  readonly scale: number;
}

function parseMoneyDecimal(raw: string): MoneyDecimal | null {
  const text = raw.trim().replaceAll(',', '');
  if (!/^\d+(?:\.\d+)?$/u.test(text)) return null;
  const [integerPart, fractionPart = ''] = text.split('.');
  return {
    value: BigInt(`${integerPart}${fractionPart}`),
    scale: fractionPart.length,
  };
}

function pow10(exponent: number): bigint {
  return 10n ** BigInt(exponent);
}

/**
 * 投资完成比例 = 累计完成产值 ÷ 建安投资 × 100%，保留两位小数。
 * 建安投资为空、非数字或 0 时返回 null（界面显示「—」）。
 * 用 BigInt 按十进制缩放计算，结果不做浮点四舍五入。
 */
export function computeInvestmentCompletionRatio(
  buildingInvestment: string | null,
  completedValue: string,
): string | null {
  if (buildingInvestment === null || buildingInvestment.trim().length === 0) return null;
  const building = parseMoneyDecimal(buildingInvestment);
  const completed = parseMoneyDecimal(completedValue);
  if (building === null || completed === null || building.value <= 0n) return null;

  const numerator = completed.value * pow10(building.scale) * 10_000n;
  const denominator = building.value * pow10(completed.scale);
  const hundredths = (numerator * 2n + denominator) / (2n * denominator);
  return `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, '0')}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ConstructionProgress {
  readonly constructedDays: number;
  readonly totalDays: number | null;
  readonly ratio: string | null;
}

function calendarDayDiff(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  return Math.round((end - start) / DAY_MS);
}

/** 工程概况的计划日期优先，未填写时使用项目建档日期。 */
export function constructionDates(
  startDate: string,
  endDate: string | null,
  plannedStart: string | null,
  plannedEnd: string | null,
) {
  function validDate(value: string | null): value is string {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
    const day = Date.parse(value);
    return Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === value;
  }
  return {
    startDate: validDate(plannedStart) ? plannedStart : startDate,
    endDate: validDate(plannedEnd) ? plannedEnd : endDate,
  };
}

/** 按自然日差计算，开工日为 0 天。没有正工期时不计算百分比。 */
export function computeConstructionProgress(
  startDate: string,
  endDate: string | null,
  today: string,
): ConstructionProgress {
  const elapsed = calendarDayDiff(startDate, today);
  const constructedDays = Math.max(0, elapsed);
  if (endDate === null) {
    return { constructedDays, totalDays: null, ratio: null };
  }
  const totalDays = calendarDayDiff(startDate, endDate);
  if (totalDays <= 0) {
    return { constructedDays, totalDays: null, ratio: null };
  }
  const hundredths = Math.round((constructedDays * 10_000) / totalDays);
  return {
    constructedDays,
    totalDays,
    ratio: `${Math.floor(hundredths / 100)}.${String(hundredths % 100).padStart(2, '0')}`,
  };
}

export interface SupervisionLogCounts {
  readonly supervisionLog: number;
  readonly safetyLog: number;
}

/** 记录类的监理日志（质量）与监理日志（安全），只统计当前用户能看到的归档。 */
export async function getSupervisionLogCounts(
  db: Db,
  scope: TenantScope,
  projectIds: readonly string[],
  canSeeInternal: ArchiveViewer,
): Promise<Map<string, SupervisionLogCounts>> {
  if (projectIds.length === 0) return new Map();
  const visibility = archiveVisibilitySql('df', scope, '$3', canSeeInternal);
  const result = await db.query<{ project_id: string; quality: number; safety: number }>(
    `SELECT project_id,
            COUNT(*) FILTER (WHERE folder_code = 'f88')::int AS quality,
            COUNT(*) FILTER (WHERE folder_code = 'f89')::int AS safety
     FROM document_files df
     WHERE tenant_id = $1 AND project_id = ANY($2::uuid[]) AND scope_kind = 'project'
       AND folder_code IN ('f88', 'f89') AND ${visibility.sql}
     GROUP BY project_id`,
    [scope.tenantId, projectIds, visibility.value],
  );
  return new Map(result.rows.map((row) => [
    row.project_id,
    { supervisionLog: row.quality, safetyLog: row.safety },
  ]));
}

/** 只读数量。退回项按当前填写人分组，跳转时沿用同一项目、类型和状态。 */
export async function projectRecordTasks(
  db: Db,
  scope: ProjectScope,
  userId: string,
  permissions: readonly string[],
) {
  const canApprove = permissions.includes('project.approval.view') && permissions.includes('project.approval.decide');
  const canReviewLedger = canApprove && permissions.includes('project.record.view');
  const canRevise = permissions.includes('project.record.view') && permissions.includes('project.record.update_own');
  if (!canApprove && !canRevise) return [];

  const result = await db.query<{
    kind: string;
    groupCode: string | null;
    subType: string | null;
    total: number;
  }>(
    `WITH tasks AS (
       SELECT CASE WHEN status = 'submitted' THEN 'daily' ELSE 'returnedDaily' END AS kind,
              CASE WHEN status = 'returned' THEN group_code END AS "groupCode",
              CASE WHEN status = 'returned' THEN sub_type END AS "subType"
       FROM daily_records
       WHERE tenant_id = $1 AND project_id = $2
         AND (($4 AND status = 'submitted') OR ($5 AND status = 'returned' AND created_by_user_id = $3))
       UNION ALL
       SELECT CASE WHEN status = 'submitted' THEN 'weekly' ELSE 'returnedWeekly' END, NULL, NULL
       FROM weekly_reports
       WHERE tenant_id = $1 AND project_id = $2
         AND (($4 AND status = 'submitted') OR ($5 AND status = 'returned' AND created_by_user_id = $3))
       UNION ALL
       SELECT CASE
                WHEN periodic_fields IS NOT NULL AND status = 'submitted' THEN 'periodic'
                WHEN periodic_fields IS NOT NULL THEN 'returnedPeriodic'
                WHEN status = 'submitted' THEN 'monthly'
                ELSE 'returnedMonthly'
              END, NULL, NULL
       FROM monthly_reports
       WHERE tenant_id = $1 AND project_id = $2
         AND (($4 AND status = 'submitted') OR ($5 AND status = 'returned' AND created_by_user_id = $3))
       UNION ALL
       SELECT 'notice', NULL, NULL
       FROM notice_contact_forms f
       JOIN daily_records d ON d.tenant_id = f.tenant_id AND d.project_id = f.project_id AND d.id = f.daily_record_id
       WHERE f.tenant_id = $1 AND f.project_id = $2 AND $4 AND f.approval_status = 'pending' AND d.status NOT IN ('draft','voided')
       UNION ALL
       SELECT 'ledger', NULL, NULL
       FROM payment_changes
       WHERE tenant_id = $1 AND project_id = $2 AND $6 AND status = 'pending'
     )
     SELECT kind, "groupCode", "subType", count(*)::int AS total FROM tasks
     GROUP BY kind, "groupCode", "subType" ORDER BY kind, "groupCode", "subType"`,
    [scope.tenantId, scope.projectId, userId, canApprove, canRevise, canReviewLedger],
  );
  return result.rows;
}

export interface DailyWorkCounts extends SupervisionLogCounts {
  readonly weeklyReports: number;
  readonly monthlyReports: number;
  readonly periodicReports: number;
  readonly specialChecks: number;
  readonly externalChecks: number;
  /** 质量/安全监理通知单：总数（y）与事件已完成数（x），首页显示「x/y份」。 */
  readonly qualityNoticeTotal: number;
  readonly qualityNoticePending: number;
  readonly qualityNoticeCompleted: number;
  readonly safetyNoticeTotal: number;
  readonly safetyNoticePending: number;
  readonly safetyNoticeCompleted: number;
}

/**
 * 周报、月报与专项/外部检查只计非暂存（draft 不算）。
 * 通知单口径（我方口径）：y = 所属每日记录不是暂存、且未被「不通过」的通知单；
 * x = 其中已生成事件且事件状态为「已完成」的条数；联系单不计入。
 */
export async function getDailyWorkCounts(
  db: Db,
  scope: ProjectScope,
  reader: RecordReader,
  canSeeInternal: ArchiveViewer,
): Promise<DailyWorkCounts> {
  const [logs, weekly, monthly, checks, notices] = await Promise.all([
    getSupervisionLogCounts(db, tenantScopeOf(scope), [scope.projectId], canSeeInternal),
    db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM weekly_reports
       WHERE tenant_id = $1 AND project_id = $2 AND status <> 'draft'`,
      [scope.tenantId, scope.projectId],
    ),
    db.query<{ total: number; periodic: number }>(
      `SELECT count(*) FILTER (WHERE periodic_fields IS NULL)::int AS total,
              count(*) FILTER (WHERE periodic_fields IS NOT NULL)::int AS periodic
       FROM monthly_reports
       WHERE tenant_id = $1 AND project_id = $2 AND status <> 'draft'`,
      [scope.tenantId, scope.projectId],
    ),
    db.query<{ sub_type: string; total: number }>(
      `SELECT sub_type, count(*)::int AS total FROM daily_records d
       WHERE tenant_id = $1 AND project_id = $2
         AND group_code = 'check' AND sub_type IN ('special', 'external')
         AND status NOT IN ('draft','voided') AND ${dailyRecordVisibility('$3', reader.permissions.includes('project.approval.view'))}
       GROUP BY sub_type`,
      [scope.tenantId, scope.projectId, reader.userId],
    ),
    db.query<{
      quality_total: number;
      quality_pending: number;
      quality_completed: number;
      safety_total: number;
      safety_pending: number;
      safety_completed: number;
    }>(
      `SELECT
         count(*) FILTER (WHERE f.is_quality)::int AS quality_total,
         count(*) FILTER (WHERE f.is_quality AND f.approval_status = 'pending')::int AS quality_pending,
         count(*) FILTER (WHERE f.is_quality AND e.status = 1)::int AS quality_completed,
         count(*) FILTER (WHERE f.is_safety)::int AS safety_total,
         count(*) FILTER (WHERE f.is_safety AND f.approval_status = 'pending')::int AS safety_pending,
         count(*) FILTER (WHERE f.is_safety AND e.status = 1)::int AS safety_completed
       FROM notice_contact_forms f
       INNER JOIN daily_records d
         ON d.tenant_id = f.tenant_id AND d.project_id = f.project_id
        AND d.id = f.daily_record_id
       LEFT JOIN project_events e
         ON e.tenant_id = f.tenant_id AND e.project_id = f.project_id
        AND e.source_id = f.id
        AND e.source_type = 'notice'
       WHERE NOT f.ledger_void AND f.tenant_id = $1 AND f.project_id = $2
         AND f.kind = 'notice'
         AND f.approval_status <> 'rejected'
         AND d.status NOT IN ('draft','voided') AND ${dailyRecordVisibility('$3', reader.permissions.includes('project.approval.view'))}`,
      [scope.tenantId, scope.projectId, reader.userId],
    ),
  ]);
  const counts = new Map(checks.rows.map((row) => [row.sub_type, row.total] as const));
  const noticeRow = notices.rows[0];
  return {
    ...(logs.get(scope.projectId) ?? { supervisionLog: 0, safetyLog: 0 }),
    weeklyReports: weekly.rows[0]?.total ?? 0,
    monthlyReports: monthly.rows[0]?.total ?? 0,
    periodicReports: monthly.rows[0]?.periodic ?? 0,
    specialChecks: counts.get('special') ?? 0,
    externalChecks: counts.get('external') ?? 0,
    qualityNoticeTotal: noticeRow?.quality_total ?? 0,
    qualityNoticePending: noticeRow?.quality_pending ?? 0,
    qualityNoticeCompleted: noticeRow?.quality_completed ?? 0,
    safetyNoticeTotal: noticeRow?.safety_total ?? 0,
    safetyNoticePending: noticeRow?.safety_pending ?? 0,
    safetyNoticeCompleted: noticeRow?.safety_completed ?? 0,
  };
}

export interface HomeHazardItem {
  readonly id: string;
  readonly category: number;
  readonly categoryName: string;
  readonly part: string;
  readonly status: number;
  readonly isSuperDanger: boolean;
}

interface HomeHazardRow {
  id: string;
  category: number;
  part: string;
  status: number;
  is_super_danger: boolean;
}

/** 首页危大工程两张表的数据源；按创建时间倒序。 */
export async function listHomeHazards(
  db: Db,
  scope: ProjectScope,
): Promise<readonly HomeHazardItem[]> {
  const result = await db.query<HomeHazardRow>(
    `SELECT id, category, part, status, is_super_danger
     FROM hazard_projects
     WHERE tenant_id = $1 AND project_id = $2
     ORDER BY created_at DESC, id`,
    [scope.tenantId, scope.projectId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    category: row.category,
    categoryName: findHazardType(row.category)?.name ?? '待接入',
    part: row.part,
    status: row.status,
    isSuperDanger: row.is_super_danger,
  }));
}

export interface ProjectHomeChief {
  readonly displayName: string;
  readonly phone: string;
}

/** 本项目在岗总监；没有时返回 null。 */
export async function findProjectChief(
  db: Db,
  scope: ProjectScope,
): Promise<ProjectHomeChief | null> {
  const result = await db.query<{ display_name: string; phone: string }>(
    `SELECT u.display_name, u.phone
     FROM project_members pm
     INNER JOIN tenant_members tm
       ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
     INNER JOIN users u ON u.id = tm.user_id
     WHERE pm.tenant_id = $1 AND pm.project_id = $2
       AND pm.position = 'chief_supervisor'
       AND pm.is_active = TRUE AND tm.is_active = TRUE AND u.is_active = TRUE
     ORDER BY pm.created_at
     LIMIT 1`,
    [scope.tenantId, scope.projectId],
  );
  const row = result.rows[0];
  return row === undefined ? null : { displayName: row.display_name, phone: row.phone };
}

export interface ProjectHomeProject {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly startDate: string;
  readonly endDate: string | null;
}

export interface ProjectHomeData {
  readonly project: ProjectHomeProject;
  readonly companyName: string;
  readonly profile: ProjectProfileRecord;
  readonly chief: ProjectHomeChief | null;
  readonly latestWeather: WeatherRecord | null;
  readonly todayWeather: WeatherRecord | null;
  readonly investment: {
    readonly buildingInvestment: string | null;
    readonly completedValue: string;
    readonly ratio: string | null;
    readonly payableAmount: string;
    readonly actualPaidAmount: string;
    readonly paymentGap: string;
    readonly paidRatio: string | null;
  };
  readonly progress: ConstructionProgress;
  readonly dailyWork: DailyWorkCounts;
  readonly photos: readonly ArchiveFileRecord[];
  readonly hazards: readonly HomeHazardItem[];
}

export interface ProjectHomeOptions {
  readonly reader: RecordReader;
  readonly now?: Date;
  /** 当前用户是否能看 internal 资料；与资料域统一判断一致。 */
  readonly canSeeInternal: ArchiveViewer;
}

/** 一次组装看板所需数据；全部查询都带租户与项目条件。 */
export async function getProjectHomeData(
  db: Db,
  scope: ProjectScope,
  options: ProjectHomeOptions,
): Promise<ProjectHomeData> {
  const today = localDateInUtc8(options.now ?? new Date());
  const profile = await findProjectProfile(db, scope);
  if (profile === null) {
    throw new DataError(DATA_ERROR_CODES.projectNotFound, '项目不存在');
  }
  const tenantScope: TenantScope = tenantScopeOf(scope);
  const [projectResult, latestWeather, todayWeather, paymentTotals, dailyWork, photos, hazards, chief] =
    await Promise.all([
      db.query<{
        id: string;
        name: string;
        status: string;
        start_date: string;
        end_date: string | null;
      }>(
        `SELECT id, name, status, start_date, end_date FROM projects
         WHERE tenant_id = $1 AND id = $2`,
        [tenantScope.tenantId, scope.projectId],
      ),
      findLatestWeather(db, scope),
      findWeatherByDate(db, scope, today),
      getProjectPaymentTotals(db, scope, options.reader),
      getDailyWorkCounts(db, scope, options.reader, options.canSeeInternal),
      listArchiveImageFiles(
        db,
        scope,
        {
          folderCode: HOME_PHOTO_FOLDER_CODE,
          extensions: HOME_PHOTO_EXTENSIONS,
          limit: HOME_PHOTO_LIMIT,
        },
        options.canSeeInternal,
      ),
      listHomeHazards(db, scope),
      findProjectChief(db, scope),
    ]);
  const project = projectResult.rows[0];
  if (project === undefined) {
    throw new DataError(DATA_ERROR_CODES.projectNotFound, '项目不存在');
  }
  const dates = constructionDates(project.start_date, project.end_date, profile.startTime, profile.endTime);
  return {
    project: {
      id: project.id,
      name: project.name,
      status: project.status,
      ...dates,
    },
    companyName: profile.supervisionUnit,
    profile,
    chief,
    latestWeather,
    todayWeather,
    investment: {
      buildingInvestment: profile.buildingInstallationInvestment,
      completedValue: paymentTotals.approvedValue,
      ratio: computeInvestmentCompletionRatio(
        profile.buildingInstallationInvestment,
        paymentTotals.approvedValue,
      ),
      payableAmount: paymentTotals.payableAmount,
      actualPaidAmount: paymentTotals.actualPaidAmount,
      paymentGap: paymentTotals.paymentGap,
      paidRatio: computeInvestmentCompletionRatio(paymentTotals.payableAmount, paymentTotals.actualPaidAmount),
    },
    progress: computeConstructionProgress(dates.startDate, dates.endDate, today),
    dailyWork,
    photos,
    hazards,
  };
}
