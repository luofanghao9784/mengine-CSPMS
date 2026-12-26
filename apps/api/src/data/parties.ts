import type { ProjectScope, TenantScope } from '../permissions/scope.ts';
import { WORKER_ON_SITE } from './construction-workers.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import type { PartyListItem, PartyRecord, PartyType } from './types.ts';

interface PartyRow {
  id: string;
  tenant_id: string;
  type: PartyType;
  name: string;
  credit_code: string | null;
  region: string | null;
  /** F-97-1 升级窗口里旧结构没有该列，此时投影不带它，读回为 undefined。 */
  region_codes?: string[] | null;
  contact_name: string | null;
  contact_phone: string | null;
  remark: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

interface PartyListRow extends PartyRow {
  project_ids: string[] | null;
  project_count: number;
  worker_count: number;
  on_site_count: number;
  account_status: 'opened' | 'unopened';
}

/**
 * F-97-1 升级窗口兼容：`20261218000000_f97_party_accounts` 迁移之前 `parties.deleted_at`
 * 尚不存在，而演示种子会先于迁移在旧结构上执行。这里探测当前 schema 是否存在该列，
 * 只在列存在时追加软删过滤；列缺失说明还没有软删单位，行为与迁移前一致。
 *
 * 同一连接池看到的结构在进程生命周期内不会变化（迁移在服务启动前完成），
 * 因此按 Db 实例缓存一次探测结果，避免每次单位查询都多一次目录查询。
 */
const deletedAtColumnCache = new WeakMap<Db, Promise<boolean>>();

function partiesHasDeletedAt(db: Db): Promise<boolean> {
  const cached = deletedAtColumnCache.get(db);
  if (cached !== undefined) {
    return cached;
  }
  const probe = db
    .query<{ present: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = ANY (current_schemas(false))
           AND table_name = 'parties' AND column_name = 'deleted_at'
       ) AS present`,
    )
    .then((result) => result.rows[0]?.present === true);
  deletedAtColumnCache.set(db, probe);
  return probe;
}

/**
 * F-97-1 升级窗口兼容：`parties.region_codes` 同样由 F-97-1 迁移新增，
 * 演示种子会先于迁移在旧结构上执行。写入与回读必须在列缺失时退回「无结构化地区路径」，
 * 不能无条件引用尚未存在的列。探测同样按 Db 实例缓存，理由见 `partiesHasDeletedAt`。
 */
const regionCodesColumnCache = new WeakMap<Db, Promise<boolean>>();

function partiesHasRegionCodes(db: Db): Promise<boolean> {
  const cached = regionCodesColumnCache.get(db);
  if (cached !== undefined) {
    return cached;
  }
  const probe = db
    .query<{ present: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = ANY (current_schemas(false))
           AND table_name = 'parties' AND column_name = 'region_codes'
       ) AS present`,
    )
    .then((result) => result.rows[0]?.present === true);
  regionCodesColumnCache.set(db, probe);
  return probe;
}

/** 单条单位查询的投影；升级窗口里列缺失时不读取 `region_codes`。 */
function partyColumns(hasRegionCodes: boolean): string {
  return `id, tenant_id, type, name, credit_code, region,${hasRegionCodes ? ' region_codes,' : ''}
  contact_name, contact_phone, remark, is_active, created_at, updated_at`;
}

/** 列表/详情查询的投影；升级窗口里列缺失时同样去掉 `region_codes`。 */
function partyListColumns(hasRegionCodes: boolean): string {
  return `p.id, p.tenant_id, p.type, p.name, p.credit_code, p.region,${hasRegionCodes ? ' p.region_codes,' : ''}
  p.contact_name, p.contact_phone, p.remark, p.is_active, p.created_at, p.updated_at,
  COALESCE(array_agg(pp.project_id::text) FILTER (WHERE pp.project_id IS NOT NULL), ARRAY[]::text[])
    AS project_ids,
  count(pp.project_id)::int AS project_count,
  COALESCE((
    SELECT count(*)::int FROM construction_workers cw
    WHERE cw.tenant_id = p.tenant_id AND cw.party_id = p.id
  ), 0) AS worker_count,
  (SELECT count(*)::int FROM construction_workers w
   WHERE w.tenant_id = p.tenant_id AND w.party_id = p.id AND ${WORKER_ON_SITE}) AS on_site_count,
  CASE WHEN EXISTS (
    SELECT 1 FROM tenant_members tm
    WHERE tm.tenant_id = p.tenant_id AND tm.party_id = p.id
      AND tm.kind = 'external' AND tm.deleted_at IS NULL
  ) THEN 'opened' ELSE 'unopened' END AS account_status`;
}

