import type { Db } from './db.ts';
import {
  findPartyAccount,
  findPartyContactForState,
  type PartyAccountRecord,
} from './party-accounts.ts';
import { revokePartyAccountSessions } from './party-account-sessions.ts';
import { findPartyWithProjects } from './parties.ts';
import { lockActiveTargetTenantScope } from './platform-party-account-writes.ts';
import {
  activateParty,
  activatePartyContact,
  deactivateParty,
  deactivatePartyContact,
  deletePartyContact,
  partyDeleteReasonMessage,
  softDeleteParty,
  type PartyTransitionResult,
} from './party-state.ts';
import type { PlatformAdminScope } from './platform-scope.ts';
import type { PartyListItem, PartyType } from './types.ts';

/**
 * F-90-3 平台在显式指定目标公司下的参建单位与联系人状态入口（服务层薄封装）。
 *
 * 四个动作全部复用公司侧 F-97-7 的既有服务：联系人启停走 `activatePartyContact` /
 * `deactivatePartyContact`，联系人软删走 `deletePartyContact`，单位启停走
 * `activateParty` / `deactivateParty`，单位软删走 `softDeleteParty`；会话吊销沿用
 * `revokePartyAccountSessions`。本文件不复制、不改写任何核心业务逻辑，只做三件事：
 *   1. 在同一事务内先锁目标公司行并复核「存在且启用」，把写入固定在请求显式
 *      `tenantId` 指定的公司；公司不存在或已停用统一返回 `tenantNotFound`（路由按 404）。
 *   2. 把平台范围转成公司侧服务需要的 `TenantScope`（沿用 F-90-2 的同一构造方式）。
 *   3. 只在服务返回非空 `affectedUserIds`（即真实状态转换）时同事务吊销会话；
 *      重复操作/已是目标状态不吊销、不递增 `token_version`（PC-57 ⑪、PC-62 ③④⑤）。
 *
 * 目标公司只来自请求显式 `tenantId`，不读取 `X-Tenant-Id`，也不使用平台管理员自己的
 * 租户。单位级入口在单位不属于目标公司、类型不符或已软删时返回 `not-found`（路由按 404）。
 * 联系人入口锁父单位时不筛 `deleted_at`，仍核对公司、单位类型和未软删联系人的归属。
 * 与公司侧一致，历史上已软删的单位若仍挂有未软删联系人，启用返回 409，停用和软删仍可执行。
 *
 * 本文件不自己开事务以外的写入口：每个导出函数都开一个事务，任一步失败整体回滚，
 * 不留半更新的单位状态、成员状态或会话记录。
 */

export type PlatformPartyStateOutcome =
  | { readonly kind: 'tenantNotFound' }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'updated'; readonly party: PartyListItem };

export type PlatformPartyContactStateOutcome =
  | { readonly kind: 'tenantNotFound' }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'updated'; readonly account: PartyAccountRecord };

export type PlatformPartyDeleteOutcome =
  | { readonly kind: 'tenantNotFound' }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'in-use'; readonly message: string }
  | { readonly kind: 'deleted' };

export type PlatformPartyContactDeleteOutcome =
  | { readonly kind: 'tenantNotFound' }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'deleted' };

/**
 * 只在真实状态转换时吊销会话：服务返回 `'not-found'` 表示目标已不可操作，
 * 返回空 `affectedUserIds` 表示重复操作或已是目标状态，两者都不吊销、不递增版本。
 */
async function revokeForTransition(
  tx: Db,
  transition: PartyTransitionResult,
): Promise<boolean> {
  if (transition === 'not-found') {
    return false;
  }
  if (transition.affectedUserIds.length > 0) {
    await revokePartyAccountSessions(tx, transition.affectedUserIds);
  }
  return true;
}

export interface UpdatePlatformPartyStateInput {
  readonly tenantId: string;
  readonly partyId: string;
  readonly type: PartyType;
  readonly isActive: boolean;
}

/**
 * 启停显式目标公司下的单位：只走状态服务，不写任何资料字段。
 * 响应由调用方重新读回（与公司侧 `PATCH /company/parties/:partyId` 的响应形状一致）。
 */
export async function updatePlatformPartyState(
  db: Db,
  scope: PlatformAdminScope,
  input: UpdatePlatformPartyStateInput,
): Promise<PlatformPartyStateOutcome> {
  return db.transaction(async (tx) => {
    const tenantScope = await lockActiveTargetTenantScope(tx, scope, input.tenantId);
    if (tenantScope === null) {
      return { kind: 'tenantNotFound' } as const;
    }

    const transition = input.isActive
      ? await activateParty(tx, tenantScope, input.partyId, input.type)
      : await deactivateParty(tx, tenantScope, input.partyId, input.type);
    if (!(await revokeForTransition(tx, transition))) {
      return { kind: 'not-found' } as const;
    }

    const party = await findPartyWithProjects(tx, tenantScope, input.partyId, input.type);
    if (party === null) {
      // 状态服务刚确认存在且未软删，读不回来说明事务内状态异常：整体回滚，不返回半结果。
      throw new Error('平台更新参建单位状态后未能读回');
    }
    return { kind: 'updated' as const, party };
  });
}

