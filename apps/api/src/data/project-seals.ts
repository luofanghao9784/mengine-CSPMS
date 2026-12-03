import type { TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import type { ProjectStatus } from './types.ts';

/**
 * F-96e 项目电子章元数据。
 *
 * 文件本体由 `files/storage.ts` 保存在服务端生成的 `<tenantId>/seal/<UUID>`；
 * 本模块只读写项目行上的元数据，不保存用户文件名，也从不把存储键回传给前端。
 * 上传不校验类型与大小（只有存储基础设施的 FILE_MAX_BYTES 上限），
 * `contentType` 是客户端声明的类型，仅在读取时用于决定能否按位图输出。
 *
 * 写入/删除沿用现有「编辑项目」的状态规则：已结束（closed）项目不可编辑，
 * 与 `project-seals` 路由的 409 口径一致，不新增状态规则。
 */

export interface ProjectSealRecord {
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly contentType: string;
  readonly updatedAt: string;
}

export interface ProjectSealWriteResult {
  readonly record: ProjectSealRecord;
  /** 替换前的存储键；由路由在数据库写入成功后清理旧文件。 */
  readonly previousStorageKey: string | null;
}

interface ProjectSealRow {
  seal_storage_key: string | null;
  seal_size_bytes: string | number | null;
  seal_content_type: string | null;
  seal_updated_at: Date | null;
}

interface ProjectLockRow extends ProjectSealRow {
  status: ProjectStatus;
}

const PROJECT_TARGET = 'tenant_id = $1 AND id = $2';

function toRecord(row: ProjectSealRow): ProjectSealRecord {
  if (
    row.seal_storage_key === null ||
    row.seal_size_bytes === null ||
    row.seal_content_type === null ||
    row.seal_updated_at === null
  ) {
    throw new Error('项目电子章元数据不完整');
  }
  return {
    storageKey: row.seal_storage_key,
    sizeBytes: Number(row.seal_size_bytes),
    contentType: row.seal_content_type,
    updatedAt: row.seal_updated_at.toISOString(),
  };
}

/** 读取项目电子章元数据；项目不存在、无电子章或不属于本租户时一律返回 null。 */
export async function findProjectSeal(
  db: Db,
  scope: TenantScope,
  projectId: string,
): Promise<ProjectSealRecord | null> {
  const result = await db.query<ProjectSealRow>(
    `SELECT seal_storage_key, seal_size_bytes, seal_content_type, seal_updated_at
     FROM projects
     WHERE ${PROJECT_TARGET} AND seal_storage_key IS NOT NULL`,
    [scope.tenantId, projectId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toRecord(row);
}

async function lockProjectSealRow(
  tx: Db,
  scope: TenantScope,
  projectId: string,
): Promise<ProjectLockRow> {
  const result = await tx.query<ProjectLockRow>(
    `SELECT status, seal_storage_key, seal_size_bytes, seal_content_type, seal_updated_at
     FROM projects
     WHERE ${PROJECT_TARGET}
     FOR UPDATE`,
    [scope.tenantId, projectId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new DataError(DATA_ERROR_CODES.projectNotFound, '项目不存在');
  }
  if (row.status === 'closed') {
    throw new DataError(DATA_ERROR_CODES.projectClosed, '已结束项目不可编辑');
  }
  return row;
}

export interface SetProjectSealInput {
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly contentType: string;
}

/**
 * 保存/替换项目电子章。事务内先 `FOR UPDATE` 锁住项目行，返回旧存储键；
 * 并发替换会串行执行，路由只在数据库成功提交后清理旧文件，不会留下两条有效引用。
 */
export async function setProjectSeal(
  db: Db,
  scope: TenantScope,
  projectId: string,
  input: SetProjectSealInput,
): Promise<ProjectSealWriteResult> {
  return db.transaction(async (tx) => {
    const current = await lockProjectSealRow(tx, scope, projectId);
    const updated = await tx.query<ProjectSealRow>(
      `UPDATE projects
       SET seal_storage_key = $3,
           seal_size_bytes = $4,
           seal_content_type = $5,
           seal_updated_at = NOW()
       WHERE ${PROJECT_TARGET}
       RETURNING seal_storage_key, seal_size_bytes,
                 seal_content_type, seal_updated_at`,
      [scope.tenantId, projectId, input.storageKey, input.sizeBytes, input.contentType],
    );
    const row = updated.rows[0];
    if (row === undefined) {
      throw new DataError(DATA_ERROR_CODES.projectNotFound, '项目不存在');
    }
    return { record: toRecord(row), previousStorageKey: current.seal_storage_key };
  });
}

/**
 * 清空项目电子章。没有电子章时幂等返回 null；项目不存在或已结束时抛对应业务错误。
 */
export async function clearProjectSeal(
  db: Db,
  scope: TenantScope,
  projectId: string,
): Promise<string | null> {
  return db.transaction(async (tx) => {
    const current = await lockProjectSealRow(tx, scope, projectId);
    if (current.seal_storage_key === null) {
      return null;
    }
    await tx.query(
      `UPDATE projects
       SET seal_storage_key = NULL,
           seal_size_bytes = NULL,
           seal_content_type = NULL,
           seal_updated_at = NULL
       WHERE ${PROJECT_TARGET}`,
      [scope.tenantId, projectId],
    );
    return current.seal_storage_key;
  });
}