import { randomUUID } from 'node:crypto';

import type { TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import {
  computeConstructionProgress,
  computeInvestmentCompletionRatio,
  getProjectApprovedValues,
  localDateInUtc8,
} from './project-home.ts';
import type { ProjectPosition, ProjectRecord, ProjectStatus } from './types.ts';

interface ProjectRow {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
  status: ProjectStatus;
  start_date: string;
  end_date: string | null;
  created_at: Date;
  updated_at: Date;
}

/**
 * 使用费用上限：`projects.cost` 列为 NUMERIC(12,2)，最大 9,999,999,999.99 元，
 * 换算为整数分是 999,999,999,999（仍在 JS 安全整数范围内）。
 */
export const PROJECT_COST_MAX_CENTS = 999_999_999_999;

/** 整数分 → 元（两位小数）字符串；纯字符串拼接，不经过浮点运算。 */
export function projectCostCentsToNumeric(cents: number): string {
  const text = String(cents).padStart(3, '0');
  return `${text.slice(0, -2)}.${text.slice(-2)}`;
}

/** NUMERIC(12,2) 的文本（元）→ 整数分；纯字符串解析，不经过浮点运算。 */
export function projectCostNumericToCents(value: string | null): number | null {
  if (value === null) return null;
  const [wholePart = '', fractionPart = ''] = value.split('.');
  const whole = wholePart.replace(/^0+(?=\d)/u, '') || '0';
  const fraction = fractionPart.padEnd(2, '0').slice(0, 2);
  return Number(`${whole}${fraction}`);
}

/**
 * 监理费进度款上限：`projects.supervision_fee_progress` 列为 NUMERIC(14,2)，
 * 精度 14、标度 2，即最多 12 位整数 + 2 位小数，最大 999999999999.99 元。
 */
export const SUPERVISION_FEE_PROGRESS_MAX = '999999999999.99';

const SUPERVISION_FEE_PROGRESS_PATTERN = /^(\d+)(?:\.(\d{1,2}))?$/u;
const [SUPERVISION_FEE_PROGRESS_MAX_WHOLE = '', SUPERVISION_FEE_PROGRESS_MAX_FRACTION = ''] =
  SUPERVISION_FEE_PROGRESS_MAX.split('.');

export type SupervisionFeeProgressParseResult =
  | { readonly ok: true; readonly value: string | null }
  | { readonly ok: false };

const INVALID_SUPERVISION_FEE_PROGRESS: SupervisionFeeProgressParseResult = { ok: false };

/** 拆分十进制文本并去掉整数前导零；小数位补齐到 2 位（只补不截断，调用方已保证 <=2 位）。 */
function normalizeSupervisionFeeProgressParts(
  wholePart: string,
  fractionPart: string,
): { readonly whole: string; readonly fraction: string } {
  const stripped = wholePart.replace(/^0+(?=\d)/u, '');
  return {
    whole: stripped.length === 0 ? '0' : stripped,
    fraction: fractionPart.padEnd(2, '0'),
  };
}

/** 十进制文本 → 规范化两位小数字符串；仅用字符串比较上限，不经过浮点。 */
function parseSupervisionFeeProgressText(text: string): SupervisionFeeProgressParseResult {
  const match = SUPERVISION_FEE_PROGRESS_PATTERN.exec(text);
  if (match === null) return INVALID_SUPERVISION_FEE_PROGRESS;
  const { whole, fraction } = normalizeSupervisionFeeProgressParts(match[1] ?? '', match[2] ?? '');

  if (whole.length > SUPERVISION_FEE_PROGRESS_MAX_WHOLE.length) {
    return INVALID_SUPERVISION_FEE_PROGRESS;
  }
  if (whole.length === SUPERVISION_FEE_PROGRESS_MAX_WHOLE.length) {
    if (whole > SUPERVISION_FEE_PROGRESS_MAX_WHOLE) return INVALID_SUPERVISION_FEE_PROGRESS;
    if (
      whole === SUPERVISION_FEE_PROGRESS_MAX_WHOLE &&
      fraction > SUPERVISION_FEE_PROGRESS_MAX_FRACTION
    ) {
      return INVALID_SUPERVISION_FEE_PROGRESS;
    }
  }
  return { ok: true, value: `${whole}.${fraction}` };
}

/**
 * 解析监理费进度款输入（元）：字符串、JSON 数字或 null。
 *
 * - 只接受非负十进制、最多 2 位小数；`1e3`、`abc`、`.5`、`5.`、空串/空白、负数均非法。
 * - 上限按列定义 NUMERIC(14,2) 为 999999999999.99 元。
 * - `null` 表示清空；非法输入返回 `ok: false`，由路由统一回 400。
 * - 数字输入先转成十进制文本再校验；路由会在 JSON 解析阶段优先传入原始数字文本，
 *   以同时拒绝 `1e3` 这类指数写法并避免大数在 JS 数字上丢精度。
 */
export function parseSupervisionFeeProgress(value: unknown): SupervisionFeeProgressParseResult {
  if (value === null) return { ok: true, value: null };
  if (typeof value === 'string') return parseSupervisionFeeProgressText(value);
  if (typeof value === 'number') {
    // -0 在数值上等于 0，但作为输入仍按「负数写法」拒绝。
    if (!Number.isFinite(value) || Object.is(value, -0)) return INVALID_SUPERVISION_FEE_PROGRESS;
    return parseSupervisionFeeProgressText(value.toString());
  }
  return INVALID_SUPERVISION_FEE_PROGRESS;
}

function toProjectRecord(row: ProjectRow): ProjectRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    code: row.code,
    name: row.name,
    status: row.status,
    startDate: row.start_date,
    endDate: row.end_date,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface CreateProjectInput {
  readonly code: string;
  readonly name: string;
  readonly startDate: string;
  readonly endDate?: string | null;
  /** 使用费用（整数分）；未提供或 null 时库中为 NULL。 */
  readonly costCents?: number | null;
}

/** 新建项目状态固定为 `pending_approval`（F-16b 负责状态流转）。 */
export async function createProject(
  db: Db,
  scope: TenantScope,
  input: CreateProjectInput,
): Promise<ProjectRecord> {
  const result = await db.query<ProjectRow>(
    `INSERT INTO projects (tenant_id, code, name, status, start_date, end_date, cost)
     VALUES ($1, $2, $3, 'pending_approval', $4, $5, $6)
     RETURNING id, tenant_id, code, name, status, start_date, end_date, created_at, updated_at`,
    [
      scope.tenantId,
      input.code,
      input.name,
      input.startDate,
      input.endDate ?? null,
      input.costCents === undefined || input.costCents === null
        ? null
        : projectCostCentsToNumeric(input.costCents),
    ],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('创建项目失败：没有返回行');
  }
  return toProjectRecord(row);
}

/** 仅按项目 ID 查询；用于访问解析（租户从项目行推出，不信任调用方传入租户）。 */
export async function findProjectByIdGlobal(db: Db, projectId: string): Promise<ProjectRecord | null> {
  const result = await db.query<ProjectRow>(
    `SELECT id, tenant_id, code, name, status, start_date, end_date, created_at, updated_at
     FROM projects WHERE id = $1`,
    [projectId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toProjectRecord(row);
}

export async function findProjectById(
  db: Db,
  scope: TenantScope,
  projectId: string,
): Promise<ProjectRecord | null> {
  const result = await db.query<ProjectRow>(
    `SELECT id, tenant_id, code, name, status, start_date, end_date, created_at, updated_at
     FROM projects WHERE tenant_id = $1 AND id = $2`,
    [scope.tenantId, projectId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toProjectRecord(row);
}

export async function listProjectsForTenant(
  db: Db,
  scope: TenantScope,
): Promise<readonly ProjectRecord[]> {
  const result = await db.query<ProjectRow>(
    `SELECT id, tenant_id, code, name, status, start_date, end_date, created_at, updated_at
     FROM projects WHERE tenant_id = $1 ORDER BY created_at`,
    [scope.tenantId],
  );
  return result.rows.map(toProjectRecord);
}

/** 列出用户作为活跃项目成员可访问的项目（不含公司管理员旁路）。 */
export async function listProjectsForMember(
  db: Db,
  scope: TenantScope,
  userId: string,
): Promise<readonly ProjectRecord[]> {
  const result = await db.query<ProjectRow>(
    `SELECT DISTINCT p.id, p.tenant_id, p.code, p.name, p.status, p.start_date, p.end_date,
            p.created_at, p.updated_at
     FROM projects p
     INNER JOIN project_members pm ON pm.tenant_id = p.tenant_id AND pm.project_id = p.id
     INNER JOIN tenant_members tm ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
     WHERE p.tenant_id = $1 AND tm.user_id = $2 AND pm.is_active = TRUE AND tm.is_active = TRUE
     ORDER BY p.created_at`,
    [scope.tenantId, userId],
  );
  return result.rows.map(toProjectRecord);
}
export interface ProjectListQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly name?: string;
  readonly status?: ProjectStatus;
}

export interface ProjectListVisibility {
  readonly userId: string;
  readonly kind: 'staff' | 'external';
  readonly roleCode: string | null;
}

/** 与 `listVisibleProjects` 相同的角色判断：仅公司管理员的在职内部员工可见全部项目。 */
function isCompanyAdminVisibility(visibility: ProjectListVisibility): boolean {
  return visibility.kind === 'staff' && visibility.roleCode === 'company_admin';
}

export interface ChiefSupervisorSummary {
  readonly memberId: string;
  readonly displayName: string;
}

export interface ProjectListItem extends ProjectRecord {
  readonly memberCount: number;
  /** 施工人数：该项目在 construction_workers 的行数（按租户+项目统计）。 */
  readonly workerCount: number;
  readonly chiefSupervisor: ChiefSupervisorSummary | null;
  /** F-96e：是否已有电子章；不返回存储键、大小、类型。 */
  readonly hasSeal: boolean;
}

/** 项目详情中的在职成员；以 `project_members` 为准，成员、账号均在职才返回。 */
export interface ProjectMemberSummary {
  /** 项目成员记录 ID（`project_members.id`）。 */
  readonly id: string;
  /** 公司成员 ID（`tenant_members.id`），与列表的总监 `memberId` 同口径。 */
  readonly memberId: string;
  readonly displayName: string;
  readonly position: ProjectPosition;
}

/** 公司项目详情：列表字段 + 在职成员只读列表；费用仅对持有管理权限的请求者返回。 */
export interface ProjectDetail extends ProjectListItem {
  readonly members: readonly ProjectMemberSummary[];
  /** 使用费用（整数分，未填为 null）；仅 `company.project.manage` 持有者返回该键。 */
  readonly cost?: number | null;
}

export interface ProjectListPage {
  readonly items: readonly ProjectListItem[];
  readonly total: number;
}

interface ProjectListRow extends ProjectRow {
  member_count: number;
  worker_count: number;
  chief_member_id: string | null;
  chief_display_name: string | null;
  has_seal: boolean;
}

/** 在职项目成员条件：项目成员、公司成员、账号三者均在职；列表与详情共用同一口径。 */
const ACTIVE_PROJECT_MEMBER_WHERE = `
        pm.tenant_id = p.tenant_id
          AND pm.project_id = p.id
          AND pm.is_active = TRUE
          AND tm.is_active = TRUE
          AND u.is_active = TRUE`;

/**
 * 项目可见条件（列表/详情/电子章共用）：公司管理员可见本公司全部项目；
 * 其余有查看权限的角色只能看到本人作为在职项目成员的项目。
 * 参数固定为 $3 = 是否公司管理员、$4 = 当前用户 ID，查询须使用 `p` 别名。
 */
const PROJECT_VISIBLE_TO_MEMBER = `
    (
      $3::boolean OR EXISTS (
        SELECT 1
        FROM project_members pm
        INNER JOIN tenant_members tm
          ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
        INNER JOIN users u ON u.id = tm.user_id
        WHERE ${ACTIVE_PROJECT_MEMBER_WHERE}
          AND tm.user_id = $4
      )
    )`;

const PROJECT_MEMBER_COUNT_LATERAL = `
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::int AS member_count
       FROM project_members pm
       INNER JOIN tenant_members tm
         ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
       INNER JOIN users u ON u.id = tm.user_id
       WHERE ${ACTIVE_PROJECT_MEMBER_WHERE}
     ) mc ON TRUE`;

const PROJECT_CHIEF_LATERAL = `
     LEFT JOIN LATERAL (
       SELECT pm.tenant_member_id
       FROM project_members pm
       INNER JOIN tenant_members tm
         ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
       INNER JOIN users u ON u.id = tm.user_id
       WHERE ${ACTIVE_PROJECT_MEMBER_WHERE}
         AND pm.position = 'chief_supervisor'
       ORDER BY pm.created_at, pm.id
       LIMIT 1
     ) chief ON TRUE`;

/** 施工人数：该项目在 construction_workers 的行数，按租户+项目统计，不按在场日期过滤。 */
const PROJECT_WORKER_COUNT_LATERAL = `
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::int AS worker_count
       FROM construction_workers w
       WHERE w.tenant_id = p.tenant_id AND w.project_id = p.id
     ) wc ON TRUE`;

const PROJECT_LIST_WHERE = `
  WHERE p.tenant_id = $1
    AND (
      $2::boolean OR EXISTS (
        SELECT 1
        FROM project_members pm
        INNER JOIN tenant_members tm
          ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
        INNER JOIN users u ON u.id = tm.user_id
        WHERE pm.tenant_id = p.tenant_id
          AND pm.project_id = p.id
          AND tm.user_id = $3
          AND pm.is_active = TRUE
          AND tm.is_active = TRUE
          AND u.is_active = TRUE
      )
    )
    AND ($4::text IS NULL OR p.name ILIKE '%' || $4 || '%' ESCAPE '\\')
    AND ($5::text IS NULL OR p.status = $5)
`;

/** 把用户输入中的 LIKE 通配符转义，名称筛选按字面量匹配。 */
function escapeLikePattern(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('%', '\\%')
    .replaceAll('_', '\\_');
}

function toProjectListItem(row: ProjectListRow): ProjectListItem {
  return {
    ...toProjectRecord(row),
    memberCount: row.member_count,
    workerCount: row.worker_count,
    chiefSupervisor:
      row.chief_member_id === null || row.chief_display_name === null
        ? null
        : { memberId: row.chief_member_id, displayName: row.chief_display_name },
    hasSeal: row.has_seal,
  };
}

/** 公司项目列表：名称模糊、状态筛选、分页，并按可见项目范围过滤。 */
export async function listProjectsPage(
  db: Db,
  scope: TenantScope,
  query: ProjectListQuery,
  visibility: ProjectListVisibility,
): Promise<ProjectListPage> {
  const name =
    query.name === undefined || query.name.length === 0 ? null : escapeLikePattern(query.name);
  const status = query.status ?? null;
  const filterParams = [
    scope.tenantId,
    isCompanyAdminVisibility(visibility),
    visibility.userId,
    name,
    status,
  ] as const;

  const offset = (query.page - 1) * query.pageSize;
  const itemsResult = await db.query<ProjectListRow>(
    `SELECT p.id, p.tenant_id, p.code, p.name, p.status, p.start_date, p.end_date,
            p.created_at, p.updated_at,
            (p.seal_storage_key IS NOT NULL) AS has_seal,
            COALESCE(mc.member_count, 0)::int AS member_count,
            COALESCE(wc.worker_count, 0)::int AS worker_count,
            chief.tenant_member_id AS chief_member_id,
            chief_user.display_name AS chief_display_name
     FROM projects p
     ${PROJECT_MEMBER_COUNT_LATERAL}
     ${PROJECT_CHIEF_LATERAL}
     ${PROJECT_WORKER_COUNT_LATERAL}
     LEFT JOIN tenant_members chief_member
       ON chief_member.tenant_id = p.tenant_id AND chief_member.id = chief.tenant_member_id
     LEFT JOIN users chief_user ON chief_user.id = chief_member.user_id
     ${PROJECT_LIST_WHERE}
     ORDER BY p.created_at, p.id
     LIMIT $6 OFFSET $7`,
    [...filterParams, query.pageSize, offset],
  );

  const totalResult = await db.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM projects p ${PROJECT_LIST_WHERE}`,
    [...filterParams],
  );

  return {
    items: itemsResult.rows.map(toProjectListItem),
    total: totalResult.rows[0]?.total ?? 0,
  };
}

interface ProjectDetailRow extends ProjectListRow {
  members: ProjectMemberSummary[] | null;
  cost: string | null;
}

function toProjectDetail(row: ProjectDetailRow, includeCost: boolean): ProjectDetail {
  const detail: ProjectDetail = {
    ...toProjectListItem(row),
    members: row.members ?? [],
  };
  return includeCost ? { ...detail, cost: projectCostNumericToCents(row.cost) } : detail;
}

/**
 * 公司项目详情：字段与列表同口径，另带在职成员只读列表。
 *
 * 可见范围与列表一致：公司管理员可见本公司全部项目；其余角色只能是项目在册成员，
 * 非在册项目与不存在、别家公司项目一律返回 null（路由按 404 处理，不泄露存在性）。
 * 使用费用（整数分）仅在 `includeCost` 为 true（路由按 `company.project.manage` 判断）时返回，
 * 其他请求者的响应不含 `cost` 键；电子章只返回布尔 `hasSeal`。
 */
export async function getProjectDetail(
  db: Db,
  scope: TenantScope,
  projectId: string,
  visibility: ProjectListVisibility,
  options: { readonly includeCost?: boolean } = {},
): Promise<ProjectDetail | null> {
  const result = await db.query<ProjectDetailRow>(
    `SELECT p.id, p.tenant_id, p.code, p.name, p.status, p.start_date, p.end_date,
            p.created_at, p.updated_at,
            p.cost::text AS cost,
            (p.seal_storage_key IS NOT NULL) AS has_seal,
            COALESCE(mc.member_count, 0)::int AS member_count,
            COALESCE(wc.worker_count, 0)::int AS worker_count,
            chief.tenant_member_id AS chief_member_id,
            chief_user.display_name AS chief_display_name,
            members.members
     FROM projects p
     ${PROJECT_MEMBER_COUNT_LATERAL}
     ${PROJECT_CHIEF_LATERAL}
     ${PROJECT_WORKER_COUNT_LATERAL}
     LEFT JOIN tenant_members chief_member
       ON chief_member.tenant_id = p.tenant_id AND chief_member.id = chief.tenant_member_id
     LEFT JOIN users chief_user ON chief_user.id = chief_member.user_id
     LEFT JOIN LATERAL (
       SELECT json_agg(
                json_build_object(
                  'id', pm.id,
                  'memberId', tm.id,
                  'displayName', u.display_name,
                  'position', pm.position
                )
                ORDER BY pm.created_at, pm.id
              ) AS members
       FROM project_members pm
       INNER JOIN tenant_members tm
         ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
       INNER JOIN users u ON u.id = tm.user_id
       WHERE ${ACTIVE_PROJECT_MEMBER_WHERE}
     ) members ON TRUE
     WHERE p.tenant_id = $1
       AND p.id = $2
       AND ${PROJECT_VISIBLE_TO_MEMBER}`,
    [scope.tenantId, projectId, isCompanyAdminVisibility(visibility), visibility.userId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toProjectDetail(row, options.includeCost === true);
}

/**
 * 项目是否对当前成员可见，与 `getProjectDetail` 使用同一条件。
 * 电子章读写在查章前先调用本函数：非在册、不存在、他公司一律按 404 处理，不泄露存在性。
 */
export async function isProjectVisible(
  db: Db,
  scope: TenantScope,
  projectId: string,
  visibility: ProjectListVisibility,
): Promise<boolean> {
  const result = await db.query<{ visible: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM projects p
       WHERE p.tenant_id = $1
         AND p.id = $2
         AND ${PROJECT_VISIBLE_TO_MEMBER}
     ) AS visible`,
    [scope.tenantId, projectId, isCompanyAdminVisibility(visibility), visibility.userId],
  );
  return result.rows[0]?.visible === true;
}

/**
 * 公司首页项目总览仍无数据来源的指标键；顺序即前端展示顺序。
 * 监理日志、安全日志没有对应模块，立达也没有「应填」规则，保持「待接入」；
 * 监理合同金额仍无字段/模块，保持「待接入」。
 * 监理费进度款已接入真实字段 `supervisionFeeProgress`，不再列入待接入键。
 * 危大工程、事件处理、施工人数已接入真实数据（F-82），不再列入待接入键。
 */
export const OVERVIEW_PENDING_METRIC_KEYS = [
  'supervisionLog',
  'safetyLog',
  'contractAmount',
] as const;

export type OverviewPendingMetricKey = (typeof OVERVIEW_PENDING_METRIC_KEYS)[number];

/** 无数据来源的指标一律返回 null，不以 0 或假数字代替。 */
export type OverviewPendingMetrics = Readonly<Record<OverviewPendingMetricKey, null>>;

const OVERVIEW_PENDING_METRICS: OverviewPendingMetrics = {
  supervisionLog: null,
  safetyLog: null,
  contractAmount: null,
};

/** 危大工程：项目下全部条目与进行中（立达 status=1）条目数。 */
export interface OverviewProjectHazards {
  readonly total: number;
  readonly active: number;
}

/** 事件处理：与事件列表「已处理」筛选同口径，status IN (1,2) 计已处理，0 计待办。 */
export interface OverviewProjectEvents {
  readonly handled: number;
  readonly pending: number;
}

/** 施工人数：今天在场人数 + 近 12 周在场人数（每 7 天一个点，最后一点为今天）。 */
export interface OverviewProjectWorkers {
  readonly count: number;
  readonly trend: readonly number[];
}

export interface OverviewProjectPosition {
  readonly position: ProjectPosition;
  readonly displayName: string;
}

export type CompanyOverviewProject = {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: ProjectStatus;
  readonly startDate: string;
  readonly endDate: string | null;
  /** 按 UTC+8 的自然日计算，未开始为 0。 */
  readonly daysSinceStart: number;
  readonly memberCount: number;
  readonly chiefSupervisor: ChiefSupervisorSummary | null;
  readonly positions: readonly OverviewProjectPosition[];
  readonly partyCount: number;
  /** 建设地点：工程概况 `construction_site`，空串按 null。 */
  readonly siteLocation: string | null;
  /** 建设进度比例，与项目首页 `computeConstructionProgress().ratio` 同口径。 */
  readonly constructionProgress: string | null;
  /** 投资完成比例，与项目首页 `computeInvestmentCompletionRatio` 同口径。 */
  readonly investmentProgress: string | null;
  /**
   * 监理费进度款（元，两位小数文本；未填为 null）。
   * 所有能看到该项目的公司账号都可见，写入仅持有 `company.project.manage` 的账号。
   */
  readonly supervisionFeeProgress: string | null;
  /** 危大工程条目数与在施数（真实数据，无记录时为 0）。 */
  readonly hazards: OverviewProjectHazards;
  /** 事件已处理 / 待办数（真实数据，无记录时为 0）。 */
  readonly events: OverviewProjectEvents;
  /** 施工人数与近 12 周趋势（真实数据，无记录时 count 为 0、趋势全 0）。 */
  readonly workers: OverviewProjectWorkers;
  /** 仍待接入的指标键；前端按具体字段渲染，不再显示「N 项指标」占位。 */
  readonly pendingMetrics: readonly OverviewPendingMetricKey[];
} & OverviewPendingMetrics;

export interface CompanyOverviewCounts {
  readonly negotiating: number;
  readonly inProgress: number;
  readonly closing: number;
  readonly total: number;
}

export interface CompanyOverviewTrendPoint extends CompanyOverviewCounts {
  readonly date: string;
}

export type CompanyOverviewTrendDelta = CompanyOverviewCounts;

export interface CompanyOverviewTrend {
  readonly points: readonly CompanyOverviewTrendPoint[];
  readonly delta: CompanyOverviewTrendDelta;
}

export interface CompanyOverviewQuery {
  readonly page: number;
  readonly pageSize: number;
  /** 项目名称筛选，按字面量匹配（`%`、`_` 不放宽匹配范围）。 */
  readonly q?: string;
  readonly status?: Extract<ProjectStatus, 'negotiating' | 'in_progress' | 'closing'>;
}

export interface CompanyOverviewResult {
  readonly tenant: { readonly id: string; readonly name: string };
  readonly counts: CompanyOverviewCounts;
  /** 近 3 个月趋势：12 个月度点，最后一点为今天。 */
  readonly trend: CompanyOverviewTrend;
  readonly projects: readonly CompanyOverviewProject[];
  /** 当前筛选条件下的项目总数（分页用）。 */
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 成员可见性条件（不含当前状态过滤）：本公司，且有全公司查看权或是项目在册成员。
 * 趋势按历史状态还原，必须包含现已结束的项目，因此不能带当前状态条件。
 */
const OVERVIEW_MEMBER_VISIBLE = `
  p.tenant_id = $1
    AND (
      $2::boolean OR EXISTS (
        SELECT 1
        FROM project_members pm
        INNER JOIN tenant_members tm
          ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
        INNER JOIN users u ON u.id = tm.user_id
        WHERE pm.tenant_id = p.tenant_id
          AND pm.project_id = p.id
          AND tm.user_id = $3
          AND pm.is_active = TRUE
          AND tm.is_active = TRUE
          AND u.is_active = TRUE
      )
    )
`;

/** 计数与列表：成员可见且当前处于三态。 */
const OVERVIEW_VISIBLE_WHERE = `
  WHERE ${OVERVIEW_MEMBER_VISIBLE}
    AND p.status IN ('negotiating', 'in_progress', 'closing')
`;

/**
 * UTC+8 自然日差：未开始（含开始日在今天之后）为 0。
 * 用 UTC 零点表示两个日历日再相减，避免运行进程所在时区影响结果。
 */
export function daysSinceStart(startDate: string, now: Date = new Date()): number {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  if (!Number.isFinite(start)) {
    return 0;
  }
  const todayKey = localDateInUtc8(now);
  const today = Date.parse(`${todayKey}T00:00:00Z`);
  return Math.max(0, Math.floor((today - start) / DAY_MS));
}

/** 在 `YYYY-MM-DD` 上加减自然日，按 UTC 零点计算，不受进程时区影响。 */
function shiftDateKey(dateKey: string, deltaDays: number): string {
  const base = Date.parse(`${dateKey}T00:00:00Z`);
  return new Date(base + deltaDays * DAY_MS).toISOString().slice(0, 10);
}

/**
 * 总览趋势的 12 个月度点：第 k 点 = 今天（UTC+8）往前 (11−k) 个月。
 * 日号沿用今天的日号；目标月没有这一天时取当月最后一天（如 3 月 31 日 → 2 月 28/29 日）。
 */
export function overviewTrendMonthDates(now: Date = new Date()): string[] {
  const todayKey = localDateInUtc8(now);
  const [yearText, monthText, dayText] = todayKey.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const dates: string[] = [];
  for (let index = 0; index < OVERVIEW_TREND_POINT_COUNT; index += 1) {
    const monthsBack = OVERVIEW_TREND_POINT_COUNT - 1 - index;
    const monthIndex = year * 12 + (month - 1) - monthsBack;
    const targetYear = Math.floor(monthIndex / 12);
    const targetMonth = (monthIndex % 12) + 1;
    // 下个月第 0 天 = 本月最后一天。
    const lastDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
    const targetDay = Math.min(day, lastDay);
    dates.push(
      `${String(targetYear).padStart(4, '0')}-${String(targetMonth).padStart(2, '0')}-${String(
        targetDay,
      ).padStart(2, '0')}`,
    );
  }
  return dates;
}

/** 施工人数近 12 周的点：第 k 点 = 今天（UTC+8）往前 (11−k)×7 天，最后一点是今天。 */
export function overviewWorkerTrendDates(now: Date = new Date()): string[] {
  const todayKey = localDateInUtc8(now);
  return Array.from({ length: OVERVIEW_WORKER_TREND_POINT_COUNT }, (_, index) =>
    shiftDateKey(todayKey, -(OVERVIEW_WORKER_TREND_POINT_COUNT - 1 - index) * 7),
  );
}

interface OverviewCountsRow {
  negotiating: number;
  in_progress: number;
  closing: number;
}

interface OverviewProjectRow extends ProjectRow {
  member_count: number;
  chief_member_id: string | null;
  chief_display_name: string | null;
  party_count: number;
  positions: OverviewProjectPosition[] | null;
  construction_site: string | null;
  building_installation_investment: string | null;
  supervision_fee_progress: string | null;
}

function toCompanyOverviewProject(
  row: OverviewProjectRow,
  now: Date,
  approvedValues: ReadonlyMap<string, string>,
  metrics: {
    readonly hazards: ReadonlyMap<string, OverviewProjectHazards>;
    readonly events: ReadonlyMap<string, OverviewProjectEvents>;
    readonly workers: ReadonlyMap<string, OverviewProjectWorkers>;
  },
): CompanyOverviewProject {
  const today = localDateInUtc8(now);
  const siteLocation =
    row.construction_site !== null && row.construction_site.trim().length > 0
      ? row.construction_site
      : null;
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    status: row.status,
    startDate: row.start_date,
    endDate: row.end_date,
    daysSinceStart: daysSinceStart(row.start_date, now),
    memberCount: row.member_count,
    chiefSupervisor:
      row.chief_member_id === null || row.chief_display_name === null
        ? null
        : { memberId: row.chief_member_id, displayName: row.chief_display_name },
    positions: row.positions ?? [],
    partyCount: row.party_count,
    siteLocation,
    constructionProgress: computeConstructionProgress(row.start_date, row.end_date, today).ratio,
    investmentProgress: computeInvestmentCompletionRatio(
      row.building_installation_investment,
      approvedValues.get(row.id) ?? '0.00',
    ),
    supervisionFeeProgress: row.supervision_fee_progress,
    hazards: metrics.hazards.get(row.id) ?? { total: 0, active: 0 },
    events: metrics.events.get(row.id) ?? { handled: 0, pending: 0 },
    workers: metrics.workers.get(row.id) ?? {
      count: 0,
      trend: Array.from({ length: OVERVIEW_WORKER_TREND_POINT_COUNT }, () => 0),
    },
    pendingMetrics: OVERVIEW_PENDING_METRIC_KEYS,
    ...OVERVIEW_PENDING_METRICS,
  };
}

/** 近 3 月趋势的固定形状：12 个月度点，最后一点是今天（UTC+8）。 */
export const OVERVIEW_TREND_POINT_COUNT = 12;
/** 施工人数趋势：12 个周点。 */
export const OVERVIEW_WORKER_TREND_POINT_COUNT = 12;

interface OverviewTrendRow {
  date: string;
  negotiating: number;
  in_progress: number;
  closing: number;
}

/**
 * 按状态事件还原每个抽样点的三态计数。
 *
 * 口径（真实数据，不估算）：
 * - 项目在时刻 T 的状态 = `at <= T` 的最后一条事件的 `to_status`；
 * - T 之前没有事件时，取 T 之后第一条事件的 `from_status`；
 * - 没有任何事件时取 `projects.status`；
 * - 项目 `created_at > T` 时在该点不计入；
 * - 候选项目为成员可见的全部项目（含现已结束的），只按各点还原出的状态计三态，
 *   否则近 3 月内已结束的项目会从历史点消失，导致历史偏低、增量偏高；
 * - T 取 Asia/Shanghai 当天的次日 00:00（即当地 24:00）。
 *
 * 一条 SQL 完成：抽样点用 `overviewTrendMonthDates` 算好后传入，可见性与计数/列表共用同一套条件。
 */
async function getOverviewTrend(
  db: Db,
  visibilityParams: readonly [string, boolean, string],
  now: Date,
): Promise<CompanyOverviewTrend> {
  const dates = overviewTrendMonthDates(now);
  const result = await db.query<OverviewTrendRow>(
    `WITH bounds AS (
       SELECT unnest($4::date[]) AS d
     ),
     visible AS (
       SELECT p.id, p.status, p.created_at
       FROM projects p
       WHERE ${OVERVIEW_MEMBER_VISIBLE}
     ),
     states AS (
       SELECT b.d, v.id,
              CASE
                WHEN v.created_at > ((b.d + 1)::timestamp AT TIME ZONE 'Asia/Shanghai') THEN NULL
                ELSE COALESCE(
                  (SELECT e.to_status
                   FROM project_status_events e
                   WHERE e.tenant_id = $1 AND e.project_id = v.id
                     AND e.at <= ((b.d + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')
                   ORDER BY e.at DESC, e.id DESC
                   LIMIT 1),
                  (SELECT e.from_status
                   FROM project_status_events e
                   WHERE e.tenant_id = $1 AND e.project_id = v.id
                     AND e.at > ((b.d + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')
                   ORDER BY e.at ASC, e.id ASC
                   LIMIT 1),
                  v.status
                )
              END AS status
       FROM bounds b
       CROSS JOIN visible v
     )
     SELECT to_char(b.d, 'YYYY-MM-DD') AS date,
            COUNT(*) FILTER (WHERE s.status = 'negotiating')::int AS negotiating,
            COUNT(*) FILTER (WHERE s.status = 'in_progress')::int AS in_progress,
            COUNT(*) FILTER (WHERE s.status = 'closing')::int AS closing
     FROM bounds b
     LEFT JOIN states s ON s.d = b.d
     GROUP BY b.d
     ORDER BY b.d`,
    [...visibilityParams, dates],
  );

  const points: CompanyOverviewTrendPoint[] = result.rows.map((row) => ({
    date: row.date,
    negotiating: row.negotiating,
    inProgress: row.in_progress,
    closing: row.closing,
    total: row.negotiating + row.in_progress + row.closing,
  }));
  // 「近 3 月」 = 第 12 点 − 第 9 点（即今天与 3 个月前同日的差）。
  const recent = points[points.length - 4];
  const last = points[points.length - 1];
  const delta: CompanyOverviewTrendDelta = {
    negotiating: (last?.negotiating ?? 0) - (recent?.negotiating ?? 0),
    inProgress: (last?.inProgress ?? 0) - (recent?.inProgress ?? 0),
    closing: (last?.closing ?? 0) - (recent?.closing ?? 0),
    total: (last?.total ?? 0) - (recent?.total ?? 0),
  };
  return { points, delta };
}

/** 当页项目的危大工程与事件统计：固定一条批量查询，不随页大小产生 N+1。 */
async function getOverviewLiveMetrics(
  db: Db,
  scope: TenantScope,
  projectIds: readonly string[],
): Promise<{
  hazards: Map<string, OverviewProjectHazards>;
  events: Map<string, OverviewProjectEvents>;
}> {
  const hazards = new Map<string, OverviewProjectHazards>();
  const events = new Map<string, OverviewProjectEvents>();
  if (projectIds.length === 0) return { hazards, events };

  const hazardRows = await db.query<{
    project_id: string;
    total: number;
    active: number;
  }>(
    `SELECT project_id,
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE status = 1)::int AS active
     FROM hazard_projects
     WHERE tenant_id = $1 AND project_id = ANY($2::uuid[])
     GROUP BY project_id`,
    [scope.tenantId, projectIds],
  );
  for (const row of hazardRows.rows) {
    hazards.set(row.project_id, { total: row.total, active: row.active });
  }

  const eventRows = await db.query<{
    project_id: string;
    handled: number;
    pending: number;
  }>(
    `SELECT project_id,
            COUNT(*) FILTER (WHERE status IN (1, 2))::int AS handled,
            COUNT(*) FILTER (WHERE status = 0)::int AS pending
     FROM project_events
     WHERE tenant_id = $1 AND project_id = ANY($2::uuid[])
     GROUP BY project_id`,
    [scope.tenantId, projectIds],
  );
  for (const row of eventRows.rows) {
    events.set(row.project_id, { handled: row.handled, pending: row.pending });
  }

  return { hazards, events };
}

/**
 * 当页项目的施工人数：今天在场人数 + 近 12 周趋势。
 *
 * 某日 D 在场 = `COALESCE(entry_time, created_at 的 UTC+8 日期) <= D`
 * 且 `screen_time IS NULL OR screen_time > D`（进场时间 / 出场时间）。
 * 一条查询取回全部 12 个周点，缺失点补 0，不随页大小产生 N+1。
 */
async function getOverviewWorkerMetrics(
  db: Db,
  scope: TenantScope,
  projectIds: readonly string[],
  now: Date,
): Promise<Map<string, OverviewProjectWorkers>> {
  const workerMetrics = new Map<string, OverviewProjectWorkers>();
  if (projectIds.length === 0) return workerMetrics;

  const dates = overviewWorkerTrendDates(now);
  const result = await db.query<{ project_id: string; date: string; count: number }>(
    `WITH bounds AS (
       SELECT unnest($3::date[]) AS d
     )
     SELECT w.project_id, to_char(b.d, 'YYYY-MM-DD') AS date, COUNT(*)::int AS count
     FROM construction_workers w
     CROSS JOIN bounds b
     WHERE w.tenant_id = $1
       AND w.project_id = ANY($2::uuid[])
       AND COALESCE(w.entry_time, (w.created_at AT TIME ZONE 'Asia/Shanghai')::date) <= b.d
       AND (w.screen_time IS NULL OR w.screen_time > b.d)
     GROUP BY w.project_id, b.d
     ORDER BY w.project_id, b.d`,
    [scope.tenantId, projectIds, dates],
  );

  const countsByProject = new Map<string, Map<string, number>>();
  for (const row of result.rows) {
    const byDate = countsByProject.get(row.project_id) ?? new Map<string, number>();
    byDate.set(row.date, row.count);
    countsByProject.set(row.project_id, byDate);
  }
  for (const projectId of projectIds) {
    const byDate = countsByProject.get(projectId);
    const trend = dates.map((date) => byDate?.get(date) ?? 0);
    workerMetrics.set(projectId, {
      count: trend[trend.length - 1] ?? 0,
      trend,
    });
  }
  return workerMetrics;
}

/**
 * 公司首页项目总览：只读聚合本公司商议中 / 进行中 / 结束申请中三类项目。
 *
 * 固定查询次数（租户、计数、趋势、当页项目、当页累计产值、当页危大/事件、当页施工人数、筛选总数），
 * 不随页大小产生 N+1：计数与趋势始终统计全部可见的三态项目，
 * 不受名称与状态筛选影响；危大/事件/施工人数只批量统计当页项目。
 */
export async function getCompanyOverview(
  db: Db,
  scope: TenantScope,
  query: CompanyOverviewQuery,
  visibility: ProjectListVisibility,
  now: Date = new Date(),
): Promise<CompanyOverviewResult> {
  const q =
    query.q === undefined || query.q.trim().length === 0
      ? null
      : escapeLikePattern(query.q.trim());
  const status = query.status ?? null;
  const visibilityParams = [
    scope.tenantId,
    isCompanyAdminVisibility(visibility),
    visibility.userId,
  ] as const;

  const tenantResult = await db.query<{ id: string; name: string }>(
    `SELECT id, name FROM tenants WHERE id = $1`,
    [scope.tenantId],
  );
  const tenant = tenantResult.rows[0];
  if (tenant === undefined) {
    throw new Error('租户不存在');
  }

  const countsResult = await db.query<OverviewCountsRow>(
    `SELECT
       COUNT(*) FILTER (WHERE p.status = 'negotiating')::int AS negotiating,
       COUNT(*) FILTER (WHERE p.status = 'in_progress')::int AS in_progress,
       COUNT(*) FILTER (WHERE p.status = 'closing')::int AS closing
     FROM projects p
     ${OVERVIEW_VISIBLE_WHERE}`,
    [...visibilityParams],
  );
  const countsRow = countsResult.rows[0] ?? { negotiating: 0, in_progress: 0, closing: 0 };
  const counts: CompanyOverviewCounts = {
    negotiating: countsRow.negotiating,
    inProgress: countsRow.in_progress,
    closing: countsRow.closing,
    total: countsRow.negotiating + countsRow.in_progress + countsRow.closing,
  };

  const trend = await getOverviewTrend(db, visibilityParams, now);

  const offset = (query.page - 1) * query.pageSize;
  const itemsResult = await db.query<OverviewProjectRow>(
    `SELECT p.id, p.tenant_id, p.code, p.name, p.status, p.start_date, p.end_date,
            p.created_at, p.updated_at,
            COALESCE(mc.member_count, 0)::int AS member_count,
            chief.member_id AS chief_member_id,
            chief.display_name AS chief_display_name,
            COALESCE(parties.party_count, 0)::int AS party_count,
            positions.positions,
            prof.construction_site,
            prof.building_installation_investment,
            p.supervision_fee_progress::text AS supervision_fee_progress
     FROM projects p
     LEFT JOIN project_profiles prof
       ON prof.tenant_id = p.tenant_id AND prof.project_id = p.id
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::int AS member_count
       FROM project_members pm
       INNER JOIN tenant_members tm
         ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
       INNER JOIN users u ON u.id = tm.user_id
       WHERE pm.tenant_id = p.tenant_id
         AND pm.project_id = p.id
         AND pm.is_active = TRUE
         AND tm.is_active = TRUE
         AND u.is_active = TRUE
     ) mc ON TRUE
     LEFT JOIN LATERAL (
       SELECT tm.id AS member_id, u.display_name
       FROM project_members pm
       INNER JOIN tenant_members tm
         ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
       INNER JOIN users u ON u.id = tm.user_id
       WHERE pm.tenant_id = p.tenant_id
         AND pm.project_id = p.id
         AND pm.position = 'chief_supervisor'
         AND pm.is_active = TRUE
         AND tm.is_active = TRUE
         AND u.is_active = TRUE
       ORDER BY pm.created_at, pm.id
       LIMIT 1
     ) chief ON TRUE
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::int AS party_count
       FROM project_parties pp
       INNER JOIN parties pa ON pp.tenant_id = pa.tenant_id AND pp.party_id = pa.id
       WHERE pp.tenant_id = p.tenant_id AND pp.project_id = p.id
         AND pa.deleted_at IS NULL
     ) parties ON TRUE
     LEFT JOIN LATERAL (
       SELECT json_agg(
                json_build_object('position', ranked.position, 'displayName', ranked.display_name)
                ORDER BY ranked.position_order, ranked.display_name, ranked.member_id
              ) AS positions
       FROM (
         SELECT pm.position, u.display_name, pm.tenant_member_id AS member_id,
                CASE pm.position
                  WHEN 'chief_supervisor' THEN 1
                  WHEN 'prof_supervisor' THEN 2
                  WHEN 'safety_supervisor' THEN 3
                  WHEN 'inspector' THEN 4
                  ELSE 5
                END AS position_order
         FROM project_members pm
         INNER JOIN tenant_members tm
           ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
         INNER JOIN users u ON u.id = tm.user_id
         WHERE pm.tenant_id = p.tenant_id
           AND pm.project_id = p.id
           AND pm.is_active = TRUE
           AND tm.is_active = TRUE
           AND u.is_active = TRUE
         ORDER BY position_order, u.display_name, pm.tenant_member_id
         LIMIT 8
       ) ranked
     ) positions ON TRUE
     ${OVERVIEW_VISIBLE_WHERE}
       AND ($4::text IS NULL OR p.name ILIKE '%' || $4 || '%' ESCAPE '\\')
       AND ($5::text IS NULL OR p.status = $5)
     ORDER BY p.created_at, p.id
     LIMIT $6 OFFSET $7`,
    [...visibilityParams, q, status, query.pageSize, offset],
  );

  const countResult = await db.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total
     FROM projects p
     ${OVERVIEW_VISIBLE_WHERE}
       AND ($4::text IS NULL OR p.name ILIKE '%' || $4 || '%' ESCAPE '\\')
       AND ($5::text IS NULL OR p.status = $5)`,
    [...visibilityParams, q, status],
  );

  const approvedValues = await getProjectApprovedValues(
    db,
    scope,
    itemsResult.rows.map((row) => row.id),
  );
  const projectIds = itemsResult.rows.map((row) => row.id);
  const liveMetrics = await getOverviewLiveMetrics(db, scope, projectIds);
  const workerMetrics = await getOverviewWorkerMetrics(db, scope, projectIds, now);

  return {
    tenant,
    counts,
    trend,
    projects: itemsResult.rows.map((row) =>
      toCompanyOverviewProject(row, now, approvedValues, {
        hazards: liveMetrics.hazards,
        events: liveMetrics.events,
        workers: workerMetrics,
      }),
    ),
    total: countResult.rows[0]?.total ?? 0,
    page: query.page,
    pageSize: query.pageSize,
  };
}

const PROJECT_CODE_SUFFIX_LENGTH = 8;
const PROJECT_CODE_TIMEZONE_OFFSET_MS = 8 * 60 * 60 * 1000;
const PROJECT_CODE_MAX_ATTEMPTS = 3;

/**
 * 项目编号规则：`PRJ-YYYYMMDD-8位随机大写十六进制`，日期按 UTC+8 取当天；
 * 租户内唯一由数据库约束兜底，冲突时由 `createProjectWithGeneratedCode` 有限次重试。
 */
export function generateProjectCode(now: Date = new Date()): string {
  const date = new Date(now.getTime() + PROJECT_CODE_TIMEZONE_OFFSET_MS)
    .toISOString()
    .slice(0, 10)
    .replaceAll('-', '');
  const suffix = randomUUID()
    .replaceAll('-', '')
    .slice(0, PROJECT_CODE_SUFFIX_LENGTH)
    .toUpperCase();
  return `PRJ-${date}-${suffix}`;
}

function isProjectCodeConflict(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  if (code !== '23505') return false;
  const constraint = (error as { constraint?: unknown }).constraint;
  return constraint === undefined || constraint === 'projects_tenant_code_key';
}

export interface CreateProjectWithChiefInput {
  readonly code: string;
  readonly name: string;
  readonly startDate: string;
  readonly endDate?: string | null;
  readonly chiefMemberId?: string | null;
  readonly costCents?: number | null;
}

export interface UpdateProjectWithChiefInput {
  readonly projectId: string;
  readonly name?: string;
  readonly startDate?: string;
  /** `undefined` 表示不变；`null` 表示清空结束日期。 */
  readonly endDate?: string | null;
  /** `undefined` 表示不变；`null` 表示移除当前总监。 */
  readonly chiefMemberId?: string | null;
  /** `undefined` 表示不变（不清零）；显式 `null` 才清空使用费用。 */
  readonly costCents?: number | null;
}

async function assertActiveStaffMember(
  db: Db,
  scope: TenantScope,
  memberId: string,
): Promise<void> {
  const member = await db.query<{ kind: 'staff' | 'external'; is_active: boolean }>(
    `SELECT kind, is_active FROM tenant_members
     WHERE tenant_id = $1 AND id = $2
     FOR SHARE`,
    [scope.tenantId, memberId],
  );
  const row = member.rows[0];
  if (row === undefined) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '公司成员不存在');
  }
  if (!row.is_active) {
    throw new DataError(DATA_ERROR_CODES.memberInactive, '公司成员已停用');
  }
  if (row.kind !== 'staff') {
    throw new DataError(DATA_ERROR_CODES.memberKindPositionMismatch, '总监必须是本公司内部员工');
  }
  const user = await db.query<{ is_active: boolean }>(
    `SELECT u.is_active
     FROM tenant_members tm
     INNER JOIN users u ON u.id = tm.user_id
     WHERE tm.tenant_id = $1 AND tm.id = $2`,
    [scope.tenantId, memberId],
  );
  if (user.rows[0]?.is_active !== true) {
    throw new DataError(DATA_ERROR_CODES.userInactive, '总监账号已停用');
  }
}

/** 项目一人一岗：同一成员在同一项目只能有一个在职岗位；切换岗位须先停用原岗位。 */
async function assertNoActiveOtherPosition(
  db: Db,
  scope: TenantScope,
  projectId: string,
  memberId: string,
): Promise<void> {
  const existing = await db.query<{ position: string; is_active: boolean }>(
    `SELECT position, is_active FROM project_members
     WHERE tenant_id = $1 AND project_id = $2 AND tenant_member_id = $3
     FOR UPDATE`,
    [scope.tenantId, projectId, memberId],
  );
  const row = existing.rows[0];
  if (row !== undefined && row.is_active && row.position !== 'chief_supervisor') {
    throw new DataError(
      DATA_ERROR_CODES.memberHasActiveProjectPosition,
      '该成员在本项目已有其他岗位，请先停用原岗位后再指定为总监',
    );
  }
}

/** 事务内设置总监：先停用旧总监，再写入岗位 `chief_supervisor`。 */
async function setChiefInTransaction(
  db: Db,
  scope: TenantScope,
  projectId: string,
  chiefMemberId: string | null,
): Promise<void> {
  if (chiefMemberId === null) {
    await db.query(
      `UPDATE project_members SET is_active = FALSE
       WHERE tenant_id = $1 AND project_id = $2
         AND position = 'chief_supervisor' AND is_active = TRUE`,
      [scope.tenantId, projectId],
    );
    return;
  }

  await assertActiveStaffMember(db, scope, chiefMemberId);
  await assertNoActiveOtherPosition(db, scope, projectId, chiefMemberId);

  const current = await db.query<{ tenant_member_id: string }>(
    `SELECT tenant_member_id FROM project_members
     WHERE tenant_id = $1 AND project_id = $2
       AND position = 'chief_supervisor' AND is_active = TRUE
     LIMIT 1`,
    [scope.tenantId, projectId],
  );
  if (current.rows[0]?.tenant_member_id === chiefMemberId) {
    return;
  }

  const role = await db.query<{ id: string }>(
    `SELECT id FROM roles WHERE code = 'chief' AND scope = 'project'`,
  );
  const chiefRoleId = role.rows[0]?.id;
  if (chiefRoleId === undefined) {
    throw new Error('项目总监角色不存在');
  }

  await db.query(
    `UPDATE project_members SET is_active = FALSE
     WHERE tenant_id = $1 AND project_id = $2
       AND position = 'chief_supervisor' AND is_active = TRUE`,
    [scope.tenantId, projectId],
  );
  await db.query(
    `INSERT INTO project_members (tenant_id, project_id, tenant_member_id, position, role_id, party_id, is_active)
     VALUES ($1, $2, $3, 'chief_supervisor', $4, NULL, TRUE)
     ON CONFLICT (project_id, tenant_member_id) DO UPDATE
     SET position = 'chief_supervisor',
         role_id = EXCLUDED.role_id,
         party_id = NULL,
         is_active = TRUE`,
    [scope.tenantId, projectId, chiefMemberId, chiefRoleId],
  );
}

/** 新建项目并在同一事务内指定总监；总监不合法时整体回滚。 */
export async function createProjectWithChief(
  db: Db,
  scope: TenantScope,
  input: CreateProjectWithChiefInput,
): Promise<ProjectRecord> {
  return db.transaction(async (tx) => {
    const project = await createProject(tx, scope, {
      code: input.code,
      name: input.name,
      startDate: input.startDate,
      endDate: input.endDate ?? null,
      costCents: input.costCents,
    });
    if (input.chiefMemberId !== undefined && input.chiefMemberId !== null) {
      await setChiefInTransaction(tx, scope, project.id, input.chiefMemberId);
    }
    return project;
  });
}

export interface CreateProjectWithGeneratedCodeInput {
  readonly name: string;
  readonly startDate: string;
  readonly endDate?: string | null;
  readonly chiefMemberId?: string | null;
  readonly costCents?: number | null;
}

/**
 * 生成项目编号并创建项目；编号与租户内已有项目冲突时有限次重试，
 * 仍冲突则返回 `DATA_PROJECT_CODE_CONFLICT`（路由转换为 409）。
 */
export async function createProjectWithGeneratedCode(
  db: Db,
  scope: TenantScope,
  input: CreateProjectWithGeneratedCodeInput,
  codeFactory: () => string = generateProjectCode,
): Promise<ProjectRecord> {
  for (let attempt = 1; attempt <= PROJECT_CODE_MAX_ATTEMPTS; attempt += 1) {
    try {
      return await createProjectWithChief(db, scope, {
        ...input,
        code: codeFactory(),
      });
    } catch (error) {
      if (!isProjectCodeConflict(error)) throw error;
    }
  }
  throw new DataError(DATA_ERROR_CODES.projectCodeConflict, '项目编号生成冲突，请重试');
}

/** 编辑项目基本信息与总监；已结束项目不可编辑。 */
export async function updateProjectWithChief(
  db: Db,
  scope: TenantScope,
  input: UpdateProjectWithChiefInput,
): Promise<ProjectRecord> {
  return db.transaction(async (tx) => {
    const locked = await tx.query<ProjectRow>(
      `SELECT id, tenant_id, code, name, status, start_date, end_date, created_at, updated_at
       FROM projects
       WHERE tenant_id = $1 AND id = $2
       FOR UPDATE`,
      [scope.tenantId, input.projectId],
    );
    const row = locked.rows[0];
    if (row === undefined) {
      throw new DataError(DATA_ERROR_CODES.projectNotFound, '项目不存在');
    }
    if (row.status === 'closed') {
      throw new DataError(DATA_ERROR_CODES.projectClosed, '已结束项目不可编辑');
    }

    const nextName = input.name ?? row.name;
    const nextStart = input.startDate ?? row.start_date;
    const nextEnd = input.endDate === undefined ? row.end_date : input.endDate;
    if (nextEnd !== null && nextEnd < nextStart) {
      throw new DataError(DATA_ERROR_CODES.invalidDateRange, '项目结束时间不能早于开始时间');
    }

    // PATCH 未带 cost 时用 CASE 保留库中原值；显式 null 才清空（有意不同于立达「省略即清零」）。
    const hasCost = input.costCents !== undefined;
    const nextCostNumeric =
      input.costCents === undefined || input.costCents === null
        ? null
        : projectCostCentsToNumeric(input.costCents);

    const updated = await tx.query<ProjectRow>(
      `UPDATE projects
       SET name = $3, start_date = $4, end_date = $5,
           cost = CASE WHEN $6::boolean THEN $7::numeric ELSE cost END
       WHERE tenant_id = $1 AND id = $2
       RETURNING id, tenant_id, code, name, status, start_date, end_date, created_at, updated_at`,
      [scope.tenantId, input.projectId, nextName, nextStart, nextEnd, hasCost, nextCostNumeric],
    );
    const updatedRow = updated.rows[0];
    if (updatedRow === undefined) {
      throw new DataError(DATA_ERROR_CODES.projectNotFound, '项目不存在');
    }

    if (input.chiefMemberId !== undefined) {
      await setChiefInTransaction(tx, scope, input.projectId, input.chiefMemberId);
    }
    return toProjectRecord(updatedRow);
  });
}

/**
 * 更新监理费进度款（元）。入参为已规范化、最多两位小数的十进制字符串，null 表示清空。
 *
 * 规则与 `updateProjectWithChief` 一致：项目不存在按 `DATA_PROJECT_NOT_FOUND`（路由 404），
 * 已结束项目不可编辑（`DATA_PROJECT_CLOSED`，路由 409）。写入参数化 SQL 并强转 `$3::numeric`，
 * 读取用 `supervision_fee_progress::text` 保留两位小数，全程不经过 JS 浮点换算。
 */
export async function updateSupervisionFeeProgress(
  db: Db,
  scope: TenantScope,
  projectId: string,
  value: string | null,
): Promise<string | null> {
  return db.transaction(async (tx) => {
    const locked = await tx.query<{ status: ProjectStatus }>(
      `SELECT status FROM projects
       WHERE tenant_id = $1 AND id = $2
       FOR UPDATE`,
      [scope.tenantId, projectId],
    );
    const row = locked.rows[0];
    if (row === undefined) {
      throw new DataError(DATA_ERROR_CODES.projectNotFound, '项目不存在');
    }
    if (row.status === 'closed') {
      throw new DataError(DATA_ERROR_CODES.projectClosed, '已结束项目不可编辑');
    }

    const updated = await tx.query<{ supervision_fee_progress: string | null }>(
      `UPDATE projects
       SET supervision_fee_progress = $3::numeric
       WHERE tenant_id = $1 AND id = $2
       RETURNING supervision_fee_progress::text AS supervision_fee_progress`,
      [scope.tenantId, projectId, value],
    );
    const updatedRow = updated.rows[0];
    if (updatedRow === undefined) {
      throw new DataError(DATA_ERROR_CODES.projectNotFound, '项目不存在');
    }
    return updatedRow.supervision_fee_progress;
  });
}
