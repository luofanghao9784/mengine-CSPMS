import { redactPhone } from '@mengine/shared';
import { revokeAllAuthSessionsForUser } from './auth-sessions.ts';
import type { PlatformAdminScope } from './platform-scope.ts';
import type { Db } from './db.ts';
import { createUser, recordAuthEvent } from './users.ts';

export const roles = ['admin', 'operations', 'billing', 'knowledge', 'maintenance'] as const;
export type PlatformRole = typeof roles[number];
export const roleNames = {
  admin: '超级管理员', operations: '客户运营', billing: '收费管理', knowledge: '知识运营', maintenance: '技术运维',
};
export const landingPaths = {
  admin: '/platform/home/users', operations: '/platform/home/users', billing: '/platform/home/prices',
  knowledge: '/platform/knowledge', maintenance: '/platform/system',
};

export async function platformRole(db: Db, userId: string, version: number) {
  const result = await db.query<{ role: PlatformRole | null }>(
    `SELECT CASE WHEN is_platform_admin THEN coalesce(platform_role,'admin') END AS role
       FROM users WHERE id=$1 AND is_active AND token_version=$2`, [userId, version],
  );
  return result.rows[0]?.role;
}

export function allowed(role: PlatformRole, method: string, path: string) {
  const read = method === 'GET' || method === 'HEAD';
  if (read && path === '/platform/home/overview') return true;
  switch (role) {
    case 'admin': return true;
    case 'operations':
      return read ? ['/platform/assignees','/platform/tenants/:tenantId/service','/platform/tenants/:tenantId/contact-phone'].includes(path)
        : method === 'POST' && ['/platform/tenants/:tenantId/followups','/platform/tenants/:tenantId/service','/platform/tenants/:tenantId/assignment'].includes(path);
    case 'billing':
      return read ? ['/platform/home/price-stats','/platform/projects','/platform/projects/:projectId'].includes(path)
        : method === 'POST' && path === '/platform/projects/:projectId/fees';
    case 'knowledge':
      return path.startsWith('/platform/knowledge/') || path === '/platform/office';
    case 'maintenance':
      return read ? ['/platform/system/health','/platform/system/storage','/platform/system/alerts'].includes(path)
        : method === 'POST' && path === '/platform/system/incidents/:id';
  }
}

export type PlatformWriteScope = PlatformAdminScope & { tokenVersion: number };

// 写入前锁定当前岗位和会话版本，避免请求通过路由后被降权仍能提交。
export async function lockPlatformWriter(tx: Db, scope: PlatformWriteScope, role: 'admin' | 'billing' | 'operations') {
  const result = await tx.query(
    `SELECT id FROM users WHERE id=$1 AND is_active AND is_platform_admin AND token_version=$2
       AND coalesce(platform_role,'admin') IN ('admin',$3) FOR SHARE`,
    [scope.userId, scope.tokenVersion, role],
  );
  return result.rows.length === 1;
}

interface Audit {
  action: string;
  target: string;
  targetId?: string | null;
  detail?: string | null;
  result?: 'success' | 'denied' | 'failed';
}

export async function audit(db: Db, userId: string, event: Audit) {
  await db.query(
    `INSERT INTO platform_audit(actor_id,actor_name,action,target,target_id,detail,result)
     SELECT id,display_name,$2,$3,$4,$5,$6 FROM users WHERE id=$1`,
    [userId, event.action, event.target, event.targetId, event.detail, event.result ?? 'success'],
  );
}

// 联系电话只在主动查看时读取。移交后即使旧页面仍在，也按当前负责人复核。
export async function readContactPhone(db: Db, scope: PlatformWriteScope, tenantId: string) {
  return db.transaction(async (tx) => {
    if (!await lockPlatformWriter(tx,scope,'operations')) return null;
    const result = await tx.query<{ name: string; phone: string | null }>(
      `SELECT t.name,t.contact_phone AS phone FROM tenants t JOIN users u ON u.id=$2
       WHERE t.id=$1 AND (coalesce(u.platform_role,'admin')='admin' OR
         (t.is_active AND t.followup_owner_id=u.id)) FOR SHARE OF t`, [tenantId, scope.userId],
    );
    const row = result.rows[0];
    if (!row) return null;
    await audit(tx,scope.userId,{ action: '查看联系电话', target: row.name, targetId: tenantId });
    return { phone: row.phone };
  });
}

export async function listAssignees(db: Db, actor: string) {
  const rows = await db.query<{ id: string; name: string; phone: string; self: boolean }>(
    `SELECT id,display_name AS name,phone,id=$1 AS self FROM users
     WHERE is_active AND is_platform_admin AND coalesce(platform_role,'admin') IN ('admin','operations')
     ORDER BY (id=$1) DESC,display_name,id`, [actor],
  );
  return rows.rows.map(({ phone, ...row }) => ({ ...row, phoneMasked: redactPhone(phone) }));
}

