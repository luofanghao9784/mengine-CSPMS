import { randomUUID } from 'node:crypto';

import type { TenantScope } from '../permissions/scope.ts';
import { archiveVisibilitySql } from './archive-files.ts';
import { WORKER_ON_SITE } from './construction-workers.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import {
  computeConstructionProgress,
  constructionDates,
  computeInvestmentCompletionRatio,
  getProjectApprovedValues,
  getSupervisionLogCounts,
  type SupervisionLogCounts,
  localDateInUtc8,
} from './project-home.ts';
import { addProjectStaffInTransaction, type AddProjectStaffInput, lockEditableProject } from './project-members.ts';
import { findActiveTenantMemberForUser } from './tenant-access.ts';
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

/** 新建项目直接使用数据库默认的进行中状态。 */
export async function createProject(
  db: Db,
  scope: TenantScope,
  input: CreateProjectInput,
): Promise<ProjectRecord> {
  const result = await db.query<ProjectRow>(
    `INSERT INTO projects (tenant_id, code, name, start_date, end_date, cost, apply_cost)
     VALUES ($1, $2, $3, $4, $5, $6, $6)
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
  /** 仅供服务端判断删除资格，不向公司返回平台收费明细。 */
  readonly hasBilling: boolean;
  readonly hasRetention: boolean;
  readonly memberCount: number;
  /** 施工人数：该项目在 construction_workers 的行数（按租户+项目统计）。 */
  readonly workerCount: number;
  readonly onSiteCount: number;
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
  on_site_count: number;
  chief_member_id: string | null;
  chief_display_name: string | null;
  has_seal: boolean;
  has_billing: boolean;
  has_retention: boolean;
}

// 只认最近一次结项后的最后一条保管或解除记录。项目重启不沿用旧约定。
export const ACTIVE_RETENTION_UNTIL = `CASE WHEN p.status='closed' THEN (
  SELECT CASE WHEN s.until_date >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date THEN s.until_date END
  FROM tenant_service_events s
  WHERE s.tenant_id=p.tenant_id AND s.project_id=p.id AND NOT EXISTS (
    SELECT 1 FROM project_status_events e WHERE e.tenant_id=p.tenant_id AND e.project_id=p.id
      AND e.to_status='closed' AND e.at>s.created_at
  )
  ORDER BY s.id DESC LIMIT 1
) END`;

const PROJECT_HAS_BILLING = `EXISTS (
  SELECT 1 FROM project_fee_records f
  WHERE f.tenant_id = p.tenant_id AND f.project_id = p.id AND f.kind IN ('billing', 'approved')
)`;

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
       SELECT COUNT(*)::int AS worker_count, COUNT(*) FILTER (WHERE ${WORKER_ON_SITE})::int AS on_site_count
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
    onSiteCount: row.on_site_count,
    chiefSupervisor:
      row.chief_member_id === null || row.chief_display_name === null
        ? null
        : { memberId: row.chief_member_id, displayName: row.chief_display_name },
    hasSeal: row.has_seal,
    hasBilling: row.has_billing,
    hasRetention: row.has_retention,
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
            ${PROJECT_HAS_BILLING} AS has_billing,
            ${ACTIVE_RETENTION_UNTIL} IS NOT NULL AS has_retention,
            COALESCE(mc.member_count, 0)::int AS member_count,
            COALESCE(wc.worker_count, 0)::int AS worker_count,
            COALESCE(wc.on_site_count, 0)::int AS on_site_count,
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
            ${PROJECT_HAS_BILLING} AS has_billing,
            ${ACTIVE_RETENTION_UNTIL} IS NOT NULL AS has_retention,
            COALESCE(mc.member_count, 0)::int AS member_count,
            COALESCE(wc.worker_count, 0)::int AS worker_count,
            COALESCE(wc.on_site_count, 0)::int AS on_site_count,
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

export const OVERVIEW_PENDING_METRIC_KEYS = [] as const;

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
  readonly recordCount?: number;
  readonly recordDays?: number;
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
  readonly contractAmount: string | null;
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
  readonly pendingMetrics: readonly string[];
  /** 项目全部有效每日记录，含已离场人员的历史记录。 */
  readonly recordTotal: number;
} & SupervisionLogCounts;

export interface CompanyOverviewCounts {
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
  readonly attention?: 'contract_missing' | 'progress_missing' | 'over_contract';
  readonly page: number;
  readonly pageSize: number;
  /** 项目名称筛选，按字面量匹配（`%`、`_` 不放宽匹配范围）。 */
  readonly q?: string;
  readonly status?: Extract<ProjectStatus, 'in_progress' | 'closing'>;
}

export interface CompanyOverviewSummary {
  readonly pairedCount: number;
  readonly pairedContract: string | null;
  readonly pairedProgress: string | null;
  readonly progressRate: string | null;
  readonly overCount: number;
  readonly contractTotal: string | null;
  readonly contractCount: number;
  readonly progressTotal: string | null;
  readonly progressCount: number;
  readonly staffCount: number;
  readonly onSiteCount: number;
  readonly supervisionLog: number;
  readonly safetyLog: number;
  readonly pendingEvents: number;
  readonly activeHazards: number;
}

export interface CompanyOverviewResult {
  readonly summary: CompanyOverviewSummary;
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

/** 计数与列表：成员可见且尚未结束。 */
const OVERVIEW_VISIBLE_WHERE = `
  WHERE ${OVERVIEW_MEMBER_VISIBLE}
    AND p.status IN ('in_progress', 'closing')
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
  in_progress: number;
  closing: number;
}

interface OverviewProjectRow extends ProjectRow {
  member_count: number;
  chief_member_id: string | null;
  chief_display_name: string | null;
  party_count: number;
  record_total: number;
  positions: OverviewProjectPosition[] | null;
  construction_site: string | null;
  provisional_sum: string | null;
  start_time: string | null;
  end_time: string | null;
  building_installation_investment: string | null;
  supervision_fee_progress: string | null;
}

function toCompanyOverviewProject(
  row: OverviewProjectRow,
  now: Date,
  approvedValues: ReadonlyMap<string, string>,
  metrics: {
    readonly logs: ReadonlyMap<string, SupervisionLogCounts>;
    readonly hazards: ReadonlyMap<string, OverviewProjectHazards>;
    readonly events: ReadonlyMap<string, OverviewProjectEvents>;
    readonly workers: ReadonlyMap<string, OverviewProjectWorkers>;
  },
): CompanyOverviewProject {
  const today = localDateInUtc8(now);
  const dates = constructionDates(row.start_date, row.end_date, row.start_time, row.end_time);
  const siteLocation =
    row.construction_site !== null && row.construction_site.trim().length > 0
      ? row.construction_site
      : null;
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    status: row.status,
    ...dates,
    daysSinceStart: daysSinceStart(dates.startDate, now),
    contractAmount: row.provisional_sum?.trim() || null,
    memberCount: row.member_count,
    chiefSupervisor:
      row.chief_member_id === null || row.chief_display_name === null
        ? null
        : { memberId: row.chief_member_id, displayName: row.chief_display_name },
    positions: row.positions ?? [],
    partyCount: row.party_count,
    recordTotal: row.record_total,
    siteLocation,
    constructionProgress: computeConstructionProgress(dates.startDate, dates.endDate, today).ratio,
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
    ...(metrics.logs.get(row.id) ?? { supervisionLog: 0, safetyLog: 0 }),
  };
}

