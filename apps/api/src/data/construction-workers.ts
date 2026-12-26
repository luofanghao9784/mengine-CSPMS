import type { TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';

export type WorkerGender = 'male' | 'female';

interface WorkerPeriod {
  projectName: string;
  enteredOn: string;
  leftOn: string;
}

export interface ConstructionWorkerRecord {
  readonly previousProjects: WorkerPeriod[];
  readonly onSite: boolean;
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly gender: WorkerGender | null;
  readonly idCardLast6: string | null;
  readonly hometown: string | null;
  /** 进场时间，`YYYY-MM-DD`；可空。 */
  readonly entryTime: string | null;
  /** 出场时间，`YYYY-MM-DD`；可空，且不得早于进场时间（数据库 CHECK 兜底）。 */
  readonly screenTime: string | null;
  readonly tel: string | null;
  readonly partyId: string | null;
  readonly partyName: string | null;
  readonly projectId: string | null;
  readonly projectName: string | null;
  /** 工种；列表列名为「人员岗位」（立达口径）。 */
  readonly position: string | null;
  readonly isMigrantWorker: boolean;
  readonly isUnpaidWages: boolean;
  readonly isSignAContract: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ConstructionWorkerInput {
  readonly name: string;
  readonly gender: WorkerGender | null;
  readonly idCardLast6: string | null;
  readonly hometown: string | null;
  readonly entryTime: string | null;
  readonly screenTime: string | null;
  readonly tel: string | null;
  readonly partyId: string | null;
  readonly projectId: string | null;
  readonly position: string | null;
  readonly isMigrantWorker: boolean;
  readonly isUnpaidWages: boolean;
  readonly isSignAContract: boolean;
}

export interface ConstructionWorkerListQuery {
  readonly name?: string;
  readonly projectId?: string;
  readonly partyId?: string;
  readonly onSite?: boolean;
  readonly page: number;
  readonly pageSize: number;
}

export interface ConstructionWorkerListResult {
  readonly items: readonly ConstructionWorkerRecord[];
  readonly total: number;
}

interface ConstructionWorkerRow {
  id: string;
  tenant_id: string;
  name: string;
  gender: WorkerGender | null;
  id_card_last6: string | null;
  hometown: string | null;
  entry_time: string | null;
  screen_time: string | null;
  tel: string | null;
  party_id: string | null;
  project_id: string | null;
  position: string | null;
  is_migrant_worker: boolean;
  is_unpaid_wages: boolean;
  is_sign_a_contract: boolean;
  created_at: Date;
  updated_at: Date;
  party_name: string | null;
  project_name: string | null;
  previous_projects: WorkerPeriod[];
  on_site: boolean;
}

export const WORKER_ON_SITE = `w.project_id IS NOT NULL
  AND COALESCE(w.entry_time, (w.created_at AT TIME ZONE 'Asia/Shanghai')::date) <= (now() AT TIME ZONE 'Asia/Shanghai')::date
  AND (w.screen_time IS NULL OR w.screen_time > (now() AT TIME ZONE 'Asia/Shanghai')::date)`;

const WORKER_SELECT = `SELECT w.id, w.tenant_id, w.name, w.gender, w.id_card_last6, w.hometown,
         w.entry_time, w.screen_time, w.tel, w.party_id, w.project_id, w.position,
         w.is_migrant_worker, w.is_unpaid_wages, w.is_sign_a_contract,
         w.created_at, w.updated_at,
         p.name AS party_name, pr.name AS project_name, (${WORKER_ON_SITE}) AS on_site,
         COALESCE((
           SELECT json_agg(json_build_object(
             'projectName', old.name, 'enteredOn', period.entered_on, 'leftOn', period.left_on
           ) ORDER BY period.left_on DESC)
           FROM worker_project_periods period
           JOIN projects old ON old.tenant_id = period.tenant_id AND old.id = period.project_id
           WHERE period.tenant_id = w.tenant_id AND period.worker_id = w.id
         ), '[]'::json) AS previous_projects
  FROM construction_workers w
  LEFT JOIN parties p ON p.tenant_id = w.tenant_id AND p.id = w.party_id
  LEFT JOIN projects pr ON pr.tenant_id = w.tenant_id AND pr.id = w.project_id`;

function toRecord(row: ConstructionWorkerRow): ConstructionWorkerRecord {
  return {
    id: row.id,
    previousProjects: row.previous_projects,
    onSite: row.on_site,
    tenantId: row.tenant_id,
    name: row.name,
    gender: row.gender,
    idCardLast6: row.id_card_last6,
    hometown: row.hometown,
    entryTime: row.entry_time,
    screenTime: row.screen_time,
    tel: row.tel,
    partyId: row.party_id,
    partyName: row.party_name,
    projectId: row.project_id,
    projectName: row.project_name,
    position: row.position,
    isMigrantWorker: row.is_migrant_worker,
    isUnpaidWages: row.is_unpaid_wages,
    isSignAContract: row.is_sign_a_contract,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 姓名筛选按字面匹配 `%`、`_`，避免用户输入的通配符扩大结果集。 */
function escapeLikePattern(value: string): string {
  return value.replace(/[!%_]/gu, (char) => `!${char}`);
}

function normalizeNameFilter(name: string | undefined): string | null {
  const trimmed = name?.trim() ?? '';
  return trimmed.length === 0 ? null : escapeLikePattern(trimmed);
}

/** 公司级花名册：按姓名筛选并分页；只查本公司的施工人员。 */
export async function listConstructionWorkers(
  db: Db,
  scope: TenantScope,
  query: ConstructionWorkerListQuery,
): Promise<ConstructionWorkerListResult> {
  const pattern = normalizeNameFilter(query.name);
  const params = [scope.tenantId, pattern, query.projectId ?? null, query.partyId ?? null, query.onSite ?? null];
  const where = `WHERE w.tenant_id = $1
    AND ($2::text IS NULL OR w.name ILIKE '%' || $2 || '%' ESCAPE '!')
    AND ($3::uuid IS NULL OR w.project_id = $3)
    AND ($4::uuid IS NULL OR w.party_id = $4)
    AND ($5::boolean IS NULL OR (${WORKER_ON_SITE}) = $5)`;

  const rows = await db.query<ConstructionWorkerRow>(
    `${WORKER_SELECT}
     ${where}
     ORDER BY w.created_at DESC, w.id DESC
     LIMIT $6 OFFSET $7`,
    [...params, query.pageSize, (query.page - 1) * query.pageSize],
  );

  const counted = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total
     FROM construction_workers w
     ${where}`,
    params,
  );

  return {
    items: rows.rows.map(toRecord),
    total: counted.rows[0]?.total ?? 0,
  };
}

/** 按 ID 读取本公司施工人员；跨公司一律返回 null。 */
export async function findConstructionWorkerById(
  db: Db,
  scope: TenantScope,
  workerId: string,
  forUpdate = false,
): Promise<ConstructionWorkerRecord | null> {
  const result = await db.query<ConstructionWorkerRow>(
    `${WORKER_SELECT}
     WHERE w.tenant_id = $1 AND w.id = $2 ${forUpdate ? 'FOR UPDATE OF w' : ''}`,
    [scope.tenantId, workerId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toRecord(row);
}

export async function createConstructionWorker(
  db: Db,
  scope: TenantScope,
  input: ConstructionWorkerInput,
): Promise<ConstructionWorkerRecord> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO construction_workers
       (tenant_id, name, gender, id_card_last6, hometown, entry_time, screen_time, tel,
        party_id, project_id, position, is_migrant_worker, is_unpaid_wages, is_sign_a_contract)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING id`,
    [
      scope.tenantId,
      input.name,
      input.gender,
      input.idCardLast6,
      input.hometown,
      input.entryTime,
      input.screenTime,
      input.tel,
      input.partyId,
      input.projectId,
      input.position,
      input.isMigrantWorker,
      input.isUnpaidWages,
      input.isSignAContract,
    ],
  );
  const created = result.rows[0];
  if (created === undefined) {
    throw new Error('创建施工人员失败：没有返回行');
  }
  const record = await findConstructionWorkerById(db, scope, created.id);
  if (record === null) {
    throw new Error('创建施工人员后未能读回');
  }
  return record;
}

/** 更新本公司施工人员；只更新传入字段，跨公司返回 null。 */
export async function updateConstructionWorker(
  db: Db,
  scope: TenantScope,
  workerId: string,
  input: Partial<ConstructionWorkerInput>,
): Promise<ConstructionWorkerRecord | null> {
  const params: unknown[] = [scope.tenantId, workerId];
  const assignments: string[] = [];
  const assign = (column: string, value: unknown): void => {
    params.push(value);
    assignments.push(`${column} = $${params.length}`);
  };

  if (input.name !== undefined) assign('name', input.name);
  if (input.gender !== undefined) assign('gender', input.gender);
  if (input.idCardLast6 !== undefined) assign('id_card_last6', input.idCardLast6);
  if (input.hometown !== undefined) assign('hometown', input.hometown);
  if (input.entryTime !== undefined) assign('entry_time', input.entryTime);
  if (input.screenTime !== undefined) assign('screen_time', input.screenTime);
  if (input.tel !== undefined) assign('tel', input.tel);
  if (input.partyId !== undefined) assign('party_id', input.partyId);
  if (input.projectId !== undefined) assign('project_id', input.projectId);
  if (input.position !== undefined) assign('position', input.position);
  if (input.isMigrantWorker !== undefined) assign('is_migrant_worker', input.isMigrantWorker);
  if (input.isUnpaidWages !== undefined) assign('is_unpaid_wages', input.isUnpaidWages);
  if (input.isSignAContract !== undefined) assign('is_sign_a_contract', input.isSignAContract);

  if (assignments.length === 0) {
    return findConstructionWorkerById(db, scope, workerId);
  }

  const result = await db.query<{ id: string }>(
    `UPDATE construction_workers
     SET ${assignments.join(', ')}
     WHERE tenant_id = $1 AND id = $2
     RETURNING id`,
    params,
  );
  if (result.rows[0] === undefined) {
    return null;
  }
  return findConstructionWorkerById(db, scope, workerId);
}

export type DeleteConstructionWorkersResult = 'deleted' | 'not-found';

/**
 * 物理删除本公司施工人员（立达为直接删除）。
 * 批量删除放在同一事务里，只要有一个 ID 不属于本公司就整体回滚，不留半截数据。
 */
export async function deleteConstructionWorkers(
  db: Db,
  scope: TenantScope,
  workerIds: readonly string[],
): Promise<DeleteConstructionWorkersResult> {
  const uniqueIds = [...new Set(workerIds)];
  return db.transaction(async (tx) => {
    const existing = await tx.query<{ id: string }>(
      `SELECT id FROM construction_workers
       WHERE tenant_id = $1 AND id = ANY($2::uuid[])
       FOR UPDATE`,
      [scope.tenantId, uniqueIds],
    );
    if (existing.rows.length !== uniqueIds.length) {
      return 'not-found';
    }
    await tx.query(
      `DELETE FROM construction_workers
       WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
      [scope.tenantId, uniqueIds],
    );
    return 'deleted';
  });
}