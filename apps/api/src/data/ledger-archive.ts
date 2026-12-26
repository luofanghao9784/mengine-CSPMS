import type { ProjectScope } from '../permissions/scope.ts';
import { isClaimableWeather } from '../files/weather-workbook.ts';
import { archiveFolderNameOf } from './archive-catalog.ts';
import type { Db } from './db.ts';
import { recordCells, type LedgerCell, type LedgerLinks, type RecordEvidence } from './ledger-fields.ts';
import { listNonconformityLedgerRows } from './ledger-nonconformity.ts';
import { listNoticeLedgerRows } from './ledger-notices.ts';
import { listPersonnelLedgerRows } from './ledger-personnel.ts';
import { findLedgerProjectName, formatDotDate, shanghaiToday } from './ledger-table.ts';
import { listLedgerRecords, type LedgerDefinition } from './ledgers.ts';
import type { WeatherRecord } from './project-home.ts';

export interface PaymentOpening {
  contract: string;
  completed: string;
  payable: string;
  paid: string;
}

export interface ArchiveTable {
  links?: LedgerLinks[];
  payments?: PaymentOpening[];
  projectName: string;
  rows: readonly (readonly LedgerCell[])[];
  total: number;
}

interface ArchiveFilter {
  subType?: string;
  from?: string;
  to?: string;
}

/** 项目首页与台账页的同一组筛选共用归档版本。 */
export function ledgerSeries(code: string, filter: ArchiveFilter): string {
  return [code, filter.subType, filter.from, filter.to].join('/');
}

export function weatherTable(projectName: string, records: readonly WeatherRecord[]): ArchiveTable {
  return {
    projectName,
    total: records.length,
    rows: records.map((record) => [
      formatDotDate(record.recordDate), record.weather, record.windPower,
      Number(record.maximumTemperature), Number(record.minimumTemperature), isClaimableWeather(record) ? 1 : 0,
    ]),
  };
}

// 只索引原始资料目录，避免把生成的台账再收进下一份台账。
export const indexFolders: Partial<Record<LedgerDefinition['code'], string[]>> = {
  technical_documents: ['f8', 'f9', 'f10', 'f11', 'f12', 'f13', 'f14', 'f15', 'f16', 'f18', 'f19', 'f20', 'f21'],
  contract: ['f17'],
  supervision_plans: ['f22', 'f23', 'f24', 'f25'],
};

async function readFileIndex(
  db: Db, scope: ProjectScope, folders: string[], filter: ArchiveFilter, projectName: string,
): Promise<ArchiveTable> {
  const files = await db.query<{ id: string; remark: string | null; folder_code: string; original_name: string; created_at: Date }>(
    `SELECT id, remark, folder_code, COALESCE(ledger_title,original_name) AS original_name, created_at FROM document_files
     WHERE tenant_id=$1 AND project_id=$2 AND scope_kind='project' AND NOT ledger_void
       AND folder_code=ANY($3::text[]) AND publication IN ('internal','public')
       AND ($4::date IS NULL OR (created_at AT TIME ZONE 'Asia/Shanghai')::date >= $4)
       AND ($5::date IS NULL OR (created_at AT TIME ZONE 'Asia/Shanghai')::date <= $5)
     ORDER BY created_at DESC, id`,
    [scope.tenantId, scope.projectId, folders, filter.from, filter.to],
  );
  return {
    projectName,
    total: files.rows.length,
    links: files.rows.map((file) => ({ D: [{ kind: 'archive', name: file.original_name, id: file.id }] })),
    rows: files.rows.map((file, index) => [
      index + 1, formatDotDate(shanghaiToday(file.created_at)),
      archiveFolderNameOf(file.folder_code) + '/' + file.original_name, file.original_name, file.remark ?? '',
    ]),
  };
}

