import type { PartyType } from '@mengine/shared';

import type { TenantScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import {
  assertProjectsInTenant,
  ensurePartyProjectLinks,
  listPartyProjectIds,
} from './parties.ts';
import { resolveDefaultRoleId } from './project-members.ts';

/**
 * F-97-8 联系人项目授权与访问位编辑服务。
 *
 * 单位项目关联（`project_parties`）只是可选上限：建设/施工单位只能从已建立关联的
 * 项目里给联系人授权；主管部门由管理员显式分配，不受关联上限限制。个人授权落在
 * `project_members`，访问位落在联系人成员关系 `tenant_members.party_access`。
 *
 * 本文件所有写入函数只接收调用方已开启的事务，不自己开事务；任一步失败由调用方
 * 整体回滚，不会留下部分项目或访问位。锁顺序沿用 F-97-7：先锁单位行，再锁联系人行。
 *
 * issue#333 契约：连接池与事务句柄在类型上同为 `Db`，本文件不提供独立事务，调用方必须
 * 传入 `db.transaction(async (tx) => …)` 里的 `tx`；F-97-9 开户组合服务在同一事务里
 * 创建用户、成员与授权，并用组合回滚用例固定该契约。
 */

export type PartyAccountProjectsMode = 'create' | 'edit';

export interface SavePartyAccountProjectsInput {
  /**
   * `create`：同一事务内刚插入的外部联系人，未提交访问位时按单位类型取默认值；
   * `edit`：已有联系人，未提交访问位表示保持原值。
   */
  readonly mode: PartyAccountProjectsMode;
  /**
   * 调用方已鉴权的预期单位（issue#332）。服务在锁定联系人行后复核联系人实际
   * `party_id` 与预读一致，再与预期单位比对；不一致按「联系人不存在」处理。
   */
  readonly partyId: string;
  /** 外部联系人对应的 `tenant_members.id`。 */
  readonly tenantMemberId: string;
  /**
   * 目标项目集合；空数组表示撤销该联系人的全部项目授权（不物理删除历史行）。
   * `undefined` 表示本次完全不改个人项目（issue#331 / PC-65）：不校验、不补建单位关联、
   * 不写 `project_members`，仅可能更新访问位并回读当前项目集合。
   */
  readonly projectIds?: readonly string[];
  /** 访问位掩码 0–7；`undefined` 表示本次不提交。施工单位不允许提交。 */
  readonly partyAccess?: number;
}

/** PostgreSQL 的 UUID 输出是小写，应用层也统一规范化后再去重、比较（issue#330）。 */
export function normalizeUuid(value: string): string {
  return value.toLowerCase();
}

export interface PartyAccountProjectsRecord {
  readonly memberId: string;
  readonly partyId: string;
  readonly partyType: PartyType;
  readonly partyAccess: number | null;
  readonly projectIds: readonly string[];
}

interface ContactPreviewRow {
  party_id: string | null;
}

interface PartyLockRow {
  type: PartyType;
  is_active: boolean;
  deleted_at: Date | null;
}

interface ContactLockRow {
  id: string;
  party_id: string | null;
  kind: 'staff' | 'external';
  party_access: number | null;
  is_active: boolean;
  deleted_at: Date | null;
}

interface LockedExternalContact {
  readonly contact: ContactLockRow;
  readonly partyType: PartyType;
  readonly partyActive: boolean;
  readonly partyDeleted: boolean;
}

/**
 * 先按联系人读出单位 ID，再锁单位行、最后锁联系人行，避免与 F-97-7 的停用/删除
 * 交叉加锁。不存在、不属于本租户或不属于外部单位时统一按「联系人不存在」处理。
 */
async function lockExternalContact(
  db: Db,
  scope: TenantScope,
  expectedPartyId: string,
  memberId: string,
): Promise<LockedExternalContact> {
  const partyId = normalizeUuid(expectedPartyId);
  const preview = await db.query<ContactPreviewRow>(
    `SELECT party_id FROM tenant_members
     WHERE tenant_id = $1 AND id = $2`,
    [scope.tenantId, memberId],
  );
  const previewPartyId = preview.rows[0]?.party_id;
  if (previewPartyId === undefined || previewPartyId === null) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '外部联系人不存在');
  }
  // 预读到的实际单位必须与调用方已鉴权的预期单位一致，避免按错误单位判断状态与上限。
  if (normalizeUuid(previewPartyId) !== partyId) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '外部联系人不存在');
  }

  const party = await db.query<PartyLockRow>(
    `SELECT type, is_active, deleted_at FROM parties
     WHERE tenant_id = $1 AND id = $2
     FOR UPDATE`,
    [scope.tenantId, partyId],
  );
  const partyRow = party.rows[0];
  if (partyRow === undefined) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '外部联系人不存在');
  }

  const locked = await db.query<ContactLockRow>(
    `SELECT id, party_id, kind, party_access, is_active, deleted_at
     FROM tenant_members
     WHERE tenant_id = $1 AND id = $2
     FOR UPDATE`,
    [scope.tenantId, memberId],
  );
  const contact = locked.rows[0];
  if (contact === undefined) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '外部联系人不存在');
  }
  // 预读与加锁之间联系人若被并发换单位，按不存在处理，不按新单位写归属（issue#332）。
  if (
    contact.party_id === null ||
    normalizeUuid(contact.party_id) !== partyId ||
    normalizeUuid(contact.party_id) !== normalizeUuid(previewPartyId)
  ) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '外部联系人不存在');
  }
  return {
    contact,
    partyType: partyRow.type,
    partyActive: partyRow.is_active,
    partyDeleted: partyRow.deleted_at !== null,
  };
}