export interface DeletePlatformPartyInput {
  readonly tenantId: string;
  readonly partyId: string;
  readonly type: PartyType;
}

/**
 * 软删显式目标公司下的单位：预检三类 409 原因与文案沿用公司侧 `partyDeleteReasonMessage`。
 * 单位软删要求已无未软删联系人，因此 `affectedUserIds` 今日恒为空；仍按同一规则
 * 只在非空时吊销，避免将来服务扩展后漏掉会话口径。
 */
export async function deletePlatformParty(
  db: Db,
  scope: PlatformAdminScope,
  input: DeletePlatformPartyInput,
): Promise<PlatformPartyDeleteOutcome> {
  return db.transaction(async (tx) => {
    const tenantScope = await lockActiveTargetTenantScope(tx, scope, input.tenantId);
    if (tenantScope === null) {
      return { kind: 'tenantNotFound' } as const;
    }

    const result = await softDeleteParty(tx, tenantScope, input.partyId, input.type);
    if (result.outcome === 'not-found') {
      return { kind: 'not-found' } as const;
    }
    if (result.outcome === 'in-use') {
      return { kind: 'in-use' as const, message: partyDeleteReasonMessage(result.reason) };
    }
    await revokeForTransition(tx, {
      affectedUserIds: result.affectedUserIds,
    });
    return { kind: 'deleted' } as const;
  });
}

export interface UpdatePlatformPartyContactStateInput {
  readonly tenantId: string;
  readonly partyId: string;
  readonly type: PartyType;
  readonly memberId: string;
  readonly isActive: boolean;
}

/**
 * 启停显式目标公司下某单位的联系人。
 *
 * 先按 `partyId + type + memberId` 核对归属（单位不存在/类型不符/联系人挂错单位或已软删
 * 一律 `not-found`），再调用 F-97-7 状态服务；单位已停用或软删时启用联系人由服务给出
 * `memberInactive`（路由按公司侧同一 409 文案「该联系人当前不可用」）。
 */
export async function updatePlatformPartyContactState(
  db: Db,
  scope: PlatformAdminScope,
  input: UpdatePlatformPartyContactStateInput,
): Promise<PlatformPartyContactStateOutcome> {
  return db.transaction(async (tx) => {
    const tenantScope = await lockActiveTargetTenantScope(tx, scope, input.tenantId);
    if (tenantScope === null) {
      return { kind: 'tenantNotFound' } as const;
    }

    const target = await findPartyContactForState(
      tx,
      tenantScope,
      input.partyId,
      input.type,
      input.memberId,
    );
    if (target === null) {
      return { kind: 'not-found' } as const;
    }

    const transition = input.isActive
      ? await activatePartyContact(tx, tenantScope, target.memberId)
      : await deactivatePartyContact(tx, tenantScope, target.memberId);
    if (!(await revokeForTransition(tx, transition))) {
      return { kind: 'not-found' } as const;
    }

    const account = await findPartyAccount(
      tx,
      tenantScope,
      input.partyId,
      target.memberId,
    );
    if (account === null) {
      throw new Error('平台更新联系人状态后未能读回');
    }
    return { kind: 'updated' as const, account };
  });
}

export interface DeletePlatformPartyContactInput {
  readonly tenantId: string;
  readonly partyId: string;
  readonly type: PartyType;
  readonly memberId: string;
}

/** 软删显式目标公司下某单位的联系人：真实转换才吊销会话；已软删再删按 `not-found`。 */
export async function deletePlatformPartyContact(
  db: Db,
  scope: PlatformAdminScope,
  input: DeletePlatformPartyContactInput,
): Promise<PlatformPartyContactDeleteOutcome> {
  return db.transaction(async (tx) => {
    const tenantScope = await lockActiveTargetTenantScope(tx, scope, input.tenantId);
    if (tenantScope === null) {
      return { kind: 'tenantNotFound' } as const;
    }

    const target = await findPartyContactForState(
      tx,
      tenantScope,
      input.partyId,
      input.type,
      input.memberId,
    );
    if (target === null) {
      return { kind: 'not-found' } as const;
    }

    const transition = await deletePartyContact(tx, tenantScope, target.memberId);
    if (!(await revokeForTransition(tx, transition))) {
      return { kind: 'not-found' } as const;
    }
    return { kind: 'deleted' as const };
  });
}