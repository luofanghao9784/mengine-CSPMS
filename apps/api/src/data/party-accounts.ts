import type { PasswordHashPolicy } from '../auth/password.ts';
import type { TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import {
  createPartyContactCredential,
  resetPartyContactCredential,
  revokePartyContactCredential,
  updatePartyContactPhone,
} from './party-account-credentials.ts';
import {
  normalizeUuid,
  savePartyAccountProjects,
} from './party-account-projects.ts';
import { addTenantMember } from './tenant-members.ts';
import type { PartyType } from './types.ts';

/**
 * F-97-9 联系人开户、资料编辑与一次性凭据的编排服务。
 *
 * 所有写函数只接收调用方已开启的事务（issue#333 契约），不自己开事务；开户把
 * 「新建用户 + `addTenantMember(kind='external')` + F-97-8 保存项目授权」放进同一个
 * 事务，任一步失败整体回滚，不留孤立用户、成员或项目授权。重置口令是唯一例外：
 * 它复用 `resetUserPassword` 自带的单事务入口，资格复核通过 `beforeReset` 在同一
 * 事务内完成。
 */

/** 联系人开户/编辑的服务输入；`mode` 由服务端决定，客户端不能传。 */
export interface OpenPartyAccountInput {
  readonly partyId: string;
  readonly type: PartyType;
  readonly name: string;
  readonly phone: string;
  /** 缺省按空集合开户（建设/主管仍会落默认访问位 0）。 */
  readonly projectIds?: readonly string[];
  readonly partyAccess?: number;
}

export interface UpdatePartyAccountInput {
  readonly partyId: string;
  readonly type: PartyType;
  readonly memberId: string;
  readonly name?: string;
  readonly phone?: string;
  /** 缺省 = 不动个人项目；显式 `[]` = 清空（PC-65 / issue#331）。 */
  readonly projectIds?: readonly string[];
  /** 缺省 = 访问位保持不变。 */
  readonly partyAccess?: number;
}

/** 对外白名单账号摘要；`phone` 仅供路由用公共脱敏工具转换，不得直接返回。 */
export interface PartyAccountRecord {
  readonly memberId: string;
  readonly userId: string;
  readonly name: string;
  readonly phone: string;
  readonly isActive: boolean;
  readonly partyAccess: number | null;
  /** 本租户内 `tenant_member_id` 的活跃个人项目集合（不是单位候选项目）。 */
  readonly projectIds: readonly string[];
}

interface PartyLockRow {
  id: string;
  type: PartyType;
  is_active: boolean;
  deleted_at: Date | null;
}

interface ContactUserRow {
  member_id: string;
  user_id: string;
  kind: 'staff' | 'external';
  party_id: string | null;
  is_active: boolean;
  deleted_at: Date | null;
  display_name: string;
  phone: string;
  user_active: boolean;
  is_platform_admin: boolean;
  party_access: number | null;
  project_ids: string[] | null;
}

const ACCOUNT_COLUMNS = `m.id AS member_id, m.user_id, m.kind, m.party_id, m.is_active,
  m.deleted_at, m.party_access, u.display_name, u.phone,
  u.is_active AS user_active, u.is_platform_admin,
  COALESCE(array_agg(pm.project_id::text) FILTER (WHERE pm.project_id IS NOT NULL),
    ARRAY[]::text[]) AS project_ids`;

const ACCOUNT_GROUP_BY = `m.id, m.user_id, m.kind, m.party_id, m.is_active, m.deleted_at,
  m.party_access, u.display_name, u.phone, u.is_active, u.is_platform_admin`;

/** 单位不存在、类型不符或已软删统一按 404 口径；停用单位不能开户/编辑。 */
async function lockAccountParty(
  db: Db,
  scope: TenantScope,
  partyId: string,
  type: PartyType,
): Promise<{ readonly id: string; readonly type: PartyType }> {
  const party = await db.query<PartyLockRow>(
    `SELECT id, type, is_active, deleted_at FROM parties
     WHERE tenant_id = $1 AND id = $2 AND type = $3
     FOR UPDATE`,
    [scope.tenantId, normalizeUuid(partyId), type],
  );
  const row = party.rows[0];
  if (row === undefined || row.deleted_at !== null) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '参建单位不存在');
  }
  if (!row.is_active) {
    throw new DataError(DATA_ERROR_CODES.memberInactive, '参建单位已停用');
  }
  return { id: row.id, type: row.type };
}

