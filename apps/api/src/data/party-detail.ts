import type { TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { findPartyWithProjects } from './parties.ts';
import type { PartyDetail, PartyDetailAccount, PartyType } from './types.ts';

interface AccountRow {
  member_id: string;
  name: string;
  phone: string;
  is_active: boolean;
  party_access: number | null;
  project_ids: string[] | null;
}

interface ProjectRow {
  id: string;
  name: string;
}

function toAccount(row: AccountRow): PartyDetailAccount {
  return {
    memberId: row.member_id,
    name: row.name,
    phone: row.phone,
    isActive: row.is_active,
    partyAccess: row.party_access,
    projectIds: [...(row.project_ids ?? [])],
  };
}

/**
 * 读取单个参建单位详情：单位资料、已开账号与项目关系分开返回。
 *
 * 单位查询按租户 + 预期类型 + ID + 未软删定位；类型不符、跨公司或已软删一律 null。
 * 账号只取本租户 `kind='external'`、挂在该单位且未软删的成员；个人项目按
 * `tenant_id + tenant_member_id + is_active` 回读，与单位候选项目分开返回。
 * 项目只取本租户尚未删除的项目。
 */
export async function findPartyDetail(
  db: Db,
  scope: TenantScope,
  partyId: string,
  type: PartyType,
): Promise<PartyDetail | null> {
  const party = await findPartyWithProjects(db, scope, partyId, type);
  if (party === null) {
    return null;
  }

  const accounts = await db.query<AccountRow>(
    `SELECT m.id AS member_id, u.display_name AS name, u.phone, m.is_active, m.party_access,
            COALESCE(array_agg(pm.project_id::text) FILTER (WHERE pm.project_id IS NOT NULL),
              ARRAY[]::text[]) AS project_ids
     FROM tenant_members m
     INNER JOIN users u ON u.id = m.user_id
     LEFT JOIN project_members pm
       ON pm.tenant_id = m.tenant_id AND pm.tenant_member_id = m.id AND pm.is_active = TRUE
     WHERE m.tenant_id = $1 AND m.party_id = $2
       AND m.kind = 'external' AND m.deleted_at IS NULL
     GROUP BY m.id, u.display_name, u.phone, m.is_active, m.party_access, m.created_at
     ORDER BY m.created_at, u.display_name, m.id`,
    [scope.tenantId, partyId],
  );

  const projects = await db.query<ProjectRow>(
    `SELECT p.id, p.name
     FROM project_parties pp
     INNER JOIN projects p ON p.tenant_id = pp.tenant_id AND p.id = pp.project_id
     WHERE pp.tenant_id = $1 AND pp.party_id = $2
     ORDER BY p.name, p.id`,
    [scope.tenantId, partyId],
  );

  return {
    party,
    accounts: accounts.rows.map(toAccount),
    projects: projects.rows.map((row) => ({ id: row.id, name: row.name })),
  };
}