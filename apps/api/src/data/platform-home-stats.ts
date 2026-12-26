import { SERVICE_DEADLINES } from './platform-service-deadlines.ts';
import { CAN_SETTLE } from './project-fees.ts';
import { AVAILABLE_MEMBER, CUSTOMER_ANALYSIS } from './platform-customer-activity.ts';
import { PENDING_ISSUES } from './platform-knowledge-files.ts';
/**
 * F-87 平台首页统计仓储（只读，不写任何业务数据）。
 *
 * 单位与未删除成员分别统计。用户总数按全局账号去重，可用人数校验完整的启用链。
 * 公司成员总数保留停用成员，可用人数排除停用公司、停用单位及不可用账号。
 * - 客户分布：第一期用「按公司用户数 TOP5」代替中国地图（PENDING-CONFIRM PC-19），
 *   不引入地图依赖，也不编造省份数据。
 * - 价格统计按最近核准使用费和平台登记的累计实收分别统计，未填保留空值。
 */

import type { ProjectStatus } from './types.ts';
import type { Db } from './db.ts';
import type { PlatformAdminScope } from './platform-scope.ts';

export interface PlatformAccountCounts {
  /** 四类单位之和。 */
  readonly total: number;
  readonly supervisionCompany: number;
  readonly ownerUnit: number;
  readonly contractorUnit: number;
  readonly authorityUnit: number;
}

export interface PlatformTenantUserCount {
  readonly tenantId: string;
  readonly name: string;
  /** 该公司成员账号数（含停用的成员与用户）。 */
  readonly userCount: number;
  readonly staffCount: number;
  readonly contactCount: number;
  /** 公司下实际可用的成员数。 */
  readonly activeUserCount: number;
}

export interface PlatformUserStats {
  readonly accountCounts: PlatformAccountCounts;
  readonly usage: {
    /** `users` 总数（含停用）。 */
    readonly totalUserCount: number;
    /** 可访问平台或至少一个启用公司的用户数。 */
    readonly activeUserCount: number;
    readonly byTenant: readonly PlatformTenantUserCount[];
  };
  /** 客户分布 TOP5：按公司用户数降序。 */
  readonly customerTop: readonly PlatformTenantUserCount[];
}

interface AccountCountsRow {
  supervision_company: number;
  owner_unit: number;
  contractor_unit: number;
  authority_unit: number;
}

interface TenantUserCountRow {
  tenant_id: string;
  name: string;
  user_count: number;
  staff_count: number;
  contact_count: number;
  active_user_count: number;
}

function toTenantUserCount(row: TenantUserCountRow): PlatformTenantUserCount {
  return {
    tenantId: row.tenant_id,
    name: row.name,
    userCount: row.user_count,
    staffCount: row.staff_count,
    contactCount: row.contact_count,
    activeUserCount: row.active_user_count,
  };
}

export const PLATFORM_CUSTOMER_TOP_LIMIT = 5;

/** 用户信息统计：公司账户、平台使用用户数、客户分布 TOP5。固定 3 条查询，无 N+1。 */
export async function getPlatformUserStats(
  db: Db,
  scope: PlatformAdminScope,
): Promise<PlatformUserStats> {
  // 跨租户只读统计不按租户过滤；范围参数用于声明调用来源，只能由路由复核平台标记后构造。
  void scope;
  const accountsResult = await db.query<AccountCountsRow>(
    `SELECT
       (SELECT COUNT(*)::int FROM tenants) AS supervision_company,
       (SELECT COUNT(*)::int FROM parties WHERE deleted_at IS NULL AND type = 'owner') AS owner_unit,
       (SELECT COUNT(*)::int FROM parties WHERE deleted_at IS NULL AND type = 'contractor') AS contractor_unit,
       (SELECT COUNT(*)::int FROM parties WHERE deleted_at IS NULL AND type = 'authority') AS authority_unit`,
  );
  const accountsRow = accountsResult.rows[0];
  if (accountsRow === undefined) {
    throw new Error('平台账户统计查询失败：没有返回行');
  }
  const accountCounts: PlatformAccountCounts = {
    total:
      accountsRow.supervision_company +
      accountsRow.owner_unit +
      accountsRow.contractor_unit +
      accountsRow.authority_unit,
    supervisionCompany: accountsRow.supervision_company,
    ownerUnit: accountsRow.owner_unit,
    contractorUnit: accountsRow.contractor_unit,
    authorityUnit: accountsRow.authority_unit,
  };

  const usersResult = await db.query<{ total_user_count: number; active_user_count: number }>(
    `SELECT COUNT(*)::int AS total_user_count,
            COUNT(*) FILTER (WHERE u.is_active AND (u.is_platform_admin OR EXISTS (
              SELECT 1 FROM tenant_members tm
              JOIN tenants t ON t.id = tm.tenant_id
              LEFT JOIN parties party ON party.tenant_id = t.id AND party.id = tm.party_id
              WHERE tm.user_id = u.id AND ${AVAILABLE_MEMBER}
            )))::int AS active_user_count
     FROM users u`,
  );
  const usersRow = usersResult.rows[0];
  if (usersRow === undefined) {
    throw new Error('平台用户统计查询失败：没有返回行');
  }

  const byTenantResult = await db.query<TenantUserCountRow>(
    `SELECT t.id AS tenant_id,
            t.name,
            COUNT(tm.id) FILTER (WHERE NOT u.is_platform_admin)::int AS user_count,
            COUNT(tm.id) FILTER (WHERE tm.kind='staff' AND NOT u.is_platform_admin)::int AS staff_count,
            COUNT(tm.id) FILTER (WHERE tm.kind='external' AND NOT u.is_platform_admin)::int AS contact_count,
            COUNT(tm.id) FILTER (WHERE NOT u.is_platform_admin AND u.is_active AND ${AVAILABLE_MEMBER})::int AS active_user_count
     FROM tenants t
     LEFT JOIN tenant_members tm ON tm.tenant_id = t.id AND tm.deleted_at IS NULL
     LEFT JOIN parties party ON party.tenant_id = t.id AND party.id = tm.party_id
     LEFT JOIN users u ON u.id = tm.user_id
     GROUP BY t.id, t.name, t.created_at
     ORDER BY user_count DESC, t.created_at, t.id`,
  );
  const byTenant = byTenantResult.rows.map(toTenantUserCount);

  return {
    accountCounts,
    usage: {
      totalUserCount: usersRow.total_user_count,
      activeUserCount: usersRow.active_user_count,
      byTenant,
    },
    customerTop: byTenant.slice(0, PLATFORM_CUSTOMER_TOP_LIMIT),
  };
}

