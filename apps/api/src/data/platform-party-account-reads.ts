import type { PlatformAdminScope } from './platform-scope.ts';
import type { Db } from './db.ts';
import { findPartyDetail } from './party-detail.ts';
import { lockActiveTargetTenantScope } from './platform-party-account-writes.ts';
import type { PartyDetail, PartyType } from './types.ts';

/**
 * F-90-5 平台越租户参建单位只读查询（服务层薄封装）。
 *
 * 两个只读口径（PC-73 ②）：
 *   1. 单个单位详情：显式目标公司存在且启用后，复用公司侧 `findPartyDetail`
 *      读取单位资料、已开联系人账号与项目关系；公司不存在/停用、单位不属于
 *      目标公司、类型不符或已软删统一返回未找到。
 *   2. 项目候选：读取显式目标公司内尚未删除的项目（id/name/code），分页返回。
 *
 * 范围对象沿用 F-90-2 的 `lockActiveTargetTenantScope`：先锁目标公司并复核启用，
 * 再由 `scopeFromAccess` 构造租户范围。目标公司只来自请求显式 `tenantId`，
 * 不读取 `X-Tenant-Id`，也不使用平台管理员自己的租户。
 */

export interface FindPlatformPartyDetailInput {
  readonly tenantId: string;
  readonly partyId: string;
  readonly type: PartyType;
}

export type FindPlatformPartyDetailOutcome =
  | { readonly kind: 'ok'; readonly detail: PartyDetail }
  | { readonly kind: 'tenantNotFound' }
  | { readonly kind: 'not-found' };

export async function findPlatformPartyDetail(
  db: Db,
  scope: PlatformAdminScope,
  input: FindPlatformPartyDetailInput,
): Promise<FindPlatformPartyDetailOutcome> {
  return db.transaction(async (tx) => {
    const tenantScope = await lockActiveTargetTenantScope(tx, scope, input.tenantId);
    if (tenantScope === null) {
      return { kind: 'tenantNotFound' } as const;
    }
    const detail = await findPartyDetail(tx, tenantScope, input.partyId, input.type);
    if (detail === null) {
      return { kind: 'not-found' } as const;
    }
    return { kind: 'ok' as const, detail };
  });
}

export interface PlatformProjectOption {
  readonly id: string;
  readonly name: string;
  readonly code: string;
}

export interface ListPlatformProjectOptionsInput {
  readonly tenantId: string;
  readonly page: number;
  readonly pageSize: number;
}

export type ListPlatformProjectOptionsOutcome =
  | {
      readonly kind: 'ok';
      readonly items: readonly PlatformProjectOption[];
      readonly total: number;
    }
  | { readonly kind: 'tenantNotFound' };

interface ProjectOptionRow {
  readonly id: string;
  readonly name: string;
  readonly code: string;
}

/**
 * 目标公司的项目候选：最小只读查询，只取 id/name/code，限定 tenant_id，
 * 按 code、id 稳定排序并在 DB 分页。`projects` 表没有软删列（删除是物理删除），
 * 因此查询本身不会包含已删除项目；不返回项目状态等页面未用字段。
 */
export async function listPlatformProjectOptions(
  db: Db,
  scope: PlatformAdminScope,
  input: ListPlatformProjectOptionsInput,
): Promise<ListPlatformProjectOptionsOutcome> {
  return db.transaction(async (tx) => {
    const tenantScope = await lockActiveTargetTenantScope(tx, scope, input.tenantId);
    if (tenantScope === null) {
      return { kind: 'tenantNotFound' } as const;
    }
    const offset = (input.page - 1) * input.pageSize;
    const items = await tx.query<ProjectOptionRow>(
      `SELECT id, name, code
       FROM projects
       WHERE tenant_id = $1
       ORDER BY code, id
       LIMIT $2 OFFSET $3`,
      [input.tenantId, input.pageSize, offset],
    );
    const totalRow = await tx.query<{ total: number }>(
      `SELECT COUNT(*)::int AS total FROM projects WHERE tenant_id = $1`,
      [input.tenantId],
    );
    return {
      kind: 'ok' as const,
      items: items.rows.map((row) => ({ id: row.id, name: row.name, code: row.code })),
      total: totalRow.rows[0]?.total ?? 0,
    };
  });
}