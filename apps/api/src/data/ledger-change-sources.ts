import { syncQualificationPersonnelFromReview } from './qualification-personnel.ts';
import { documentFormatting, type Formatting } from './formatting.ts';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { DATA_ERROR_CODES, DataError } from './errors.ts';
import { indexFolders } from './ledger-archive.ts';
import { findLedgerDefinition, type LedgerDefinition } from './ledgers.ts';
import { WEATHER_OPTIONS, FORECAST_CONDITIONS } from './project-home.ts';
import { lockWritableProject } from './daily-records.ts';

type Code = LedgerDefinition['code'];
type SourceKind = 'weather' | 'notice' | 'file' | 'personnel';
interface Source {
  id: string;
  code: Code;
  kind: SourceKind;
  title: string;
  recordDate: string;
  updatedAt: Date;
  content: Record<string, string>;
  formatting?: Formatting | null;
  attachments: never[];
}
function invalid(message: string): never {
  throw new DataError(DATA_ERROR_CODES.recordLocked, message);
}

const text = z.string().trim();
const temperature = text.regex(/^-?\d{1,2}(\.\d)?$/);
const schemas = {
  weather: z.object({
    weather: z.enum([...WEATHER_OPTIONS, ...FORECAST_CONDITIONS]),
    windPower: text.regex(/^(?:[0-9]|1[0-7])$/),
    maximumTemperature: temperature, minimumTemperature: temperature,
  }).strict().refine(v => Number(v.maximumTemperature) >= Number(v.minimumTemperature)),
  notice: z.object({
    reason: text.min(1).max(2000), recipient: text.max(500), cc: text.max(500), content: text.max(2000),
    processingTime: z.string().date().or(z.literal('')),
  }).strict(),
  file: z.object({ title: text.min(1).max(255), remark: text.max(500) }).strict(),
  personnel: z.object({
    name: text.min(1).max(50), position: text.max(50), certName: text.max(100), certNo: text.max(100),
    validUntil: z.string().date().or(z.literal('')), leaveTime: z.string().date().or(z.literal('')),
  }).strict(),
};

export async function sourceRows(db: Db, scope: ProjectScope, actor: string, chief: boolean,
  code: string, id?: string): Promise<Source[]> {
  const definition = findLedgerDefinition(code);
  if (!definition) invalid('台账不存在');
  const source = definition.source;
  const params = [scope.tenantId, scope.projectId, id ?? null, chief ? null : actor];
  const where = `s.tenant_id=$1 AND s.project_id=$2 AND NOT s.ledger_void
    AND ($3::uuid IS NULL OR s.id=$3)`;
  const owner = '($4::uuid IS NULL OR s.created_by_user_id=$4)';
  let kind: SourceKind;
  let query: string;
  if (source.kind === 'files') {
    kind = 'file';
    query = `SELECT s.id,s.updated_at AS "updatedAt",(s.created_at AT TIME ZONE 'Asia/Shanghai')::date AS "recordDate",
      json_build_object('title',coalesce(s.ledger_title,s.original_name),'remark',coalesce(s.remark,'')) AS content
      FROM document_files s WHERE ${where} AND s.scope_kind='project' AND s.publication IN ('public','internal')
        AND ($4::uuid IS NULL OR s.uploaded_by_user_id=$4) AND s.folder_code=ANY($5::text[])`;
  } else if (code === 'weather') {
    kind = 'weather';
    query = `SELECT s.id,s.updated_at AS "updatedAt",s.record_date AS "recordDate",
      json_build_object('weather',s.weather,'windPower',s.wind_power::text,'maximumTemperature',s.maximum_temperature::text,
        'minimumTemperature',s.minimum_temperature::text) AS content FROM project_weather s WHERE ${where} AND ${owner}`;
  } else if (source.kind === 'notices') {
    kind = 'notice';
    query = `SELECT s.id,s.formatting,s.updated_at AS "updatedAt",(s.created_at AT TIME ZONE 'Asia/Shanghai')::date AS "recordDate",
      json_build_object('reason',coalesce(s.reason,''),'recipient',coalesce(s.recipient,''),'cc',coalesce(s.cc,''),
        'content',coalesce(s.content,''),'processingTime',coalesce(s.processing_time::text,'')) AS content
      FROM notice_contact_forms s WHERE ${where} AND ${owner} AND s.kind='notice' AND s.approval_status='approved'
        AND ${source.category === 'quality' ? 's.is_quality' : 's.is_safety'}`;
  } else if (source.kind === 'personnel') {
    kind = 'personnel';
    query = `SELECT s.id,s.updated_at AS "updatedAt",coalesce(d.record_date,(s.created_at AT TIME ZONE 'Asia/Shanghai')::date) AS "recordDate",
      json_build_object('name',s.name,'position',coalesce(s.position,''),'certName',coalesce(s.cert_name,''),
        'certNo',coalesce(s.cert_no,''),'validUntil',coalesce(s.valid_until::text,''),'leaveTime',coalesce(s.leave_time::text,'')) AS content
      FROM qualification_personnel s LEFT JOIN daily_records d ON d.id=s.source_record_id AND d.project_id=s.project_id
        AND d.tenant_id=s.tenant_id WHERE ${where} AND ($4::uuid IS NULL OR d.created_by_user_id=$4)
        AND (d.id IS NULL OR d.status='approved')`;
  } else invalid('请从对应每日记录申请');
  const rows = await db.query<Source>(query + ' ORDER BY "recordDate" DESC,s.id' + (id ? ' FOR UPDATE OF s' : ''),
    kind === 'file' ? [...params, indexFolders[definition.code]] : params);
  return rows.rows.map(row => ({ ...row, kind, code: definition.code, title: definition.name, attachments: [] }));
}

