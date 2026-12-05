import type { TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import type { PartyType } from './types.ts';

/**
 * F-97-7 参建单位与其外部联系人生命周期的数据规则。
 *
 * 本文件所有导出写函数都只接收调用方已开启的事务，不自己开事务；任一步失败由调用方
 * 整体回滚。锁顺序统一为「先锁单位行，再按 `id` 升序锁联系人行」，避免与停用单位、
 * 删除单位并发时交叉加锁。
 *
 * 返回的 `affectedUserIds` 是本次真实状态转换影响到、需要全局吊销会话的用户；
 * 重复操作或已是目标状态时返回空列表，调用方不得晋升版本。
 */

/** 单位启停结果：`not-found` 表示单位不存在、类型不符或已软删。 */
export type PartyTransitionResult =
  | 'not-found'
  | { readonly affectedUserIds: readonly string[] };

/** 单位删除预检原因；文案由路由层按本租户可理解的说法输出，不含内部标识。 */
export type PartyDeleteReason = 'contacts' | 'project-members' | 'workers';

export type PartyDeleteCheck =
  | 'not-found'
  | { readonly canDelete: true }
  | { readonly canDelete: false; readonly reason: PartyDeleteReason };

export type PartyDeleteResult =
  | { readonly outcome: 'not-found' }
  | { readonly outcome: 'in-use'; readonly reason: PartyDeleteReason }
  | { readonly outcome: 'deleted'; readonly affectedUserIds: readonly string[] };

interface ContactRow {
  id: string;
  user_id: string;
  party_id: string | null;
  kind: 'staff' | 'external';
  is_active: boolean;
  deleted_at: Date | null;
}

interface LockedContact {
  readonly contact: ContactRow;
  readonly partyActive: boolean;
  readonly partyDeleted: boolean;
}

interface PartyLockRow {
  is_active: boolean;
  deleted_at: Date | null;
}

interface PartyActiveRow {
  is_active: boolean;
}

interface ContactTargetRow {
  id: string;
  user_id: string;
}

/**
 * 联系人操作的统一加锁：先无锁读出 `party_id` 作为锁序依据，再锁单位行，最后锁联系人行。
 * 这样与「停用/删除单位」先锁单位再锁联系人保持同一顺序，避免死锁。
 */
async function lockContactForUpdate(
  db: Db,
  scope: TenantScope,
  memberId: string,
): Promise<LockedContact | null> {
  const preview = await db.query<{ party_id: string | null }>(
    `SELECT party_id FROM tenant_members WHERE tenant_id = $1 AND id = $2`,
    [scope.tenantId, memberId],
  );
  const partyId = preview.rows[0]?.party_id;
  if (partyId === undefined || partyId === null) {
    return null;
  }

  const party = await db.query<PartyLockRow>(
    `SELECT is_active, deleted_at FROM parties
     WHERE tenant_id = $1 AND id = $2
     FOR UPDATE`,
    [scope.tenantId, partyId],
  );
  const partyRow = party.rows[0];
  if (partyRow === undefined) {
    return null;
  }

  const locked = await db.query<ContactRow>(
    `SELECT id, user_id, party_id, kind, is_active, deleted_at
     FROM tenant_members
     WHERE tenant_id = $1 AND id = $2
     FOR UPDATE`,
    [scope.tenantId, memberId],
  );
  const contact = locked.rows[0];
  if (contact === undefined) {
    return null;
  }
  return {
    contact,
    partyActive: partyRow.is_active,
    partyDeleted: partyRow.deleted_at !== null,
  };
}

function isMissingExternalContact(locked: LockedContact | null): boolean {
  return (
    locked === null
    || locked.contact.kind !== 'external'
    || locked.contact.party_id === null
    || locked.contact.deleted_at !== null
  );
}

/** 停用单个外部联系人：只停本人关系与其在本公司的全部项目成员行。 */
export async function deactivatePartyContact(
  db: Db,
  scope: TenantScope,
  memberId: string,
): Promise<PartyTransitionResult> {
  const locked = await lockContactForUpdate(db, scope, memberId);
  if (locked === null || isMissingExternalContact(locked)) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '外部联系人不存在');
  }
  if (!locked.contact.is_active) {
    return { affectedUserIds: [] };
  }

  await db.query(
    `UPDATE tenant_members
     SET is_active = FALSE
     WHERE tenant_id = $1 AND id = $2 AND kind = 'external'
       AND deleted_at IS NULL AND is_active = TRUE`,
    [scope.tenantId, memberId],
  );
  await db.query(
    `UPDATE project_members
     SET is_active = FALSE
     WHERE tenant_id = $1 AND tenant_member_id = $2 AND is_active = TRUE`,
    [scope.tenantId, memberId],
  );
  return { affectedUserIds: [locked.contact.user_id] };
}

