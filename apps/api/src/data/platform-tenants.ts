import { revokeAllAuthSessionsForUser } from './auth-sessions.ts';
import { audit, lockPlatformWriter, type PlatformWriteScope } from './platform-system.ts';
import type { Db } from './db.ts';
import { transferOwnershipInTransaction } from './member-rules.ts';
import { lockActiveTargetTenantScope } from './platform-party-account-writes.ts';
import type { PlatformAdminScope } from './platform-scope.ts';
import { addTenantMember, findRoleIdByCode, provisionTenantOwnerMember } from './tenant-members.ts';
import { ACTIVE_RETENTION_UNTIL } from './projects.ts';
import { createUser, findUserByPhone } from './users.ts';

/**
 * F-88 平台级「监理公司（租户）管理」数据访问。
 *
 * 只操作现有 `tenants` / `users` / `tenant_members` / `projects` 表，不另建公司表；
 * 首任主管理员复用 `provisionTenantOwnerMember`，与命令行开通命令保持同一套规则。
 */

interface PlatformTenantRow {
  id: string;
  name: string;
  contact_name: string | null;
  contact_phone: string | null;
  remark: string | null;
  is_active: boolean;
  service_ended_at: Date | null;
  stage?: string;
  can_delete?: boolean;
  service_until?: string | null;
  project_count: number | string;
  total_fee: string | null;
  created_at: Date;
}

const TENANT_COLUMNS = `t.id, t.name, t.contact_name, t.contact_phone, t.remark,
       t.is_active, t.created_at, t.service_ended_at,
       (SELECT COUNT(*)::int FROM projects p WHERE p.tenant_id = t.id) AS project_count,
       (SELECT SUM(collected_fee)::text FROM projects p WHERE p.tenant_id = t.id) AS total_fee`;

// 只清理尚未启用业务的误开户。改密后再重置密码不能把老客户变回新户。
const CAN_DELETE = `t.service_ended_at IS NULL AND t.service_until IS NULL
  AND NOT EXISTS (SELECT 1 FROM projects WHERE tenant_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM tenant_members m JOIN users u ON u.id=m.user_id
    WHERE m.tenant_id=t.id AND (NOT m.is_owner OR NOT u.must_change_password OR
      EXISTS (SELECT 1 FROM auth_events e WHERE e.target_user_id=u.id AND e.event_type='password_change')))
  AND NOT EXISTS (SELECT 1 FROM parties WHERE tenant_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM construction_workers WHERE tenant_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM document_files WHERE tenant_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM tenant_owner_transfers WHERE tenant_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM tenant_followups WHERE tenant_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM platform_knowledge_recipients WHERE tenant_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM tenant_service_events WHERE tenant_id=t.id
    AND action NOT IN ('open','edit','activate','deactivate'))`;

// 阶段只描述已发生的业务事实，未改密仅在未建项时用来识别待激活的首任管理员。
export const CUSTOMER_STAGE = `CASE
  WHEN t.service_ended_at IS NOT NULL THEN 'ended'
  WHEN NOT t.is_active THEN 'paused'
  WHEN EXISTS (SELECT 1 FROM platform_activity_events e WHERE e.tenant_id=t.id) THEN 'using'
  WHEN EXISTS (SELECT 1 FROM projects p WHERE p.tenant_id=t.id) THEN 'record'
  WHEN EXISTS (SELECT 1 FROM tenant_members m JOIN users u ON u.id=m.user_id
    WHERE m.tenant_id=t.id AND m.is_owner AND m.is_active AND m.deleted_at IS NULL
      AND u.is_active AND NOT u.must_change_password) THEN 'project'
  ELSE 'activation' END`;

export interface PlatformTenantRecord {
  readonly stage?: string;
  readonly canDelete?: boolean;
  readonly serviceUntil?: string | null;
  readonly id: string;
  readonly name: string;
  readonly contactName: string | null;
  readonly contactPhone: string | null;
  readonly remark: string | null;
  readonly isActive: boolean;
  readonly projectCount: number;
  readonly totalFee: string | null;
  readonly createdAt: Date;
}

function toPlatformTenantRecord(row: PlatformTenantRow): PlatformTenantRecord {
  return {
    ...(row.stage && { stage: row.stage, serviceUntil: row.service_until, canDelete: row.can_delete }),
    id: row.id,
    name: row.name,
    contactName: row.contact_name,
    contactPhone: row.contact_phone,
    remark: row.remark,
    isActive: row.is_active,
    projectCount: Number(row.project_count),
    totalFee: row.total_fee,
    createdAt: row.created_at,
  };
}

