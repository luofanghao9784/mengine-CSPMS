import type { TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';

/**
 * F-95e 公司成员电子签名元数据。
 *
 * 文件本体由 `files/storage.ts` 保存在服务端生成的 `<tenantId>/sig/<UUID>`；
 * 本模块只读写成员行上的元数据，不保存用户文件名，也从不把存储键回传给前端。
 * 上传不校验类型与大小（只有存储基础设施的 FILE_MAX_BYTES 上限），
 * `contentType` 是客户端声明的类型，仅在读取时用于决定能否按位图输出。
 */

export interface CompanyMemberSignatureRecord {
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly contentType: string;
  readonly updatedAt: string;
}

export interface CompanyMemberSignatureWriteResult {
  readonly record: CompanyMemberSignatureRecord;
  /** 替换前的存储键；由路由在数据库写入成功后清理旧文件。 */
  readonly previousStorageKey: string | null;
}

interface SignatureRow {
  signature_storage_key: string | null;
  signature_size_bytes: string | number | null;
  signature_content_type: string | null;
  signature_updated_at: Date | null;
}

const MEMBER_TARGET = `tenant_id = $1 AND id = $2 AND kind = 'staff' AND party_id IS NULL`;

function toRecord(row: SignatureRow): CompanyMemberSignatureRecord {
  if (
    row.signature_storage_key === null ||
    row.signature_size_bytes === null ||
    row.signature_content_type === null ||
    row.signature_updated_at === null
  ) {
    throw new Error('成员签名元数据不完整');
  }
  return {
    storageKey: row.signature_storage_key,
    sizeBytes: Number(row.signature_size_bytes),
    contentType: row.signature_content_type,
    updatedAt: row.signature_updated_at.toISOString(),
  };
}

/** 读取成员签名元数据；成员不存在、无签名或不属于本租户时一律返回 null。 */
export async function findCompanyMemberSignature(
  db: Db,
  scope: TenantScope,
  memberId: string,
): Promise<CompanyMemberSignatureRecord | null> {
  const result = await db.query<SignatureRow>(
    `SELECT signature_storage_key, signature_size_bytes, signature_content_type, signature_updated_at
     FROM tenant_members
     WHERE ${MEMBER_TARGET} AND signature_storage_key IS NOT NULL`,
    [scope.tenantId, memberId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toRecord(row);
}

async function lockMemberSignatureRow(
  tx: Db,
  scope: TenantScope,
  memberId: string,
): Promise<SignatureRow> {
  const result = await tx.query<SignatureRow>(
    `SELECT signature_storage_key, signature_size_bytes, signature_content_type, signature_updated_at
     FROM tenant_members
     WHERE ${MEMBER_TARGET}
     FOR UPDATE`,
    [scope.tenantId, memberId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
  }
  return row;
}

export interface SetCompanyMemberSignatureInput {
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly contentType: string;
}

/**
 * 保存/替换成员签名。事务内先 `FOR UPDATE` 锁住成员行，返回旧存储键；
 * 并发替换会串行执行，路由只在数据库成功提交后清理旧文件，不会留下两条有效引用。
 */
export async function setCompanyMemberSignature(
  db: Db,
  scope: TenantScope,
  memberId: string,
  input: SetCompanyMemberSignatureInput,
): Promise<CompanyMemberSignatureWriteResult> {
  return db.transaction(async (tx) => {
    const current = await lockMemberSignatureRow(tx, scope, memberId);
    const updated = await tx.query<SignatureRow>(
      `UPDATE tenant_members
       SET signature_storage_key = $3,
           signature_size_bytes = $4,
           signature_content_type = $5,
           signature_updated_at = NOW()
       WHERE ${MEMBER_TARGET}
       RETURNING signature_storage_key, signature_size_bytes,
                 signature_content_type, signature_updated_at`,
      [scope.tenantId, memberId, input.storageKey, input.sizeBytes, input.contentType],
    );
    const row = updated.rows[0];
    if (row === undefined) {
      throw new DataError(DATA_ERROR_CODES.memberNotFound, '成员不存在');
    }
    return { record: toRecord(row), previousStorageKey: current.signature_storage_key };
  });
}

/**
 * 清空成员签名。没有签名时幂等返回 null；成员不存在时抛 memberNotFound。
 */
export async function clearCompanyMemberSignature(
  db: Db,
  scope: TenantScope,
  memberId: string,
): Promise<string | null> {
  return db.transaction(async (tx) => {
    const current = await lockMemberSignatureRow(tx, scope, memberId);
    if (current.signature_storage_key === null) {
      return null;
    }
    await tx.query(
      `UPDATE tenant_members
       SET signature_storage_key = NULL,
           signature_size_bytes = NULL,
           signature_content_type = NULL,
           signature_updated_at = NULL
       WHERE ${MEMBER_TARGET}`,
      [scope.tenantId, memberId],
    );
    return current.signature_storage_key;
  });
}