function toPartyRecord(row: PartyRow): PartyRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    type: row.type,
    name: row.name,
    creditCode: row.credit_code,
    region: row.region,
    regionCodes: row.region_codes ?? null,
    contactName: row.contact_name,
    contactPhone: row.contact_phone,
    remark: row.remark,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toPartyListItem(row: PartyListRow): PartyListItem {
  return {
    ...toPartyRecord(row),
    projectIds: row.project_ids ?? [],
    projectCount: row.project_count,
    workerCount: row.worker_count,
    onSiteCount: row.on_site_count,
    accountStatus: row.account_status,
  };
}

export interface CreatePartyInput {
  readonly type: PartyType;
  readonly name: string;
  readonly creditCode?: string | null;
  readonly region?: string | null;
  readonly regionCodes?: readonly string[] | null;
  readonly contactName?: string | null;
  readonly contactPhone?: string | null;
  readonly remark?: string | null;
  readonly isActive?: boolean;
}

export async function createParty(
  db: Db,
  scope: TenantScope,
  input: CreatePartyInput,
): Promise<PartyRecord> {
  const hasRegionCodes = await partiesHasRegionCodes(db);
  const fields: Array<readonly [string, unknown]> = [
    ['tenant_id', scope.tenantId],
    ['type', input.type],
    ['name', input.name],
    ['credit_code', input.creditCode ?? null],
    ['region', input.region ?? null],
    // 升级窗口里列尚不存在，调用方也不会（种子路径）传结构化路径。
    ...(hasRegionCodes ? [['region_codes', input.regionCodes ?? null] as const] : []),
    ['contact_name', input.contactName ?? null],
    ['contact_phone', input.contactPhone ?? null],
    ['remark', input.remark ?? null],
    ['is_active', input.isActive ?? true],
  ];
  const result = await db.query<PartyRow>(
    `INSERT INTO parties
       (${fields.map(([column]) => column).join(', ')})
     VALUES (${fields.map((_, index) => `$${index + 1}`).join(', ')})
     RETURNING ${partyColumns(hasRegionCodes)}`,
    fields.map(([, value]) => value),
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('创建参建单位失败：没有返回行');
  }
  return toPartyRecord(row);
}

/** 关联单位与项目；本租户内已软删单位不新增关联（由调用方先按 404 处理）。 */
export async function linkPartyToProject(
  db: Db,
  scope: ProjectScope,
  partyId: string,
): Promise<void> {
  const deletedGuard = (await partiesHasDeletedAt(db))
    ? `WHERE NOT EXISTS (
         SELECT 1 FROM parties
         WHERE tenant_id = $1 AND id = $3 AND deleted_at IS NOT NULL
       )`
    : '';
  await db.query(
    `INSERT INTO project_parties (tenant_id, project_id, party_id)
     SELECT $1::uuid, $2::uuid, $3::uuid
     ${deletedGuard}`,
    [scope.tenantId, scope.projectId, partyId],
  );
}

/** 从项目移除参建单位关联；存在引用该关联的项目成员时由外键拒绝。 */
export async function unlinkPartyFromProject(
  db: Db,
  scope: ProjectScope,
  partyId: string,
): Promise<void> {
  await db.query(
    `DELETE FROM project_parties
     WHERE tenant_id = $1 AND project_id = $2 AND party_id = $3`,
    [scope.tenantId, scope.projectId, partyId],
  );
}

/**
 * 读取单个参建单位。
 * - 带预期类型：严格按类型匹配，用于公司侧单资源接口；
 * - 不带类型：保留「租户 + ID」语义，供施工人员、项目成员等内部查找使用。
 * - 两种调用都排除已软删单位；软删单位不可作为新工人归属、不可新增为项目外部成员。
 */