export interface PlatformTenantListQuery {
  readonly state?: 'active' | 'inactive';
  readonly lifecycle?: boolean;
  readonly stage?: string;
  readonly q?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface PlatformTenantListResult {
  readonly items: readonly PlatformTenantRecord[];
  readonly total: number;
}

/** 平台公司列表：按开通时间倒序，项目数取真实关联行。 */
export async function listPlatformTenants(
  db: Db,
  scope: PlatformAdminScope,
  query: PlatformTenantListQuery,
): Promise<PlatformTenantListResult> {
  // 跨租户只读列表不按租户过滤；范围参数用于声明调用来源，只能由路由复核平台标记后构造。
  void scope;
  const stateFilter = query.state === 'active' ? 'AND t.is_active' : query.state === 'inactive' ? 'AND NOT t.is_active' : '';
  const stageFilter = query.stage ? `AND ${CUSTOMER_STAGE} = $2` : '';
  const extra = query.lifecycle ? `, ${CUSTOMER_STAGE} AS stage, t.service_until, (${CAN_DELETE}) AS can_delete` : '';
  const args = query.stage ? [query.q || null, query.stage] : [query.q || null];
  const where = `WHERE ($1::text IS NULL OR strpos(lower(t.name),lower($1))>0
                    OR strpos(lower(t.contact_name),lower($1))>0) ${stateFilter} ${stageFilter}`;
  const rows = await db.query<PlatformTenantRow>(
    `SELECT ${TENANT_COLUMNS}${extra}
     FROM tenants t ${where}
     ORDER BY t.created_at DESC, t.id DESC
     LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
    [...args, query.pageSize, (query.page - 1) * query.pageSize],
  );

  const counted = await db.query<{ total: number }>(`SELECT COUNT(*)::int AS total FROM tenants t ${where}`, args);

  return {
    items: rows.rows.map(toPlatformTenantRecord),
    total: counted.rows[0]?.total ?? 0,
  };
}

export async function findPlatformTenantById(
  db: Db,
  scope: PlatformAdminScope,
  tenantId: string,
): Promise<PlatformTenantRecord | null> {
  // 跨租户只读详情不按租户过滤；范围参数用于声明调用来源，只能由路由复核平台标记后构造。
  void scope;
  const result = await db.query<PlatformTenantRow>(
    `SELECT ${TENANT_COLUMNS} FROM tenants t WHERE t.id = $1`,
    [tenantId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toPlatformTenantRecord(row);
}

async function lockPlatformTenant(db: Db, tenantId: string): Promise<PlatformTenantRow | null> {
  const result = await db.query<PlatformTenantRow>(
    `SELECT ${TENANT_COLUMNS} FROM tenants t WHERE t.id = $1 FOR UPDATE OF t`,
    [tenantId],
  );
  return result.rows[0] ?? null;
}

async function recordCompanyChange(
  db: Db, scope: PlatformAdminScope, tenantId: string, action: 'open' | 'edit' | 'activate' | 'deactivate',
) {
  await db.query(
    'INSERT INTO tenant_service_events (tenant_id,actor_user_id,action) VALUES ($1,$2,$3)',
    [tenantId, scope.userId, action],
  );
}

export interface CreatePlatformTenantInput {
  readonly name: string;
  readonly contactName: string;
  readonly contactPhone: string;
  readonly remark: string | null;
  readonly isActive: boolean;
  /** 已哈希的初始口令；明文只在路由层生成并一次性返回。 */
  readonly ownerPasswordHash: string;
}

export type CreatePlatformTenantOutcome =
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'created'; readonly tenant: PlatformTenantRecord; readonly ownerUserId: string }
  | { readonly kind: 'nameExists' }
  | { readonly kind: 'phoneExists' };

/**
 * 开通公司与首任主管理员。
 *
 * `tenants.name` 库内没有唯一约束，沿用命令行开通的 advisory lock + 名称查重；
 * 手机号冲突在事务内先查，并发插入则由 users.phone 唯一约束兜底（路由层映射 23505）。
 * 不做「撞号就复用已有用户」：平台开通不得把某个既有账号挂到新公司，避免跨公司串号。
 */
export async function createPlatformTenant(
  db: Db,
  scope: PlatformWriteScope,
  input: CreatePlatformTenantInput,
): Promise<CreatePlatformTenantOutcome> {
  // 平台开通动作跨越所有公司；范围参数用于声明调用来源，只能由路由复核平台标记后构造。
  return db.transaction(async (tx) => {
    if (!await lockPlatformWriter(tx, scope, 'admin')) return { kind: 'forbidden' } as const;
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1::text))`, [input.name]);

    const existingTenant = await tx.query<{ id: string }>(`SELECT id FROM tenants WHERE name = $1`, [
      input.name,
    ]);
    if (existingTenant.rows[0] !== undefined) {
      return { kind: 'nameExists' } as const;
    }

    const existingUser = await findUserByPhone(tx, input.contactPhone);
    if (existingUser !== null) {
      return { kind: 'phoneExists' } as const;
    }

    const owner = await createUser(tx, {
      phone: input.contactPhone,
      displayName: input.contactName,
      passwordHash: input.ownerPasswordHash,
      // F-94e：平台开通的首任主管理员首次登录必须强制改密。
      mustChangePassword: true,
    });

    const created = await tx.query<PlatformTenantRow>(
      `INSERT INTO tenants (name, contact_name, contact_phone, remark, is_active)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, contact_name, contact_phone, remark, is_active, created_at,
                 0::int AS project_count, NULL::text AS total_fee`,
      [input.name, input.contactName, input.contactPhone, input.remark, input.isActive],
    );
    const row = created.rows[0];
    if (row === undefined) {
      throw new Error('创建公司失败：没有返回行');
    }

    const adminRoleId = await findRoleIdByCode(tx, 'company_admin');
    await provisionTenantOwnerMember(tx, {
      tenantId: row.id,
      userId: owner.id,
      adminRoleId,
    });

    await recordCompanyChange(tx, scope, row.id, 'open');
    if (!input.isActive) await recordCompanyChange(tx, scope, row.id, 'deactivate');
    await audit(tx, scope.userId, { action: '开通公司', target: row.name, targetId: row.id,
      detail: input.isActive ? '已启用' : '已停用' });
    return { kind: 'created', tenant: toPlatformTenantRecord(row), ownerUserId: owner.id } as const;
  });
}