/** 按记录主键取审批人、各事件最后一次复查及附件。不同来源分开聚合，避免一对多联表重复计数。 */
async function recordEvidence(db: Db, scope: ProjectScope, ids: string[]) {
  const result = await db.query<RecordEvidence & { id: string }>(
    `WITH hazards AS (
       SELECT id, row_number() OVER (ORDER BY created_at DESC, id)::int AS position
       FROM hazard_projects WHERE tenant_id=$1 AND project_id=$2
     ), events AS (
       SELECT id, source_record_id, created_at, true AS direct FROM project_events
       WHERE tenant_id=$1 AND project_id=$2 AND NOT ledger_void AND source_record_id=ANY($3::uuid[])
       UNION ALL
       SELECT e.id, f.daily_record_id, e.created_at, false FROM project_events e
       JOIN notice_contact_forms f ON f.tenant_id=e.tenant_id AND f.project_id=e.project_id
         AND f.id=e.source_id AND f.kind=e.source_type
       WHERE e.tenant_id=$1 AND e.project_id=$2 AND NOT e.ledger_void AND NOT f.ledger_void AND f.approval_status='approved'
         AND f.daily_record_id=ANY($3::uuid[])
     ), reviews AS (
       SELECT e.source_record_id, string_agg(last_review.conclusion, E'\\n' ORDER BY e.created_at, e.id) AS conclusion
       FROM events e
       JOIN LATERAL (
         SELECT conclusion FROM project_event_records r
         WHERE r.tenant_id=$1 AND r.project_id=$2 AND r.event_id=e.id
         ORDER BY r.handled_at DESC, r.id DESC LIMIT 1
       ) last_review ON TRUE
       GROUP BY e.source_record_id
     ), replies AS (
       SELECT e.source_record_id, string_agg(r.content, E'\\n' ORDER BY r.replied_at, r.id) AS replies
       FROM events e JOIN rectification_replies r ON r.event_id=e.id
       WHERE r.tenant_id=$1 AND r.project_id=$2
       GROUP BY e.source_record_id
     ), attachments AS (
       SELECT f.source_record_id, json_agg(json_build_object('field',f.field,'name',f.file_name,
         'id',f.id,'kind',f.kind,'event',f.event_id,'imageKey',f.image_key) ORDER BY f.created_at, f.id) AS files
       FROM (
         SELECT ra.daily_record_id AS source_record_id, ra.id, ra.created_at,
                CASE WHEN df.folder_code='f93' THEN 'report' ELSE ra.field_code END AS field,
                ra.file_name, 'record' AS kind, NULL::uuid AS event_id,
                CASE WHEN ra.mime_type IN ('image/jpeg','image/png') THEN ra.storage_key END AS image_key
         FROM record_attachments ra
         LEFT JOIN document_files df ON df.source_record_attachment_id=ra.id
           AND df.tenant_id=ra.tenant_id AND df.project_id=ra.project_id
         WHERE ra.tenant_id=$1 AND ra.project_id=$2 AND ra.daily_record_id=ANY($3::uuid[])
           AND ra.payment_inactive IS NULL AND ra.claimed_at IS NOT NULL AND ra.notice_contact_form_id IS NULL
         UNION ALL
         SELECT e.source_record_id, a.id, a.created_at, 'event_' || a.kind, a.file_name, 'event', a.event_id,
                CASE WHEN a.mime_type IN ('image/jpeg','image/png') THEN a.storage_key END
         FROM project_event_attachments a JOIN events e ON e.id=a.event_id
         WHERE a.tenant_id=$1 AND a.project_id=$2 AND e.direct
       ) f GROUP BY f.source_record_id
     )
     SELECT d.id, CASE WHEN cf.id IS NOT NULL THEN json_build_object(
       'kind','archive','id',cf.id,'name',cf.original_name) END AS contract, u.display_name AS approver, h.position AS hazard_no,
       reviews.conclusion, replies.replies, COALESCE(attachments.files, '[]'::json) AS files
     FROM daily_records d
     LEFT JOIN reviews ON reviews.source_record_id=d.id
     LEFT JOIN replies ON replies.source_record_id=d.id
     LEFT JOIN attachments ON attachments.source_record_id=d.id
     LEFT JOIN document_files cf ON cf.tenant_id=d.tenant_id AND cf.project_id=d.project_id
       AND cf.id::text=d.content->>'contractFileId' AND cf.folder_code='f17'
       AND cf.publication IN ('internal','public')
     LEFT JOIN users u ON u.id=d.decided_by_user_id
     LEFT JOIN hazards h ON h.id::text=d.content->>'hazardId'
     WHERE d.tenant_id=$1 AND d.project_id=$2 AND d.id=ANY($3::uuid[]) AND d.status='approved'`,
    [scope.tenantId, scope.projectId, ids],
  );
  return new Map(result.rows.map((row) => [row.id, row]));
}