export async function findPartyById(
  db: Db,
  scope: TenantScope,
  partyId: string,
  expectedType?: PartyType,
): Promise<PartyRecord | null> {
  const params: unknown[] = [scope.tenantId, partyId];
  const typeClause = expectedType === undefined ? '' : ' AND type = $3';
  if (expectedType !== undefined) {
    params.push(expectedType);
  }
  const deletedClause = (await partiesHasDeletedAt(db)) ? ' AND deleted_at IS NULL' : '';
  const hasRegionCodes = await partiesHasRegionCodes(db);
  const result = await db.query<PartyRow>(
    `SELECT ${partyColumns(hasRegionCodes)}
     FROM parties
     WHERE tenant_id = $1 AND id = $2${deletedClause}${typeClause}`,
    params,
  );
  const row = result.rows[0];
  return row === undefined ? null : toPartyRecord(row);
}

/**
 * 工人写入事务先锁单位行，再写工人行。单位软删先以 FOR UPDATE 锁单位行，
 * 再处理联系人检查和项目关联，对工人行只读。工人外键的 KEY SHARE 与此处的 FOR SHARE 兼容。
 */
export async function lockContractorPartyForWorker(
  tx: Db,
  scope: TenantScope,
  partyId: string,
): Promise<boolean> {
  const deletedClause = (await partiesHasDeletedAt(tx)) ? ' AND deleted_at IS NULL' : '';
  const result = await tx.query<{ id: string; type: PartyType }>(
    `SELECT id, type FROM parties
     WHERE tenant_id = $1 AND id = $2${deletedClause}
     FOR SHARE`,
    [scope.tenantId, partyId],
  );
  return result.rows[0]?.type === 'contractor';
}