export interface UpdatePlatformTenantInput {
  readonly profileOnly?: boolean;
  readonly name: string;
  readonly contactName: string;
  readonly contactPhone: string;
  readonly remark: string | null;
  readonly isActive: boolean;
}

export type UpdatePlatformTenantOutcome =
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'statusChanged' }
  | { readonly kind: 'ended' }
  | { readonly kind: 'updated'; readonly tenant: PlatformTenantRecord }
  | { readonly kind: 'notFound' }
  | { readonly kind: 'nameExists' };

/** 停用公司时吊销全部成员已发出的会话；启用不回填旧会话，用户须重新登录。 */
export async function revokeTenantMemberSessions(db: Db, tenantId: string): Promise<void> {
  const members = await db.query<{ user_id: string }>(
    `SELECT DISTINCT user_id FROM tenant_members WHERE tenant_id = $1 ORDER BY user_id`,
    [tenantId],
  );
  for (const member of members.rows) {
    await revokeAllAuthSessionsForUser(db, member.user_id);
  }
}

async function updateTenantRow(
  db: Db,
  scope: PlatformAdminScope,
  tenantId: string,
  input: UpdatePlatformTenantInput,
): Promise<PlatformTenantRecord | null> {
  const updated = await db.query<{ id: string }>(
    `UPDATE tenants
     SET name = $2, contact_name = $3, contact_phone = $4, remark = $5, is_active = $6
     WHERE id = $1
     RETURNING id`,
    [tenantId, input.name, input.contactName, input.contactPhone, input.remark, input.isActive],
  );
  if (updated.rows[0] === undefined) {
    return null;
  }
  return findPlatformTenantById(db, scope, tenantId);
}