/** 近 3 月趋势的固定形状：12 个月度点，最后一点是今天（UTC+8）。 */
export const OVERVIEW_TREND_POINT_COUNT = 12;
/** 施工人数趋势：12 个周点。 */
export const OVERVIEW_WORKER_TREND_POINT_COUNT = 12;

interface OverviewTrendRow {
  date: string;
  in_progress: number;
  closing: number;
}

/**
 * 按状态事件还原每个抽样点的未结束项目数。
 *
 * 口径（真实数据，不估算）：
 * - 项目在时刻 T 的状态 = `at <= T` 的最后一条事件的 `to_status`；
 * - T 之前没有事件时，取 T 之后第一条事件的 `from_status`；
 * - 没有任何事件时取 `projects.status`；
 * - 项目 `created_at > T` 时在该点不计入；
 * - 候选项目为成员可见的全部项目（含现已结束的），只统计各点尚未结束的项目，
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
                   FROM project_lifecycle_events e
                   WHERE e.tenant_id = $1 AND e.project_id = v.id
                     AND e.at <= ((b.d + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')
                   ORDER BY e.at DESC, e.id DESC
                   LIMIT 1),
                  (SELECT e.from_status
                   FROM project_lifecycle_events e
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
    inProgress: row.in_progress,
    closing: row.closing,
    total: row.in_progress + row.closing,
  }));
  // 「近 3 月」 = 第 12 点 − 第 9 点（即今天与 3 个月前同日的差）。
  const recent = points[points.length - 4];
  const last = points[points.length - 1];
  const delta: CompanyOverviewTrendDelta = {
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
     WHERE NOT ledger_void AND tenant_id = $1 AND project_id = ANY($2::uuid[])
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
     FROM (
       SELECT project_id, COALESCE(entry_time, (created_at AT TIME ZONE 'Asia/Shanghai')::date) AS entry_time,
              screen_time
       FROM construction_workers WHERE tenant_id = $1 AND project_id = ANY($2::uuid[])
       UNION ALL
       SELECT project_id, entered_on, left_on
       FROM worker_project_periods WHERE tenant_id = $1 AND project_id = ANY($2::uuid[])
     ) w
     CROSS JOIN bounds b
     WHERE w.entry_time <= b.d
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

const OVERVIEW_CONTRACT = `
  CASE WHEN trim(prof.provisional_sum) ~ '^0*[0-9]{1,12}([.][0-9]{1,2})?$'
       THEN trim(prof.provisional_sum)::numeric(14,2) END`;

function overviewFilters(scope: TenantScope, query: CompanyOverviewQuery, visibility: ProjectListVisibility) {
  const visibilityParams = [scope.tenantId, isCompanyAdminVisibility(visibility), visibility.userId] as const;
  const name = query.q?.trim();
  const filterParams = [...visibilityParams, name ? escapeLikePattern(name) : null, query.status ?? null];
  let filteredWhere = `${OVERVIEW_VISIBLE_WHERE}
       AND ($4::text IS NULL OR p.name ILIKE '%' || $4 || '%' ESCAPE '\\')
       AND ($5::text IS NULL OR p.status = $5)`;
  switch (query.attention) {
    case 'contract_missing':
      filteredWhere += ` AND (${OVERVIEW_CONTRACT}) IS NULL`;
      break;
    case 'progress_missing':
      filteredWhere += ' AND p.supervision_fee_progress IS NULL';
      break;
    case 'over_contract':
      filteredWhere += ` AND p.supervision_fee_progress > (${OVERVIEW_CONTRACT})`;
      break;
  }
  return { visibilityParams, filterParams, filteredWhere };
}

const OVERVIEW_STAFF_FROM = `
  FROM project_members pm
  JOIN tenant_members tm ON tm.tenant_id=pm.tenant_id AND tm.id=pm.tenant_member_id
  JOIN users u ON u.id=tm.user_id
  WHERE pm.tenant_id=$1 AND pm.project_id IN (SELECT id FROM visible)
    AND tm.kind='staff' AND tm.is_active AND tm.deleted_at IS NULL AND pm.is_active AND u.is_active`;

interface StaffPerformanceRow {
  memberId: string;
  displayName: string;
  projects: {
    projectId: string;
    name: string;
    position: ProjectPosition;
    daily: number;
    weekly: number;
    monthly: number;
    periodic: number;
    submitted: number;
    returned: number;
  }[];
}

/** 按人分页，再取该页人员在所有匹配项目中的工作量。未提交的草稿不计入。 */
export async function getCompanyStaffPerformance(
  db: Db,
  scope: TenantScope,
  query: CompanyOverviewQuery & { member?: string; from?: string; to?: string },
  visibility: ProjectListVisibility,
) {
  const { filterParams, filteredWhere } = overviewFilters(scope, query, visibility);
  const result = await db.query<{ total: number; items: StaffPerformanceRow[] }>(
    `WITH visible AS (
       SELECT p.id, p.name FROM projects p
       LEFT JOIN project_profiles prof ON prof.tenant_id = p.tenant_id AND prof.project_id = p.id
       ${filteredWhere}
     ), staff AS (
       SELECT tm.id AS member_id, u.id AS user_id, u.display_name, pm.project_id, pm.position
       ${OVERVIEW_STAFF_FROM}
         AND ($6::text IS NULL OR u.display_name ILIKE '%' || $6 || '%' ESCAPE '\\')
     ), people AS (
       SELECT DISTINCT member_id, display_name FROM staff
     ), paged AS (
       SELECT * FROM people ORDER BY display_name, member_id LIMIT $9 OFFSET $10
     ), assignments AS (
       SELECT s.* FROM staff s JOIN paged USING (member_id)
     ), work AS (
       SELECT a.member_id, a.project_id, 'daily' AS kind, d.status
       FROM assignments a JOIN daily_records d
         ON d.tenant_id=$1 AND d.project_id=a.project_id AND d.created_by_user_id=a.user_id
       WHERE d.status NOT IN ('draft','voided') AND ($7::date IS NULL OR d.record_date >= $7)
         AND ($8::date IS NULL OR d.record_date <= $8)
       UNION ALL
       SELECT a.member_id, a.project_id, 'weekly', w.status
       FROM assignments a JOIN weekly_reports w
         ON w.tenant_id=$1 AND w.project_id=a.project_id AND w.created_by_user_id=a.user_id
       WHERE w.status <> 'draft' AND ($7::date IS NULL OR w.period_end >= $7)
         AND ($8::date IS NULL OR w.period_start <= $8)
       UNION ALL
       SELECT a.member_id, a.project_id, CASE WHEN m.periodic_fields IS NULL THEN 'monthly' ELSE 'periodic' END, m.status
       FROM assignments a JOIN monthly_reports m
         ON m.tenant_id=$1 AND m.project_id=a.project_id AND m.created_by_user_id=a.user_id
       WHERE m.status <> 'draft' AND ($7::date IS NULL OR m.period_end >= $7)
         AND ($8::date IS NULL OR m.period_start <= $8)
     ), breakdown AS (
       SELECT a.member_id, a.project_id AS "projectId", v.name, a.position,
              count(*) FILTER (WHERE w.kind='daily')::int AS daily,
              count(*) FILTER (WHERE w.kind='weekly')::int AS weekly,
              count(*) FILTER (WHERE w.kind='monthly')::int AS monthly,
              count(*) FILTER (WHERE w.kind='periodic')::int AS periodic,
              count(*) FILTER (WHERE w.status='submitted')::int AS submitted,
              count(*) FILTER (WHERE w.status='returned')::int AS returned
       FROM assignments a JOIN visible v ON v.id = a.project_id
       LEFT JOIN work w USING (member_id, project_id)
       GROUP BY a.member_id, a.project_id, v.name, a.position
     ), details AS (
       SELECT p.member_id AS "memberId", p.display_name AS "displayName",
              jsonb_agg(to_jsonb(b) - 'member_id' ORDER BY b.name, b."projectId") AS projects
       FROM paged p JOIN breakdown b USING (member_id)
       GROUP BY p.member_id, p.display_name
     )
     SELECT (SELECT count(*)::int FROM people) AS total,
            coalesce(json_agg(details ORDER BY "displayName", "memberId"), '[]') AS items
     FROM details`,
    [...filterParams, query.member ? escapeLikePattern(query.member) : null,
      query.from ?? null, query.to ?? null, query.pageSize, (query.page - 1) * query.pageSize],
  );
  const row = result.rows[0];
  if (!row) throw new Error('人员履职查询未返回结果');
  return { ...row, page: query.page, pageSize: query.pageSize };
}