/** 访问位只允许 0–7 的整数；施工单位没有该字段，提交任何值都拒绝。 */
function resolvePartyAccess(
  partyType: PartyType,
  mode: PartyAccountProjectsMode,
  submitted: number | undefined,
): number | null | undefined {
  if (submitted !== undefined) {
    if (partyType === 'contractor') {
      throw new DataError(DATA_ERROR_CODES.invalidPartyAccess, '施工单位不能提交访问位');
    }
    if (!Number.isInteger(submitted) || submitted < 0 || submitted > 7) {
      throw new DataError(DATA_ERROR_CODES.invalidPartyAccess, '访问位必须是 0–7 的整数');
    }
    return submitted;
  }
  if (mode === 'edit') {
    return undefined;
  }
  // 新建主管/建设单位未提交访问位时按 0 写入（空不等于全选）；
  // 施工单位没有访问位字段，保持 NULL 以沿用其外部角色的只读上限。
  return partyType === 'contractor' ? null : 0;
}

/**
 * 按目标集合写入联系人项目授权与访问位。
 *
 * - 集合内：没有项目成员行则新增；已有非活跃行按唯一键复用并置活跃，不重复插入。
 * - 集合外：只把本人已活跃的项目成员行置为非活跃，不物理删除、不动其他联系人。
 * - 角色一律由单位类型推导（`ext_*`），调用方不能指定角色或权限码。
 * - 建设/施工单位只能选已与本单位建立关联的项目；主管部门显式分配时在同一事务内
 *   幂等补建 `project_parties`，不删除既有单位关联。
 * - 项目不存在或属于其他租户统一返回 `projectNotFound`（404 口径，不泄露存在性）。
 */