/** 启用单个外部联系人：只恢复关系本身，不恢复此前被撤的项目成员岗位。 */
export async function activatePartyContact(
  db: Db,
  scope: TenantScope,
  memberId: string,
): Promise<PartyTransitionResult> {
  const locked = await lockContactForUpdate(db, scope, memberId);
  if (locked === null || isMissingExternalContact(locked)) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '外部联系人不存在');
  }
  if (locked.partyDeleted || !locked.partyActive) {
    throw new DataError(
      DATA_ERROR_CODES.memberInactive,
      '所属单位已停用或已删除，不能启用联系人',
    );
  }
  if (locked.contact.is_active) {
    return { affectedUserIds: [] };
  }

  await db.query(
    `UPDATE tenant_members
     SET is_active = TRUE
     WHERE tenant_id = $1 AND id = $2 AND kind = 'external'
       AND deleted_at IS NULL AND is_active = FALSE`,
    [scope.tenantId, memberId],
  );
  return { affectedUserIds: [locked.contact.user_id] };
}

/** 软删单个外部联系人：写 `deleted_at` 并停用其项目成员；已软删再操作视为不存在。 */
export async function deletePartyContact(
  db: Db,
  scope: TenantScope,
  memberId: string,
): Promise<PartyTransitionResult> {
  const locked = await lockContactForUpdate(db, scope, memberId);
  if (locked === null || isMissingExternalContact(locked)) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '外部联系人不存在');
  }

  await db.query(
    `UPDATE tenant_members
     SET is_active = FALSE, deleted_at = NOW()
     WHERE tenant_id = $1 AND id = $2 AND kind = 'external' AND deleted_at IS NULL`,
    [scope.tenantId, memberId],
  );
  await db.query(
    `UPDATE project_members
     SET is_active = FALSE
     WHERE tenant_id = $1 AND tenant_member_id = $2 AND is_active = TRUE`,
    [scope.tenantId, memberId],
  );
  return { affectedUserIds: [locked.contact.user_id] };
}

/** 停用单位：同时停用本单位所有未软删且启用的外部联系人及其项目成员行。 */
export async function deactivateParty(
  db: Db,
  scope: TenantScope,
  partyId: string,
  type: PartyType,
): Promise<PartyTransitionResult> {
  const party = await db.query<PartyActiveRow>(
    `SELECT is_active FROM parties
     WHERE tenant_id = $1 AND id = $2 AND type = $3 AND deleted_at IS NULL
     FOR UPDATE`,
    [scope.tenantId, partyId, type],
  );
  const row = party.rows[0];
  if (row === undefined) {
    return 'not-found';
  }
  if (!row.is_active) {
    return { affectedUserIds: [] };
  }

  // 先按 id 升序锁住要受影响的联系人，再统一写；与单联系人操作保持同一锁序。
  const contacts = await db.query<ContactTargetRow>(
    `SELECT id, user_id FROM tenant_members
     WHERE tenant_id = $1 AND party_id = $2 AND kind = 'external'
       AND deleted_at IS NULL AND is_active = TRUE
     ORDER BY id
     FOR UPDATE`,
    [scope.tenantId, partyId],
  );

  await db.query(
    `UPDATE parties SET is_active = FALSE
     WHERE tenant_id = $1 AND id = $2 AND type = $3 AND deleted_at IS NULL`,
    [scope.tenantId, partyId, type],
  );

  if (contacts.rows.length === 0) {
    return { affectedUserIds: [] };
  }

  const memberIds = contacts.rows.map((contact) => contact.id);
  await db.query(
    `UPDATE tenant_members SET is_active = FALSE
     WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND is_active = TRUE`,
    [scope.tenantId, memberIds],
  );
  await db.query(
    `UPDATE project_members SET is_active = FALSE
     WHERE tenant_id = $1 AND tenant_member_id = ANY($2::uuid[]) AND is_active = TRUE`,
    [scope.tenantId, memberIds],
  );
  return { affectedUserIds: [...new Set(contacts.rows.map((contact) => contact.user_id))] };
}