export interface ListPartiesFilter {
  readonly type: PartyType;
  readonly search: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface ListPartiesResult {
  readonly items: readonly PartyListItem[];
  readonly total: number;
}

/** 名称筛选按字面匹配：转义 LIKE 的通配符，避免用户输入 %/_ 扩大匹配范围。 */
function toLikePattern(search: string): string | null {
  if (search.length === 0) {
    return null;
  }
  return `%${search.replace(/[\\%_]/gu, '\\$&')}%`;
}

/** 公司侧参建单位列表：按类型、名称筛选并分页；返回关联项目以供编辑。 */
export async function listParties(
  db: Db,
  scope: TenantScope,
  filter: ListPartiesFilter,
): Promise<ListPartiesResult> {
  const pattern = toLikePattern(filter.search.trim());
  const offset = (filter.page - 1) * filter.pageSize;
  const hasDeletedAt = await partiesHasDeletedAt(db);
  const hasRegionCodes = await partiesHasRegionCodes(db);
  const deletedClause = hasDeletedAt ? ' AND deleted_at IS NULL' : '';

  const countResult = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total
     FROM parties
     WHERE tenant_id = $1 AND type = $2${deletedClause}
       AND ($3::text IS NULL OR name ILIKE $3 ESCAPE '\\')`,
    [scope.tenantId, filter.type, pattern],
  );

  const listDeletedClause = hasDeletedAt ? ' AND p.deleted_at IS NULL' : '';
  const result = await db.query<PartyListRow>(
    `SELECT ${partyListColumns(hasRegionCodes)}
     FROM parties p
     LEFT JOIN project_parties pp ON pp.tenant_id = p.tenant_id AND pp.party_id = p.id
     WHERE p.tenant_id = $1 AND p.type = $2${listDeletedClause}
       AND ($3::text IS NULL OR p.name ILIKE $3 ESCAPE '\\')
     GROUP BY p.id
     ORDER BY p.created_at, p.id
     LIMIT $4 OFFSET $5`,
    [scope.tenantId, filter.type, pattern, filter.pageSize, offset],
  );

  return {
    items: result.rows.map(toPartyListItem),
    total: countResult.rows[0]?.total ?? 0,
  };
}

/** 读取单个参建单位及其关联项目；类型不符或跨公司一律返回 null。 */
export async function findPartyWithProjects(
  db: Db,
  scope: TenantScope,
  partyId: string,
  type: PartyType,
): Promise<PartyListItem | null> {
  const deletedClause = (await partiesHasDeletedAt(db)) ? ' AND p.deleted_at IS NULL' : '';
  const hasRegionCodes = await partiesHasRegionCodes(db);
  const result = await db.query<PartyListRow>(
    `SELECT ${partyListColumns(hasRegionCodes)}
     FROM parties p
     LEFT JOIN project_parties pp ON pp.tenant_id = p.tenant_id AND pp.party_id = p.id
     WHERE p.tenant_id = $1 AND p.id = $2 AND p.type = $3${deletedClause}
     GROUP BY p.id`,
    [scope.tenantId, partyId, type],
  );
  const row = result.rows[0];
  return row === undefined ? null : toPartyListItem(row);
}

/** 项目关联单独变更时也锁单位，与并发编辑及软删串行。 */
export async function lockPartyForEdit(
  tx: Db,
  scope: TenantScope,
  partyId: string,
  type: PartyType,
): Promise<boolean> {
  const result = await tx.query<{ id: string }>(
    `SELECT id FROM parties
     WHERE tenant_id = $1 AND id = $2 AND type = $3 AND deleted_at IS NULL
     FOR UPDATE`,
    [scope.tenantId, partyId, type],
  );
  return result.rows.length === 1;
}

export interface UpdatePartyInput {
  readonly name?: string;
  readonly creditCode?: string | null;
  readonly region?: string | null;
  readonly regionCodes?: readonly string[] | null;
  readonly contactName?: string | null;
  readonly contactPhone?: string | null;
  readonly remark?: string | null;
}

/** 更新参建单位资料；type 不在可更新字段内，写条件包含预期类型与未软删，跨公司返回 null。 */
export async function updateParty(
  db: Db,
  scope: TenantScope,
  partyId: string,
  type: PartyType,
  input: UpdatePartyInput,
): Promise<PartyRecord | null> {
  const params: unknown[] = [scope.tenantId, partyId, type];
  const assignments: string[] = [];
  const assign = (column: string, value: unknown): void => {
    params.push(value);
    assignments.push(`${column} = $${params.length}`);
  };

  if (input.name !== undefined) assign('name', input.name);
  if (input.creditCode !== undefined) assign('credit_code', input.creditCode);
  if (input.region !== undefined) assign('region', input.region);
  if (input.regionCodes !== undefined) {
    // 升级窗口里列尚不存在，说明结构未升级；不能静默丢弃，也不能写到不存在的列。
    if (!(await partiesHasRegionCodes(db))) {
      throw new Error('参建单位地区路径不可写：当前结构尚未升级（缺少 parties.region_codes）');
    }
    assign('region_codes', input.regionCodes);
  }
  if (input.contactName !== undefined) assign('contact_name', input.contactName);
  if (input.contactPhone !== undefined) assign('contact_phone', input.contactPhone);
  if (input.remark !== undefined) assign('remark', input.remark);

  if (assignments.length === 0) {
    return findPartyById(db, scope, partyId, type);
  }

  const deletedClause = (await partiesHasDeletedAt(db)) ? ' AND deleted_at IS NULL' : '';
  const hasRegionCodes = await partiesHasRegionCodes(db);
  const result = await db.query<PartyRow>(
    `UPDATE parties
     SET ${assignments.join(', ')}
     WHERE tenant_id = $1 AND id = $2 AND type = $3${deletedClause}
     RETURNING ${partyColumns(hasRegionCodes)}`,
    params,
  );
  const row = result.rows[0];
  return row === undefined ? null : toPartyRecord(row);
}

/**
 * 校验项目集合全部为本租户现存项目；任一不存在或属于其他租户时统一按 404 口径拒绝，
 * 不泄露他租户项目是否存在。
 */
export async function assertProjectsInTenant(
  db: Db,
  scope: TenantScope,
  projectIds: readonly string[],
): Promise<void> {
  const uniqueIds = [...new Set(projectIds.map((projectId) => projectId.toLowerCase()))];
  if (uniqueIds.length === 0) {
    return;
  }
  const verified = await db.query<{ id: string }>(
    `SELECT id FROM projects WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
    [scope.tenantId, uniqueIds],
  );
  if (verified.rows.length !== uniqueIds.length) {
    throw new DataError(DATA_ERROR_CODES.projectNotFound, '关联项目不存在或不属于当前公司');
  }
}

