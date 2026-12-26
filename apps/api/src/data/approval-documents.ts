import type { Formatting } from './formatting.ts';
import { ARCHIVE_EXTENSION_MIME, knowledgeFileMagicMatches } from '../files/file-types.ts';
import { createStorageKey, readStoredFile, stageArchiveFile } from '../files/storage.ts';
import { supervisionDocument, type DocumentSection, type DailyLogLayout, type LogSignature } from '../files/supervision-document.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import type { PendingApprovalItem } from './approvals.ts';
import { indexText } from '../files/archive-text.ts';
import { insertArchiveFile } from './archive-files.ts';
import { dailyRecordGroupLabel, dailyRecordSubTypeLabel } from './daily-records-catalog.ts';
import type { Db } from './db.ts';
import { fieldLabel, fieldText } from './document-fields.ts';
import { findLedgerProjectName } from './ledger-table.ts';
import { archiveReportAttachments } from './record-tail-archive.ts';

export interface DocumentSettings {
  readonly actorUserId: string;
  readonly storageDir: string;
  readonly maxBytes: number;
}

interface ApprovedRecord {
  readonly formatting?: Formatting;
  id: string;
  record_date: string;
  group_code: string;
  sub_type: string;
  content: Readonly<Record<string, unknown>>;
  writer_signature: string | null;
  approver_signature: string | null;
  writer: string;
  approver: string;
  approved_at: string;
  attachments: string[];
  weather: string | null;
  wind: string | null;
  high: string | null;
  low: string | null;
}

/** 安全、危大与安全类检查进入安全日志。兼有质量缺陷和安全隐患时分别记入两本。 */
function logFolders(row: ApprovedRecord): string[] {
  const safety = row.sub_type === 'safety' || row.sub_type === 'hazard'
    || row.content['category'] === 'safety';
  const folders: string[] = [];
  if (!safety || row.content['majorQualityDefect'] === true) folders.push('f88');
  if (safety || row.content['majorSafetyHazard'] === true) folders.push('f89');
  return folders;
}

function sectionFormatting(formatting?: Formatting, form?: string): Formatting {
  return Object.fromEntries(Object.entries(formatting ?? {}).map(([key, ranges]) => [fieldLabel(key, form), ranges]));
}

function sectionFields(
  content: object,
  attachments: readonly string[],
  form?: string,
): [string, string][] {
  const fields: [string, string][] = [];
  for (const [key, value] of Object.entries(content)) {
    if (key === 'hazardId' || key === 'contractFileId' || key === 'phone' || key === 'idCard') continue;
    const text = fieldText(key, value, form);
    if (text) fields.push([key === 'hazardLabel' ? '危大工程' : fieldLabel(key, form), text]);
  }
  if (attachments.length > 0) fields.push(['附件', attachments.join('\n')]);
  return fields;
}

export async function saveDocument(
  tx: Db,
  scope: ProjectScope,
  settings: DocumentSettings,
  projectName: string,
  folder: string,
  title: string,
  period: string,
  key: string,
  sections: DocumentSection[],
  log?: DailyLogLayout,
): Promise<string> {
  const staged = await stageArchiveFile({
    rootDir: settings.storageDir,
    storageKey: createStorageKey(scope.tenantId, scope.projectId),
    stream: supervisionDocument(title, projectName, period, sections, log),
    maxBytes: settings.maxBytes,
  });
  try {
    const fileName = `${title}_${period}`;
    const file = await insertArchiveFile(tx, scope, {
      folderCode: folder,
      fileName,
      originalName: `${fileName}.docx`,
      extension: 'docx',
      mimeType: ARCHIVE_EXTENSION_MIME.docx,
      sizeBytes: staged.sizeBytes,
      sha256: staged.sha256,
      storageKey: staged.storageKey,
      publication: 'internal',
      keywords: [title, period],
      contentText: indexText([
        title, projectName, period,
        ...(log?.weather ? ['当日天气', log.weather, log.low, log.high, log.wind] : []),
        ...sections.flatMap((section) => [section.title, section.byline, ...section.fields.flat()]),
      ].join('\n')),
      uploadedByUserId: settings.actorUserId,
    }, key);
    // 与记录附件归档相同，正式文件须先可读，事务才可提交。旧版本由无引用文件清理任务回收。
    await staged.commit();
    return file.id;
  } catch (error) {
    await staged.abort();
    throw error;
  }
}