export async function requestSourceChange(db: Db, scope: ProjectScope, actor: string, chief: boolean,
  input: { code: string; id: string; updatedAt: string; reason: string; content: Record<string,string> | null }) {
  return db.transaction(async tx => {
    await lockWritableProject(tx, scope);
    const [previous] = await sourceRows(tx, scope, actor, chief, input.code, input.id);
    if (!previous) throw new DataError(DATA_ERROR_CODES.permissionDenied, '无权处理该来源或已作废');
    if (previous.updatedAt.toISOString() !== input.updatedAt) invalid('来源已更新，请刷新后重试');
    const parsed = input.content && schemas[previous.kind].safeParse(input.content);
    if (parsed && !parsed.success) invalid('请检查更正字段、数值和日期');
    if (parsed && isDeepStrictEqual(previous.content, parsed.data)) invalid('未发现更正内容');
    const proposed = parsed ? { ...previous, content: parsed.data } : null;
    const result = await tx.query<{id:string}>(
      `INSERT INTO payment_changes(tenant_id,project_id,source_kind,source_id,requested_by,kind,reason,previous,proposed)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id`,
      [scope.tenantId,scope.projectId,previous.kind,previous.id,actor,proposed ? 'correct' : 'void',input.reason,previous,proposed]);
    return result.rows[0] ?? invalid('已有待审批申请');
  });
}

export interface IndependentChange {
  record_id: null;
  previous: Omit<Source,'updatedAt'> & {updatedAt:string};
  proposed: Source | null;
}

export async function applySourceChange(tx: Db, scope: ProjectScope, actor: string,
  previous: IndependentChange['previous'], next: Source | null): Promise<Code[]> {
  const [row] = await sourceRows(tx, scope, actor, true, previous.code, previous.id);
  if (!row || row.updatedAt.toISOString() !== previous.updatedAt || !isDeepStrictEqual(row.content,previous.content)) {
    invalid('来源已变更，请驳回后重新申请');
  }
  const params = [scope.tenantId, scope.projectId, row.id];
  const where = 'tenant_id=$1 AND project_id=$2 AND id=$3';
  const c = next?.content;
  if (row.kind === 'notice') {
    const formatting = c ? documentFormatting(row.formatting ?? undefined, {
      ...(row.content.reason === c.reason ? {reason:c.reason} : {}),
      ...(row.content.content === c.content ? {content:c.content} : {}),
    }) : null;
    const result = await tx.query<{is_quality:boolean;is_safety:boolean}>(
      `UPDATE notice_contact_forms SET ${c
        ? 'reason=$4, recipient=$5, cc=$6, content=$7, processing_time=$8, formatting=$9'
        : 'ledger_void=true'} WHERE ${where} RETURNING is_quality,is_safety`,
      c ? [...params,c.reason,c.recipient,c.cc,c.content,c.processingTime || null,formatting] : params);
    await tx.query(`UPDATE project_events SET ${c ? 'content=$4' : 'ledger_void=true'}
      WHERE tenant_id=$1 AND project_id=$2 AND source_type='notice' AND source_id=$3`, c ? [...params,c.reason] : params);
    const codes: Code[] = [];
    if (result.rows[0]?.is_quality) codes.push('quality_notice');
    if (result.rows[0]?.is_safety) codes.push('safety_notice');
    return codes;
  }
  if (row.kind === 'weather') {
    await tx.query(`UPDATE project_weather SET ${c
      ? 'weather=$4,wind_power=$5,maximum_temperature=$6,minimum_temperature=$7'
      : 'ledger_void=true'} WHERE ${where}`, c ? [...params,c.weather,c.windPower,c.maximumTemperature,c.minimumTemperature] : params);
  } else if (row.kind === 'file') {
    await tx.query(`UPDATE document_files SET ${c ? 'ledger_title=$4,remark=$5' : 'ledger_void=true'}
      WHERE ${where}`, c ? [...params,c.title,c.remark] : params);
  } else {
    await tx.query(`UPDATE qualification_personnel SET ${c
      ? 'name=$4,position=$5,cert_name=$6,cert_no=$7,valid_until=$8,leave_time=$9'
      : 'ledger_void=true'} WHERE ${where}`,
      c ? [...params,c.name,c.position,c.certName,c.certNo,c.validUntil || null,c.leaveTime || null] : params);
  }
  return [row.code];
}

