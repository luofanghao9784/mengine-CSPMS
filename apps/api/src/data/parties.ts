import type { ProjectScope, TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import type { PartyRecord, PartyType } from './types.ts';

interface PartyRow {
  id: string;
  tenant_id: string;
  type: PartyType;
  name: string;
  credit_code: string | null;
  region: string | null;
  created_at: Date;
  updated_at: Date;
}

function toPartyRecord(row: PartyRow): PartyRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    type: row.type,
    name: row.name,
    creditCode: row.credit_code,
    region: row.region,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface CreatePartyInput {
  readonly type: PartyType;
  readonly name: string;
  readonly creditCode?: string | null;
  readonly region?: string | null;
}

export async function createParty(
  db: Db,
  scope: TenantScope,
  input: CreatePartyInput,
): Promise<PartyRecord> {
  const result = await db.query<PartyRow>(
    `INSERT INTO parties (tenant_id, type, name, credit_code, region)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, tenant_id, type, name, credit_code, region, created_at, updated_at`,
    [scope.tenantId, input.type, input.name, input.creditCode ?? null, input.region ?? null],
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

export async function findPartyById(
  db: Db,
  scope: TenantScope,
  partyId: string,
): Promise<PartyRecord | null> {
  const result = await db.query<PartyRow>(
    `SELECT id, tenant_id, type, name, credit_code, region, created_at, updated_at
     FROM parties WHERE tenant_id = $1 AND id = $2`,
    [scope.tenantId, partyId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toPartyRecord(row);
}