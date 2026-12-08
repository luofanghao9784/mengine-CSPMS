import { revokeAllAuthSessionsForUser } from './auth-sessions.ts';
import type { Db } from './db.ts';
import type { PlatformAdminScope } from './platform-scope.ts';
import { findRoleIdByCode, provisionTenantOwnerMember } from './tenant-members.ts';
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
  project_count: number | string;
  created_at: Date;
}

const TENANT_COLUMNS = `t.id, t.name, t.contact_name, t.contact_phone, t.remark,
       t.is_active, t.created_at,
       (SELECT COUNT(*)::int FROM projects p WHERE p.tenant_id = t.id) AS project_count`;

export interface PlatformTenantRecord {
  readonly id: string;
  readonly name: string;
  readonly contactName: string | null;
  readonly contactPhone: string | null;
  readonly remark: string | null;
  readonly isActive: boolean;
  readonly projectCount: number;
  /** 项目价目/收费字段尚未建模，统一返回 null，前端显示「待接入」，不伪造 0。 */
  readonly totalFee: null;
  readonly createdAt: Date;
}

function toPlatformTenantRecord(row: PlatformTenantRow): PlatformTenantRecord {
  return {
    id: row.id,
    name: row.name,
    contactName: row.contact_name,
    contactPhone: row.contact_phone,
    remark: row.remark,
    isActive: row.is_active,
    projectCount: Number(row.project_count),
    totalFee: null,
    createdAt: row.created_at,
  };
}

export interface PlatformTenantListQuery {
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
  const rows = await db.query<PlatformTenantRow>(
    `SELECT ${TENANT_COLUMNS}
     FROM tenants t
     ORDER BY t.created_at DESC, t.id DESC
     LIMIT $1 OFFSET $2`,
    [query.pageSize, (query.page - 1) * query.pageSize],
  );

  const counted = await db.query<{ total: number }>(`SELECT COUNT(*)::int AS total FROM tenants`);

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
  scope: PlatformAdminScope,
  input: CreatePlatformTenantInput,
): Promise<CreatePlatformTenantOutcome> {
  // 平台开通动作跨越所有公司；范围参数用于声明调用来源，只能由路由复核平台标记后构造。
  void scope;
  return db.transaction(async (tx) => {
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
                 0::int AS project_count`,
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

    return { kind: 'created', tenant: toPlatformTenantRecord(row), ownerUserId: owner.id } as const;
  });
}

export interface UpdatePlatformTenantInput {
  readonly name: string;
  readonly contactName: string;
  readonly contactPhone: string;
  readonly remark: string | null;
  readonly isActive: boolean;
}

export type UpdatePlatformTenantOutcome =
  | { readonly kind: 'updated'; readonly tenant: PlatformTenantRecord }
  | { readonly kind: 'notFound' }
  | { readonly kind: 'nameExists' };

/** 停用公司时吊销全部成员已发出的会话；启用不回填旧会话，用户须重新登录。 */
async function revokeTenantMemberSessions(db: Db, tenantId: string): Promise<void> {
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
  scope: PlatformAdminScope,
  tenantId: string,
  input: UpdatePlatformTenantInput,
): Promise<UpdatePlatformTenantOutcome> {
  // 平台编辑动作跨越所有公司；范围参数用于声明调用来源，只能由路由复核平台标记后构造。
  void scope;
  return db.transaction(async (tx) => {
    const current = await lockPlatformTenant(tx, tenantId);
    if (current === null) {
      return { kind: 'notFound' } as const;
    }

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
    return { kind: 'updated', tenant } as const;
  });
}

export type SetPlatformTenantActiveOutcome =
  | { readonly kind: 'updated'; readonly tenant: PlatformTenantRecord }
  | { readonly kind: 'notFound' };

/** 列表行快捷启停：停用立即吊销成员会话；重复停用幂等，不重复吊销。 */
export async function setPlatformTenantActive(
  db: Db,
  scope: PlatformAdminScope,
  tenantId: string,
  isActive: boolean,
): Promise<SetPlatformTenantActiveOutcome> {
  // 平台启停动作跨越所有公司；范围参数用于声明调用来源，只能由路由复核平台标记后构造。
  void scope;
  return db.transaction(async (tx) => {
    const current = await lockPlatformTenant(tx, tenantId);
    if (current === null) {
      return { kind: 'notFound' } as const;
    }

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
    return { kind: 'updated', tenant } as const;
  });
}

export type DeletePlatformTenantOutcome =
  | { readonly kind: 'deleted' }
  | { readonly kind: 'notFound' }
  | { readonly kind: 'hasUnfinishedProjects' };

/**
 * 删除公司：仅当公司下没有未结束项目（状态不是 `closed`）时允许。
 *
 * 在同一事务内删除公司并吊销全部原成员的会话。若某成员已不属于任何公司且不是平台管理员，
 * 先停用该账号并递增 token_version，再吊销其会话，避免「公司删了、旧账号还能登录」。
 * 平台管理员即使曾是该公司成员也不停用。
 */
export async function deletePlatformTenant(
  db: Db,
  scope: PlatformAdminScope,
  tenantId: string,
): Promise<DeletePlatformTenantOutcome> {
  // 平台删除动作跨越所有公司；范围参数用于声明调用来源，只能由路由复核平台标记后构造。
  void scope;
  return db.transaction(async (tx) => {
    // 两家公司可能有同一个成员。吊销改到更新用户之后，会话行不再顺带串行两个删除事务；
    // 这里先串行删除公司，避免两个事务都误判还有剩余归属（加固-6b R1）。
    await tx.query(
      `SELECT pg_advisory_xact_lock(hashtext(current_schema()::text), hashtext('platform-tenants.delete'))`,
    );
    const current = await lockPlatformTenant(tx, tenantId);
    if (current === null) {
      return { kind: 'notFound' } as const;
    }

    const unfinished = await tx.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM projects
         WHERE tenant_id = $1 AND status <> 'closed'
       ) AS exists`,
      [tenantId],
    );
    if (unfinished.rows[0]?.exists === true) {
      return { kind: 'hasUnfinishedProjects' } as const;
    }

    const members = await tx.query<{ user_id: string; is_platform_admin: boolean }>(
      `SELECT DISTINCT tm.user_id, u.is_platform_admin
       FROM tenant_members tm
       INNER JOIN users u ON u.id = tm.user_id
       WHERE tm.tenant_id = $1
       ORDER BY tm.user_id`,
      [tenantId],
    );

    // project_status_events 对 tenant_members(actor) 是 NO ACTION（迁移
    // 20261129010000_f16b），且事件本身没有 tenants 外键：删除租户时成员会被级联删除，
    // 项目级联删除事件可能晚于成员，导致 actor 外键冲突。这里先按 tenant_id 清理
    // 本租户全部事件（含 actor_scope = 'platform' 的平台操作者事件），再删租户。
    await tx.query(`DELETE FROM project_status_events WHERE tenant_id = $1`, [tenantId]);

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