/**
 * 锁联系人与其用户行（先锁单位、再锁联系人，沿用 F-97-7 锁序）。
 * 不属于本租户、挂错单位、非外部联系人或已软删一律按「联系人不存在」。
 */
async function lockAccountContact(
  db: Db,
  scope: TenantScope,
  partyId: string,
  memberId: string,
): Promise<ContactUserRow> {
  const result = await db.query<ContactUserRow>(
    `SELECT m.id AS member_id, m.user_id, m.kind, m.party_id, m.is_active, m.deleted_at,
            m.party_access, u.display_name, u.phone,
            u.is_active AS user_active, u.is_platform_admin, NULL::text[] AS project_ids
     FROM tenant_members m
     INNER JOIN users u ON u.id = m.user_id
     WHERE m.tenant_id = $1 AND m.id = $2 AND m.party_id = $3
     FOR UPDATE OF m, u`,
    [scope.tenantId, normalizeUuid(memberId), normalizeUuid(partyId)],
  );
  const row = result.rows[0];
  if (
    row === undefined ||
    row.kind !== 'external' ||
    row.party_id === null ||
    row.deleted_at !== null ||
    normalizeUuid(row.party_id) !== normalizeUuid(partyId)
  ) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '联系人不存在');
  }
  return row;
}

/**
 * 修改全局资料、登录手机号或重置口令前复核：用户只有这一个有效归属，账号启用且不是平台管理员。
 * 归属数含员工/外部、本/他公司；任一多归属都按受保护身份拒绝（不泄露归属信息）。
 */
async function assertExclusiveActiveMembership(
  db: Db,
  userId: string,
  memberId: string,
  subject: 'credential' | 'profile' = 'credential',
): Promise<void> {
  const user = await db.query<{ is_platform_admin: boolean; is_active: boolean }>(
    `SELECT is_platform_admin, is_active FROM users WHERE id = $1 FOR UPDATE`,
    [userId],
  );
  const userRow = user.rows[0];
  if (userRow === undefined) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '联系人不存在');
  }
  const globalSubject = subject === 'profile' ? '全局资料' : '全局凭据';
  if (userRow.is_platform_admin) {
    throw new DataError(
      DATA_ERROR_CODES.permissionDenied,
      `该账号受保护，本公司不能修改${globalSubject}`,
    );
  }
  if (!userRow.is_active) {
    throw new DataError(DATA_ERROR_CODES.memberInactive, '联系人账号已停用');
  }
  const memberships = await db.query<{ id: string }>(
    `SELECT id FROM tenant_members
     WHERE user_id = $1 AND is_active = TRUE AND deleted_at IS NULL`,
    [userId],
  );
  if (memberships.rows.length !== 1 || memberships.rows[0]?.id !== memberId) {
    throw new DataError(
      DATA_ERROR_CODES.permissionDenied,
      `该账号存在其他有效归属，本公司不能修改${globalSubject}`,
    );
  }
}

function toAccountRecord(row: ContactUserRow): PartyAccountRecord {
  return {
    memberId: row.member_id,
    userId: row.user_id,
    name: row.display_name,
    phone: row.phone,
    isActive: row.is_active,
    partyAccess: row.party_access,
    projectIds: [...(row.project_ids ?? [])].map((projectId) => normalizeUuid(projectId)),
  };
}

/** 按 `tenant_id + tenant_member_id + is_active` 回读账号摘要。 */
export async function findPartyAccount(
  db: Db,
  scope: TenantScope,
  partyId: string,
  memberId: string,
): Promise<PartyAccountRecord | null> {
  const result = await db.query<ContactUserRow>(
    `SELECT ${ACCOUNT_COLUMNS}
     FROM tenant_members m
     INNER JOIN users u ON u.id = m.user_id
     LEFT JOIN project_members pm
       ON pm.tenant_id = m.tenant_id AND pm.tenant_member_id = m.id AND pm.is_active = TRUE
     WHERE m.tenant_id = $1 AND m.party_id = $2 AND m.id = $3
       AND m.kind = 'external' AND m.deleted_at IS NULL
     GROUP BY ${ACCOUNT_GROUP_BY}`,
    [scope.tenantId, normalizeUuid(partyId), normalizeUuid(memberId)],
  );
  const row = result.rows[0];
  return row === undefined ? null : toAccountRecord(row);
}