/** 启用单位：只恢复单位本身，不批量恢复联系人或已撤项目岗位。 */
export async function activateParty(
  db: Db,
  scope: TenantScope,
  partyId: string,
  type: PartyType,
): Promise<PartyTransitionResult> {
  const party = await db.query<PartyActiveRow>(
    `SELECT is_active FROM parties
     WHERE tenant_id = $1 AND id = $2 AND type = $3 AND deleted_at IS NULL
     FOR UPDATE`,
    [scope.tenantId, partyId, type],
  );
  const row = party.rows[0];
  if (row === undefined) {
    return 'not-found';
  }
  if (row.is_active) {
    return { affectedUserIds: [] };
  }

  await db.query(
    `UPDATE parties SET is_active = TRUE
     WHERE tenant_id = $1 AND id = $2 AND type = $3 AND deleted_at IS NULL`,
    [scope.tenantId, partyId, type],
  );
  return { affectedUserIds: [] };
}

/**
 * 删除单位预检：对软删前的单位行加锁后只读检查，不写任何状态。
 *
 * - 仍有未软删联系人（含已停用但未软删）→ 不可删；
 * - 仍有启用的项目成员 → 不可删；
 * - 仍有施工人员花名册行引用 → 不可删；
 * - 仅有 `project_parties` 关联、已软删联系人与非活跃项目成员属历史 → 可删。
 */
export async function canDeleteParty(
  db: Db,
  scope: TenantScope,
  partyId: string,
  type: PartyType,
): Promise<PartyDeleteCheck> {
  const party = await db.query<{ id: string }>(
    `SELECT id FROM parties
     WHERE tenant_id = $1 AND id = $2 AND type = $3 AND deleted_at IS NULL
     FOR UPDATE`,
    [scope.tenantId, partyId, type],
  );
  if (party.rows[0] === undefined) {
    return 'not-found';
  }

  const contacts = await db.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM tenant_members
       WHERE tenant_id = $1 AND party_id = $2 AND kind = 'external' AND deleted_at IS NULL
     ) AS exists`,
    [scope.tenantId, partyId],
  );
  if (contacts.rows[0]?.exists === true) {
    return { canDelete: false, reason: 'contacts' };
  }

  const projectMembers = await db.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM project_members
       WHERE tenant_id = $1 AND party_id = $2 AND is_active = TRUE
     ) AS exists`,
    [scope.tenantId, partyId],
  );
  if (projectMembers.rows[0]?.exists === true) {
    return { canDelete: false, reason: 'project-members' };
  }

  const workers = await db.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM construction_workers
       WHERE tenant_id = $1 AND party_id = $2
     ) AS exists`,
    [scope.tenantId, partyId],
  );
  if (workers.rows[0]?.exists === true) {
    return { canDelete: false, reason: 'workers' };
  }

  return { canDelete: true };
}

/**
 * 软删单位：预检通过后写 `deleted_at` / `is_active=FALSE`，只清理没有被任何项目成员行
 * （含停用历史）引用的 `project_parties` 关联；项目、工人和历史成员行一律保留。
 *
 * 同名唯一键不释放：本函数不改名称、不删除行，仍由 `parties_tenant_type_name_key` 占用。
 */
export async function softDeleteParty(
  db: Db,
  scope: TenantScope,
  partyId: string,
  type: PartyType,
): Promise<PartyDeleteResult> {
  const check = await canDeleteParty(db, scope, partyId, type);
  if (check === 'not-found') {
    return { outcome: 'not-found' };
  }
  if (!check.canDelete) {
    return { outcome: 'in-use', reason: check.reason };
  }

  await db.query(
    `UPDATE parties SET is_active = FALSE, deleted_at = NOW()
     WHERE tenant_id = $1 AND id = $2 AND type = $3 AND deleted_at IS NULL`,
    [scope.tenantId, partyId, type],
  );
  // 被历史项目成员引用的关联必须保留以满足 project_members_project_party_fkey。
  await db.query(
    `DELETE FROM project_parties pp
     WHERE pp.tenant_id = $1 AND pp.party_id = $2
       AND NOT EXISTS (
         SELECT 1 FROM project_members pm
         WHERE pm.tenant_id = pp.tenant_id
           AND pm.project_id = pp.project_id
           AND pm.party_id = pp.party_id
       )`,
    [scope.tenantId, partyId],
  );

  return { outcome: 'deleted', affectedUserIds: [] };
}

/** 删除预检原因的本租户文案映射；不含 ID、别家信息、SQL 或堆栈。 */
export function partyDeleteReasonMessage(reason: PartyDeleteReason): string {
  switch (reason) {
    case 'contacts':
      return '该单位仍有外部联系人账号，不能删除';
    case 'project-members':
      return '该单位仍有启用的项目成员，不能删除';
    case 'workers':
      return '该单位仍有施工人员引用，不能删除';
  }
}