// 调用方已先锁定经办人与接任人，再按公司顺序锁定待移交的客户。
export async function transferCustomers(tx: Db, actorId: string, previous: string | null, successor: string,
  reason: string, tenantId?: string) {
  const moved = await tx.query<{ id: string; name: string }>(
    `WITH targets AS (
       SELECT id FROM tenants WHERE followup_owner_id IS NOT DISTINCT FROM $1::uuid
         AND service_ended_at IS NULL AND ($2::uuid IS NULL OR id=$2) ORDER BY id FOR UPDATE
     ), changed AS (
       UPDATE tenants SET followup_owner_id=$3,followup_revision=gen_random_uuid()
       WHERE id IN (SELECT id FROM targets) RETURNING id,name
     ), recorded AS (
       INSERT INTO tenant_followup_transfers(tenant_id,actor_id,previous_id,successor_id,reason)
       SELECT id,$4,$1,$3,$5 FROM changed
     ) SELECT id,name FROM changed`, [previous,tenantId ?? null,successor,actorId,reason],
  );
  if (!moved.rows.length) return;
  await tx.query(
    `INSERT INTO platform_audit(actor_id,actor_name,action,target,target_id,detail,result)
     SELECT actor.id,actor.display_name,CASE WHEN old.id IS NULL THEN '分配客户' ELSE '移交客户' END,
            t.name,t.id,coalesce(old.display_name,'未分配') || ' → ' || next.display_name || ' · ' || $4,'success'
     FROM tenants t JOIN users actor ON actor.id=$1 JOIN users next ON next.id=$3
     LEFT JOIN users old ON old.id=$2 WHERE t.id=ANY($5::uuid[])`,
    [actorId,previous,successor,reason,moved.rows.map((row) => row.id)],
  );
}

export async function assignCustomer(db: Db, scope: PlatformWriteScope, tenantId: string,
  input: { revision: string | null; successorId: string; reason: string }) {
  return db.transaction(async (tx) => {
    const users = await tx.query<{ id: string; role: string }>(
      `SELECT id,coalesce(platform_role,'admin') AS role FROM users
       WHERE is_platform_admin AND is_active AND coalesce(platform_role,'admin') IN ('admin','operations')
         AND id IN ($1,$2) AND (id<>$1 OR token_version=$3) ORDER BY id FOR SHARE`,
      [scope.userId,input.successorId,scope.tokenVersion],
    );
    const actor = users.rows.find((row) => row.id === scope.userId);
    if (!actor) return 'forbidden';
    if (!users.rows.some((row) => row.id === input.successorId)) return 'conflict';
    const locked = await tx.query<{ followup_owner_id: string | null; followup_revision: string | null }>(
      `SELECT followup_owner_id,followup_revision FROM tenants
       WHERE id=$1 AND service_ended_at IS NULL AND (is_active OR $2) FOR UPDATE`, [tenantId,actor.role === 'admin'],
    );
    const tenant = locked.rows[0];
    if (!tenant || tenant.followup_revision !== input.revision || tenant.followup_owner_id === input.successorId) return 'conflict';
    if (actor.role !== 'admin' && (tenant.followup_owner_id ?? input.successorId) !== actor.id) return 'forbidden';
    await transferCustomers(tx,actor.id,tenant.followup_owner_id,input.successorId,input.reason,tenantId);
    return 'saved';
  });
}

export async function listOperators(db: Db, actor: string, page: number) {
  const result = await db.query(
    `SELECT u.id,u.display_name AS name,u.phone,u.is_active AS active,
            coalesce(u.platform_role,'admin') AS role,u.platform_revision AS revision,
            u.id=$1 AS self,u.must_change_password AS pending,
            (SELECT count(*)::int FROM tenants WHERE followup_owner_id=u.id AND service_ended_at IS NULL) AS customers,
            (SELECT max(created_at) FROM auth_sessions WHERE user_id=u.id) AS "lastLogin",
            count(*) OVER()::int AS total
       FROM users u WHERE u.is_platform_admin
       ORDER BY u.is_active DESC,u.created_at DESC,u.id LIMIT 10 OFFSET $2`,
    [actor, (page - 1) * 10],
  );
  return {
    items: result.rows.map(({ phone, ...row }) => ({ ...row, phoneMasked: redactPhone(phone) })),
    total: result.rows[0]?.total ?? 0,
  };
}

type Assignment = { role: PlatformRole; name: string; phone: string; passwordHash: string }
  | { id: string; revision: string | null; reason: string; change:
    { role: PlatformRole; active: boolean; successorId?: string | undefined; customers?: number | undefined } | { passwordHash: string; ip: string } };

