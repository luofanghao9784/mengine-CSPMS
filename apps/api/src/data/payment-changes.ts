import { isDeepStrictEqual } from 'node:util';
import { rm } from 'node:fs/promises';

import { ledgerWorkbook } from '../files/ledger-workbook.ts';
import { resolveStoragePath } from '../files/storage.ts';
import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { DataError, DATA_ERROR_CODES } from './errors.ts';
import { archiveWorkbook } from './archive-workbook.ts';
import { ledgerSeries, readLedgerForArchive } from './ledger-archive.ts';
import { findLedgerDefinition, LEDGER_DEFINITIONS, type LedgerDefinition } from './ledgers.ts';
import { lockWritableProject, validatePaymentContract } from './daily-records.ts';
import { buildDailyRecordSummary, parseDailyRecordContent } from './daily-records-catalog.ts';
import { documentFormatting, type Formatting } from './formatting.ts';
import { archiveRecordFormUploads, archiveRecordTailAttachments } from './record-tail-archive.ts';

import { applySourceChange, syncReviewedStaff, type IndependentChange } from './ledger-change-sources.ts';
import { preservePersonnelIdCards } from './qualification-personnel.ts';
import { resolveHazardSnapshot } from './daily-record-hazard.ts';
import { dailyRecordUploadFields, disallowedDailyRecordTailItems, dailyRecordSubTypeLabel } from './daily-records-catalog.ts';
import { hasReminderSource, insertRecordReminderEvents } from './reminder-events.ts';

type Code = LedgerDefinition['code'];
type Target = { code: Code; subType?: string };

function targets(group: string, subType: string): Target[] {
  const related: Target[] = [];
  for (const {code, source} of LEDGER_DEFINITIONS) {
    if (source.kind === 'records' && code !== 'weather' && source.groupCode === group
      && source.subTypes.includes(subType)) related.push({code,subType});
  }
  if (hasReminderSource(group,subType)) related.push({code:'nonconformity'});
  if (group === 'review' && subType === 'personnel_qualification') related.push({code:'contractor_personnel'});
  return related;
}

interface Storage {
  fileStorageDir: string;
  fileMaxBytes: number;
}
interface Attachment {
  id: string;
  name: string;
  slot: string;
  field: string | null;
}
interface Payment {
  recordDate: string;
  content: Record<string, unknown>;
  formatting: Formatting | null;
  attachments: Attachment[];
  contractName?: string;
}
interface Original extends Payment {
  group: string;
  subtype: string;
  title?: string;
  author: string;
  updatedAt: Date;
}

export type Proposal = {
  recordDate: string;
  content: Record<string, unknown>;
  formatting?: Formatting | undefined;
  fileIds?: string[] | undefined;
  formUploads?: Record<string,string[]> | undefined;
  imageIds?: string[] | undefined;
};

function conflict(message: string): never {
  throw new DataError(DATA_ERROR_CODES.recordLocked, message);
}

async function original(tx: Db, scope: ProjectScope, id: string) {
  const result = await tx.query<Original>(
    `SELECT group_code AS "group", sub_type AS subtype, record_date AS "recordDate", content, formatting, created_by_user_id AS author,
            updated_at AS "updatedAt"
       FROM daily_records WHERE tenant_id=$1 AND project_id=$2 AND id=$3
        AND status='approved'
       FOR UPDATE`, [scope.tenantId, scope.projectId, id]);
  const row = result.rows[0];
  if (!row) throw new DataError(DATA_ERROR_CODES.recordNotFound, '未找到可操作的已审批记录');
  row.title = dailyRecordSubTypeLabel(row.group,row.subtype) ?? row.subtype;
  const files = await tx.query<Attachment>(
    `SELECT id, file_name AS name, slot, field_code AS field FROM record_attachments
      WHERE tenant_id=$1 AND project_id=$2 AND daily_record_id=$3
        AND payment_inactive IS NULL AND slot IN ('record_file','record_image','form_file','form_image') ORDER BY id`,
    [scope.tenantId, scope.projectId, id]);
  row.attachments = files.rows.slice();
  return row;
}

async function contractName(tx: Db, scope: ProjectScope, payment: Payment) {
  if (!payment.content['contractFileId']) return;
  const result = await tx.query<{ original_name: string }>(
    `SELECT original_name FROM document_files WHERE tenant_id=$1 AND project_id=$2
      AND id=$3 AND folder_code='f17' AND publication IN ('public','internal')`,
    [scope.tenantId, scope.projectId, payment.content['contractFileId']]);
  payment.contractName = result.rows[0]?.original_name ?? '原合同已不可用';
}

