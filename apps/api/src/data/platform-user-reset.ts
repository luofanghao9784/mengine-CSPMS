import type { PasswordHashPolicy } from '../auth/password.ts';
import type { Db } from './db.ts';
import type { PlatformAdminScope } from './platform-scope.ts';
import { platformUserCapabilities } from './platform-user-policy.ts';
import { resetUserPassword } from './users.ts';

/**
 * F-91-3 平台重置公司管理员密码的数据访问。
 *
 * 目标资格复核与重置写入必须同一事务：先做一次只读名册查询快速判定 404，
 * 再复用 F-94 `resetUserPassword`，通过它的 `beforeReset` 在同一事务里锁行、
 * 重读最新状态并复核资格。复核不通过时抛内部错误，由路由统一映射为 409，
 * 不向客户端披露是角色不符、已停用还是已失去资格。
 *
 * 一行 = 一个公司内部员工成员关系；范围参数只声明平台调用来源，不能从请求侧构造。
 */

/** 复核失败的原因只供服务端内部判断，不进入响应、日志或审计。 */
export type PlatformUserResetRefusalReason =
  | 'target_left_roster'
  | 'target_changed'
  | 'target_ineligible'
  | 'target_is_actor';

/** 目标在写入事务内复核不通过；路由统一按同一个 409 处理。 */
export class PlatformUserResetRefusedError extends Error {
  readonly reason: PlatformUserResetRefusalReason;

  constructor(reason: PlatformUserResetRefusalReason) {
    super('目标账号当前不能重置密码');
    this.name = 'PlatformUserResetRefusedError';
    this.reason = reason;
  }
}

export interface ResetPlatformAdminPasswordInput {
  readonly memberId: string;
  /** 平台管理员本人；其全局用户 id 由服务端会话解析，不接受请求体传入。 */
  readonly actorUserId: string;
  readonly passwordPolicy: PasswordHashPolicy;
  readonly ipAddress: string | null;
}

export interface ResetPlatformAdminPasswordResult {
  /** 只在本次响应里展示一次，不写库、不写日志、不进审计。 */
  readonly temporaryPassword: string;
  /** 该用户在其他公司是否还有任意成员关系行；只返回布尔值，不返回公司名。 */
  readonly affectsOtherCompanies: boolean;
}

interface RosterTargetRow {
  user_id: string;
}

interface LockedTargetRow {
  member_id: string;
  user_id: string;
  role_code: string | null;
  is_owner: boolean;
  member_active: boolean;
  user_active: boolean;
  tenant_active: boolean;
}

/**
 * 名册范围与 F-91-1 列表/详情一致：只认 `staff`、未挂参建单位、非平台账号的成员行。
 * 不在名册内（不存在、平台账号、外部单位成员、非 staff）返回 `null`，由路由统一 404。
 */
async function findRosterTarget(
  db: Db,
  memberId: string,
): Promise<RosterTargetRow | null> {
  const result = await db.query<RosterTargetRow>(
    `SELECT m.user_id
     FROM tenant_members m
     INNER JOIN users u ON u.id = m.user_id
     INNER JOIN tenants t ON t.id = m.tenant_id
     LEFT JOIN roles r ON r.id = m.role_id
     WHERE m.id = $1
       AND m.kind = 'staff'
       AND m.party_id IS NULL
       AND u.is_platform_admin = FALSE`,
    [memberId],
  );
  return result.rows[0] ?? null;
}

/**
 * 事务内重读并复核目标资格。调用前已先锁 `users` 行；这里再锁成员行与用户行，
 * 保持「先用户后成员」的固定加锁顺序，避免与其它写路径交叉死锁。
 */
async function lockAndValidateTarget(
  tx: Db,
  memberId: string,
  expectedUserId: string,
  actorUserId: string,
): Promise<LockedTargetRow> {
  const userLock = await tx.query<{ id: string }>(
    `SELECT id FROM users WHERE id = $1 FOR UPDATE`,
    [expectedUserId],
  );
  if (userLock.rows[0] === undefined) {
    throw new PlatformUserResetRefusedError('target_changed');
  }

  const locked = await tx.query<LockedTargetRow>(
    `SELECT m.id AS member_id, m.user_id, r.code AS role_code, m.is_owner,
            m.is_active AS member_active, u.is_active AS user_active,
            t.is_active AS tenant_active
     FROM tenant_members m
     INNER JOIN users u ON u.id = m.user_id
     INNER JOIN tenants t ON t.id = m.tenant_id
     LEFT JOIN roles r ON r.id = m.role_id
     WHERE m.id = $1
       AND m.kind = 'staff'
       AND m.party_id IS NULL
       AND u.is_platform_admin = FALSE
     FOR UPDATE OF m, u`,
    [memberId],
  );
  const row = locked.rows[0];
  if (row === undefined || row.user_id !== expectedUserId) {
    throw new PlatformUserResetRefusedError('target_left_roster');
  }

  // 资格规则只来自 F-91-1 的能力函数，不在这里另写一套角色判断。
  const capabilities = platformUserCapabilities({
    roleCode: row.role_code,
    isOwner: row.is_owner,
    memberActive: row.member_active,
    userActive: row.user_active,
    tenantActive: row.tenant_active,
    // 公司管理员/主管理员分支不看该位；跨公司影响由下面的 exists 单独计算。
    adminInOtherCompany: false,
  });
  if (!capabilities.canResetPassword) {
    throw new PlatformUserResetRefusedError('target_ineligible');
  }
  if (row.user_id === actorUserId) {
    throw new PlatformUserResetRefusedError('target_is_actor');
  }
  return row;
}

/**
 * 平台管理员重置一个合格公司管理员/主管理员的密码。
 *
 * 前置只读查询只判断目标是否在 F-91-1 名册范围内；真正的角色与启停复核在
 * `resetUserPassword` 的同一事务里完成，并通过闭包带出跨公司影响标记。
 */
export async function resetPlatformAdminPassword(
  db: Db,
  scope: PlatformAdminScope,
  input: ResetPlatformAdminPasswordInput,
): Promise<ResetPlatformAdminPasswordResult | null> {
  // 平台重置跨全部公司；范围参数只声明调用来源，不能从请求侧构造。
  void scope;

  const rosterTarget = await findRosterTarget(db, input.memberId);
  if (rosterTarget === null) {
    return null;
  }

  let affectsOtherCompanies = false;
  const result = await resetUserPassword(db, {
    targetUserId: rosterTarget.user_id,
    actorUserId: input.actorUserId,
    passwordPolicy: input.passwordPolicy,
    ipAddress: input.ipAddress,
    beforeReset: async (tx) => {
      const locked = await lockAndValidateTarget(
        tx,
        input.memberId,
        rosterTarget.user_id,
        input.actorUserId,
      );
      const other = await tx.query<{ exists: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM tenant_members om
           WHERE om.user_id = $1 AND om.id <> $2
         ) AS exists`,
        [locked.user_id, locked.member_id],
      );
      affectsOtherCompanies = other.rows[0]?.exists ?? false;
    },
  });

  return {
    temporaryPassword: result.temporaryPassword,
    affectsOtherCompanies,
  };
}