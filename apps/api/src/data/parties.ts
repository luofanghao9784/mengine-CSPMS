import type { ProjectScope, TenantScope } from '../permissions/scope.ts';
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
}

const PARTY_COLUMNS = `id, tenant_id, type, name, credit_code, region,
  contact_name, contact_phone, remark, is_active, created_at, updated_at`;

const PARTY_LIST_COLUMNS = `p.id, p.tenant_id, p.type, p.name, p.credit_code, p.region,
  p.contact_name, p.contact_phone, p.remark, p.is_active, p.created_at, p.updated_at,
  COALESCE(array_agg(pp.project_id::text) FILTER (WHERE pp.project_id IS NOT NULL), ARRAY[]::text[])
    AS project_ids,
  count(pp.project_id)::int AS project_count,
  COALESCE((
    SELECT count(*)::int FROM construction_workers cw
    WHERE cw.tenant_id = p.tenant_id AND cw.party_id = p.id
  ), 0) AS worker_count`;

function toPartyRecord(row: PartyRow): PartyRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    type: row.type,
    name: row.name,
    creditCode: row.credit_code,
    region: row.region,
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
  };
}

export interface CreatePartyInput {
  readonly type: PartyType;
  readonly name: string;
  readonly creditCode?: string | null;
  readonly region?: string | null;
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
  const result = await db.query<PartyRow>(
    `INSERT INTO parties
       (tenant_id, type, name, credit_code, region, contact_name, contact_phone, remark, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING ${PARTY_COLUMNS}`,
    [
      scope.tenantId,
      input.type,
      input.name,
      input.creditCode ?? null,
      input.region ?? null,
      input.contactName ?? null,
      input.contactPhone ?? null,
      input.remark ?? null,
      input.isActive ?? true,
    ],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('创建参建单位失败：没有返回行');
  }
  return toPartyRecord(row);
}