export async function requestPaymentChange(db: Db, scope: ProjectScope, actor: string, chief: boolean,
  input: { recordId: string; updatedAt: string; reason: string; proposed: Proposal | null }) {
  return db.transaction(async tx => {
    await lockWritableProject(tx, scope);
    const previous = await original(tx, scope, input.recordId);
    if (!chief && previous.author !== actor) throw new DataError(DATA_ERROR_CODES.permissionDenied, '只能申请更正或作废本人记录');
    if (previous.updatedAt.toISOString() !== input.updatedAt) conflict('记录已更新，请刷新后重试');
    const params = [scope.tenantId, scope.projectId, input.recordId];
    const pending = await tx.query(
      "SELECT id FROM payment_changes WHERE tenant_id=$1 AND project_id=$2 AND record_id=$3 AND status='pending'", params);
    if (pending.rows.length) conflict('已有更正或作废申请待审批');
    await contractName(tx, scope, previous);
    const draft = input.proposed;
    let proposed: Payment | null = null;
    if (draft) {
      const { group, subtype } = previous;
      // 所有已通过的记录都可以申请作废，只有台账来源允许申请更正。
      if (!targets(group, subtype).length) conflict('该记录没有对应台账');
      const parsed = parseDailyRecordContent(group, subtype, draft.content);
      if (!parsed.ok) conflict('更正字段不合法，请检查必填项、金额和日期');
      await validatePaymentContract(tx, scope, parsed.content);
      const ids = (slot: string) => previous.attachments.filter(a => a.slot === slot).map(a => a.id);
      const files = draft.fileIds ?? ids('record_file');
      const images = draft.imageIds ?? ids('record_image');
      if (disallowedDailyRecordTailItems(group,subtype,{fileIds:draft.fileIds ?? [],imageIds:draft.imageIds ?? []}).length) conflict('不支持该附件');
      const expected = new Map<string, { slot:string; field:string|null }>();
      function include(values: string[], slot: string, field: string|null) {
        for (const id of values) {
          if (expected.has(id)) conflict('同一附件不能重复使用');
          expected.set(id,{slot,field});
        }
      }
      include(files,'record_file',null);
      include(images,'record_image',null);
      const fields = dailyRecordUploadFields(group,subtype);
      if (Object.keys(draft.formUploads ?? {}).some(key => !fields.some(field => field.code === key))) conflict('附件字段错误');
      for (const field of fields) {
        const values = draft.formUploads?.[field.code] ?? previous.attachments.filter(a => a.field === field.code).map(a => a.id);
        if (values.length > field.max) conflict('附件数量超过限制');
        include(values,field.kind === 'file' ? 'form_file' : 'form_image',field.code);
      }
      const selected = await tx.query<Attachment>(
        `SELECT id, file_name AS name, slot, field_code AS field FROM record_attachments
          WHERE tenant_id=$1 AND project_id=$2 AND payment_inactive IS NULL
            AND (daily_record_id=$3 OR (claimed_at IS NULL AND uploaded_by_user_id=$4))
            AND id=ANY($5::uuid[]) ORDER BY id FOR UPDATE`, [...params, actor, [...expected.keys()]]);
      if (selected.rows.length !== expected.size) conflict('附件不属于本记录或已过期，请重新上传');
      for (const file of selected.rows) {
        const target = expected.get(file.id)!;
        if (file.slot !== target.slot || (file.field && file.field !== target.field)) conflict('附件类型不匹配');
        file.field = target.field;
      }
      const resolved = group === 'review' && subtype === 'personnel_qualification'
        ? preservePersonnelIdCards(previous.content.personnel, parsed.content)
        : await resolveHazardSnapshot(tx,scope,parsed.content);
      proposed = {
        content: resolved, recordDate: draft.recordDate, attachments: selected.rows.slice(),
        formatting: documentFormatting(draft.formatting ?? previous.formatting ?? undefined, parsed.content),
      };
      await contractName(tx, scope, proposed);
      if (isDeepStrictEqual(previous.content, proposed.content) && previous.recordDate === proposed.recordDate
        && isDeepStrictEqual(previous.attachments, proposed.attachments)
        && isDeepStrictEqual(previous.formatting, proposed.formatting)) conflict('未发现更正内容');
    }
    const result = await tx.query<{ id: string }>(
      `INSERT INTO payment_changes(tenant_id,project_id,record_id,requested_by,kind,reason,previous,proposed)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [...params, actor, proposed ? 'correct' : 'void', input.reason, previous, proposed]);
    const id = result.rows[0]!.id;
    if (proposed) {
      await tx.query(
        `UPDATE record_attachments SET claimed_at=now(),daily_record_id=$3,payment_inactive=$4,
          field_code=($6::jsonb)->>id::text
          WHERE tenant_id=$1 AND project_id=$2 AND id=ANY($5::uuid[]) AND claimed_at IS NULL`,
        [...params, id, proposed.attachments.map(a => a.id), Object.fromEntries(proposed.attachments.map(a => [a.id,a.field]))]);
    }
    return { id };
  });
}

export async function listPaymentChanges(db: Db, scope: ProjectScope, userId: string, chief: boolean) {
  const result = await db.query(
    `SELECT c.id, c.record_id AS "recordId", c.kind, c.status, c.reason, c.previous, c.proposed,
            c.requested_at AS "requestedAt", c.decided_at AS "decidedAt", c.decision_note AS "decisionNote",
            a.display_name AS applicant, d.display_name AS reviewer, c.versions
       FROM payment_changes c JOIN users a ON a.id=c.requested_by LEFT JOIN users d ON d.id=c.decided_by
      WHERE c.tenant_id=$1 AND c.project_id=$2 AND ($3::boolean OR c.requested_by=$4)
      ORDER BY (c.status='pending') DESC, c.requested_at DESC`,
    [scope.tenantId, scope.projectId, chief, userId]);
  return { items: result.rows };
}

type Period = { from?: string; to?: string };
export async function changeWorkbook(tx: Db, scope: ProjectScope, storage: Storage,
  actor: string, target: Target, period: Period, automatic: boolean, permissions: readonly string[] = []) {
  const { code, subType } = target;
  const definition = findLedgerDefinition(code)!;
  const filter = { ...period, ...(subType ? {subType} : {}) };
  const subtype = definition.subTypes.find(item => item.code === subType);
  const title = subtype && definition.subTypes.length > 1 ? definition.name + '（' + subtype.label + '）' : definition.name;
  const table = await readLedgerForArchive(tx, scope, definition, filter);
  if (!automatic && !table.total) return null;
  // 手动导出时检查实际图片的来源权限，不能经由工作簿绕过附件预览权限。
  if (!automatic) {
    for (const row of table.links ?? []) {
      for (const files of Object.values(row)) {
        if (files.some(file => file.imageKey && !permissions.includes('project.' + file.kind + '.view'))) {
          throw new DataError(DATA_ERROR_CODES.permissionDenied, '无权归档该台账中的照片');
        }
      }
    }
  }
  if (table.total !== table.rows.length) conflict('明细数量异常，未生成台账');
  const range = period.from || period.to ? (period.from || '起始') + '至' + (period.to || '今') : '全部期间';
  const series = ledgerSeries(code, filter);
  const generatedAt = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ').replace(':', '时').replace(':', '分') + '秒';
  const file = await archiveWorkbook(tx, scope, storage, {
    inTransaction: true, ledgerSeries: series, folderCode: definition.folderCode,
    fileName: title + '_' + range + '_' + generatedAt,
    keywords: [definition.name.slice(0, 20)], uploadedByUserId: actor,
    stream: await ledgerWorkbook(code, table, scope.projectId, storage),
  });
  return { ...file, total: table.total, range, series };
}

type Workbook = NonNullable<Awaited<ReturnType<typeof changeWorkbook>>>;

export async function decidePaymentChange(db: Db, scope: ProjectScope, storage: Storage, actor: string,
  id: string, approve: boolean, note: string) {
  const created: Workbook[] = [];
  try {
    await db.transaction(async tx => {
      await lockWritableProject(tx, scope);
      const params = [scope.tenantId, scope.projectId, id];
      const result = await tx.query<IndependentChange | { record_id: string; previous: Payment & { updatedAt: string }; proposed: Payment | null }>(
        `SELECT record_id,previous,proposed FROM payment_changes
         WHERE tenant_id=$1 AND project_id=$2 AND id=$3 AND status='pending' FOR UPDATE`, params);
      const change = result.rows[0];
      if (!change) conflict('申请不存在或已处理');
      const versions = [];
      if (approve) {
        let related: Target[];
        let earliest = '';
        if (change.record_id === null) {
          const codes = await applySourceChange(tx,scope,actor,change.previous,change.proposed);
          related = codes.map(code => code === 'weather' ? {code,subType:'environment'} : {code});
        } else {
          const current = await original(tx, scope, change.record_id);
          const {group, subtype} = current;
          if (current.updatedAt.toISOString() !== change.previous.updatedAt) conflict('原记录已变更，请驳回后重新申请');
          const next = change.proposed;
          const record = [scope.tenantId, scope.projectId, change.record_id];
          if (next) {
            const pendingFiles = await tx.query(
              `SELECT id FROM record_attachments WHERE tenant_id=$1 AND project_id=$2 AND daily_record_id=$3
                AND (payment_inactive IS NULL OR payment_inactive=$4) AND id=ANY($5::uuid[]) FOR UPDATE`,
              [...record, id, next.attachments.map(a => a.id)]);
            if (pendingFiles.rows.length !== next.attachments.length) conflict('更正附件已变化，请驳回后重新申请');
            await validatePaymentContract(tx, scope, next.content);
            const parsed = parseDailyRecordContent(group, subtype, next.content);
            if (!parsed.ok) conflict('更正内容不合法，请驳回后重新申请');
            const resolved = await resolveHazardSnapshot(tx,scope,parsed.content);
            if (!isDeepStrictEqual(resolved,next.content)) conflict('来源信息已变更，请驳回后重新申请');
            await tx.query(
              `UPDATE daily_records SET content=$4, record_date=$5, summary=$6, formatting=$7,
                      decided_at=clock_timestamp(), decided_by_user_id=$8
                WHERE tenant_id=$1 AND project_id=$2 AND id=$3`,
              [...record, parsed.content, next.recordDate, buildDailyRecordSummary(group, subtype, parsed.content), next.formatting, actor]);
            await tx.query(
              `UPDATE record_attachments SET payment_inactive=CASE WHEN id=ANY($5::uuid[]) THEN NULL ELSE $4::uuid END
                WHERE tenant_id=$1 AND project_id=$2 AND daily_record_id=$3 AND slot IN ('record_file','record_image','form_file','form_image')
                  AND (payment_inactive IS NULL OR payment_inactive=$4)`,
              [...record, id, next.attachments.map(a => a.id)]);
            const added = next.attachments.filter(a => !current.attachments.some(old => old.id === a.id));
            if (added.length) {
              await archiveRecordFormUploads(tx, scope, change.record_id, {
                storageDir: storage.fileStorageDir, attachmentIds: added.map(file => file.id),
              });
              await archiveRecordTailAttachments(tx, scope, change.record_id, {
                storageDir: storage.fileStorageDir, attachmentIds: added.map(file => file.id),
              });
            }
          } else {
            await tx.query("UPDATE daily_records SET status='voided' WHERE tenant_id=$1 AND project_id=$2 AND id=$3", record);
          }

          related = targets(group,subtype);
          if (hasReminderSource(group,subtype)) {
            const existing = await tx.query(
              'SELECT id FROM project_events WHERE tenant_id=$1 AND project_id=$2 AND source_record_id=$3 AND NOT ledger_void FOR UPDATE',
              record);
            let active = 0;
            if (next) {
              active = await insertRecordReminderEvents(tx,scope,[change.record_id],true);
            } else {
              await tx.query('UPDATE project_events SET ledger_void=true WHERE tenant_id=$1 AND project_id=$2 AND source_record_id=$3',record);
            }
            if (!active && !existing.rowCount) related = related.filter(item => item.code !== 'nonconformity');
          }
          if (group === 'review' && subtype === 'personnel_qualification') {
            await syncReviewedStaff(tx,scope,change.record_id,current.content,next?.content);
          }
          earliest = next && next.recordDate < current.recordDate ? next.recordDate : current.recordDate;
        }
        for (const target of related) {
          const prefix = 'ledger/' + target.code + '/' + (target.subType ?? '') + '/';
          const history = await tx.query<{ series: string }>(
            `SELECT DISTINCT split_part(generated_key,'/',4) || '/' || split_part(generated_key,'/',5) AS series
               FROM document_files WHERE tenant_id=$1 AND project_id=$2 AND starts_with(generated_key,$3)`,
            [scope.tenantId, scope.projectId, prefix]);
          const periods = new Set(['/', ...history.rows.map(r => r.series)]);
          for (const range of periods) {
            const [from, to] = range.split('/');
            if (target.code === 'progress_payment' && to && to < earliest) continue;
            const period = { ...(from ? { from } : {}), ...(to ? { to } : {}) };
            const file = await changeWorkbook(tx, scope, storage, actor, target, period, true);
            if (!file || file.reused) continue;
            created.push(file);
            const historical = await tx.query<{ id: string }>(
              `UPDATE document_files SET file_name='【历史失效】' || left(file_name,114)
                WHERE tenant_id=$1 AND project_id=$2 AND starts_with(generated_key,$3)
                  AND id<>$4 AND NOT starts_with(file_name,'【历史失效】') RETURNING id`,
              [scope.tenantId, scope.projectId, 'ledger/' + file.series + '/', file.id]);
            versions.push({ fileId: file.id, range: findLedgerDefinition(target.code)!.name + ' · ' + file.range, total: file.total, previousIds: historical.rows.map(row => row.id) });
          }
        }
      }
      await tx.query(
        `UPDATE payment_changes SET status=$4, decided_by=$5, decided_at=clock_timestamp(), decision_note=$6, versions=$7
          WHERE tenant_id=$1 AND project_id=$2 AND id=$3`,
        [...params, approve ? 'approved' : 'rejected', actor, note, JSON.stringify(versions)]);
    });
    return created;
  } catch (error) {
    for (const file of created) await rm(resolveStoragePath(storage.fileStorageDir, file.storageKey), { force: true });
    throw error;
  }
}
