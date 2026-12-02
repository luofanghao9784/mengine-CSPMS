/**
 * F-87 平台首页统计仓储（只读，不写任何业务数据）。
 *
 * 口径说明（规格 §6.1–§6.2）：
 * - 公司账户统计：监理公司账号 = `tenants` 行数；建设 / 施工 / 主管账号 =
 *   `parties` 中对应类型的行数；「总平台账号」按四类账号之和计。
 * - 平台使用用户数：用户总数 / 启用数取 `users`；按公司统计取 `tenant_members` 账号数
 *   与其中「成员和用户都启用」的数量。含外部单位账号，停用账号仍计入账号总数。
 * - 客户分布：第一期用「按公司用户数 TOP5」代替中国地图（PENDING-CONFIRM PC-19），
 *   不引入地图依赖，也不编造省份数据。
 * - 价格统计：项目编号、名称、起止时间、员工数取真实数据；仓库没有项目收费字段，
 *   `totalCost` / `totalAllCost` / 单项目收费一律返回 `null`（待核），不估算、不填 0。
 */

import type { Db } from './db.ts';
import type { PlatformAdminScope } from './platform-scope.ts';

export interface PlatformAccountCounts {
  /** 四类公司账号之和。 */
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
  /** 成员与用户都启用的账号数。 */
  readonly activeUserCount: number;
}

export interface PlatformUserStats {
  readonly accountCounts: PlatformAccountCounts;
  readonly usage: {
    /** `users` 总数（含停用）。 */
    readonly totalUserCount: number;
    /** `users.is_active = TRUE` 的数量。 */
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
  active_user_count: number;
}

function toTenantUserCount(row: TenantUserCountRow): PlatformTenantUserCount {
  return {
    tenantId: row.tenant_id,
    name: row.name,
    userCount: row.user_count,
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
       (SELECT COUNT(*)::int FROM parties WHERE type = 'owner') AS owner_unit,
       (SELECT COUNT(*)::int FROM parties WHERE type = 'contractor') AS contractor_unit,
       (SELECT COUNT(*)::int FROM parties WHERE type = 'authority') AS authority_unit`,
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
            COUNT(*) FILTER (WHERE is_active)::int AS active_user_count
     FROM users`,
  );
  const usersRow = usersResult.rows[0];
  if (usersRow === undefined) {
    throw new Error('平台用户统计查询失败：没有返回行');
  }

  const byTenantResult = await db.query<TenantUserCountRow>(
    `SELECT t.id AS tenant_id,
            t.name,
            COUNT(tm.id)::int AS user_count,
            COUNT(tm.id) FILTER (WHERE tm.is_active AND u.is_active)::int AS active_user_count
     FROM tenants t
     LEFT JOIN tenant_members tm ON tm.tenant_id = t.id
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
  readonly page: number;
  readonly pageSize: number;
}

export interface PlatformPriceProject {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly startDate: string;
  readonly endDate: string | null;
  /** 在职监理公司员工数（不含外部单位成员）。 */
  readonly memberCount: number;
  /** 收费（元/日）：仓库暂无对应字段，待核。 */
  readonly feePerDay: null;
  /** 单项目总计收费：仓库暂无对应字段，待核。 */
  readonly totalFee: null;
}

export interface PlatformPriceStats {
  readonly summary: {
    /** 全部项目数（含各状态）。 */
    readonly totalProjectCount: number;
    /** `users` 总数，与用户信息统计同口径。 */
    readonly totalUserCount: number;
    /** 项目价目合计：仓库暂无收费字段，待核。 */
    readonly totalCost: null;
    /** 总计收费：仓库暂无收费字段，待核。 */
    readonly totalAllCost: null;
  };
  readonly items: readonly PlatformPriceProject[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

interface PriceProjectRow {
  id: string;
  code: string;
  name: string;
  start_date: string;
  end_date: string | null;
  member_count: number;
}

const PRICE_PROJECT_SELECT = `
  SELECT p.id, p.code, p.name, p.start_date, p.end_date,
         COALESCE(mc.member_count, 0)::int AS member_count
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
    feePerDay: null,
    totalFee: null,
  };
}

/** 价格统计：真实项目清单 + 分页；收费类指标返回 null 并标注待核。 */
export async function getPlatformPriceStats(
  db: Db,
  scope: PlatformAdminScope,
  query: PlatformPriceQuery,
): Promise<PlatformPriceStats> {
  // 跨租户只读统计不按租户过滤；范围参数用于声明调用来源，只能由路由复核平台标记后构造。
  void scope;
  const summaryResult = await db.query<{
    total_project_count: number;
    total_user_count: number;
  }>(
    `SELECT (SELECT COUNT(*)::int FROM projects) AS total_project_count,
            (SELECT COUNT(*)::int FROM users) AS total_user_count`,
  );
  const summaryRow = summaryResult.rows[0];
  if (summaryRow === undefined) {
    throw new Error('平台价格统计汇总查询失败：没有返回行');
  }

  const offset = (query.page - 1) * query.pageSize;
  const itemsResult = await db.query<PriceProjectRow>(
    `${PRICE_PROJECT_SELECT}
     ORDER BY p.created_at, p.id
     LIMIT $1 OFFSET $2`,
    [query.pageSize, offset],
  );

  const totalResult = await db.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM projects`,
  );

  return {
    summary: {
      totalProjectCount: summaryRow.total_project_count,
      totalUserCount: summaryRow.total_user_count,
      totalCost: null,
      totalAllCost: null,
    },
    items: itemsResult.rows.map(toPriceProject),
    total: totalResult.rows[0]?.total ?? 0,
    page: query.page,
    pageSize: query.pageSize,
  };
}