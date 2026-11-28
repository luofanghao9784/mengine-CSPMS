import type { Db } from './db.ts';
import type { TenantRecord } from './types.ts';

interface TenantRow {
  id: string;
  name: string;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

function toTenantRecord(row: TenantRow): TenantRecord {
  return {
    id: row.id,
    name: row.name,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function createTenant(db: Db, name: string): Promise<TenantRecord> {
  const result = await db.query<TenantRow>(
    `INSERT INTO tenants (name) VALUES ($1)
     RETURNING id, name, is_active, created_at, updated_at`,
    [name],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('创建租户失败：没有返回行');
  }
  return toTenantRecord(row);
}

/** 在事务内按名称锁定租户行，供开租户幂等判断。 */
export async function findTenantByNameForUpdate(db: Db, name: string): Promise<TenantRecord | null> {
  const result = await db.query<TenantRow>(
    `SELECT id, name, is_active, created_at, updated_at
     FROM tenants WHERE name = $1
     FOR UPDATE`,
    [name],
  );
  const row = result.rows[0];
  return row === undefined ? null : toTenantRecord(row);
}

/** 租户是否已有启用的主管理员成员。 */
export async function tenantHasActiveOwner(db: Db, tenantId: string): Promise<boolean> {
  const result = await db.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM tenant_members
       WHERE tenant_id = $1 AND is_owner = TRUE AND is_active = TRUE
     ) AS exists`,
    [tenantId],
  );
  return result.rows[0]?.exists === true;
}