export interface PlatformPriceQuery {
  readonly status?: ProjectStatus | 'serving';
  readonly collection?: keyof typeof COLLECTION_FILTERS;
  readonly billing?: 'overdue' | 'review' | 'missing' | 'below' | 'above' | 'matched';
  readonly companyPage?: number;
  readonly historyPage?: number;
  readonly from?: string;
  readonly to?: string;
  readonly tenantId?: string;
  readonly q?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface PlatformPriceProject {
  readonly tenantActive: boolean;
  readonly canSettle: boolean;
  readonly billing: PlatformPriceQuery['billing'] | null;
  readonly tenantName: string;
  readonly status: string;
  readonly cost: string | null;
  readonly priceReviewRequired: boolean;
  readonly nextDueDate: string | null;
  readonly nextAmount: string | null;
  readonly dueToday: string | null;
  readonly upcoming: string | null;
  readonly monthDue: string | null;
  readonly overdueDays: number | null;
  readonly reviewOn: string | null;
  readonly reviewDue: boolean;
  readonly followActor: string | null;
  readonly promiseOn: string | null;
  readonly promiseAmount: string | null;
  readonly promiseLeft: string | null;
  readonly promiseState: string | null;
  readonly rangeAmount: string | null;
  readonly unplanned: boolean;
  readonly settled: boolean;
  readonly checked: boolean;
  readonly overdueAmount: string | null;
  readonly remaining: string | null;
  readonly approvedCost: string | null;
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly startDate: string;
  readonly endDate: string | null;
  /** 在职监理公司员工数（不含外部单位成员）。 */
  readonly memberCount: number;
  readonly feePerDay: string | null;
  readonly totalFee: string | null;
}

interface PriceTotals {
  readonly totalProjectCount: number;
  readonly approvedCount: number;
  readonly collectedCount: number;
  readonly totalCost: string | null;
  readonly totalAllCost: string | null;
  readonly inProgress: number;
  readonly closing: number;
  readonly closed: number;
  readonly review: number;
  readonly overdue: number;
  readonly overdueAmount: string | null;
  readonly remaining: string | null;
  readonly missing: number;
  readonly below: number;
  readonly above: number;
  readonly matched: number;
  readonly monthDue: string;
  readonly dueToday: string;
  readonly upcoming: string;
  readonly unplanned: number;
  readonly unverified: number;
  readonly unverifiedCost: string | null;
  readonly checked: number;
  readonly priced: number;
  readonly pairedCount: number;
  readonly pairedCost: string | null;
  readonly pairedFee: string | null;
  readonly collectionRate: string | null;
}

interface CompanyPriceTotals extends PriceTotals {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
}

interface BillingHistory {
  total: number;
  received: string;
  refunded: string;
  net: string;
  adjusted: string;
  items: {
    id: string;
    tenantName: string;
    code: string;
    name: string;
    actorName: string;
    previousAmount: string | null;
    operation: string | null;
    occurredOn: string;
    delta: string | null;
    projectId: string;
    sourceDate: string | null;
    sourceAmount: string | null;
    sourceNote: string | null;
    schedule: { dueDate: string; amount: string }[] | null;
    amount: string | null;
    feePerDay: string | null;
    note: string | null;
    at: string;
  }[];
}

export interface PlatformPriceStats {
  readonly history?: BillingHistory;
  readonly analysis?: ReceivableAnalysis;
  readonly companies: readonly { id: string; name: string }[];
  readonly byCompany?: readonly CompanyPriceTotals[];
  readonly summary: PriceTotals & {
    readonly companyCount: number;
    readonly totalUserCount: number;
    readonly monthApproved: string;
    readonly monthNet: string;
  };
  readonly items: readonly PlatformPriceProject[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

interface PriceProjectRow {
  tenant_active: boolean;
  can_settle: boolean;
  billing: PlatformPriceProject['billing'];
  tenant_name: string;
  status: string;
  cost: string | null;
  needs_pricing: boolean;
  next_due_date: string | null;
  next_amount: string | null;
  due_today: string | null;
  upcoming: string | null;
  month_due: string | null;
  overdue_days: number | null;
  review_on: string | null;
  review_due: boolean | null;
  follow_actor: string | null;
  promise_on: string | null;
  promise_amount: string | null;
  promise_left: string | null;
  promise_state: string | null;
  range_amount: string | null;
  unplanned: boolean | null;
  settled: boolean | null;
  checked: boolean | null;
  overdue_amount: string | null;
  remaining: string | null;
  approved_cost: string | null;
  fee_per_day: string | null;
  collected_fee: string | null;
  id: string;
  code: string;
  name: string;
  start_date: string;
  end_date: string | null;
  member_count: number;
}

// 核准价和累计实收各自合计。有核准价和实收的项目才参与回款率计算。
const BILLING_STATE = `CASE
  WHEN p.status NOT IN ('in_progress', 'closing', 'closed') THEN NULL
  WHEN p.approved_cost IS NULL THEN NULL
  WHEN p.collected_fee IS NULL AND p.approved_cost = 0 THEN 'matched'
  WHEN p.collected_fee IS NULL THEN CASE WHEN t.service_ended_at IS NULL THEN 'missing' END
  WHEN p.collected_fee < p.approved_cost THEN 'below'
  WHEN p.collected_fee > p.approved_cost THEN 'above'
  ELSE 'matched' END`;

const PAIR = `p.approved_cost > 0 AND p.collected_fee IS NOT NULL
              AND p.status IN ('in_progress', 'closing', 'closed')`;

const SERVING = `p.tenant_active AND p.status IN ('in_progress','closing')`;

// 概览和收费明细沿用同一核价、账期核销和停用公司口径。
const PRICED_PROJECTS = `
  SELECT p.id, p.tenant_id, p.code, p.name, p.start_date, p.end_date, p.status, p.created_at,
         p.cost, (${CAN_SETTLE}) AS can_settle, (${CAN_SETTLE}
           AND (p.approved_cost IS NULL OR p.price_review_required)) AS needs_pricing,
         a.next_due_date,a.next_amount,a.overdue AS overdue_amount,a.remaining,
         a.due_today,a.upcoming,a.month_due,a.unplanned,a.checked,a.settled,
         a.follow_on AS review_on, a.today-a.next_due_date AS overdue_days, a.follow_on<=a.today AS review_due,
         a.promise_on,a.promise_amount,a.promise_left,a.promise_state,a.follow_actor,
         a.promise_state='broken' AND NOT EXISTS (
           SELECT 1 FROM project_fee_contacts c WHERE c.tenant_id=p.tenant_id AND c.project_id=p.id
             AND c.review_on IS NOT NULL AND (c.created_at AT TIME ZONE 'Asia/Shanghai')::date>a.promise_on
         ) AS missed_promise,
         a.project_id IS NOT NULL AS priced,
         p.approved_cost, p.collected_fee, p.fee_per_day, t.name AS tenant_name,
         t.is_active AS tenant_active, ${BILLING_STATE} AS billing
  FROM projects p JOIN tenants t ON t.id = p.tenant_id
  LEFT JOIN platform_fee_collection a ON a.tenant_id=p.tenant_id AND a.project_id=p.id`;

// 只按仍未核销的分期金额分段，一个项目可落在多段，每段只计一次项目数。
const AGE_COLUMNS = {
  notDue: 'not_due', age30: 'age_30', age60: 'age_60', age90: 'age_90', over90: 'over_90',
};

interface ReceivableAnalysis {
  aging: Record<keyof typeof AGE_COLUMNS, { count: number; amount: string }>;
  monthDue: string;
  monthSettled: string;
  monthLeft: string;
  nextMonth: string;
  upcoming: string;
  dueToday: string;
  promised: string;
  promiseLeft: string;
  broken: string;
  remaining: string;
  overdue: string;
  unplanned: string;
  unverified: number;
}

const TERM_AGING = `
  SELECT tenant_id,project_id,
         sum(remaining) FILTER (WHERE due_date>=today) AS not_due,
         sum(remaining) FILTER (WHERE today-due_date BETWEEN 1 AND 30) AS age_30,
         sum(remaining) FILTER (WHERE today-due_date BETWEEN 31 AND 60) AS age_60,
         sum(remaining) FILTER (WHERE today-due_date BETWEEN 61 AND 90) AS age_90,
         sum(remaining) FILTER (WHERE today-due_date>90) AS over_90,
         sum(remaining) FILTER (WHERE due_date>=month_start AND due_date<month_start+interval '1 month') AS month_left,
         sum(amount) FILTER (WHERE due_date>=month_start+interval '1 month'
                               AND due_date<month_start+interval '2 months') AS next_month
  FROM project_fee_settlements CROSS JOIN calendar
  GROUP BY tenant_id,project_id`;

const COLLECTION_FILTERS = {
  notDue: 'not_due>0', age30: 'age_30>0', age60: 'age_60>0', age90: 'age_90>0', over90: 'over_90>0',
  nextMonth: 'next_month>0',
  promised: 'promise_left>0 AND can_settle',
  broken: "promise_state='broken' AND can_settle",
  // 同一项目只进入一次待办。逾期后重新约定跟进日期，则到预约日再提醒。
  chase: 'can_settle AND (review_due OR (overdue_amount>0 AND review_on IS NULL) OR missed_promise)',
  all: 'priced',
  outstanding: 'remaining>0 OR unplanned',
  overdue: 'overdue_amount>0',
  today: 'due_today>0',
  upcoming: 'upcoming>0',
  month: 'month_due>0',
  unplanned: 'unplanned',
  unverified: 'unplanned AND remaining IS NULL',
  review: 'review_due AND can_settle',
  scheduled: 'NOT review_due AND can_settle',
  settled: 'settled',
  excess: "billing='above'",
  checked: 'checked',
  unchecked: 'can_settle AND priced AND NOT checked',
};

// 账龄和计划以公司、项目、状态为范围，点击某一行只下钻项目清单。
const RECEIVABLE_ANALYSIS = `
  SELECT json_build_object(
    'aging',json_build_object(${Object.entries(AGE_COLUMNS).map(([key,column]) =>
      `'${key}',json_build_object('count',count(*) FILTER (WHERE ${column}>0),
                                'amount',coalesce(sum(${column}),0.00)::text)`).join(',')}),
    'monthDue',coalesce(sum(month_due),0.00)::text,
    'monthSettled',coalesce(sum(month_due-month_left),0.00)::text,
    'monthLeft',coalesce(sum(month_left),0.00)::text,
    'nextMonth',coalesce(sum(next_month),0.00)::text,
    'upcoming',coalesce(sum(upcoming),0.00)::text,
    'dueToday',coalesce(sum(due_today),0.00)::text,
    'promised',coalesce(sum(promise_amount) FILTER (WHERE can_settle),0.00)::text,
    'promiseLeft',coalesce(sum(promise_left) FILTER (WHERE can_settle),0.00)::text,
    'broken',coalesce(sum(promise_left) FILTER (WHERE can_settle AND promise_state='broken'),0.00)::text,
    'remaining',coalesce(sum(remaining),0.00)::text,
    'overdue',coalesce(sum(overdue_amount),0.00)::text,
    'unplanned',coalesce(sum(remaining) FILTER (WHERE unplanned),0.00)::text,
    'unverified',count(*) FILTER (WHERE unplanned AND remaining IS NULL)
  ) AS analysis FROM portfolio`;

const PRICE_TOTALS = `
  count(*)::int AS "totalProjectCount",
  sum(p.approved_cost)::text AS "totalCost", sum(p.collected_fee)::text AS "totalAllCost",
  count(p.approved_cost)::int AS "approvedCount", count(p.collected_fee)::int AS "collectedCount",
  count(*) FILTER (WHERE p.status='in_progress')::int AS "inProgress",
  count(*) FILTER (WHERE p.status='closing')::int AS closing,
  count(*) FILTER (WHERE p.status='closed')::int AS closed,
  count(*) FILTER (WHERE p.overdue_amount>0)::int AS overdue,
  sum(p.overdue_amount)::text AS "overdueAmount",
  count(*) FILTER (WHERE p.needs_pricing)::int AS review,
  sum(p.remaining)::text AS remaining,
  coalesce(sum(p.month_due),0.00)::text AS "monthDue",
  coalesce(sum(p.due_today),0.00)::text AS "dueToday",
  coalesce(sum(p.upcoming),0.00)::text AS upcoming,
  count(*) FILTER (WHERE p.unplanned)::int AS unplanned,
  count(*) FILTER (WHERE p.unplanned AND p.remaining IS NULL)::int AS unverified,
  sum(p.approved_cost) FILTER (WHERE p.unplanned AND p.remaining IS NULL)::text AS "unverifiedCost",
  count(*) FILTER (WHERE p.priced)::int AS priced,
  count(*) FILTER (WHERE p.checked)::int AS checked,
  count(*) FILTER (WHERE p.billing='missing')::int AS missing,
  count(*) FILTER (WHERE p.billing='below')::int AS below,
  count(*) FILTER (WHERE p.billing='above')::int AS above,
  count(*) FILTER (WHERE p.billing='matched')::int AS matched,
  count(*) FILTER (WHERE ${PAIR})::int AS "pairedCount",
  (sum(p.approved_cost) FILTER (WHERE ${PAIR}))::text AS "pairedCost",
  (sum(p.collected_fee) FILTER (WHERE ${PAIR}))::text AS "pairedFee",
  round(100 * sum(p.collected_fee) FILTER (WHERE ${PAIR})
    / nullif(sum(p.approved_cost) FILTER (WHERE ${PAIR}), 0), 2)::text AS "collectionRate"`;

const PRICE_PROJECT_SELECT = `
  SELECT p.id, p.code, p.name, p.start_date, p.end_date, p.tenant_name, p.tenant_active, p.can_settle, p.status, p.billing,
         p.next_due_date,p.next_amount::text,p.due_today::text,p.upcoming::text,p.month_due::text,
         p.overdue_days,p.review_on,p.review_due,p.follow_actor,p.promise_on,p.promise_state,
         p.promise_amount::text,p.promise_left::text,p.range_amount::text,p.unplanned,p.checked,p.settled,
         p.overdue_amount::text,p.cost::text,p.needs_pricing,p.remaining::text,
         p.approved_cost::text,p.fee_per_day::text,p.collected_fee::text,
         COALESCE(mc.member_count, 0)::int AS member_count
  FROM filtered p
  LEFT JOIN LATERAL (
    SELECT COUNT(*)::int AS member_count
    FROM project_members pm
    INNER JOIN tenant_members tm
      ON tm.tenant_id = pm.tenant_id AND tm.id = pm.tenant_member_id
    INNER JOIN users u ON u.id = tm.user_id
    WHERE pm.tenant_id = p.tenant_id
      AND pm.project_id = p.id
      AND pm.is_active = TRUE
      AND p.tenant_active AND tm.deleted_at IS NULL AND tm.is_active = TRUE
      AND u.is_active = TRUE
      AND tm.kind = 'staff'
  ) mc ON TRUE
`;

function toPriceProject(row: PriceProjectRow): PlatformPriceProject {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    startDate: row.start_date,
    endDate: row.end_date,
    memberCount: row.member_count,
    tenantName: row.tenant_name,
    tenantActive: row.tenant_active,
    canSettle: row.can_settle,
    billing: row.billing,
    status: row.status,
    cost: row.cost,
    priceReviewRequired: row.needs_pricing,
    nextDueDate: row.next_due_date,
    nextAmount: row.next_amount,
    dueToday: row.due_today,
    upcoming: row.upcoming,
    monthDue: row.month_due,
    overdueDays: row.overdue_days === null ? null : Math.max(0, row.overdue_days),
    reviewOn: row.review_on,
    reviewDue: row.review_due === true,
    followActor: row.follow_actor,
    promiseOn: row.promise_on,
    promiseAmount: row.promise_amount,
    promiseLeft: row.promise_left,
    promiseState: row.promise_state,
    rangeAmount: row.range_amount,
    unplanned: row.unplanned === true,
    settled: row.settled === true,
    checked: row.checked === true,
    overdueAmount: row.overdue_amount,
    remaining: row.remaining,
    approvedCost: row.approved_cost,
    feePerDay: row.fee_per_day,
    totalFee: row.collected_fee,
  };
}

const BILLING_TASKS = `
            count(*) FILTER (WHERE needs_pricing)::int AS review,
            count(*) FILTER (WHERE billing='missing')::int AS missing,
            count(*) FILTER (WHERE ${COLLECTION_FILTERS.overdue})::int AS overdue,
            count(*) FILTER (WHERE ${COLLECTION_FILTERS.review})::int AS "collectionReviews",
            count(*) FILTER (WHERE ${COLLECTION_FILTERS.chase})::int AS chase,
            count(*) FILTER (WHERE ${COLLECTION_FILTERS.chase} AND promise_state='broken')::int AS "brokenDue",
            count(*) FILTER (WHERE ${COLLECTION_FILTERS.broken})::int AS broken,
            count(*) FILTER (WHERE ${COLLECTION_FILTERS.today})::int AS "dueToday",
            count(*) FILTER (WHERE ${COLLECTION_FILTERS.unchecked})::int AS unchecked`;

// 专岗只查询本岗位清单的数量，不能通过概览获取客户、金额和其他岗位的数据。
export async function getPlatformTasks(db: Db, role: 'billing' | 'knowledge' | 'maintenance') {
  const query = {
    billing: `${BILLING_TASKS} FROM (${PRICED_PROJECTS}) p`,
    knowledge: `count(*)::int AS pending, count(*) FILTER (WHERE due)::int AS "receiptDue" FROM (${PENDING_ISSUES}) pending`,
    maintenance: 'count(*)::int AS incidents FROM platform_incidents WHERE resolved_at IS NULL',
  };
  const result = await db.query(
    `SELECT to_char(now() AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI') AS "asOf",
            true AS "taskOnly", ${query[role]}`,
  );
  const tasks = result.rows[0]!;
  if (role === 'knowledge' && !tasks.receiptDue) delete tasks.receiptDue;
  return tasks;
}

// 同一快照返回四项指标、六个月的变动和客户摘要，不向平台返回现场记录的正文或人员。
export async function getPlatformOverview(
  db: Db, scope: PlatformAdminScope, page: number, period: '7' | '30', view: string, operations = false,
) {
  const pageSize = 5;
  const result = await db.query(
    `WITH calendar AS (
       SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date AS today,
              date_trunc('month', now() AT TIME ZONE 'Asia/Shanghai')::date AS month_start
     ), deadlines AS (
       SELECT d.*, u.display_name AS responsible FROM (${SERVICE_DEADLINES}) d
       JOIN tenants t ON t.id=d.id LEFT JOIN users u ON u.id=t.followup_owner_id
       WHERE NOT $6::boolean OR t.followup_owner_id IS NULL OR t.followup_owner_id=$5
     ),
     deadline_page AS (
       SELECT * FROM deadlines WHERE category=$4
       ORDER BY CASE WHEN category='appointments' THEN "reviewOn" ELSE deadline END, "reviewOn", name, id, "projectId"
       LIMIT $2 OFFSET $3
     ), priced AS (${PRICED_PROJECTS}),
     months AS (
       SELECT generate_series(month_start - interval '5 months', month_start, interval '1 month')::date AS month
       FROM calendar
     ), changes AS (
       SELECT (created_at AT TIME ZONE 'Asia/Shanghai')::date AS day,
              amount - coalesce(previous_amount,0) AS approval, 0 AS net
       FROM project_fee_records, calendar
       WHERE kind='approved' AND created_at >= (month_start - interval '5 months') AT TIME ZONE 'Asia/Shanghai'
       UNION ALL
       SELECT occurred_on, 0, delta FROM project_fee_records, calendar
       WHERE kind='billing' AND operation IN ('receipt','refund')
         AND occurred_on BETWEEN month_start - interval '5 months' AND today
     ), trend AS (
       SELECT to_char(month,'YYYY-MM') AS month, coalesce(sum(approval),0)::text AS approved,
              coalesce(sum(net),0)::text AS net
       FROM months LEFT JOIN changes ON date_trunc('month',day::timestamp)=month
       GROUP BY month
     ), target AS (SELECT * FROM tenants WHERE is_active),
     ${CUSTOMER_ANALYSIS},
     customers AS (
       SELECT c.*, coalesce(c.followup_owner_id=$5,false) AS mine,
              NOT $6 OR c.followup_owner_id IS NULL OR c.followup_owner_id=$5 AS actionable,
              coalesce(f.overdue,0) AS overdue,f.remaining,
              CASE WHEN $1=7 THEN projects7 ELSE projects30 END AS recent,
              CASE WHEN $1=7 THEN users7 ELSE users30 END AS participants,
              created_at>=CASE WHEN $1=7 THEN start7 ELSE start30 END AS is_new
       FROM analysis c LEFT JOIN (
         SELECT tenant_id,sum(remaining)::text AS remaining,sum(overdue_amount) AS overdue
         FROM priced GROUP BY tenant_id
       ) f ON f.tenant_id=c.id
     ), filtered AS (
       SELECT * FROM customers
       WHERE $4='all' OR ($4='active' AND participants>0) OR ($4='mine' AND mine) OR ($4='unassigned' AND followup_owner_id IS NULL)
          OR health=$4 OR (work=$4 AND actionable) OR ($4='unactivated' AND first_use IS NULL)
     ), priority AS (
       SELECT id,name,serving,recent,participants,available,idle,signals,work,health,responsible,mine,review_on AS "reviewOn",
              first_use IS NOT NULL AS activated,
              to_char(latest AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') AS latest,
              remaining,overdue::text AS overdue
       FROM filtered
       ORDER BY actionable DESC, CASE work WHEN 'callback' THEN 0 WHEN 'review' THEN 1 WHEN 'open' THEN 2 WHEN 'technical' THEN 3 WHEN 'scheduled' THEN 4 ELSE 5 END,
                (health='risk') DESC,
                review_on, CASE WHEN NOT $6 THEN filtered.overdue END DESC, (serving-recent) DESC, name, id LIMIT $2 OFFSET $3
     )
     SELECT to_char(now() AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI') AS "asOf",
            (SELECT count(*)::int FROM customers) AS companies,
            (SELECT count(*)::int FROM platform_incidents WHERE resolved_at IS NULL) AS incidents,
            (SELECT count(*)::int FROM deadlines WHERE category='renewals') AS renewals,
            (SELECT count(*)::int FROM deadlines WHERE category='retention') AS retention,
            (SELECT coalesce(json_agg(deadline_page),'[]') FROM deadline_page) AS deadlines,
            CASE WHEN $4 IN ('renewals','appointments','retention')
                 THEN (SELECT count(*)::int FROM deadlines WHERE category=$4)
                 ELSE (SELECT count(*)::int FROM filtered) END AS "customerTotal",
            (SELECT json_build_object(
                'active',count(*) FILTER (WHERE participants>0),
                'projects',coalesce(sum(recent),0),
                'users',(SELECT count(DISTINCT user_id) FROM activity CROSS JOIN days
                         WHERE at>=CASE WHEN $1=7 THEN days.start7 ELSE days.start30 END),
                'new',count(*) FILTER (WHERE is_new),
                'activated',count(*) FILTER (WHERE is_new AND first_use IS NOT NULL),
                'unactivated',count(*) FILTER (WHERE first_use IS NULL),
                'open',count(*) FILTER (WHERE work='open' AND actionable),
                'review',count(*) FILTER (WHERE work='review' AND actionable),
                'callback',count(*) FILTER (WHERE work='callback' AND actionable),
                'late',count(*) FILTER (WHERE work='review' AND review_on<today AND actionable),
                'lateCallbacks',count(*) FILTER (WHERE work='callback' AND review_on<today AND actionable),
                'risk',count(*) FILTER (WHERE health='risk')
             ) FROM customers) AS usage,
            count(*) FILTER (WHERE ${SERVING})::int AS projects,
            ${BILLING_TASKS},
            coalesce(sum(overdue_amount),0)::text AS "overdueAmount",
            (SELECT count(*)::int FROM (${PENDING_ISSUES}) pending) AS pending,
            (SELECT count(*)::int FROM (${PENDING_ISSUES}) pending WHERE due) AS "receiptDue",
            (SELECT json_agg(trend ORDER BY month) FROM trend) AS trend,
            (SELECT coalesce(json_agg(priority),'[]') FROM priority) AS customers
     FROM priced p`, [Number(period), pageSize, (page - 1) * pageSize, view, scope.userId, operations],
  );
  return { ...result.rows[0]!, page, pageSize };
}

/** 汇总与清单共用公司和项目筛选条件，合计不受分页影响。 */
export async function getPlatformPriceStats(
  db: Db,
  scope: PlatformAdminScope,
  query: PlatformPriceQuery,
): Promise<PlatformPriceStats> {
  // 跨租户只读统计不按租户过滤；范围参数用于声明调用来源，只能由路由复核平台标记后构造。
  void scope;
  const filters = [query.tenantId ?? null, query.q || null, query.status ?? null, query.billing ?? null];
  const collection = query.collection;
  const rangeColumn = collection && Object.hasOwn(AGE_COLUMNS,collection)
    ? AGE_COLUMNS[collection as keyof typeof AGE_COLUMNS] : collection === 'nextMonth' ? 'next_month' : 'NULL::numeric';
  const portfolio = `WITH calendar AS (
       SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date AS today,
              date_trunc('month',now() AT TIME ZONE 'Asia/Shanghai')::date AS month_start
     ), priced AS (
       ${PRICED_PROJECTS}
       WHERE ($1::uuid IS NULL OR p.tenant_id=$1)
         AND ($2::text IS NULL OR strpos(lower(p.name),lower($2))>0 OR strpos(lower(p.code),lower($2))>0)
     ), portfolio AS (
       SELECT p.*${collection ? ',age.not_due,age.age_30,age.age_60,age.age_90,age.over_90,age.month_left,age.next_month' : ''}
       FROM priced p
       ${collection ? `LEFT JOIN (${TERM_AGING}) age ON p.priced AND age.tenant_id=p.tenant_id AND age.project_id=p.id` : ''}
       WHERE ($3::text IS NULL OR p.status=$3 OR ($3='serving' AND ${SERVING}))
         AND ($4::text IS NULL OR billing=$4 OR ($4='review' AND needs_pricing)
              OR ($4='overdue' AND overdue_amount>0))
     )`;
  const filtered = `${portfolio}, filtered AS (
       SELECT p.*,${rangeColumn} AS range_amount FROM portfolio p
       WHERE ${collection ? COLLECTION_FILTERS[collection] : 'TRUE'}
     )`;
  const summaryResult = await db.query<PlatformPriceStats['summary'] & { analysis?: ReceivableAnalysis }>(
    `${filtered}, movements AS (
       SELECT coalesce(sum(f.amount-coalesce(f.previous_amount,0)) FILTER (WHERE f.kind='approved'),0.00)::text AS approved,
              coalesce(sum(f.delta) FILTER (WHERE f.kind='billing'),0.00)::text AS net
       FROM filtered p JOIN project_fee_records f ON f.tenant_id=p.tenant_id AND f.project_id=p.id
       CROSS JOIN calendar
       WHERE (f.kind='approved' AND (f.created_at AT TIME ZONE 'Asia/Shanghai')::date BETWEEN month_start AND today)
          OR (f.kind='billing' AND f.operation IN ('receipt','refund') AND f.occurred_on BETWEEN month_start AND today)
     )
     SELECT ${PRICE_TOTALS}, count(DISTINCT p.tenant_id)::int AS "companyCount",
            ${collection ? `(${RECEIVABLE_ANALYSIS}) AS analysis,` : ''}
            (SELECT approved FROM movements) AS "monthApproved", (SELECT net FROM movements) AS "monthNet",
            (SELECT count(*)::int FROM users) AS "totalUserCount"
     FROM filtered p`,
    filters,
  );
  if (!summaryResult.rows[0]) throw new Error('平台价格统计汇总查询失败：没有返回行');
  const { analysis, ...summary } = summaryResult.rows[0];
  const companies = await db.query<{ id: string; name: string }>('SELECT id,name FROM tenants ORDER BY name,id');
  const items = await db.query<PriceProjectRow>(
    `${filtered} ${PRICE_PROJECT_SELECT}
     ORDER BY ${query.collection ? "CASE WHEN p.promise_state='broken' THEN 0 WHEN p.review_due THEN 1 ELSE 2 END, p.next_due_date, p.review_on," : ''}
              p.created_at, p.id LIMIT $5 OFFSET $6`,
    [...filters, query.pageSize, (query.page - 1) * query.pageSize],
  );
  let byCompany: readonly CompanyPriceTotals[] | undefined;
  if (query.companyPage !== undefined) {
    const grouped = await db.query<CompanyPriceTotals>(
      `${filtered}
       SELECT p.tenant_id AS id, p.tenant_name AS name, p.tenant_active AS active, ${PRICE_TOTALS}
       FROM filtered p GROUP BY p.tenant_id, p.tenant_name, p.tenant_active
       ORDER BY count(*) DESC, p.tenant_name, p.tenant_id LIMIT $5 OFFSET $6`,
      [...filters, query.pageSize, (query.companyPage - 1) * query.pageSize],
    );
    byCompany = grouped.rows;
  }
  let history: BillingHistory | undefined;
  if (query.historyPage !== undefined) {
    // 按业务日期查流水，旧累计记录按登记日回看，不参与本期收退合计。
    const records = await db.query<BillingHistory>(
      `${filtered}, changes AS (
         SELECT f.id, p.id AS "projectId", p.tenant_name AS "tenantName", p.name, p.code,
                f.operation, f.delta::text, f.schedule, source.occurred_on AS "sourceDate",
                source.delta::text AS "sourceAmount", source.note AS "sourceNote",
                coalesce(f.occurred_on,(f.created_at AT TIME ZONE 'Asia/Shanghai')::date) AS "occurredOn",
                f.previous_amount::text AS "previousAmount", f.amount::text AS amount,
                f.fee_per_day::text AS "feePerDay", f.created_at AS at, f.note,
                u.display_name AS "actorName"
         FROM filtered p JOIN project_fee_records f ON f.tenant_id=p.tenant_id AND f.project_id=p.id
         LEFT JOIN project_fee_records source ON source.id=f.refund_of
         JOIN users u ON u.id=f.actor_user_id
         WHERE f.kind='billing'
       ), period AS (
         SELECT * FROM changes
         WHERE ($5::date IS NULL OR "occurredOn">=$5) AND ($6::date IS NULL OR "occurredOn"<=$6)
       ), page AS (
         SELECT * FROM period ORDER BY "occurredOn" DESC, at DESC, id DESC LIMIT $7 OFFSET $8
       )
       SELECT count(*)::int AS total,
              coalesce(sum(delta::numeric) FILTER (WHERE operation='receipt'),0.00)::text AS received,
              coalesce(-sum(delta::numeric) FILTER (WHERE operation='refund'),0.00)::text AS refunded,
              coalesce(sum(delta::numeric) FILTER (WHERE operation IN ('receipt','refund')),0.00)::text AS net,
              coalesce(sum(delta::numeric) FILTER (WHERE operation='adjustment'),0.00)::text AS adjusted,
              (SELECT coalesce(json_agg(page ORDER BY "occurredOn" DESC, at DESC, id DESC), '[]') FROM page) AS items
       FROM period`,
      [...filters, query.from ?? null, query.to ?? null, query.pageSize, (query.historyPage - 1) * query.pageSize],
    );
    history = records.rows[0];
    if (!history) throw new Error('收费登记记录查询未返回结果');
  }
  return {
    companies: companies.rows,
    history,
    ...(analysis && { analysis }),
    byCompany,
    summary,
    items: items.rows.map(toPriceProject),
    total: summary.totalProjectCount,
    page: query.page,
    pageSize: query.pageSize,
  };
}
