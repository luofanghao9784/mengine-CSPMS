/**
 * F-61 每日记录提醒事件仓储。
 *
 * 总监审批通过每日记录后，按立达口径从记录内容生成事件提醒：
 *   质量/安全巡视 → 巡视检查（质量）/（安全）
 *   检验批·分项工程验收 → 检验批验收
 *   安全验收 → 安全验收
 *   外部检查 → 外部检查（类别取记录的质量/安全类）
 * 提醒时间（外部检查为回复日期）为空的记录不生成。
 *
 * 只在 `approveApprovals` 的事务内调用，SQL 同时带 `tenant_id` 与 `project_id`
 * 条件；同一记录最多一条事件，冲突时忽略（ON CONFLICT DO NOTHING）。
 */

import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';

export const RECORD_REMINDER_SOURCE_TYPES = {
  inspectionQuality: 'inspection_quality',
  inspectionSafety: 'inspection_safety',
  acceptanceInspectionLot: 'acceptance_inspection_lot',
  acceptanceSafety: 'acceptance_safety',
  checkExternal: 'check_external',
} as const;

export type RecordReminderSourceType =
  (typeof RECORD_REMINDER_SOURCE_TYPES)[keyof typeof RECORD_REMINDER_SOURCE_TYPES];

/** 立达名称中的括号为全角，格式 `<前缀> YYYY.MM.DD`。 */
interface ReminderRule {
  readonly sourceType: RecordReminderSourceType;
  readonly prefix: string;
  /** 事件内容取 content 里的哪个字段。 */
  readonly contentKey: string;
  /** quality/safety 固定类别；record 表示取记录自身的类别（外部检查）。 */
  readonly category: 'quality' | 'safety' | 'record';
  /** 处理时间来源：提醒时间设置，或外部检查的回复日期。 */
  readonly dueField: 'reminderTime' | 'replyDate';
}

/**
 * 立达口径未获取：分部工程验收、单位工程验收、危大巡视、旁站、危大验收、
 * 平行检验、会议等表单也带「提醒时间设置」，但是否生成事件、事件名称均未获取。
 * 本任务只在分部/单位工程验收表单里保存该字段，不在此生成事件。
 */
const RULES: Readonly<Record<string, ReminderRule>> = {
  'inspection/quality': {
    sourceType: RECORD_REMINDER_SOURCE_TYPES.inspectionQuality,
    prefix: '巡视检查（质量）',
    contentKey: 'rectification',
    category: 'quality',
    dueField: 'reminderTime',
  },
  'inspection/safety': {
    sourceType: RECORD_REMINDER_SOURCE_TYPES.inspectionSafety,
    prefix: '巡视检查（安全）',
    contentKey: 'rectification',
    category: 'safety',
    dueField: 'reminderTime',
  },
  'acceptance/inspection_lot': {
    sourceType: RECORD_REMINDER_SOURCE_TYPES.acceptanceInspectionLot,
    prefix: '检验批验收',
    contentKey: 'rectificationRequirement',
    category: 'quality',
    dueField: 'reminderTime',
  },
  'acceptance/safety': {
    sourceType: RECORD_REMINDER_SOURCE_TYPES.acceptanceSafety,
    prefix: '安全验收',
    contentKey: 'rectificationRequirement',
    category: 'safety',
    dueField: 'reminderTime',
  },
  'check/external': {
    sourceType: RECORD_REMINDER_SOURCE_TYPES.checkExternal,
    prefix: '外部检查',
    contentKey: 'reason',
    category: 'record',
    dueField: 'replyDate',
  },
};

const CONTENT_MAX_LENGTH = 2000;

interface DailyRecordReminderRow {
  id: string;
  group_code: string;
  sub_type: string;
  content: unknown;
  created_at: Date;
}

function contentObject(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function textValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** 提醒时间 `YYYY-MM-DDTHH:mm` → 按 Asia/Shanghai 解释的数据库时间字面量。 */
function reminderDueLocal(value: string): string {
  return `${value}:00`;
}

/** 回复日期 `YYYY-MM-DD` → 当天 00:00（Asia/Shanghai）。 */
function replyDateDueLocal(value: string): string {
  return `${value}T00:00:00`;
}

function truncateContent(value: string): string | null {
  const compact = value.trim();
  if (compact.length === 0) return null;
  return [...compact].slice(0, CONTENT_MAX_LENGTH).join('');
}

/**
 * 对本批已通过的每日记录生成提醒事件；不在 5 类内、提醒时间为空或
 * 类别缺失的记录直接跳过。
 */
export function hasReminderSource(group: string, subtype: string) {
  return RULES[group + '/' + subtype] !== undefined;
}

export async function insertRecordReminderEvents(
  db: Db,
  scope: ProjectScope,
  recordIds: readonly string[],
  correcting = false,
): Promise<number> {
  if (recordIds.length === 0) return 0;

  const records = await db.query<DailyRecordReminderRow>(
    `SELECT id, group_code, sub_type, content, created_at
     FROM daily_records
     WHERE tenant_id = $1 AND project_id = $2 AND id = ANY($3::uuid[])`,
    [scope.tenantId, scope.projectId, recordIds],
  );

  if (correcting) {
    await db.query(`UPDATE project_events SET ledger_void=true
      WHERE tenant_id=$1 AND project_id=$2 AND source_record_id=ANY($3::uuid[])`,
      [scope.tenantId, scope.projectId, recordIds]);
  }
  let inserted = 0;
  for (const row of records.rows) {
    const rule = RULES[`${row.group_code}/${row.sub_type}`];
    if (rule === undefined) continue;

    const content = contentObject(row.content);
    const dueValue = textValue(content[rule.dueField]);
    if (dueValue.length === 0) continue;
    const dueLocal =
      rule.dueField === 'replyDate' ? replyDateDueLocal(dueValue) : reminderDueLocal(dueValue);

    const recordCategory = textValue(content['category']);
    let isQuality = rule.category === 'quality';
    let isSafety = rule.category === 'safety';
    if (rule.category === 'record') {
      if (recordCategory !== 'quality' && recordCategory !== 'safety') continue;
      isQuality = recordCategory === 'quality';
      isSafety = recordCategory === 'safety';
    }

    const result = await db.query(
      `INSERT INTO project_events
         (tenant_id, project_id, source_type, source_record_id, name, content,
          is_quality, is_safety, status, submitted_at, due_at)
       VALUES (
         $1, $2, $3, $4,
         $5 || ' ' || to_char(NOW() AT TIME ZONE 'Asia/Shanghai', 'YYYY.MM.DD'),
         $6, $7, $8, 0, $9, $10::timestamp AT TIME ZONE 'Asia/Shanghai'
       )
       ${correcting ? `ON CONFLICT (tenant_id,source_record_id) WHERE source_record_id IS NOT NULL
         DO UPDATE SET content=excluded.content, due_at=excluded.due_at, is_quality=excluded.is_quality,
           is_safety=excluded.is_safety, ledger_void=false` : 'ON CONFLICT DO NOTHING'}`,
      [
        scope.tenantId,
        scope.projectId,
        rule.sourceType,
        row.id,
        rule.prefix,
        truncateContent(textValue(content[rule.contentKey])),
        isQuality,
        isSafety,
        row.created_at,
        dueLocal,
      ],
    );
    inserted += result.rowCount ?? 0;
  }
  return inserted;
}