/** 调用方持有项目锁。当天分批通过也只更新对应日期和类别，保留先前已通过的内容。 */
export async function archiveApprovedDocuments(
  tx: Db,
  scope: ProjectScope,
  items: readonly PendingApprovalItem[],
  settings: DocumentSettings,
): Promise<Map<string, string[]>> {
  const documents = new Map<string, string[]>();
  const projectName = await findLedgerProjectName(tx, scope);
  const first = items[0];
  if (!first) return documents;
  if (first.targetType !== 'daily_record') {
    const actor = await tx.query<{ name: string; timestamp: string }>(
      `SELECT display_name AS name, to_char(NOW() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI') AS timestamp
       FROM users WHERE id = $1`, [settings.actorUserId],
    );
    const approver = actor.rows[0];
    if (!approver) throw new Error('审批人不存在');
    for (const item of items) {
      if (item.targetType === 'daily_record') throw new Error('审批对象类型不一致');
      const weekly = item.targetType === 'weekly_report';
      const data = weekly ? item.weeklyReport : item.monthlyReport;
      const section = {
        title: item.typeLabel,
        byline: `填写人　${item.createdByName}　　审批人　${approver.name}　　${approver.timestamp}`,
        formatting: sectionFormatting(item.formatting),
        fields: sectionFields(data, item.attachments.map((a) => a.fileName)),
      };
      const id = await saveDocument(tx, scope, settings, projectName, weekly ? 'f26' : 'f27',
        item.typeLabel, item.summary, item.id, [section]);
      documents.set(item.id, [id]);
    }
    await archiveReportAttachments(tx, scope, settings.storageDir, first.targetType, [...documents.keys()]);
    return documents;
  }

  const dates = new Set(items.flatMap((item) => item.targetType === 'daily_record' ? [item.recordDate] : []));
  const approved = await tx.query<ApprovedRecord>(
    `SELECT d.id, d.record_date, d.group_code, d.sub_type, d.content, d.formatting,
            wm.signature_storage_key AS writer_signature, am.signature_storage_key AS approver_signature,
            writer.display_name AS writer, approver.display_name AS approver,
            to_char(d.decided_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI') AS approved_at,
            ARRAY(SELECT a.file_name FROM record_attachments a
                  WHERE a.tenant_id = d.tenant_id AND a.project_id = d.project_id AND a.daily_record_id = d.id
                  ORDER BY a.created_at, a.id) AS attachments,
            w.weather, w.wind_power::text AS wind, w.maximum_temperature::text AS high, w.minimum_temperature::text AS low
     FROM daily_records d
     JOIN users writer ON writer.id = d.created_by_user_id
     LEFT JOIN users approver ON approver.id = d.decided_by_user_id
     LEFT JOIN tenant_members wm ON wm.tenant_id = d.tenant_id AND wm.user_id = d.created_by_user_id
       AND wm.kind = 'staff' AND wm.party_id IS NULL AND wm.signature_updated_at <= d.submitted_at
       AND wm.signature_size_bytes BETWEEN 1 AND 1048576 AND wm.signature_content_type IN ('image/png','image/jpeg')
     LEFT JOIN tenant_members am ON am.tenant_id = d.tenant_id AND am.user_id = d.decided_by_user_id
       AND am.kind = 'staff' AND am.party_id IS NULL AND am.signature_updated_at <= d.decided_at
       AND am.signature_size_bytes BETWEEN 1 AND 1048576 AND am.signature_content_type IN ('image/png','image/jpeg')
     LEFT JOIN project_weather w ON NOT w.ledger_void AND w.tenant_id = d.tenant_id AND w.project_id = d.project_id
       AND w.record_date = d.record_date
     WHERE d.tenant_id = $1 AND d.project_id = $2 AND d.status = 'approved'
       AND d.record_date = ANY($3::date[])
     ORDER BY d.record_date, d.created_at, d.id`,
    [scope.tenantId, scope.projectId, [...dates]],
  );
  // 只读本人操作时已配置的本公司签名，后补或已替换的签名不追盖历史记录。
  const signatures = new Map<string, LogSignature>();
  const keys = new Set(approved.rows.flatMap(row => [row.writer_signature, row.approver_signature]));
  for (const key of keys) {
    if (!key || !key.startsWith(scope.tenantId + '/sig/')) continue;
    try {
      const bytes = await readStoredFile(settings.storageDir, key);
      if (knowledgeFileMagicMatches('png', bytes)) signatures.set(key, { bytes, extension: 'png' });
      else if (knowledgeFileMagicMatches('jpg', bytes)) signatures.set(key, { bytes, extension: 'jpg' });
    } catch (error) {
      // 文件已被替换时保留实名文字。
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const current = new Set(items.map((item) => item.id));
  for (const day of dates) {
    const records = approved.rows.filter((row) => row.record_date === day);
    for (const folder of ['f88', 'f89']) {
      const rows = records.filter((row) => logFolders(row).includes(folder));
      const changed = rows.filter((row) => current.has(row.id));
      if (changed.length === 0) continue;
      const sections = rows.map((row, index) => {
        const group = dailyRecordGroupLabel(row.group_code);
        const type = dailyRecordSubTypeLabel(row.group_code, row.sub_type);
        return {
          title: `${index + 1}. ${group} / ${type}`,
          byline: `填写人　${row.writer}　　审批人　${row.approver ?? '未记录'}　　${row.approved_at ?? ''}`,
          formatting: sectionFormatting(row.formatting, `${row.group_code}.${row.sub_type}`),
          fields: sectionFields(row.content, row.attachments, `${row.group_code}.${row.sub_type}`),
        };
      });
      const { weather, wind, high, low } = changed[0]!;
      const title = folder === 'f88' ? '监理日志（质量）' : '监理日志（安全）';
      const id = await saveDocument(tx, scope, settings, projectName, folder, title, day, day, sections, {
        safety: folder === 'f89', weather, wind, high, low,
        writerImages: [...new Set(rows.flatMap(row => signatures.get(row.writer_signature ?? '') ?? []))],
        approverImages: [...new Set(rows.flatMap(row => signatures.get(row.approver_signature ?? '') ?? []))],
        entries: rows.map((row, index) => ({
          group: row.group_code, type: row.sub_type, writer: row.writer, approver: row.approver, section: sections[index]!,
        })),
      });
      for (const row of changed) documents.set(row.id, [...(documents.get(row.id) ?? []), id]);
    }
  }
  if (documents.size !== items.length) throw new Error('审批记录未全部写入日志');
  return documents;
}