/** 联系人启停/软删前置核对结果；只暴露状态服务需要的内部标识。 */
export interface PartyContactStateTarget {
  readonly memberId: string;
  readonly isActive: boolean;
}

/**
 * 联系人启停/软删前在同一事务内核对归属：先锁单位行（类型必须与 `?type=` 一致），
 * 再锁联系人行，确认它挂在该单位、是未软删的外部联系人。
 *
 * 与 `party-state.ts` 的锁序一致（单位 → 联系人），避免与停用/删除单位交叉加锁。
 * 不按单位软删过滤：单位已删时启用联系人由状态服务给出 409（PC-67 ②）。
 */
export async function findPartyContactForState(
  db: Db,
  scope: TenantScope,
  partyId: string,
  type: PartyType,
  memberId: string,
): Promise<PartyContactStateTarget | null> {
  const party = await db.query<{ id: string }>(
    `SELECT id FROM parties
     WHERE tenant_id = $1 AND id = $2 AND type = $3
     FOR UPDATE`,
    [scope.tenantId, normalizeUuid(partyId), type],
  );
  if (party.rows[0] === undefined) {
    return null;
  }

  const contact = await db.query<{ id: string; is_active: boolean }>(
    `SELECT id, is_active FROM tenant_members
     WHERE tenant_id = $1 AND id = $2 AND party_id = $3
       AND kind = 'external' AND deleted_at IS NULL
     FOR UPDATE`,
    [scope.tenantId, normalizeUuid(memberId), party.rows[0].id],
  );
  const row = contact.rows[0];
  return row === undefined ? null : { memberId: row.id, isActive: row.is_active };
}

export interface OpenPartyAccountResult {
  readonly account: PartyAccountRecord;
  /** 一次性口令：仅本次响应展示一次，不写库、不进日志/审计。 */
  readonly temporaryPassword: string;
}

/**
 * 给已有单位开户：单一事务内新建用户 + 外部成员 + 个人项目/访问位。
 * 调用方必须传入 `db.transaction` 的 `tx`（issue#333）。
 */
export async function openPartyAccount(
  db: Db,
  scope: TenantScope,
  input: OpenPartyAccountInput,
  passwordPolicy: PasswordHashPolicy,
): Promise<OpenPartyAccountResult> {
  const party = await lockAccountParty(db, scope, input.partyId, input.type);

  const credential = await createPartyContactCredential(db, {
    phone: input.phone,
    displayName: input.name,
    passwordPolicy,
  });
  const member = await addTenantMember(db, scope, {
    userId: credential.user.id,
    kind: 'external',
    partyId: party.id,
  });

  const saved = await savePartyAccountProjects(db, scope, {
    mode: 'create',
    partyId: party.id,
    tenantMemberId: member.id,
    projectIds: input.projectIds ?? [],
    partyAccess: input.partyAccess,
  });

  return {
    account: {
      memberId: saved.memberId,
      userId: credential.user.id,
      name: credential.user.displayName,
      phone: credential.user.phone,
      isActive: true,
      partyAccess: saved.partyAccess,
      projectIds: saved.projectIds,
    },
    temporaryPassword: credential.temporaryPassword,
  };
}

/**
 * 编辑白名单资料：姓名、联系电话、个人项目集合、访问位。
 *
 * - `projectIds`/`partyAccess` 都缺省时不调用 F-97-8，个人项目与访问位原样保留；
 * - 改姓名或联系电话须复核独占归属、账号启用和非平台管理员；多归属/受保护身份 409。
 * - 改联系电话成功时同事务吊销会话并递增 `token_version`。
 */