export async function updatePlatformTenant(
  db: Db,
  scope: PlatformWriteScope,
  tenantId: string,
  input: UpdatePlatformTenantInput,
): Promise<UpdatePlatformTenantOutcome> {
  // 平台编辑动作跨越所有公司；范围参数用于声明调用来源，只能由路由复核平台标记后构造。
  return db.transaction(async (tx) => {
    if (!await lockPlatformWriter(tx, scope, 'admin')) return { kind: 'forbidden' } as const;
    const current = await lockPlatformTenant(tx, tenantId);
    if (current === null) {
      return { kind: 'notFound' } as const;
    }

    if (current.service_ended_at) return { kind: 'ended' } as const;
    if (input.profileOnly && current.is_active !== input.isActive) return { kind: 'statusChanged' } as const;
    if (current.name !== input.name) {
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1::text))`, [input.name]);
      const sameName = await tx.query<{ id: string }>(
        `SELECT id FROM tenants WHERE name = $1 AND id <> $2`,
        [input.name, tenantId],
      );
      if (sameName.rows[0] !== undefined) {
        return { kind: 'nameExists' } as const;
      }
    }

    if (current.is_active && !input.isActive) {
      await revokeTenantMemberSessions(tx, tenantId);
    }

    const tenant = await updateTenantRow(tx, scope, tenantId, input);
    if (tenant === null) {
      return { kind: 'notFound' } as const;
    }
    if (current.name !== input.name || current.contact_name !== input.contactName ||
        current.contact_phone !== input.contactPhone || current.remark !== input.remark) {
      await recordCompanyChange(tx, scope, tenantId, 'edit');
    }
    if (current.is_active !== input.isActive) {
      await recordCompanyChange(tx, scope, tenantId, input.isActive ? 'activate' : 'deactivate');
    }
    const changes = [];
    if (current.name !== input.name) changes.push(current.name + ' → ' + input.name);
    if (current.contact_name !== input.contactName || current.contact_phone !== input.contactPhone) changes.push('更新联系人');
    if (current.remark !== input.remark) changes.push('修改备注');
    if (current.is_active !== input.isActive) changes.push(input.isActive ? '启用' : '停用');
    if (changes.length) await audit(tx, scope.userId, {
      action: '编辑公司', target: tenant.name, targetId: tenantId, detail: changes.join(' · '),
    });
    return { kind: 'updated', tenant } as const;
  });
}

export type SetPlatformTenantActiveOutcome =
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'ended' }
  | { readonly kind: 'updated'; readonly tenant: PlatformTenantRecord }
  | { readonly kind: 'notFound' };

/** 列表行快捷启停：停用立即吊销成员会话；重复停用幂等，不重复吊销。 */
export async function setPlatformTenantActive(
  db: Db,
  scope: PlatformWriteScope,
  tenantId: string,
  isActive: boolean,
): Promise<SetPlatformTenantActiveOutcome> {
  // 平台启停动作跨越所有公司；范围参数用于声明调用来源，只能由路由复核平台标记后构造。
  return db.transaction(async (tx) => {
    if (!await lockPlatformWriter(tx, scope, 'admin')) return { kind: 'forbidden' } as const;
    const current = await lockPlatformTenant(tx, tenantId);
    if (current === null) {
      return { kind: 'notFound' } as const;
    }

    if (current.service_ended_at && isActive) return { kind: 'ended' } as const;
    if (current.is_active === isActive) {
      return { kind: 'updated', tenant: toPlatformTenantRecord(current) } as const;
    }

    if (!isActive) {
      await revokeTenantMemberSessions(tx, tenantId);
    }

    const updated = await tx.query<{ id: string }>(
      `UPDATE tenants SET is_active = $2 WHERE id = $1 RETURNING id`,
      [tenantId, isActive],
    );
    if (updated.rows[0] === undefined) {
      return { kind: 'notFound' } as const;
    }
    const tenant = await findPlatformTenantById(tx, scope, tenantId);
    if (tenant === null) {
      return { kind: 'notFound' } as const;
    }
    await recordCompanyChange(tx, scope, tenantId, isActive ? 'activate' : 'deactivate');
    await audit(tx, scope.userId, { action: isActive ? '启用公司' : '停用公司', target: current.name, targetId: tenantId });
    return { kind: 'updated', tenant } as const;
  });
}

export type DeletePlatformTenantOutcome =
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'ended' }
  | { readonly kind: 'deleted' }
  | { readonly kind: 'notFound' }
  | { readonly kind: 'hasUnfinishedProjects' }
  | { readonly kind: 'hasRetention' }
  | { readonly kind: 'hasHistory' }
  | { readonly kind: 'hasBilling' };

/**
 * 仅删除未开展业务的误开户，保留已有客户和项目历史。
 *
 * 在同一事务内删除公司并吊销全部原成员的会话。若某成员已不属于任何公司且不是平台管理员，
 * 先停用该账号并递增 token_version，再吊销其会话，避免「公司删了、旧账号还能登录」。
 * 平台管理员即使曾是该公司成员也不停用。
 */
export async function deletePlatformTenant(
  db: Db,
  scope: PlatformWriteScope,
  tenantId: string,
): Promise<DeletePlatformTenantOutcome> {
  return db.transaction(async (tx) => {
    if (!await lockPlatformWriter(tx, scope, 'admin')) return { kind: 'forbidden' } as const;
    // 两家公司可能有同一个成员。吊销改到更新用户之后，会话行不再顺带串行两个删除事务；
    // 这里先串行删除公司，避免两个事务都误判还有剩余归属（加固-6b R1）。
    await tx.query(
      `SELECT pg_advisory_xact_lock(hashtext(current_schema()::text), hashtext('platform-tenants.delete'))`,
    );
    const current = await lockPlatformTenant(tx, tenantId);
    if (current === null) {
      return { kind: 'notFound' } as const;
    }

    if (current.service_ended_at) return { kind: 'ended' } as const;
    const unfinished = await tx.query<{ exists: boolean; has_billing: boolean; has_retention: boolean; can_delete: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM projects
         WHERE tenant_id = $1 AND status <> 'closed'
       ) AS exists, EXISTS (
         SELECT 1 FROM project_fee_records WHERE tenant_id = $1 AND kind IN ('billing', 'approved')
       ) AS has_billing, EXISTS (
         SELECT 1 FROM projects p WHERE p.tenant_id=$1 AND ${ACTIVE_RETENTION_UNTIL} IS NOT NULL
       ) AS has_retention, (${CAN_DELETE}) AS can_delete FROM tenants t WHERE t.id=$1`,
      [tenantId],
    );
    if (unfinished.rows[0]?.exists === true) {
      return { kind: 'hasUnfinishedProjects' } as const;
    }
    if (unfinished.rows[0]?.has_retention) return { kind: 'hasRetention' } as const;
    if (unfinished.rows[0]?.has_billing === true) {
      return { kind: 'hasBilling' } as const;
    }

    if (!unfinished.rows[0]?.can_delete) return { kind: 'hasHistory' } as const;

    const members = await tx.query<{ user_id: string; is_platform_admin: boolean }>(
      `SELECT DISTINCT tm.user_id, u.is_platform_admin
       FROM tenant_members tm
       INNER JOIN users u ON u.id = tm.user_id
       WHERE tm.tenant_id = $1
       ORDER BY tm.user_id`,
      [tenantId],
    );

    await audit(tx, scope.userId, { action: '删除公司', target: current.name, targetId: tenantId, detail: '清理未使用的公司' });
    await tx.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);

    for (const member of members.rows) {
      if (!member.is_platform_admin) {
        const remaining = await tx.query<{ exists: boolean }>(
          `SELECT EXISTS (SELECT 1 FROM tenant_members WHERE user_id = $1) AS exists`,
          [member.user_id],
        );
        if (remaining.rows[0]?.exists !== true) {
          await tx.query(
            `UPDATE users
             SET is_active = FALSE, token_version = token_version + 1
             WHERE id = $1`,
            [member.user_id],
          );
        }
      }
      await revokeAllAuthSessionsForUser(tx, member.user_id);
    }

    return { kind: 'deleted' } as const;
  });
}


