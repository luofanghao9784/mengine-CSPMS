/**
 * F-53 每日记录危大子类型共用的只读查询。
 *
 * 危大工程数据只读 F-50 的 `hazard_projects`，不改其表、接口和页面行为。
 * 下拉 label 与立达 `get_major_highrisk_project_item` 一样，由
 * 「类别名————危大工程内容————危大工程部位」拼接而成。
 */

import type { ProjectScope } from '../permissions/scope.ts';
import type { DailyRecordContent } from './daily-record-groups/types.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import { HAZARD_TYPES } from './hazard-catalog.ts';

export const HAZARD_LABEL_SEPARATOR = '————';

export interface HazardRecordOption {
  readonly id: string;
  readonly label: string;
  readonly name: string;
  readonly content: string;
}

interface HazardOptionRow {
  id: string;
  category: number;
  content: string;
  part: string;
}

interface ContractorRow {
  name: string;
}

/** 与危大列表相同的创建时间倒序；类别序号越界时名称留空，不影响读取。 */
function hazardCategoryName(category: number): string {
  return HAZARD_TYPES.find((type) => type.value === category)?.name ?? '';
}

export function buildHazardLabel(name: string, content: string, part: string): string {
  return `${name}${HAZARD_LABEL_SEPARATOR}${content}${HAZARD_LABEL_SEPARATOR}${part}`;
}

/** 项目危大工程下拉；只返回 id、label、name、content 四个字段。 */
export async function listHazardRecordOptions(
  db: Db,
  scope: ProjectScope,
): Promise<readonly HazardRecordOption[]> {
  const result = await db.query<HazardOptionRow>(
    `SELECT id, category, content, part
     FROM hazard_projects
     WHERE tenant_id = $1 AND project_id = $2 AND closed_at IS NULL
     ORDER BY created_at DESC, id`,
    [scope.tenantId, scope.projectId],
  );
  return result.rows.map((row) => {
    const name = hazardCategoryName(row.category);
    return {
      id: row.id,
      label: buildHazardLabel(name, row.content, row.part),
      name,
      content: row.content,
    };
  });
}

/** 本项目关联的施工单位名称，供「施工单位 / 报验单位」文本框做建议列表。 */
export async function listProjectContractorNames(
  db: Db,
  scope: ProjectScope,
): Promise<readonly string[]> {
  const result = await db.query<ContractorRow>(
    `SELECT DISTINCT p.name
     FROM project_parties pp
     INNER JOIN parties p ON p.tenant_id = pp.tenant_id AND p.id = pp.party_id
     WHERE pp.tenant_id = $1 AND pp.project_id = $2
       AND p.type = 'contractor' AND p.is_active AND p.deleted_at IS NULL
     ORDER BY p.name`,
    [scope.tenantId, scope.projectId],
  );
  return result.rows.map((row) => row.name);
}

/**
 * 校验危大引用并写入服务端快照；客户端传来的 hazardLabel 一律覆盖。
 * 不存在、跨项目、跨公司统一按同一错误处理，不泄露别家数据是否存在。
 */
export async function resolveHazardSnapshot(
  db: Db,
  scope: ProjectScope,
  content: DailyRecordContent,
): Promise<DailyRecordContent> {
  const hazardId = content['hazardId'];
  if (typeof hazardId !== 'string') return content;

  const result = await db.query<HazardOptionRow>(
    `SELECT id, category, content, part
     FROM hazard_projects
     WHERE tenant_id = $1 AND project_id = $2 AND id = $3 AND closed_at IS NULL FOR SHARE`,
    [scope.tenantId, scope.projectId, hazardId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new DataError(
      DATA_ERROR_CODES.hazardReferenceInvalid,
      '危大工程已销项、不存在或不属于当前项目',
    );
  }
  return {
    ...content,
    hazardLabel: buildHazardLabel(hazardCategoryName(row.category), row.content, row.part),
  };
}