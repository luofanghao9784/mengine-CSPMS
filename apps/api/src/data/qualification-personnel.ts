/**
 * F-58 审查审核「施工人员管理」人员仓储。
 *
 * 人员来源为人员资格审查记录里的「进场人员信息表」。同步口径为我方口径
 * （立达后端规则未获取）：记录首次从暂存变为已提交时写入本表，之后再修改
 * 该记录不再同步；施工人员管理里的修改只改本表，不回写每日记录。
 *
 * 所有导出函数第一个参数之后的 `scope` 均为 `ProjectScope`，
 * SQL 同时带 `tenant_id` 与 `project_id` 条件，跨项目/跨公司数据一律查不到。
 */

import { redactIdCard, redactPhone } from '@mengine/shared';

import type { ProjectScope } from '../permissions/scope.ts';
import { DAILY_RECORD_WRITABLE_PROJECT_STATUSES } from './daily-records-catalog.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';

export interface QualificationPersonnelRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly projectId: string;
  readonly sourceRecordId: string | null;
  /** 来源每日记录的创建人；来源记录删除后为空。 */
  readonly sourceCreatedByUserId: string | null;
  readonly sourceCreatedByMe: boolean;
  readonly position: string | null;
  readonly name: string;
  readonly phone: string | null;
  readonly idCard: string | null;
  readonly certName: string | null;
  readonly certNo: string | null;
  /** 证书有效期限，`YYYY-MM-DD`；可空。 */
  readonly validUntil: string | null;
  /** 处理情况，单行自由文本；可空。 */
  readonly handlingStatus: string | null;
  /** 离场时间，`YYYY-MM-DD`；可空。 */
  readonly leaveTime: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface QualificationPersonnelPatch {
  readonly position?: string | null;
  readonly name?: string;
  readonly phone?: string | null;
  readonly idCard?: string | null;
  readonly certName?: string | null;
  readonly certNo?: string | null;
  readonly validUntil?: string | null;
  readonly handlingStatus?: string | null;
  readonly leaveTime?: string | null;
}

export interface QualificationPersonnelActor {
  readonly userId: string;
  readonly permissions: readonly string[];
}

export interface QualificationPersonnelListQuery {
  readonly page: number;
  readonly pageSize: number;
}

export interface QualificationPersonnelListResult {
  readonly items: readonly QualificationPersonnelRecord[];
  readonly total: number;
}

interface QualificationPersonnelRow {
  id: string;
  tenant_id: string;
  project_id: string;
  source_record_id: string | null;
  source_created_by_user_id: string | null;
  position: string | null;
  name: string;
  phone: string | null;
  id_card: string | null;
  cert_name: string | null;
  cert_no: string | null;
  valid_until: string | null;
  handling_status: string | null;
  leave_time: string | null;
  created_at: Date;
  updated_at: Date;
}

const PERSONNEL_SELECT = `SELECT p.id, p.tenant_id, p.project_id, p.source_record_id,
         d.created_by_user_id AS source_created_by_user_id,
         p.position, p.name, p.phone, p.id_card, p.cert_name, p.cert_no,
         p.valid_until, p.handling_status, p.leave_time, p.created_at, p.updated_at
  FROM qualification_personnel p
  LEFT JOIN daily_records d ON d.tenant_id = p.tenant_id AND d.id = p.source_record_id`;

function toRecord(row: QualificationPersonnelRow, viewerUserId: string): QualificationPersonnelRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    projectId: row.project_id,
    sourceRecordId: row.source_record_id,
    sourceCreatedByUserId: row.source_created_by_user_id,
    sourceCreatedByMe: row.source_created_by_user_id === viewerUserId,
    position: row.position,
    name: row.name,
    phone: row.phone,
    idCard: row.id_card,
    certName: row.cert_name,
    certNo: row.cert_no,
    validUntil: row.valid_until,
    handlingStatus: row.handling_status,
    leaveTime: row.leave_time,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * 数据层预留的脱敏视图：内部成员看完整值，外部成员看打码值。
 * 外部成员没有 `project.record.view`，路由层会直接 403；这里保留给以后需要
 * 在数据层复用的场景，并有用例覆盖。
 */
export function maskQualificationPersonnel(
  record: QualificationPersonnelRecord,
): QualificationPersonnelRecord {
  return {
    ...record,
    phone: record.phone === null ? null : redactPhone(record.phone) ?? null,
    idCard: record.idCard === null ? null : redactIdCard(record.idCard) ?? null,
  };
}