export async function savePartyAccountProjects(
  db: Db,
  scope: TenantScope,
  input: SavePartyAccountProjectsInput,
): Promise<PartyAccountProjectsRecord> {
  const locked = await lockExternalContact(db, scope, input.partyId, input.tenantMemberId);
  const { contact, partyType } = locked;

  if (contact.kind !== 'external' || contact.party_id === null || contact.deleted_at !== null) {
    throw new DataError(DATA_ERROR_CODES.memberNotFound, '外部联系人不存在');
  }
  if (!contact.is_active) {
    throw new DataError(DATA_ERROR_CODES.memberInactive, '联系人已停用，不能编辑项目授权');
  }
  if (locked.partyDeleted) {
    throw new DataError(DATA_ERROR_CODES.memberInactive, '所属单位已删除，不能编辑项目授权');
  }
  if (!locked.partyActive) {
    throw new DataError(DATA_ERROR_CODES.memberInactive, '所属单位已停用，不能编辑项目授权');
  }

  // 缺省项目集合 = 本次不动个人项目（issue#331 / PC-65），只可能更新访问位。
  const targetProjectIds =
    input.projectIds === undefined
      ? undefined
      : [...new Set(input.projectIds.map(normalizeUuid))];

  if (targetProjectIds !== undefined) {
    await assertProjectsInTenant(db, scope, targetProjectIds);

    if (partyType !== 'authority' && targetProjectIds.length > 0) {
      const linkedProjectIds = await listPartyProjectIds(db, scope, contact.party_id);
      if (targetProjectIds.some((projectId) => !linkedProjectIds.has(projectId))) {
        throw new DataError(
          DATA_ERROR_CODES.projectNotFound,
          '项目不存在或不可分配给该联系人',
        );
      }
    }
  }

  // 先完成全部输入校验，再写任何状态；这样校验失败不会留下部分项目或访问位。
  const partyAccess = resolvePartyAccess(partyType, input.mode, input.partyAccess);

  if (targetProjectIds !== undefined) {
    if (partyType === 'authority' && targetProjectIds.length > 0) {
      await ensurePartyProjectLinks(db, scope, contact.party_id, targetProjectIds);
    }

    const roleId = await resolveDefaultRoleId(db, scope, 'external', contact.party_id);

    if (targetProjectIds.length > 0) {
      await db.query(
        `INSERT INTO project_members (
           tenant_id, project_id, tenant_member_id, position, role_id, party_id, is_active
         )
         SELECT $1, p.id, $2, 'external', $3, $4, TRUE
         FROM projects p
         WHERE p.tenant_id = $1 AND p.id = ANY($5::uuid[])
         ON CONFLICT (project_id, tenant_member_id) DO UPDATE
         SET position = EXCLUDED.position,
             role_id = EXCLUDED.role_id,
             party_id = EXCLUDED.party_id,
             is_active = TRUE`,
        [scope.tenantId, input.tenantMemberId, roleId, contact.party_id, targetProjectIds],
      );
    }

    // 集合外只撤本人：保留历史行供后续复用，不做物理删除。
    await db.query(
      `UPDATE project_members
       SET is_active = FALSE
       WHERE tenant_id = $1 AND tenant_member_id = $2 AND is_active = TRUE
         AND NOT (project_id = ANY($3::uuid[]))`,
      [scope.tenantId, input.tenantMemberId, targetProjectIds],
    );
  }

  let savedAccess = contact.party_access;
  if (partyAccess !== undefined) {
    await db.query(
      `UPDATE tenant_members
       SET party_access = $3
       WHERE tenant_id = $1 AND id = $2`,
      [scope.tenantId, input.tenantMemberId, partyAccess],
    );
    savedAccess = partyAccess;
  }

  const activeProjects = await db.query<{ project_id: string }>(
    `SELECT project_id FROM project_members
     WHERE tenant_id = $1 AND tenant_member_id = $2 AND is_active = TRUE
     ORDER BY project_id`,
    [scope.tenantId, input.tenantMemberId],
  );
  const activeProjectIds = activeProjects.rows.map((row) => normalizeUuid(row.project_id));

  // issue#329：项目在校验后、写入前被并发删除时，`INSERT … SELECT` 会静默少写一行。
  // 写完后核对实际活跃集合与目标集合；不一致抛 projectNotFound，由调用方整体回滚。
  if (targetProjectIds !== undefined) {
    const targetSet = new Set(targetProjectIds);
    const actualSet = new Set(activeProjectIds);
    if (
      activeProjectIds.length !== targetSet.size ||
      [...targetSet].some((projectId) => !actualSet.has(projectId))
    ) {
      throw new DataError(DATA_ERROR_CODES.projectNotFound, '项目不存在或不可分配给该联系人');
    }
  }

  return {
    memberId: contact.id,
    partyId: contact.party_id,
    partyType,
    partyAccess: savedAccess,
    projectIds: activeProjectIds,
  };
}