// 人员管理页可单独维护离场、证件等信息；只同步报审表真正改动的字段。
export async function syncReviewedStaff(tx: Db, scope: ProjectScope, id: string,
  before: Record<string,unknown>, after: Record<string,unknown> | undefined) {
  const params = [scope.tenantId,scope.projectId,id];
  if (!after) {
    await tx.query(`UPDATE qualification_personnel SET ledger_void=true
      WHERE tenant_id=$1 AND project_id=$2 AND source_record_id=$3`, params);
    return;
  }
  if (isDeepStrictEqual(before.personnel, after.personnel)) return;
  type Person = Record<string,string>;
  const old = before.personnel as Person[];
  const next = after.personnel as Person[];
  const staff = await tx.query<{id:string;name:string;id_card:string|null;ledger_void:boolean}>(
    `SELECT id,name,id_card,ledger_void FROM qualification_personnel
      WHERE tenant_id=$1 AND project_id=$2 AND source_record_id=$3 FOR UPDATE`,params);
  const remaining = new Set(next);
  const matches = old.map(person => {
    const match = next.find(item => remaining.has(item) && (person.idCard
      ? item.idCard === person.idCard : item.name === person.name));
    if (match) remaining.delete(match);
    return match;
  });
  const fields = { name:'name',post:'position',phone:'phone',idCard:'id_card',
    certificateName:'cert_name',certificateNo:'cert_no',validUntil:'valid_until' };
  for (const [i, person] of old.entries()) {
    const replacement = matches[i] ?? (old.length === next.length && remaining.has(next[i]!) ? next[i] : undefined);
    if (replacement) remaining.delete(replacement);
    // 旧报审表可能省略选填项，表单回传的空字符串不能清掉人员台账单独补录的信息。
    const changes = replacement
      ? Object.entries(fields).filter(([key]) => {
          if (key === 'idCard' && replacement.idCard === undefined) return false;
          return (person[key] ?? '') !== (replacement[key] ?? '');
        })
      : [];
    if (replacement && changes.length === 0) continue;
    const rows = staff.rows.filter(s => person.idCard ? s.id_card === person.idCard.toUpperCase() : s.name === person.name);
    if (rows.length !== 1) invalid('无法唯一对应原报审人员，请核对人员台账');
    // 施工人员已单独作废时，不因报审表更正而复活该行。
    if (rows[0]!.ledger_void) continue;
    const values: (string|null)[] = [...params,rows[0]!.id];
    const updates = replacement ? changes
      .map(([key,column]) => {
        values.push((key === 'idCard' ? replacement[key]?.toUpperCase() : replacement[key]) || null);
        return column + '=$' + values.length;
      }) : ['ledger_void=true'];
    if (updates.length) await tx.query(`UPDATE qualification_personnel SET ${updates.join(',')}
      WHERE tenant_id=$1 AND project_id=$2 AND source_record_id=$3 AND id=$4`, values);
  }
  if (remaining.size) await syncQualificationPersonnelFromReview(tx,scope,id,{personnel:[...remaining]});
}
