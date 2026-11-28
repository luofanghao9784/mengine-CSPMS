import type { TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import type { ProjectRecord, ProjectStatus } from './types.ts';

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