interface OwnerMember {
  id: string;
  user_id: string;
  display_name: string;
  phone: string;
  is_owner: boolean;
}

// 无其他可用管理员时，授权接管仅允许在职内部员工或新开户。
const OWNER_STAFF = `SELECT m.id, m.user_id, u.display_name, u.phone, m.is_owner
  FROM tenant_members m JOIN users u ON u.id=m.user_id
  JOIN roles r ON r.id=m.role_id
  WHERE m.tenant_id=$1 AND m.kind='staff' AND m.party_id IS NULL
    AND m.is_active AND m.deleted_at IS NULL
    AND NOT u.is_platform_admin AND (m.is_owner OR u.is_active)`;
const OWNER_MEMBERS = OWNER_STAFF + " AND r.code='company_admin'";
const SUCCESSORS = OWNER_STAFF + " AND NOT m.is_owner AND r.code IN ('company_user','company_special','company_readonly')";

export async function getPlatformTenantOwner(db: Db, scope: PlatformAdminScope, tenantId: string) {
  const tenant = await findPlatformTenantById(db, scope, tenantId);
  if (!tenant) return null;
  const members = await db.query<OwnerMember>(`${OWNER_MEMBERS} ORDER BY u.display_name, m.id`, [tenantId]);
  const canTakeOver = tenant.isActive && members.rows.length === 1 && members.rows[0]!.is_owner;
  const staff = canTakeOver ? (await db.query<OwnerMember>(`${SUCCESSORS} ORDER BY u.display_name, m.id`, [tenantId])).rows : [];
  const history = await db.query<{
    id: string; fromName: string; toName: string; actorName: string; at: Date; reason: string; authorization: string | null;
  }>(
    `SELECT h.id, h.from_name AS "fromName", h.to_name AS "toName", u.display_name AS "actorName",
            h.created_at AS at, h.reason, h.authorization_basis AS authorization
     FROM tenant_owner_transfers h JOIN users u ON u.id=h.actor_user_id
     WHERE h.tenant_id=$1 ORDER BY h.created_at DESC, h.id DESC`,
    [tenantId],
  );
  return { active: tenant.isActive, members: members.rows, history: history.rows, canTakeOver, staff };
}