export async function saveOperator(db: Db, actorId: string, version: number, input: Assignment) {
  return db.transaction(async (tx) => {
    const successorId = 'change' in input && 'active' in input.change ? input.change.successorId ?? actorId : actorId;
    // 按固定顺序锁定双方并复核操作者，防止两个管理员同时停用或降级对方。
    const rows = await tx.query<{
      id: string; name: string; role: PlatformRole; active: boolean; revision: string | null; version: number;
    }>(
      `SELECT id,display_name AS name,coalesce(platform_role,'admin') AS role,is_active AS active,
              platform_revision AS revision,token_version AS version
         FROM users WHERE is_platform_admin AND id IN ($1,$2,$3) ORDER BY id FOR UPDATE`,
      [actorId, 'id' in input ? input.id : null, successorId],
    );
    const actor = rows.rows.find((row) => row.id === actorId);
    if (!actor?.active || actor.role !== 'admin' || actor.version !== version) return 'forbidden';
    if ('phone' in input) {
      const user = await createUser(tx, {
        displayName: input.name, phone: input.phone, passwordHash: input.passwordHash, mustChangePassword: true,
      });
      await tx.query(
        `UPDATE users SET is_platform_admin=true,platform_role=$2,platform_revision=gen_random_uuid() WHERE id=$1`,
        [user.id, input.role],
      );
      await audit(tx, actorId, { action: '新增平台账号', targetId: user.id, target: input.name, detail: roleNames[input.role] });
      return 'saved';
    }
    const target = rows.rows.find((row) => row.id === input.id);
    if (!target || target.id === actor.id) return 'forbidden';
    if (target.revision !== input.revision) return 'conflict';
    const change = input.change;
    const event = { targetId: target.id, target: target.name };
    if ('passwordHash' in change) {
      if (!target.active) return 'conflict';
      await tx.query(
        `UPDATE users SET password_hash=$2,must_change_password=true,token_version=token_version+1,
            platform_role=$3,platform_revision=gen_random_uuid() WHERE id=$1`,
        [target.id, change.passwordHash, target.role],
      );
      await tx.query("DELETE FROM login_attempts WHERE key_type='password_change_user' AND key_value=$1", [target.id]);
      await recordAuthEvent(tx, { eventType: 'password_reset', actorUserId: actorId, targetUserId: target.id, ipAddress: change.ip });
      await audit(tx, actorId, { ...event, action: '重置平台密码', detail: input.reason });
    } else {
      if (target.role === change.role && target.active === change.active) return 'conflict';
      if (!change.active || !['admin','operations'].includes(change.role)) {
        const successor = rows.rows.find((row) => row.id === successorId);
        if (!successor?.active || successor.id === target.id || !['admin','operations'].includes(successor.role)) return 'conflict';
        if (change.customers !== undefined) {
          const count = await tx.query(
            'SELECT count(*)::int AS total FROM tenants WHERE followup_owner_id=$1 AND service_ended_at IS NULL',
            [target.id],
          );
          if (count.rows[0]!.total !== change.customers) return 'conflict';
        }
        await transferCustomers(tx,actorId,target.id,successor.id,input.reason);
      }
      if (!change.active || !['admin','maintenance'].includes(change.role)) {
        await tx.query(
          `UPDATE platform_incidents SET handler_id=NULL,handler=NULL,started_at=NULL,revision=gen_random_uuid()
           WHERE handler_id=$1 AND resolved_at IS NULL`, [target.id],
        );
      }
      await tx.query(
        `UPDATE users SET is_active=$2,platform_role=$3,platform_revision=gen_random_uuid(),
            token_version=token_version+1 WHERE id=$1`, [target.id, change.active, change.role],
      );
      const before = roleNames[target.role] + (target.active ? '' : '（停用）');
      const after = roleNames[change.role] + (change.active ? '' : '（停用）');
      await audit(tx, actorId, { ...event, action: '变更平台权限', detail: `${before} → ${after} · ${input.reason}` });
    }
    await revokeAllAuthSessionsForUser(tx, target.id);
    return 'saved';
  });
}

export async function listAudit(db: Db, page: number, q: string, result: string) {
  const records = await db.query(
    `WITH hits AS (
       SELECT id,occurred_at AS at,actor_name AS actor,action,target,detail,result FROM platform_audit
       WHERE ($1='' OR result=$1)
         AND ($2='' OR strpos(lower(actor_name || ' ' || action || ' ' || target),lower($2))>0)
     ), slice AS (SELECT * FROM hits ORDER BY id DESC LIMIT 10 OFFSET $3)
     SELECT (SELECT count(*)::int FROM hits) AS total,coalesce(json_agg(slice ORDER BY id DESC),'[]') AS items FROM slice`,
    [result, q, (page - 1) * 10],
  );
  return records.rows[0];
}
