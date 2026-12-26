import { CAN_SETTLE, projectFeeAccount, listFeeRecords, projectReviewEvents } from './project-fees.ts';
import type { Db } from './db.ts';
import type { PlatformAdminScope } from './platform-scope.ts';
import type { ProjectStatusActorScope } from './project-status.ts';
import type { ProjectStatus } from './types.ts';

/** 平台状态文案：立达 §6.10 用「结束申请」，没有「中」字。 */
export const PLATFORM_PROJECT_STATUS_LABELS: Readonly<Record<ProjectStatus, string>> = {
  in_progress: '进行中',
  closing: '结束申请',
  closed: '已结束',
};

export interface PlatformProjectListQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly status?: ProjectStatus;
  readonly q?: string;
  readonly tenantId?: string;
}

export interface PlatformProjectListItem {
  readonly id: string;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly tenantActive: boolean;
  readonly canSettle: boolean;
  readonly priceReviewRequired: boolean;
  readonly approvedCost: string | null;
  readonly feePerDay: string | null;
  readonly collectedFee: string | null;
  readonly reviewVersion: string;
  readonly code: string;
  readonly name: string;
  readonly status: ProjectStatus;
  readonly startDate: string;
  readonly endDate: string | null;
  readonly createdAt: Date;
  /** 公司项目当前使用费。 */
  readonly cost: string | null;
  /** 公司最后申请或回复的价格。 */
  readonly applyCost: string | null;
  /** 项目信息（立达 remark）。 */
  readonly applyRemark: string | null;
  /** 申请公司联系人：租户在职主管理员。 */
  readonly contactName: string | null;
  /** 联系电话原始值；由路由按项目公共脱敏函数处理后再出口。 */
  readonly contactPhone: string | null;
}

export interface PlatformProjectListPage {
  readonly items: readonly PlatformProjectListItem[];
  readonly total: number;
}

export interface PlatformProjectStatusEvent {
  readonly id: string;
  readonly fromStatus: ProjectStatus;
  readonly toStatus: ProjectStatus;
  readonly actorName: string | null;
  readonly actorScope: ProjectStatusActorScope;
  readonly reason: string | null;
  readonly at: Date;
}

export interface PlatformProjectDetail extends PlatformProjectListItem {
  /** 状态流转记录：平台审批与公司流转共用同一张事件表。 */
  readonly events: readonly PlatformProjectStatusEvent[];
  readonly account: Awaited<ReturnType<typeof projectFeeAccount>>;
  readonly fees: Awaited<ReturnType<typeof listFeeRecords>>;
}

interface PlatformProjectRow {
  id: string;
  tenant_id: string;
  tenant_name: string;
  tenant_active: boolean;
  can_settle: boolean;
  price_review_required: boolean;
  approved_cost: string | null;
  fee_per_day: string | null;
  collected_fee: string | null;
  review_version: string;
  code: string;
  name: string;
  status: ProjectStatus;
  start_date: string;
  end_date: string | null;
  created_at: Date;
  cost: string | null;
  apply_cost: string | null;
  apply_remark: string | null;
  contact_name: string | null;
  contact_phone: string | null;
}

/** 列表与详情共用的项目字段：跨全部租户，不做公司范围过滤（平台管理员专用）。 */
const PROJECT_SELECT = `
  SELECT p.id,
         p.tenant_id,
         t.name AS tenant_name, t.is_active AS tenant_active, (${CAN_SETTLE}) AS can_settle, p.review_version,
         p.price_review_required, p.approved_cost::text, p.fee_per_day::text, p.collected_fee::text,
         p.code,
         p.name,
         p.status,
         p.start_date,
         p.end_date,
         p.created_at,
         p.cost::text AS cost,
         p.apply_cost::text AS apply_cost,
         p.apply_remark,
         owner.display_name AS contact_name,
         owner.phone AS contact_phone
  FROM projects p
  INNER JOIN tenants t ON t.id = p.tenant_id
  LEFT JOIN LATERAL (
    SELECT u.display_name, u.phone
    FROM tenant_members tm
    INNER JOIN users u ON u.id = tm.user_id
    WHERE tm.tenant_id = p.tenant_id
      AND tm.is_owner = TRUE
      AND tm.is_active = TRUE
      AND u.is_active = TRUE
    ORDER BY tm.created_at, tm.id
    LIMIT 1
  ) owner ON TRUE
`;

function toListItem(row: PlatformProjectRow): PlatformProjectListItem {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    tenantName: row.tenant_name,
    tenantActive: row.tenant_active,
    canSettle: row.can_settle,
    reviewVersion: row.review_version,
    priceReviewRequired: row.price_review_required || row.approved_cost === null,
    approvedCost: row.approved_cost,
    feePerDay: row.fee_per_day,
    collectedFee: row.collected_fee,
    code: row.code,
    name: row.name,
    status: row.status,
    startDate: row.start_date,
    endDate: row.end_date,
    createdAt: row.created_at,
    cost: row.cost,
    applyCost: row.apply_cost,
    applyRemark: row.apply_remark,
    contactName: row.contact_name,
    contactPhone: row.contact_phone,
  };
}

/**
 * 全系统项目列表：平台视角跨全部租户，按状态筛选 + 分页。
 * 排序按创建时间倒序（立达排序规则未采集，记待核）。
 * `scope` 只用于声明调用方已复核平台管理员；跨租户查询本身不需要租户过滤。
 */
export async function listPlatformProjects(
  db: Db,
  _scope: PlatformAdminScope,
  query: PlatformProjectListQuery,
): Promise<PlatformProjectListPage> {
  const where = `WHERE ($1::text IS NULL OR p.status = $1)
     AND ($2::uuid IS NULL OR p.tenant_id = $2)
     AND ($3::text IS NULL OR strpos(lower(p.name),lower($3))>0 OR strpos(lower(p.code),lower($3))>0
          OR strpos(lower(t.name),lower($3))>0)`;
  const filters = [query.status ?? null, query.tenantId ?? null, query.q || null];
  const offset = (query.page - 1) * query.pageSize;

  const itemsResult = await db.query<PlatformProjectRow>(
    `${PROJECT_SELECT}
     ${where}
     ORDER BY p.created_at DESC, p.id DESC
     LIMIT $4 OFFSET $5`,
    [...filters, query.pageSize, offset],
  );
  const totalResult = await db.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM projects p JOIN tenants t ON t.id=p.tenant_id ${where}`,
    filters,
  );

  return {
    items: itemsResult.rows.map(toListItem),
    total: totalResult.rows[0]?.total ?? 0,
  };
}

/** 单一项目详情（只读）：项目字段 + 状态流转记录。 */
export async function findPlatformProjectDetail(
  db: Db,
  _scope: PlatformAdminScope,
  projectId: string,
): Promise<PlatformProjectDetail | null> {
  const projectResult = await db.query<PlatformProjectRow>(
    `${PROJECT_SELECT} WHERE p.id = $1`,
    [projectId],
  );
  const row = projectResult.rows[0];
  if (row === undefined) {
    return null;
  }

  return {
    ...toListItem(row),
    account: await projectFeeAccount(db, _scope, row),
    fees: await listFeeRecords(db, _scope, projectId),
    events: await projectReviewEvents(db, row.tenant_id, projectId),
  };
}
