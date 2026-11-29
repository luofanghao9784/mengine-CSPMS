import { randomUUID } from 'node:crypto';

import type { TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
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
}

/** 新建项目状态固定为 `pending_approval`（F-16b 负责状态流转）。 */
export async function createProject(
  db: Db,
  scope: TenantScope,
  input: CreateProjectInput,
): Promise<ProjectRecord> {
  const result = await db.query<ProjectRow>(
    `INSERT INTO projects (tenant_id, code, name, status, start_date, end_date)
     VALUES ($1, $2, $3, 'pending_approval', $4, $5)
     RETURNING id, tenant_id, code, name, status, start_date, end_date, created_at, updated_at`,
    [scope.tenantId, input.code, input.name, input.startDate, input.endDate ?? null],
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
  /** 施工人数待施工人员模块接入，当前固定为 0。 */
  readonly workerCount: number;
  readonly chiefSupervisor: ChiefSupervisorSummary | null;
}

export interface ProjectListPage {
  readonly items: readonly ProjectListItem[];
  readonly total: number;
}

interface ProjectListRow extends ProjectRow {
  member_count: number;
  chief_member_id: string | null;
  chief_display_name: string | null;
}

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
    workerCount: 0,
    chiefSupervisor:
      row.chief_member_id === null || row.chief_display_name === null
        ? null
        : { memberId: row.chief_member_id, displayName: row.chief_display_name },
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
            COALESCE(mc.member_count, 0)::int AS member_count,
            chief.tenant_member_id AS chief_member_id,
            chief_user.display_name AS chief_display_name
     FROM projects p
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
       SELECT pm.tenant_member_id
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
       LIMIT 1
     ) chief ON TRUE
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

/** 公司首页项目总览固定的「待接入」指标键；顺序即前端展示顺序。 */
export const OVERVIEW_PENDING_METRIC_KEYS = [
  'siteLocation',
  'supervisionLog',
  'safetyLog',
  'hazardousWorks',
  'eventHandling',
  'investmentProgress',
  'contractAmount',
  'constructionProgress',
  'feeProgress',
  'workerCount',
] as const;

export type OverviewPendingMetricKey = (typeof OVERVIEW_PENDING_METRIC_KEYS)[number];

/** 无数据来源的指标一律返回 null，不以 0 或假数字代替。 */
export type OverviewPendingMetrics = Readonly<Record<OverviewPendingMetricKey, null>>;

const OVERVIEW_PENDING_METRICS: OverviewPendingMetrics = {
  siteLocation: null,
  supervisionLog: null,
  safetyLog: null,
  hazardousWorks: null,
  eventHandling: null,
  investmentProgress: null,
  contractAmount: null,
  constructionProgress: null,
  feeProgress: null,
  workerCount: null,
};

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
  /** 前端据此渲染「待接入」，与下方各 null 字段一一对应。 */
  readonly pendingMetrics: readonly OverviewPendingMetricKey[];
} & OverviewPendingMetrics;

export interface CompanyOverviewCounts {
  readonly negotiating: number;
  readonly inProgress: number;
  readonly closing: number;
  readonly total: number;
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
  readonly projects: readonly CompanyOverviewProject[];
  /** 当前筛选条件下的项目总数（分页用）。 */
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

const OVERVIEW_TIMEZONE_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const OVERVIEW_VISIBLE_WHERE = `
  WHERE p.tenant_id = $1
    AND p.status IN ('negotiating', 'in_progress', 'closing')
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

/**
 * UTC+8 自然日差：未开始（含开始日在今天之后）为 0。
 * 用 UTC 零点表示两个日历日再相减，避免运行进程所在时区影响结果。
 */
export function daysSinceStart(startDate: string, now: Date = new Date()): number {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  if (!Number.isFinite(start)) {
    return 0;
  }
  const todayKey = new Date(now.getTime() + OVERVIEW_TIMEZONE_OFFSET_MS)
    .toISOString()
    .slice(0, 10);
  const today = Date.parse(`${todayKey}T00:00:00Z`);
  return Math.max(0, Math.floor((today - start) / DAY_MS));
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
}

function toCompanyOverviewProject(
  row: OverviewProjectRow,
  now: Date,
): CompanyOverviewProject {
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
    pendingMetrics: OVERVIEW_PENDING_METRIC_KEYS,
    ...OVERVIEW_PENDING_METRICS,
  };
}

/**
 * 公司首页项目总览：只读聚合本公司商议中 / 进行中 / 结束申请中三类项目。
 *
 * 固定四次查询（租户、计数、当页项目、筛选总数），不随页大小产生 N+1：
 * 计数始终统计全部可见的三态项目，不受名称与状态筛选影响。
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

  const offset = (query.page - 1) * query.pageSize;
  const itemsResult = await db.query<OverviewProjectRow>(
    `SELECT p.id, p.tenant_id, p.code, p.name, p.status, p.start_date, p.end_date,
            p.created_at, p.updated_at,
            COALESCE(mc.member_count, 0)::int AS member_count,
            chief.member_id AS chief_member_id,
            chief.display_name AS chief_display_name,
            COALESCE(parties.party_count, 0)::int AS party_count,
            positions.positions
     FROM projects p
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
       WHERE pp.tenant_id = p.tenant_id AND pp.project_id = p.id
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

  return {
    tenant,
    counts,
    projects: itemsResult.rows.map((row) => toCompanyOverviewProject(row, now)),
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
}

export interface UpdateProjectWithChiefInput {
  readonly projectId: string;
  readonly name?: string;
  readonly startDate?: string;
  /** `undefined` 表示不变；`null` 表示清空结束日期。 */
  readonly endDate?: string | null;
  /** `undefined` 表示不变；`null` 表示移除当前总监。 */
  readonly chiefMemberId?: string | null;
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

    const updated = await tx.query<ProjectRow>(
      `UPDATE projects
       SET name = $3, start_date = $4, end_date = $5
       WHERE tenant_id = $1 AND id = $2
       RETURNING id, tenant_id, code, name, status, start_date, end_date, created_at, updated_at`,
      [scope.tenantId, input.projectId, nextName, nextStart, nextEnd],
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
