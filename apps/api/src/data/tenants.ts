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