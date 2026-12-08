import { regionLevel, type RegionLevel } from './authority-regions.ts';
import type { Db } from './db.ts';
import type { PlatformAdminScope } from './platform-scope.ts';
import type { PartyType } from './types.ts';

/**
 * F-90-1 平台跨租户参建单位（party）只读名册。
 *
 * 一行 = 全部公司里一条未软删的 `parties` 记录，不按请求里的 `X-Tenant-Id`
 * 缩小或扩大范围。字段与计数口径尽量沿用公司侧 `/company/parties`：
 * `workerCount` 是本租户花名册里 `party_id` 指向该单位的行数（F-97-3），
 * `accountStatus` 取决于是否有未软删的外部联系人成员（与
 * `apps/api/src/data/parties.ts` 的 `partyListColumns` 同口径）。
 *
 * 本模块只读，不提供开户、编辑、启停或删除。
 */

interface PartyColumnsPresent {
  readonly deletedAt: boolean;
  readonly regionCodes: boolean;
}

/**
 * F-97-1 升级窗口兼容：`parties.deleted_at` / `parties.region_codes` 由同一迁移新增，
 * 演示种子可能先于迁移在旧结构上执行。这里探测一次并缓存，列缺失时退回
 * 「没有软删单位、没有结构化地区路径」，与 `data/parties.ts` 的探测口径一致。
 */
const partyColumnsCache = new WeakMap<Db, Promise<PartyColumnsPresent>>();

