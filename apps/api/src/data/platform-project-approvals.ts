import type { Db } from './db.ts';
import type { PlatformAdminScope } from './platform-scope.ts';
import type { ProjectStatusActorScope } from './project-status.ts';
import type { ProjectStatus } from './types.ts';

/** 平台审批队列：待审批 / 商议中 / 结束申请。 */
export const PLATFORM_APPROVAL_QUEUES = ['new', 'price', 'close'] as const;

export type PlatformApprovalQueue = (typeof PLATFORM_APPROVAL_QUEUES)[number];

/** 队列 → 项目当前状态（立达 apply_status 0/1/3 对齐，见规格 §6.4～§6.6）。 */
export const PLATFORM_QUEUE_STATUS: Readonly<Record<PlatformApprovalQueue, ProjectStatus>> = {
  new: 'pending_approval',
  price: 'negotiating',
  close: 'closing',
};

/** 平台状态文案：立达 §6.10 用「结束申请」，没有「中」字。 */
export const PLATFORM_PROJECT_STATUS_LABELS: Readonly<Record<ProjectStatus, string>> = {
  pending_approval: '待审批',
  negotiating: '商议中',
  in_progress: '进行中',
  closing: '结束申请',
  closed: '已结束',
};

export interface PlatformProjectListQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly status?: ProjectStatus;
}

export interface PlatformProjectListItem {
  readonly id: string;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly code: string;
  readonly name: string;
  readonly status: ProjectStatus;
  readonly startDate: string;
  readonly endDate: string | null;
  readonly createdAt: Date;
  /** 当前费用（立达 cost）；公司侧录入口接入前为 null。 */
  readonly cost: string | null;
  /** 申请费用（立达 apply_cost）；公司侧录入口接入前为 null。 */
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
}

interface PlatformProjectRow {
  id: string;
  tenant_id: string;
  tenant_name: string;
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

interface PlatformProjectEventRow {
  id: string;
  from_status: ProjectStatus;
  to_status: ProjectStatus;
  actor_name: string | null;
  actor_scope: ProjectStatusActorScope;
  reason: string | null;
  at: Date;
}

/** 列表与详情共用的项目字段：跨全部租户，不做公司范围过滤（平台管理员专用）。 */
const PROJECT_SELECT = `
  SELECT p.id,
         p.tenant_id,
         t.name AS tenant_name,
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
  const status = query.status ?? null;
  const offset = (query.page - 1) * query.pageSize;

  const itemsResult = await db.query<PlatformProjectRow>(
    `${PROJECT_SELECT}
     WHERE ($1::text IS NULL OR p.status = $1)
     ORDER BY p.created_at DESC, p.id DESC
     LIMIT $2 OFFSET $3`,
    [status, query.pageSize, offset],
  );
  const totalResult = await db.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM projects p WHERE ($1::text IS NULL OR p.status = $1)`,
    [status],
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

  const eventResult = await db.query<PlatformProjectEventRow>(
    `SELECT e.id,
            e.from_status,
            e.to_status,
            COALESCE(platform_user.display_name, member_user.display_name) AS actor_name,
            e.actor_scope,
            e.reason,
            e.at
     FROM project_status_events e
     LEFT JOIN users platform_user ON platform_user.id = e.actor_user_id
     LEFT JOIN tenant_members tm
       ON tm.tenant_id = e.tenant_id AND tm.id = e.actor_member_id
     LEFT JOIN users member_user ON member_user.id = tm.user_id
     WHERE e.tenant_id = $1 AND e.project_id = $2
     ORDER BY e.at, e.id`,
    [row.tenant_id, projectId],
  );

  return {
    ...toListItem(row),
    events: eventResult.rows.map((event) => ({
      id: event.id,
      fromStatus: event.from_status,
      toStatus: event.to_status,
      actorName: event.actor_name,
      actorScope: event.actor_scope,
      reason: event.reason,
      at: event.at,
    })),
  };
}