/** 由公司处理结束申请。 */
export async function getCompanyTasks(db: Db, scope: TenantScope, query: CompanyOverviewQuery) {
  const result = await db.query<{
    total: number;
    items: { id: string; name: string; code: string; status: 'closing' }[];
  }>(
    `WITH tasks AS (
       SELECT id, name, code, status, updated_at FROM projects
       WHERE tenant_id = $1 AND status = 'closing'
     ), paged AS (
       SELECT * FROM tasks ORDER BY updated_at, id LIMIT $2 OFFSET $3
     )
     SELECT (SELECT count(*)::int FROM tasks) AS total,
            coalesce(json_agg(json_build_object('id', id, 'name', name, 'code', code, 'status', status)
                              ORDER BY updated_at, id), '[]') AS items
     FROM paged`,
    [scope.tenantId, query.pageSize, (query.page - 1) * query.pageSize],
  );
  const row = result.rows[0];
  if (!row) throw new Error('公司待办查询未返回结果');
  return { ...row, page: query.page, pageSize: query.pageSize };
}

/**
 * 公司首页项目总览：只读聚合本公司进行中、结束申请中的项目。
 *
 * 固定查询次数（租户、计数、趋势、当页项目、当页累计产值、当页危大/事件、当页施工人数、筛选总数），
 * 不随页大小产生 N+1：计数与趋势始终统计全部可见且尚未结束的项目，
 * 不受名称与状态筛选影响；危大/事件/施工人数只批量统计当页项目。
 */