/** 有 `update_any` 可改全部；否则需 `update_own` 且来源记录是本人创建。 */
export function canModifyQualificationPersonnel(
  record: QualificationPersonnelRecord,
  actor: QualificationPersonnelActor,
): boolean {
  if (actor.permissions.includes('project.record.update_any')) {
    return true;
  }
  return (
    actor.permissions.includes('project.record.update_own')
    && record.sourceCreatedByUserId !== null
    && record.sourceCreatedByUserId === actor.userId
  );
}

/** 列表按创建时间、ID 正序，序号即列表顺序。 */
export async function listQualificationPersonnel(
  db: Db,
  scope: ProjectScope,
  query: QualificationPersonnelListQuery,
  viewerUserId: string,
): Promise<QualificationPersonnelListResult> {
  const counted = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total
     FROM qualification_personnel
     WHERE NOT ledger_void AND tenant_id = $1 AND project_id = $2`,
    [scope.tenantId, scope.projectId],
  );

  const rows = await db.query<QualificationPersonnelRow>(
    `${PERSONNEL_SELECT}
     WHERE NOT p.ledger_void AND p.tenant_id = $1 AND p.project_id = $2
     ORDER BY p.created_at ASC, p.id ASC
     LIMIT $3 OFFSET $4`,
    [scope.tenantId, scope.projectId, query.pageSize, (query.page - 1) * query.pageSize],
  );

  return {
    items: rows.rows.map((row) => toRecord(row, viewerUserId)),
    total: counted.rows[0]?.total ?? 0,
  };
}

/** 本项目单条人员；跨项目、跨公司均返回 null。 */
export async function findQualificationPersonnelById(
  db: Db,
  scope: ProjectScope,
  personnelId: string,
  viewerUserId: string,
): Promise<QualificationPersonnelRecord | null> {
  const result = await db.query<QualificationPersonnelRow>(
    `${PERSONNEL_SELECT}
     WHERE NOT p.ledger_void AND p.tenant_id = $1 AND p.project_id = $2 AND p.id = $3`,
    [scope.tenantId, scope.projectId, personnelId],
  );
  const row = result.rows[0];
  return row === undefined ? null : toRecord(row, viewerUserId);
}

/** 修改人员；来源记录归属校验与更新在同一事务内完成。 */
export async function updateQualificationPersonnel(
  db: Db,
  scope: ProjectScope,
  personnelId: string,
  patch: QualificationPersonnelPatch,
  actor: QualificationPersonnelActor,
): Promise<QualificationPersonnelRecord> {
  return db.transaction(async (tx) => {
    await lockPersonnelProject(tx, scope);
    const locked = await tx.query<QualificationPersonnelRow>(
      `${PERSONNEL_SELECT}
       WHERE NOT p.ledger_void AND p.tenant_id = $1 AND p.project_id = $2 AND p.id = $3
       FOR UPDATE OF p`,
      [scope.tenantId, scope.projectId, personnelId],
    );
    const current = locked.rows[0];
    if (current === undefined) {
      throw new DataError(DATA_ERROR_CODES.personnelNotFound, '施工人员不存在');
    }
    if (!canModifyQualificationPersonnel(toRecord(current, actor.userId), actor)) {
      throw new DataError(DATA_ERROR_CODES.permissionDenied, '无权修改该人员');
    }

    const params: unknown[] = [scope.tenantId, scope.projectId, personnelId];
    const assignments: string[] = [];
    const assign = (column: string, value: unknown): void => {
      params.push(value);
      assignments.push(`${column} = $${params.length}`);
    };
    if (patch.position !== undefined) assign('position', patch.position);
    if (patch.name !== undefined) assign('name', patch.name);
    if (patch.phone !== undefined) assign('phone', patch.phone);
    if (patch.idCard !== undefined) assign('id_card', patch.idCard);
    if (patch.certName !== undefined) assign('cert_name', patch.certName);
    if (patch.certNo !== undefined) assign('cert_no', patch.certNo);
    if (patch.validUntil !== undefined) assign('valid_until', patch.validUntil);
    if (patch.handlingStatus !== undefined) assign('handling_status', patch.handlingStatus);
    if (patch.leaveTime !== undefined) assign('leave_time', patch.leaveTime);

    if (assignments.length > 0) {
      await tx.query(
        `UPDATE qualification_personnel
         SET ${assignments.join(', ')}
         WHERE tenant_id = $1 AND project_id = $2 AND id = $3`,
        params,
      );
    }

    const updated = await findQualificationPersonnelById(tx, scope, personnelId, actor.userId);
    if (updated === null) {
      throw new DataError(DATA_ERROR_CODES.personnelNotFound, '施工人员不存在');
    }
    return updated;
  });
}

/**
 * 批量删除：只删本项目里当前操作者有权修改的人员，其余 ID 静默跳过。
 * 返回实际删除条数；跨项目/跨公司 ID 不计入。
 */
export async function batchDeleteQualificationPersonnel(
  db: Db,
  scope: ProjectScope,
  personnelIds: readonly string[],
  actor: QualificationPersonnelActor,
): Promise<number> {
  const uniqueIds = [...new Set(personnelIds)];
  if (uniqueIds.length === 0) {
    return 0;
  }

  return db.transaction(async (tx) => {
    await lockPersonnelProject(tx, scope);
    const locked = await tx.query<QualificationPersonnelRow>(
      `${PERSONNEL_SELECT}
       WHERE NOT p.ledger_void AND p.tenant_id = $1 AND p.project_id = $2 AND p.id = ANY($3::uuid[])
       FOR UPDATE OF p`,
      [scope.tenantId, scope.projectId, uniqueIds],
    );
    const deletable = locked.rows
      .filter((row) => canModifyQualificationPersonnel(toRecord(row, actor.userId), actor))
      .map((row) => row.id);
    if (deletable.length === 0) {
      return 0;
    }
    const deleted = await tx.query(
      `DELETE FROM qualification_personnel
       WHERE tenant_id = $1 AND project_id = $2 AND id = ANY($3::uuid[])`,
      [scope.tenantId, scope.projectId, deletable],
    );
    return deleted.rowCount ?? 0;
  });
}

function optionalText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * 报审表按整表保存。历史证件只在同一份报审表内、前后能唯一对应时保留，
 * 不按行号补值，避免删行或排序后把证件带给另一人。
 */
export function preservePersonnelIdCards(
  previous: unknown,
  content: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  if (!Array.isArray(previous) || !Array.isArray(content.personnel)) return content;
  type Person = Record<string, string | undefined>;
  const before: Person[] = previous;
  const after: Person[] = content.personnel;
  if (!before.some(person => person.idCard)) return content;

  function samePerson(original: Person, edited: Person): boolean {
    if (original.name !== edited.name) return false;
    if (original.certificateNo && edited.certificateNo) {
      return original.certificateNo === edited.certificateNo;
    }
    return (original.phone ?? '') === (edited.phone ?? '');
  }

  const personnel = after.map(person => {
    if (person.idCard !== undefined) return person;
    const matches = before.filter(row => samePerson(row, person));
    const original = matches[0];
    if (matches.length !== 1 || !original?.idCard) return person;
    if (after.some(row => row !== person && samePerson(original, row))) return person;
    return { ...person, idCard: original.idCard };
  });
  return { ...content, personnel };
}

/**
 * 把人员资格审查的「进场人员信息表」写入施工人员管理。
 * 只应在记录首次从暂存变为已提交时调用；调用方负责放在同一事务里。
 */
export async function syncQualificationPersonnelFromReview(
  db: Db,
  scope: ProjectScope,
  sourceRecordId: string,
  content: Readonly<Record<string, unknown>>,
): Promise<void> {
  const personnel = content['personnel'];
  if (!Array.isArray(personnel)) {
    return;
  }

  for (const item of personnel) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      continue;
    }
    const row = item as Record<string, unknown>;
    const name = optionalText(row['name']);
    if (name === null) {
      continue;
    }
    await db.query(
      `INSERT INTO qualification_personnel
         (tenant_id, project_id, source_record_id, position, name, phone, id_card,
          cert_name, cert_no, valid_until, handling_status, leave_time)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NULL, NULL)`,
      [
        scope.tenantId,
        scope.projectId,
        sourceRecordId,
        optionalText(row['post']),
        name,
        optionalText(row['phone']),
        optionalText(row['idCard'])?.toUpperCase() ?? null,
        optionalText(row['certificateName']),
        optionalText(row['certificateNo']),
        optionalText(row['validUntil']),
      ],
    );
  }
}
/** 与办结操作串行，避免在校验和人员写入之间发生状态切换。 */
async function lockPersonnelProject(tx: Db, scope: ProjectScope): Promise<void> {
  const project = await tx.query(
    `SELECT id FROM projects
     WHERE tenant_id = $1 AND id = $2 AND status::text = ANY($3::text[])
     FOR UPDATE`,
    [scope.tenantId, scope.projectId, DAILY_RECORD_WRITABLE_PROJECT_STATUSES],
  );
  if (!project.rowCount) {
    throw new DataError(DATA_ERROR_CODES.projectNotWritable, '当前项目状态不允许变更施工人员');
  }
}
