import type { PasswordHashPolicy } from '../auth/password.ts';
import { scopeFromAccess, type TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import {
  openPartyAccount,
  updatePartyAccount,
  type PartyAccountRecord,
} from './party-accounts.ts';
import { createParty, findPartyWithProjects, syncPartyProjects } from './parties.ts';
import type { PlatformAdminScope } from './platform-scope.ts';
import type { PartyListItem, PartyType } from './types.ts';

/**
 * F-90-2 平台在显式指定目标公司下的参建单位写入口（服务层薄封装）。
 *
 * 三个动作全部复用公司侧 F-97-8/9 的既有服务：新建单位（可带首联系人开户）走
 * `createParty` + `syncPartyProjects` + `openPartyAccount`，加联系人走
 * `openPartyAccount`，编辑联系人走 `updatePartyAccount`。本文件只做两件事：
 *   1. 在同一事务内先锁目标公司行并复核「存在且启用」，把 `tenantId` 固定为本次
 *      写入的唯一目标公司；公司不存在或已停用统一按 404 口径返回。
 *   2. 把平台范围转成公司侧服务需要的 `TenantScope`。
 *
 * 范围构造口径（PC-70 ②）：目标公司只来自请求显式 `tenantId`，不读取
 * `X-Tenant-Id`，也不使用平台管理员自己的租户。平台管理员身份已由路由
 * `{ access: { platformAdmin: true } }` 与 `requirePlatformAdmin` 双保险复核；
 * 这里复用已有 `scopeFromAccess` 构造租户范围（不手拼品牌字段、不引用
 * `*ForProvisioning`），且 `tenantId` 已在本事务内锁定复核后才可写入。
 *
 * 「一行 = 一家目标公司下的一个动作」。任一步失败由事务整体回滚，不留孤立用户、
 * 成员或项目授权；一次性口令只在成功结果里返回，不写库、不进日志。
 */

interface TenantLockRow {
  readonly is_active: boolean;
}

/**
 * 锁定显式目标公司并复核启用状态；不存在或停用返回 null（路由按 404 处理）。
 * 用 `FOR SHARE` 与公司启停/删除的 `FOR UPDATE` 互斥，避免「刚校验启用、写入时已停用」。
 *
 * F-90-3 的状态入口复用同一构造：锁目标公司后由 `scopeFromAccess` 得到租户范围。
 */
export async function lockActiveTargetTenantScope(
  db: Db,
  scope: PlatformAdminScope,
  tenantId: string,
): Promise<TenantScope | null> {
  const locked = await db.query<TenantLockRow>(
    `SELECT is_active FROM tenants WHERE id = $1 FOR SHARE`,
    [tenantId],
  );
  const row = locked.rows[0];
  if (row === undefined || !row.is_active) {
    return null;
  }

  // 平台管理员可跨公司写；目标公司来自显式 tenantId 且已锁定复核。
  // 只用已有范围构造器，不读取租户头，也不手拼 TenantScope 品牌字段。
  const tenantScope = scopeFromAccess({
    userId: scope.userId,
    tenantId,
    permissions: [],
  });
  if (tenantScope.kind !== 'tenant') {
    throw new Error('平台参建单位写接口须在公司租户范围上下文执行');
  }
  return tenantScope;
}

export interface PlatformFirstContactInput {
  readonly name: string;
  readonly phone: string;
  readonly projectIds?: readonly string[];
  readonly partyAccess?: number;
}

export interface CreatePlatformPartyInput {
  readonly tenantId: string;
  readonly type: PartyType;
  readonly name: string;
  readonly creditCode: string | null;
  readonly region: string | null;
  readonly regionCodes: readonly string[] | null;
  readonly contactName: string | null;
  readonly contactPhone: string | null;
  readonly remark: string | null;
  readonly isActive: boolean;
  readonly projectIds: readonly string[];
  readonly firstContact?: PlatformFirstContactInput;
}

export type CreatePlatformPartyOutcome =
  | {
      readonly kind: 'created';
      readonly party: PartyListItem;
      /** 未携带首联系人时为 null。 */
      readonly account: PartyAccountRecord | null;
      /** 一次性口令只在本次成功响应出现一次；未携带首联系人时为 null。 */
      readonly temporaryPassword: string | null;
    }
  | { readonly kind: 'tenantNotFound' };

/**
 * 在显式目标公司下新建参建单位；可选首联系人与单位同一事务开户（F-97-9）。
 * 项目关联、联系人开户、个人项目授权任一失败都整体回滚。
 */
export async function createPlatformParty(
  db: Db,
  scope: PlatformAdminScope,
  input: CreatePlatformPartyInput,
  passwordPolicy: PasswordHashPolicy,
): Promise<CreatePlatformPartyOutcome> {
  return db.transaction(async (tx) => {
    const tenantScope = await lockActiveTargetTenantScope(tx, scope, input.tenantId);
    if (tenantScope === null) {
      return { kind: 'tenantNotFound' } as const;
    }

    const party = await createParty(tx, tenantScope, {
      type: input.type,
      name: input.name,
      creditCode: input.creditCode,
      region: input.region,
      regionCodes: input.regionCodes,
      contactName: input.contactName,
      contactPhone: input.contactPhone,
      remark: input.remark,
      isActive: input.isActive,
    });
    await syncPartyProjects(tx, tenantScope, party.id, input.projectIds);

    const firstContact = input.firstContact;
    const opened =
      firstContact === undefined
        ? null
        : await openPartyAccount(
            tx,
            tenantScope,
            {
              partyId: party.id,
              type: party.type,
              name: firstContact.name,
              phone: firstContact.phone,
              ...(firstContact.projectIds === undefined
                ? {}
                : { projectIds: firstContact.projectIds }),
              ...(firstContact.partyAccess === undefined
                ? {}
                : { partyAccess: firstContact.partyAccess }),
            },
            passwordPolicy,
          );

    const saved = await findPartyWithProjects(tx, tenantScope, party.id, party.type);
    if (saved === null) {
      throw new Error('创建平台参建单位后未能读回');
    }
    return {
      kind: 'created' as const,
      party: saved,
      account: opened === null ? null : opened.account,
      temporaryPassword: opened === null ? null : opened.temporaryPassword,
    };
  });
}

export interface OpenPlatformPartyContactInput {
  readonly tenantId: string;
  readonly partyId: string;
  readonly type: PartyType;
  readonly name: string;
  readonly phone: string;
  readonly projectIds?: readonly string[];
  readonly partyAccess?: number;
}

export type OpenPlatformPartyContactOutcome =
  | {
      readonly kind: 'created';
      readonly account: PartyAccountRecord;
      readonly temporaryPassword: string;
    }
  | { readonly kind: 'tenantNotFound' };

/**
 * 给显式目标公司下的已有单位加联系人并开户，复用公司侧 `openPartyAccount`。
 * 单位不属于目标公司、类型不符、已停用或已软删时由公司侧服务按 404/409 口径拒绝。
 */
export async function openPlatformPartyContact(
  db: Db,
  scope: PlatformAdminScope,
  input: OpenPlatformPartyContactInput,
  passwordPolicy: PasswordHashPolicy,
): Promise<OpenPlatformPartyContactOutcome> {
  return db.transaction(async (tx) => {
    const tenantScope = await lockActiveTargetTenantScope(tx, scope, input.tenantId);
    if (tenantScope === null) {
      return { kind: 'tenantNotFound' } as const;
    }

    const opened = await openPartyAccount(
      tx,
      tenantScope,
      {
        partyId: input.partyId,
        type: input.type,
        name: input.name,
        phone: input.phone,
        ...(input.projectIds === undefined ? {} : { projectIds: input.projectIds }),
        ...(input.partyAccess === undefined ? {} : { partyAccess: input.partyAccess }),
      },
      passwordPolicy,
    );
    return {
      kind: 'created' as const,
      account: opened.account,
      temporaryPassword: opened.temporaryPassword,
    };
  });
}

export interface UpdatePlatformPartyContactInput {
  readonly tenantId: string;
  readonly partyId: string;
  readonly type: PartyType;
  readonly memberId: string;
  readonly name?: string;
  readonly phone?: string;
  readonly projectIds?: readonly string[];
  readonly partyAccess?: number;
}

export type UpdatePlatformPartyContactOutcome =
  | { readonly kind: 'updated'; readonly account: PartyAccountRecord }
  | { readonly kind: 'tenantNotFound' };

/**
 * 编辑显式目标公司下某个单位的联系人（姓名/电话/访问位/项目授权），复用公司侧
 * `updatePartyAccount`。联系人挂错单位、跨公司或已软删统一按 404 口径拒绝。
 */
export async function updatePlatformPartyContact(
  db: Db,
  scope: PlatformAdminScope,
  input: UpdatePlatformPartyContactInput,
): Promise<UpdatePlatformPartyContactOutcome> {
  return db.transaction(async (tx) => {
    const tenantScope = await lockActiveTargetTenantScope(tx, scope, input.tenantId);
    if (tenantScope === null) {
      return { kind: 'tenantNotFound' } as const;
    }

    const account = await updatePartyAccount(tx, tenantScope, {
      partyId: input.partyId,
      type: input.type,
      memberId: input.memberId,
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.phone === undefined ? {} : { phone: input.phone }),
      ...(input.projectIds === undefined ? {} : { projectIds: input.projectIds }),
      ...(input.partyAccess === undefined ? {} : { partyAccess: input.partyAccess }),
    });
    return { kind: 'updated' as const, account };
  });
}