export async function linkPartyToProject(
  db: Db,
  scope: ProjectScope,
  partyId: string,
): Promise<void> {
  await db.query(
    `INSERT INTO project_parties (tenant_id, project_id, party_id)
     VALUES ($1, $2, $3)`,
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
 * - 带预期类型：严格按类型匹配且只认未软删，用于公司侧单资源接口；
 * - 不带类型：保留原有「租户 + ID」语义，供施工人员、项目成员等内部查找使用。
 */
export async function findPartyById(
  db: Db,
  scope: TenantScope,
  partyId: string,
  expectedType?: PartyType,
): Promise<PartyRecord | null> {
  const params: unknown[] = [scope.tenantId, partyId];
  const typeClause =
    expectedType === undefined ? '' : ' AND type = $3 AND deleted_at IS NULL';
  if (expectedType !== undefined) {
    params.push(expectedType);
  }
  const result = await db.query<PartyRow>(
    `SELECT ${PARTY_COLUMNS}
     FROM parties WHERE tenant_id = $1 AND id = $2${typeClause}`,
    params,
  );
  const row = result.rows[0];
  return row === undefined ? null : toPartyRecord(row);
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

  const countResult = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total
     FROM parties
     WHERE tenant_id = $1 AND type = $2
       AND ($3::text IS NULL OR name ILIKE $3 ESCAPE '\\')`,
    [scope.tenantId, filter.type, pattern],
  );

  const result = await db.query<PartyListRow>(
    `SELECT ${PARTY_LIST_COLUMNS}
     FROM parties p
     LEFT JOIN project_parties pp ON pp.tenant_id = p.tenant_id AND pp.party_id = p.id
     WHERE p.tenant_id = $1 AND p.type = $2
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
  const result = await db.query<PartyListRow>(
    `SELECT ${PARTY_LIST_COLUMNS}
     FROM parties p
     LEFT JOIN project_parties pp ON pp.tenant_id = p.tenant_id AND pp.party_id = p.id
     WHERE p.tenant_id = $1 AND p.id = $2 AND p.type = $3 AND p.deleted_at IS NULL
     GROUP BY p.id`,
    [scope.tenantId, partyId, type],
  );
  const row = result.rows[0];
  return row === undefined ? null : toPartyListItem(row);
}

export interface UpdatePartyInput {
  readonly name?: string;
  readonly creditCode?: string | null;
  readonly region?: string | null;
  readonly contactName?: string | null;
  readonly contactPhone?: string | null;
  readonly remark?: string | null;
  readonly isActive?: boolean;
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
  if (input.contactName !== undefined) assign('contact_name', input.contactName);
  if (input.contactPhone !== undefined) assign('contact_phone', input.contactPhone);
  if (input.remark !== undefined) assign('remark', input.remark);
  if (input.isActive !== undefined) assign('is_active', input.isActive);

  if (assignments.length === 0) {
    return findPartyById(db, scope, partyId, type);
  }

  const result = await db.query<PartyRow>(
    `UPDATE parties
     SET ${assignments.join(', ')}
     WHERE tenant_id = $1 AND id = $2 AND type = $3 AND deleted_at IS NULL
     RETURNING ${PARTY_COLUMNS}`,
    params,
  );
  const row = result.rows[0];
  return row === undefined ? null : toPartyRecord(row);
}

/**
 * 用给定项目列表替换参建单位的项目关联。
 * 项目必须全部属于当前租户；移除仍有项目成员挂靠的关联时外键会拒绝。
 */
export async function syncPartyProjects(
  db: Db,
  scope: TenantScope,
  partyId: string,
  projectIds: readonly string[],
): Promise<void> {
  const uniqueIds = [...new Set(projectIds)];

  if (uniqueIds.length > 0) {
    const verified = await db.query<{ id: string }>(
      `SELECT id FROM projects WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
      [scope.tenantId, uniqueIds],
    );
    if (verified.rows.length !== uniqueIds.length) {
      throw new DataError(DATA_ERROR_CODES.projectNotFound, '关联项目不存在或不属于当前公司');
    }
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

export type DeletePartyResult = 'deleted' | 'not-found' | 'in-use';

function isForeignKeyViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23503'
  );
}

/** 删除参建单位：类型不符视为不存在；有项目成员或外部联系人挂靠时返回 `in-use`，否则连同项目关联一起清理。 */
export async function deleteParty(
  db: Db,
  scope: TenantScope,
  partyId: string,
  type: PartyType,
): Promise<DeletePartyResult> {
  try {
    return await db.transaction(async (tx) => {
      const exists = await tx.query<{ id: string }>(
        `SELECT id FROM parties
         WHERE tenant_id = $1 AND id = $2 AND type = $3 AND deleted_at IS NULL
         FOR UPDATE`,
        [scope.tenantId, partyId, type],
      );
      if (exists.rows[0] === undefined) {
        return 'not-found';
      }

      const references = await tx.query<{
        has_project_member: boolean;
        has_tenant_member: boolean;
      }>(
        `SELECT
           EXISTS (
             SELECT 1 FROM project_members WHERE tenant_id = $1 AND party_id = $2
           ) AS has_project_member,
           EXISTS (
             SELECT 1 FROM tenant_members WHERE tenant_id = $1 AND party_id = $2
           ) AS has_tenant_member`,
        [scope.tenantId, partyId],
      );
      const row = references.rows[0];
      if (row?.has_project_member === true || row?.has_tenant_member === true) {
        return 'in-use';
      }

      await tx.query(
        `DELETE FROM project_parties WHERE tenant_id = $1 AND party_id = $2`,
        [scope.tenantId, partyId],
      );
      await tx.query(
        `DELETE FROM parties
         WHERE tenant_id = $1 AND id = $2 AND type = $3 AND deleted_at IS NULL`,
        [scope.tenantId, partyId, type],
      );
      return 'deleted';
    });
  } catch (error) {
    // 预检之后仍可能被外键（如租户成员、项目成员）拦下；删除场景统一视为仍有挂靠。
    if (isForeignKeyViolation(error)) {
      return 'in-use';
    }
    throw error;
  }
}