/** 读取单位已建立的本租户项目关联，供建设/施工单位选择项目的上限判断使用。 */
export async function listPartyProjectIds(
  db: Db,
  scope: TenantScope,
  partyId: string,
): Promise<ReadonlySet<string>> {
  const result = await db.query<{ project_id: string }>(
    `SELECT project_id FROM project_parties
     WHERE tenant_id = $1 AND party_id = $2`,
    [scope.tenantId, partyId],
  );
  return new Set(result.rows.map((row) => row.project_id));
}

/**
 * 幂等补建单位与项目关联（调用方已校验项目属于本租户且单位可用）。
 * 主管部门显式分配项目时使用：既有 `project_parties` 关联不删除，只补缺失项。
 */
export async function ensurePartyProjectLinks(
  db: Db,
  scope: TenantScope,
  partyId: string,
  projectIds: readonly string[],
): Promise<void> {
  const uniqueIds = [...new Set(projectIds.map((projectId) => projectId.toLowerCase()))];
  if (uniqueIds.length === 0) {
    return;
  }
  await db.query(
    `INSERT INTO project_parties (tenant_id, project_id, party_id)
     SELECT $1, p.id, $2
     FROM projects p
     WHERE p.tenant_id = $1 AND p.id = ANY($3::uuid[])
     ON CONFLICT DO NOTHING`,
    [scope.tenantId, partyId, uniqueIds],
  );
}

/**
 * 用给定项目列表替换参建单位的项目关联。
 * 项目必须全部属于当前租户；移除仍有项目成员挂靠的关联时外键会拒绝。
 * 写入方应传入事务内的 Db，确保项目行锁覆盖后续关联写入。
 */
export async function syncPartyProjects(
  db: Db,
  scope: TenantScope,
  partyId: string,
  projectIds: readonly string[],
): Promise<void> {
  const uniqueIds = [...new Set(projectIds.map((projectId) => projectId.toLowerCase()))];

  // 本租户内已软删的单位不再新增关联，也不在这里清理它的历史关联；
  // 不存在或属于其他公司的单位继续交给插入时的外键报错，保持原契约。
  // 迁移前旧结构还没有 deleted_at 列，此时不存在软删单位，跳过该预检。
  if (await partiesHasDeletedAt(db)) {
    const party = await db.query<{ deleted_at: Date | null }>(
      `SELECT deleted_at FROM parties
       WHERE tenant_id = $1 AND id = $2`,
      [scope.tenantId, partyId],
    );
    const partyRow = party.rows[0];
    if (partyRow !== undefined && partyRow.deleted_at !== null) {
      return;
    }
  }

  if (uniqueIds.length > 0) {
    const existingIds = await listPartyProjectIds(db, scope, partyId);
    const addedIds = uniqueIds.filter((id) => !existingIds.has(id));
    const retainedIds = uniqueIds.filter((id) => existingIds.has(id));

    if (addedIds.length > 0) {
      const verified = await db.query<{ id: string }>(
        `SELECT id FROM projects WHERE tenant_id = $1 AND id = ANY($2::uuid[])
         ORDER BY id FOR KEY SHARE`,
        [scope.tenantId, addedIds],
      );
      if (verified.rows.length !== addedIds.length) {
        throw new DataError(DATA_ERROR_CODES.projectNotFound, '关联项目不存在或不属于当前公司');
      }
    }
    // 保留项目只复核存在性，避免单位停用已锁项目成员时再等待硬删持有的项目锁。
    await assertProjectsInTenant(db, scope, retainedIds);
  }

  await db.query(
    `DELETE FROM project_parties
     WHERE tenant_id = $1 AND party_id = $2 AND NOT (project_id = ANY($3::uuid[]))`,
    [scope.tenantId, partyId, uniqueIds],
  );
  await db.query(
    `INSERT INTO project_parties (tenant_id, project_id, party_id)
     SELECT $1, p.id, $2
     FROM projects p
     WHERE p.tenant_id = $1 AND p.id = ANY($3::uuid[])
     ON CONFLICT DO NOTHING`,
    [scope.tenantId, partyId, uniqueIds],
  );
}