export async function getCompanyOverview(
  db: Db,
  scope: TenantScope,
  query: CompanyOverviewQuery,
  visibility: ProjectListVisibility & { canViewStaff?: boolean },
  now: Date = new Date(),
): Promise<CompanyOverviewResult> {
  const { visibilityParams, filterParams, filteredWhere } = overviewFilters(scope, query, visibility);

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
       COUNT(*) FILTER (WHERE p.status = 'in_progress')::int AS in_progress,
       COUNT(*) FILTER (WHERE p.status = 'closing')::int AS closing
     FROM projects p
     ${OVERVIEW_VISIBLE_WHERE}`,
    [...visibilityParams],
  );
  const countsRow = countsResult.rows[0] ?? { in_progress: 0, closing: 0 };
  const counts: CompanyOverviewCounts = {
    inProgress: countsRow.in_progress,
    closing: countsRow.closing,
    total: countsRow.in_progress + countsRow.closing,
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
            records.total AS record_total,
            positions.positions,
            prof.construction_site,
            prof.provisional_sum, prof.start_time, prof.end_time,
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
         AND tm.kind = 'staff' AND tm.deleted_at IS NULL AND tm.is_active = TRUE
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
         AND tm.kind = 'staff' AND tm.deleted_at IS NULL AND tm.is_active = TRUE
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
       SELECT COALESCE(sum(person.entries), 0)::int AS total,
              jsonb_object_agg(person.created_by_user_id, jsonb_build_object(
                'recordCount', person.entries, 'recordDays', person.days
              )) FILTER (WHERE $8::boolean AND person.created_by_user_id IS NOT NULL) AS by_person
       FROM (
         SELECT d.created_by_user_id, count(*) AS entries, count(DISTINCT d.record_date) AS days
         FROM daily_records d
         WHERE d.tenant_id = p.tenant_id AND d.project_id = p.id
           AND d.status NOT IN ('draft', 'voided')
         GROUP BY d.created_by_user_id
       ) person
     ) records ON TRUE
     LEFT JOIN LATERAL (
       SELECT json_agg(
                jsonb_build_object('position', ranked.position, 'displayName', ranked.display_name)
                || CASE WHEN $8::boolean THEN COALESCE(records.by_person -> ranked.user_id::text,
                     '{"recordCount":0,"recordDays":0}'::jsonb) ELSE '{}'::jsonb END
                ORDER BY ranked.position_order, ranked.display_name, ranked.member_id
              ) AS positions
       FROM (
         SELECT pm.position, u.id AS user_id, u.display_name, pm.tenant_member_id AS member_id,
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
           AND tm.kind = 'staff' AND tm.deleted_at IS NULL AND tm.is_active = TRUE
           AND u.is_active = TRUE
         ORDER BY position_order, u.display_name, pm.tenant_member_id
         LIMIT CASE WHEN $8::boolean THEN NULL ELSE 8 END
       ) ranked
     ) positions ON TRUE
     ${filteredWhere}
     ORDER BY p.created_at, p.id
     LIMIT $6 OFFSET $7`,
    [...filterParams, query.pageSize, offset, isCompanyAdminVisibility(visibility) && visibility.canViewStaff === true],
  );

  // 汇总先限定当前账号和筛选范围，跨页统计。历史概况可能含自由文本，不能强转或当作零。
  const logVisibility = archiveVisibilitySql('df', scope, '$7', visibility.kind === 'staff');
  const summaryResult = await db.query<CompanyOverviewSummary & { total: number }>(
    `WITH visible AS (
       SELECT p.id, p.supervision_fee_progress,
              ${OVERVIEW_CONTRACT} AS contract
       FROM projects p
       LEFT JOIN project_profiles prof ON prof.tenant_id=p.tenant_id AND prof.project_id=p.id
       ${filteredWhere}
     ), paired AS (
       SELECT count(*)::int AS n, sum(contract) AS contract, sum(supervision_fee_progress) AS progress
       FROM visible WHERE contract > 0 AND supervision_fee_progress IS NOT NULL
     ), logs AS (
       SELECT df.folder_code FROM document_files df
       WHERE df.tenant_id = $1 AND df.project_id IN (SELECT id FROM visible)
         AND df.scope_kind = 'project' AND df.folder_code IN ('f88', 'f89') AND ${logVisibility.sql}
     )
     SELECT count(*)::int AS total,
            (SELECT n FROM paired) AS "pairedCount",
            (SELECT contract::text FROM paired) AS "pairedContract",
            (SELECT progress::text FROM paired) AS "pairedProgress",
            (SELECT round(100 * progress / nullif(contract, 0), 2)::text FROM paired) AS "progressRate",
            count(*) FILTER (WHERE supervision_fee_progress > contract)::int AS "overCount",
            sum(contract)::text AS "contractTotal", count(contract)::int AS "contractCount",
            sum(supervision_fee_progress)::text AS "progressTotal",
            count(supervision_fee_progress)::int AS "progressCount",
            (SELECT count(DISTINCT pm.tenant_member_id)::int ${OVERVIEW_STAFF_FROM}) AS "staffCount",
            (SELECT count(*)::int FROM construction_workers w
             WHERE w.tenant_id=$1 AND w.project_id IN (SELECT id FROM visible)
             AND COALESCE(w.entry_time, (w.created_at AT TIME ZONE 'Asia/Shanghai')::date) <= $6::date
             AND (w.screen_time IS NULL OR w.screen_time > $6::date)) AS "onSiteCount",
            (SELECT count(*)::int FROM logs WHERE folder_code='f88') AS "supervisionLog",
            (SELECT count(*)::int FROM logs WHERE folder_code='f89') AS "safetyLog",
            (SELECT count(*)::int FROM project_events
             WHERE NOT ledger_void AND tenant_id=$1 AND project_id IN (SELECT id FROM visible) AND status=0) AS "pendingEvents",
            (SELECT count(*)::int FROM hazard_projects
             WHERE tenant_id=$1 AND project_id IN (SELECT id FROM visible) AND status=1) AS "activeHazards"
     FROM visible`,
    [...filterParams, localDateInUtc8(now), logVisibility.value],
  );
  const totals = summaryResult.rows[0];
  if (!totals) throw new Error('项目汇总查询未返回结果');
  const { total, ...summary } = totals;

  const approvedValues = await getProjectApprovedValues(
    db,
    scope,
    itemsResult.rows.map((row) => row.id),
  );
  const projectIds = itemsResult.rows.map((row) => row.id);
  const logs = await getSupervisionLogCounts(db, scope, projectIds, visibility.kind === 'staff');
  const liveMetrics = await getOverviewLiveMetrics(db, scope, projectIds);
  const workerMetrics = await getOverviewWorkerMetrics(db, scope, projectIds, now);

  return {
    tenant,
    counts,
    trend,
    projects: itemsResult.rows.map((row) =>
      toCompanyOverviewProject(row, now, approvedValues, {
        logs,
        hazards: liveMetrics.hazards,
        events: liveMetrics.events,
        workers: workerMetrics,
      }),
    ),
    total,
    summary,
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

export interface CreateProjectWithChiefInput extends CreateProjectInput {
  readonly actorUserId: string;
  readonly chiefMemberId?: string | null;
  readonly staff?: readonly AddProjectStaffInput[];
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

/** 新建项目、指定总监和配置普通人员在同一事务内完成。 */
export async function createProjectWithChief(
  db: Db,
  scope: TenantScope,
  input: CreateProjectWithChiefInput,
): Promise<ProjectRecord> {
  return db.transaction(async (tx) => {
    const actor = await findActiveTenantMemberForUser(tx, input.actorUserId, scope.tenantId);
    if (!actor || !isCompanyAdminVisibility(actor)) {
      throw new DataError(DATA_ERROR_CODES.permissionDenied, '仅公司管理员可新建项目');
    }
    const project = await createProject(tx, scope, input);
    if (input.chiefMemberId !== undefined && input.chiefMemberId !== null) {
      await setChiefInTransaction(tx, scope, project.id, input.chiefMemberId);
    }
    for (const member of input.staff ?? []) {
      try {
        await addProjectStaffInTransaction(tx, scope, project.id, member);
      } catch (error) {
        if (error instanceof DataError && (
          error.code === DATA_ERROR_CODES.memberNotFound ||
          error.code === DATA_ERROR_CODES.memberInactive ||
          error.code === DATA_ERROR_CODES.userNotFound ||
          error.code === DATA_ERROR_CODES.userInactive ||
          error.code === DATA_ERROR_CODES.memberKindPositionMismatch
        )) {
          throw new DataError(DATA_ERROR_CODES.staffInvalid, '普通人员必须是本公司在职内部员工');
        }
        throw error;
      }
    }
    return project;
  });
}

export type CreateProjectWithGeneratedCodeInput = Omit<CreateProjectWithChiefInput, 'code'>;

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
           price_review_required = price_review_required OR
             ($6::boolean AND cost IS DISTINCT FROM $7::numeric AND approved_cost IS NOT NULL),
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
    await lockEditableProject(tx, scope, projectId);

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


/** 公司总览与项目工程概况共用同一个合同金额。仅更新该列，不覆盖其他工程资料。 */
export async function updateContractAmount(
  db: Db, scope: TenantScope, projectId: string, amount: string | null, userId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockEditableProject(tx, scope, projectId);
    await tx.query(
      `INSERT INTO project_profiles (tenant_id, project_id, provisional_sum, updated_by_user_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, project_id) DO UPDATE SET
         provisional_sum=EXCLUDED.provisional_sum, updated_by_user_id=EXCLUDED.updated_by_user_id`,
      [scope.tenantId, projectId, amount, userId],
    );
  });
}