export async function readLedgerForArchive(
  db: Db, scope: ProjectScope, definition: LedgerDefinition, filter: ArchiveFilter,
): Promise<ArchiveTable> {
  const { code, source } = definition;
  const query = { ...filter, page: 1, pageSize: 1_048_568 };
  if (source.kind === 'notices') return listNoticeLedgerRows(db, scope, source, query, true);
  if (source.kind === 'reminder_events') return listNonconformityLedgerRows(db, scope, query);
  if (source.kind === 'personnel') return listPersonnelLedgerRows(db, scope, query, true);
  const projectName = await findLedgerProjectName(db, scope);
  const folders = indexFolders[code];
  if (folders) return readFileIndex(db, scope, folders, filter, projectName);
  if (code === 'weather') {
    const weather = await db.query<WeatherRecord>(
      `SELECT record_date AS "recordDate", weather, wind_power AS "windPower",
              maximum_temperature AS "maximumTemperature", minimum_temperature AS "minimumTemperature"
       FROM project_weather WHERE NOT ledger_void AND tenant_id=$1 AND project_id=$2
         AND ($3::date IS NULL OR record_date >= $3) AND ($4::date IS NULL OR record_date <= $4)
       ORDER BY record_date DESC`,
      [scope.tenantId, scope.projectId, filter.from, filter.to],
    );
    return weatherTable(projectName, weather.rows);
  }
  if (source.kind !== 'records') throw new Error('台账没有汇总明细');
  const result = await listLedgerRecords(db, scope, source, { ...query, status: 'approved' });
  const details = await recordEvidence(db, scope, result.items.map((row) => row.id));
  const records = [...result.items];
  const openings = new Map<string, PaymentOpening>();
  // 仅按明确关联的合同累计，未关联的历史记录不与其他合同合并。
  const contractKey = (record: typeof records[number]) => String(record.content['contractFileId'] || record.id);
  if (code === 'progress_payment') {
    records.sort((a, b) => contractKey(a).localeCompare(contractKey(b))
      || a.recordDate.localeCompare(b.recordDate)
      || Number(a.content['periodNo']) - Number(b.content['periodNo'])
      || a.id.localeCompare(b.id));
    if (filter.from && records.length) {
      const prior = await db.query<PaymentOpening>(
        `SELECT content->>'contractFileId' AS contract,
           COALESCE(sum((content->>'ownerAuditValue')::numeric),0)::text AS completed,
           COALESCE(sum(COALESCE((content->>'payableAmount')::numeric,
             (content->>'ownerAuditValue')::numeric * (content->>'paymentRatio')::numeric / 100)),0)::text AS payable,
           COALESCE(sum((content->>'actualPaidAmount')::numeric),0)::text AS paid
         FROM daily_records WHERE tenant_id=$1 AND project_id=$2 AND group_code='payment_claim'
           AND sub_type='construction_payment' AND status='approved' AND record_date < $3::date
           AND content->>'contractFileId'=ANY($4::text[])
         GROUP BY content->>'contractFileId'`,
        [scope.tenantId, scope.projectId, filter.from, [...new Set(records.map(contractKey))]],
      );
      for (const row of prior.rows) openings.set(row.contract, row);
    }
  }
  const rows: LedgerCell[][] = [];
  const links: LedgerLinks[] = [];
  const payments: PaymentOpening[] = [];
  for (const record of records) {
    const evidence = details.get(record.id);
    if (!evidence) continue;
    const targets: LedgerLinks = {};
    rows.push(recordCells(code, record, evidence, rows.length + 1, targets));
    links.push(targets);
    if (code === 'progress_payment') {
      const contract = contractKey(record);
      payments.push(openings.get(contract) ?? { contract, completed: '0', payable: '0', paid: '0' });
    }
  }
  return { projectName, rows, total: result.total, links, payments };
}