export async function updatePartyAccount(
  db: Db,
  scope: TenantScope,
  input: UpdatePartyAccountInput,
): Promise<PartyAccountRecord> {
  const party = await lockAccountParty(db, scope, input.partyId, input.type);
  const contact = await lockAccountContact(db, scope, party.id, input.memberId);

  if (!contact.is_active) {
    throw new DataError(DATA_ERROR_CODES.memberInactive, '联系人已停用');
  }

  const nameChanged = input.name !== undefined && input.name !== contact.display_name;
  const phoneChanged = input.phone !== undefined && input.phone !== contact.phone;
  if (nameChanged || phoneChanged) {
    await assertExclusiveActiveMembership(
      db,
      contact.user_id,
      contact.member_id,
      nameChanged ? 'profile' : 'credential',
    );
  }

  if (nameChanged) {
    await db.query(`UPDATE users SET display_name = $2 WHERE id = $1`, [
      contact.user_id,
      input.name,
    ]);
  }

  if (phoneChanged) {
    await updatePartyContactPhone(db, contact.user_id, input.phone);
    // 手机号即登录号：改号后旧令牌与旧会话立即失效，必须递增版本并吊销会话。
    await revokePartyContactCredential(db, contact.user_id);
  }

  if (input.projectIds !== undefined || input.partyAccess !== undefined) {
    await savePartyAccountProjects(db, scope, {
      mode: 'edit',
      partyId: party.id,
      tenantMemberId: contact.member_id,
      ...(input.projectIds === undefined ? {} : { projectIds: input.projectIds }),
      ...(input.partyAccess === undefined ? {} : { partyAccess: input.partyAccess }),
    });
  }

  const saved = await findPartyAccount(db, scope, party.id, contact.member_id);
  if (saved === null) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '联系人不存在');
  }
  return saved;
}

export interface PartyAccountResetTarget {
  readonly memberId: string;
  readonly userId: string;
}

/**
 * 重置前置查找：只按「本租户 + 预期类型 + 单位 + 外部联系人 + 未软删」定位。
 * 挂错单位、跨公司、非外部或已软删一律 null（路由按 404 口径）。
 */
export async function findPartyAccountResetTarget(
  db: Db,
  scope: TenantScope,
  partyId: string,
  type: PartyType,
  memberId: string,
): Promise<PartyAccountResetTarget | null> {
  const result = await db.query<{ id: string; user_id: string }>(
    `SELECT m.id, m.user_id
     FROM tenant_members m
     INNER JOIN parties p ON p.tenant_id = m.tenant_id AND p.id = m.party_id
     WHERE m.tenant_id = $1 AND m.party_id = $2 AND p.type = $3 AND m.id = $4
       AND m.kind = 'external' AND m.deleted_at IS NULL AND p.deleted_at IS NULL`,
    [scope.tenantId, normalizeUuid(partyId), type, normalizeUuid(memberId)],
  );
  const row = result.rows[0];
  return row === undefined ? null : { memberId: row.id, userId: row.user_id };
}

export interface ResetPartyAccountPasswordInput {
  readonly partyId: string;
  readonly type: PartyType;
  readonly memberId: string;
  readonly actorUserId: string;
  readonly passwordPolicy: PasswordHashPolicy;
  readonly ipAddress: string | null;
}

/**
 * 重置联系人登录口令：`beforeReset` 在同一事务内重新锁单位/联系人/用户并复核资格，
 * 不满足即抛错让本次重置零写入；成功写审计（不含口令与手机号）并使旧会话 401。
 *
 * 资格：联系人与单位均未停用未软删、该用户只有这一个有效归属、非平台管理员、
 * 非他公司员工、单位属于当前租户。前置查找已拒绝挂错单位/跨公司（路由 404）。
 */
export async function resetPartyAccountPassword(
  db: Db,
  scope: TenantScope,
  input: ResetPartyAccountPasswordInput,
): Promise<{ readonly temporaryPassword: string } | null> {
  const target = await findPartyAccountResetTarget(
    db,
    scope,
    input.partyId,
    input.type,
    input.memberId,
  );
  if (target === null) {
    return null;
  }

  return resetPartyContactCredential(db, {
    targetUserId: target.userId,
    actorUserId: input.actorUserId,
    passwordPolicy: input.passwordPolicy,
    ipAddress: input.ipAddress,
    beforeReset: async (tx) => {
      const party = await lockAccountParty(tx, scope, input.partyId, input.type);
      const contact = await lockAccountContact(tx, scope, party.id, target.memberId);
      if (!contact.is_active) {
        throw new DataError(DATA_ERROR_CODES.memberInactive, '联系人已停用，不能重置密码');
      }
      await assertExclusiveActiveMembership(tx, contact.user_id, contact.member_id);
    },
  });
}