function partyColumnsPresent(db: Db): Promise<PartyColumnsPresent> {
  const cached = partyColumnsCache.get(db);
  if (cached !== undefined) {
    return cached;
  }
  const probe = db
    .query<{ deleted_at: boolean; region_codes: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = ANY (current_schemas(false))
           AND table_name = 'parties' AND column_name = 'deleted_at'
       ) AS deleted_at,
       EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = ANY (current_schemas(false))
           AND table_name = 'parties' AND column_name = 'region_codes'
       ) AS region_codes`,
    )
    .then((result) => ({
      deletedAt: result.rows[0]?.deleted_at === true,
      regionCodes: result.rows[0]?.region_codes === true,
    }))
    .catch((error: unknown) => {
      if (partyColumnsCache.get(db) === probe) {
        partyColumnsCache.delete(db);
      }
      throw error;
    });
  partyColumnsCache.set(db, probe);
  return probe;
}

export interface PlatformPartyAccountListQuery {
  readonly type: PartyType;
  readonly tenantId?: string;
  readonly name?: string;
  /** 仅 `type === 'authority'` 时由路由放行；按路径长度导出 level。 */
  readonly level?: RegionLevel;
  readonly page: number;
  readonly pageSize: number;
}

export interface PlatformPartyAccountListItem {
  /** `parties.id`。 */
  readonly id: string;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly type: PartyType;
  readonly name: string;
  readonly isActive: boolean;
  /** 与公司侧列表同口径：有未软删外部联系人即 `opened`。 */
  readonly accountStatus: 'opened' | 'unopened';
  /** F-97-3 真实计数：该单位在其所属公司施工人员花名册里的行数。 */
  readonly workerCount: number;
  readonly regionCodes: readonly string[] | null;
  /** 由 `regionCodes` 长度导出，可 null；不落库、不接受请求传入。 */
  readonly level: RegionLevel | null;
  readonly projectCount: number;
  readonly createdAt: string;
}

export interface PlatformPartyAccountListResult {
  readonly items: readonly PlatformPartyAccountListItem[];
  readonly total: number;
}

interface PlatformPartyAccountRow {
  id: string;
  tenant_id: string;
  tenant_name: string;
  type: PartyType;
  name: string;
  is_active: boolean;
  /** F-97-1 之前的旧结构没有该列，此时投影不带它，读回为 undefined。 */
  region_codes?: string[] | null;
  worker_count: number;
  project_count: number;
  account_status: 'opened' | 'unopened';
  created_at: Date;
}

type PlatformPartyAccountPageRow = { total: number } & (PlatformPartyAccountRow | { id: null });

/** 名称筛选按字面匹配：转义 LIKE 通配符，避免用户输入 `%`/`_` 扩大结果集。 */
function toLikePattern(name: string | undefined): string | null {
  if (name === undefined) {
    return null;
  }
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return `%${trimmed.replace(/[\\%_]/gu, '\\$&')}%`;
}

/**
 * 列表投影：`worker_count` 与 `account_status` 直接复用公司侧口径；
 * `project_count` 用与 `partyListColumns` 等价的子查询，避免 JOIN + GROUP BY
 * 把分页排序写复杂。
 */
function listColumns(columns: PartyColumnsPresent): string {
  const regionCodes = columns.regionCodes ? ' p.region_codes,' : '';
  const memberNotDeleted = columns.deletedAt ? ' AND tm.deleted_at IS NULL' : '';
  return `p.id, p.tenant_id, t.name AS tenant_name, p.type, p.name, p.is_active,${regionCodes}
    COALESCE((
      SELECT count(*)::int FROM construction_workers cw
      WHERE cw.tenant_id = p.tenant_id AND cw.party_id = p.id
    ), 0) AS worker_count,
    COALESCE((
      SELECT count(*)::int FROM project_parties pp
      WHERE pp.tenant_id = p.tenant_id AND pp.party_id = p.id
    ), 0) AS project_count,
    CASE WHEN EXISTS (
      SELECT 1 FROM tenant_members tm
      WHERE tm.tenant_id = p.tenant_id AND tm.party_id = p.id
        AND tm.kind = 'external'${memberNotDeleted}
    ) THEN 'opened' ELSE 'unopened' END AS account_status,
    p.created_at`;
}

/**
 * WHERE 与参数顺序固定为：
 * `$1 type`, `$2 tenantId`, `$3 名称模式`, `$4 level`。
 * level 过滤只在 `region_codes` 列存在时生效；列缺失或没有路径的行不会命中。
 */
function whereClause(columns: PartyColumnsPresent): string {
  const levelFilter = columns.regionCodes
    ? 'p.region_codes IS NOT NULL AND cardinality(p.region_codes) = $4'
    : 'FALSE';
  const deletedFilter = columns.deletedAt ? ' AND p.deleted_at IS NULL' : '';
  return `WHERE p.type = $1
      AND ($2::uuid IS NULL OR p.tenant_id = $2::uuid)
      AND ($3::text IS NULL OR p.name ILIKE $3 ESCAPE '\\')
      AND ($4::int IS NULL OR (${levelFilter}))${deletedFilter}`;
}

function toListItem(row: PlatformPartyAccountRow): PlatformPartyAccountListItem {
  const regionCodes =
    row.region_codes === undefined || row.region_codes === null || row.region_codes.length === 0
      ? null
      : [...row.region_codes];
  return {
    id: row.id,
    tenantId: row.tenant_id,
    tenantName: row.tenant_name,
    type: row.type,
    name: row.name,
    isActive: row.is_active,
    accountStatus: row.account_status,
    workerCount: row.worker_count,
    regionCodes,
    level: regionCodes === null ? null : regionLevel(regionCodes),
    projectCount: row.project_count,
    createdAt: row.created_at.toISOString(),
  };
}

/**
 * 全平台只读列表：跨全部公司，不做租户范围收敛。
 * `scope` 只声明调用方已复核平台管理员，不参与查询构造。
 * 排序按创建时间倒序、id 兜底，保证翻页稳定不重不漏。
 */
export async function listPlatformPartyAccounts(
  db: Db,
  scope: PlatformAdminScope,
  query: PlatformPartyAccountListQuery,
): Promise<PlatformPartyAccountListResult> {
  // 平台只读列表跨全部公司；范围参数只声明调用来源，不能从请求侧构造。
  void scope;
  const columns = await partyColumnsPresent(db);
  const name = toLikePattern(query.name);
  const tenantId = query.tenantId ?? null;
  const level = query.level ?? null;
  const offset = (query.page - 1) * query.pageSize;
  const where = whereClause(columns);
  const filters = [query.type, tenantId, name, level];

  const result = await db.query<PlatformPartyAccountPageRow>(
    `WITH counted AS (
       SELECT count(*)::int AS total FROM parties p
       ${where}
     )
     SELECT counted.total, page.*
     FROM counted
     LEFT JOIN LATERAL (
       SELECT ${listColumns(columns)}
       FROM parties p
       INNER JOIN tenants t ON t.id = p.tenant_id
       ${where}
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT $5 OFFSET $6
     ) page ON TRUE
     ORDER BY page.created_at DESC, page.id DESC`,
    [...filters, query.pageSize, offset],
  );

  return {
    items: result.rows.filter((row) => row.id !== null).map(toListItem),
    total: result.rows[0]?.total ?? 0,
  };
}