type OwnerTransfer = { fromMemberId: string; reason: string } & (
  | { toMemberId: string; authorization?: string }
  | { authorization: string; newOwner: { phone: string; displayName: string; passwordHash: string } }
);

export async function transferPlatformTenantOwner(
  db: Db,
  scope: PlatformWriteScope,
  tenantId: string,
  input: OwnerTransfer,
) {
  return db.transaction(async (tx) => {
    if (!await lockPlatformWriter(tx, scope, 'admin')) return 'forbidden';
    const tenant = await lockActiveTargetTenantScope(tx, scope, tenantId);
    if (!tenant) return 'unavailable';
    // 锁住本公司管理员，复核接任资格，不能用旧页面绕过普通交接。
    const members = await tx.query<OwnerMember>(
      `${OWNER_MEMBERS} ORDER BY u.id FOR UPDATE OF m,u`, [tenantId],
    );
    const from = members.rows.find((row) => row.id === input.fromMemberId && row.is_owner);
    if (!from) return 'conflict';
    let to: OwnerMember | undefined;
    if (input.authorization) {
      if (members.rows.length !== 1) return 'conflict';
      const staffRole = await findRoleIdByCode(tx, 'company_user');
      let memberId: string;
      if ('newOwner' in input) {
        if (await findUserByPhone(tx, input.newOwner.phone)) return 'phoneExists';
        const user = await createUser(tx, { ...input.newOwner, mustChangePassword: true });
        const member = await addTenantMember(tx, tenant, { kind: 'staff', roleId: staffRole, userId: user.id });
        memberId = member.id;
      } else {
        memberId = input.toMemberId;
      }
      const successor = await tx.query<OwnerMember>(
        `${SUCCESSORS} AND m.id=$2 FOR UPDATE OF m,u`, [tenantId, memberId],
      );
      to = successor.rows[0];
      if (!to || from.user_id === to.user_id) {
        if ('newOwner' in input) throw new Error('新接任人不可用');
        return 'conflict';
      }
      const adminRole = await findRoleIdByCode(tx, 'company_admin');
      await tx.query('UPDATE tenant_members SET role_id=$3 WHERE tenant_id=$1 AND id=$2', [tenantId, to.id, adminRole]);
      await transferOwnershipInTransaction(tx, tenant, from.id, to.id);
      // 原负责人仅在本公司停用，其他公司身份不变。
      await tx.query('UPDATE tenant_members SET role_id=$3,is_active=false WHERE tenant_id=$1 AND id=$2',
        [tenantId, from.id, staffRole]);
    } else {
      if (!('toMemberId' in input)) return 'conflict';
      to = members.rows.find((row) => row.id === input.toMemberId && !row.is_owner);
      if (!to || from.user_id === to.user_id) return 'conflict';
      await transferOwnershipInTransaction(tx, tenant, from.id, to.id);
    }
    await tx.query(
      `INSERT INTO tenant_owner_transfers
         (tenant_id,from_member_id,to_member_id,from_user_id,to_user_id,actor_user_id,from_name,to_name,reason,authorization_basis)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [tenantId, from.id, to.id, from.user_id, to.user_id, scope.userId,
       from.display_name, to.display_name, input.reason, input.authorization ?? null],
    );
    for (const member of [from, to]) {
      await tx.query('UPDATE users SET token_version=token_version+1 WHERE id=$1', [member.user_id]);
      await revokeAllAuthSessionsForUser(tx, member.user_id);
    }
    const company = await tx.query<{ name: string }>('SELECT name FROM tenants WHERE id=$1', [tenantId]);
    await audit(tx, scope.userId, {
      action: input.authorization ? '授权接管主管理员' : '交接主管理员', target: company.rows[0]!.name, targetId: tenantId,
      detail: from.display_name + ' → ' + to.display_name + (input.authorization ? ' · 原成员已停用' : ''),
    });
    return { ownerMemberId: to.id };
  });
}
