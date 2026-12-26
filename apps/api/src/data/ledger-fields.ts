import { dailyRecordUploadFields } from './daily-records-catalog.ts';
import { HAZARD_LABEL_SEPARATOR } from './daily-record-hazard.ts';
import { fieldText } from './document-fields.ts';
import { formatDotDate, shanghaiToday } from './ledger-table.ts';
import type { LedgerDefinition, LedgerRecord } from './ledgers.ts';

export type LedgerCell = string | number;
export interface LedgerFile {
  id: string;
  name: string;
  kind: 'record' | 'event' | 'archive';
  event?: string;
  /** 仅供归档时读取已转正的图片，不写入下载链接。 */
  imageKey?: string | null;
}
export type LedgerLinks = Record<string, LedgerFile[]>;
export interface RecordEvidence {
  approver: string | null;
  hazard_no: number | null;
  conclusion: string | null;
  replies: string | null;
  files: (LedgerFile & { field: string | null })[];
  contract: LedgerFile | null;
}

function decimal(text: string): LedgerCell {
  return /^-?\d+(\.\d+)?$/u.test(text) ? Number(text) : text;
}

/** 一行对应一个已通过的表单。列顺序与各自的 Excel 模板一致，缺失的原始字段留空。 */
export function recordCells(
  code: LedgerDefinition['code'],
  record: LedgerRecord,
  evidence: RecordEvidence,
  serial: number,
  links: LedgerLinks,
): LedgerCell[] {
  const form = `${record.groupCode}.${record.subType}`;
  const value = (key: string) => fieldText(key, record.content[key], form);
  const time = (key: string) => {
    const text = value(key);
    if (/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?$/u.test(text)) {
      return text.replaceAll('-', '.').replace('T', ' ');
    }
    return text;
  };
  const amount = (key: string) => decimal(value(key));
  const date = formatDotDate(record.recordDate);
  const decided = record.decidedAt ? formatDotDate(shanghaiToday(record.decidedAt)) : '';
  const files = (column: string, select?: (field: string) => boolean) => {
    const selected = evidence.files.filter((file) => !select || select(file.field ?? ''));
    if (selected.length) links[column] = selected;
    return selected.filter(file => !file.imageKey).map((file) => file.name).join('\n');
  };
  const correction = (field: string) => field === 'rectification_reply' || field === 'event_reply_file' || field === 'event_image';
  const joined = (...parts: string[]) => parts.filter(Boolean).join('\n');
  const review = evidence.conclusion ?? '';
  const approval = value('approver') || evidence.approver || '';
  const [hazardName = '', hazardContent = ''] = value('hazardLabel').split(HAZARD_LABEL_SEPARATOR);
  const hazard = [serial, evidence.hazard_no ?? '', hazardName, hazardContent];

  switch (code) {
    case 'hazard_inspection':
      return [...hazard, date, value('monitoringPersonnel'), value('part'), value('constructionUnit'),
        value('problemHandle'), review, files('K')];
    case 'hazard_side_station':
      return [...hazard, value('onsiteSupervisionName'), value('siteContractor'), value('part'),
        time('startTime'), time('endTime'), value('issuesHandlingSituations'), review, files('L')];
    case 'hazard_acceptance':
      return [...hazard, value('part'), value('inspectionUnit'), value('inspector'), time('acceptanceTime'),
        value('acceptanceResult'), value('existingProblem'), review, files('L')];
    case 'contact_sheet':
      return [serial, date, value('issuer'), value('recipient'), value('cc'), value('subject'),
        value('replyRequired'), evidence.replies || value('replyStatus'), files('I')];
    case 'side_station':
      return [serial, value('keyPartProcess'), value('contractor'), value('sidePart'), time('startAt'),
        time('endAt'), value('issues'), review, files('I')];
    case 'check':
      return [serial, value('topic') || value('reason'), value('organizer') || value('checkUnit'),
        time('checkDate'), joined(value('record') || value('problems'), files('E', (field) => !correction(field))),
        review, joined(evidence.replies || value('handling'), files('G', correction))];
    case 'meeting':
      return [serial, value('meetingName') || value('topic'), amount('session'), time('meetingAt'),
        value('location'), value('host'), value('recorder'), files('H') || value('content')];
    case 'material_entry':
      return [serial, value('category'), value('name'), value('usagePart'), value('specification'),
        amount('quantity'), value('unit'), value('manufacturer'), value('designRequirement'),
        value('acceptor'), time('acceptedAt'), value('entryApproved'), files('M')];
    case 'witness_sampling':
      return [serial, value('sampleName'), value('samplingPart'), value('sampleModel'), amount('quantity'),
        value('unit'), value('manufacturer'), value('witness'), time('sampledAt').slice(0, 10), time('sentAt').slice(0, 10),
        time('reportDueDate'), record.content['meetsDesign'] === undefined ? '' :
          record.content['meetsDesign'] ? '合格' : '不合格',
        files('M', (field) => !correction(field) && field !== 'report'), files('N', (field) => field === 'report')];
    case 'safety_acceptance':
    case 'inspection_lot_acceptance':
    case 'division_acceptance':
    case 'unit_acceptance': {
      const cells = [serial, value('workName'), value('part'), value('applicantUnit'), value('acceptors'),
        time('acceptedAt'), value('result'), value('issues'), review || value('rectificationStatus')];
      if (code === 'safety_acceptance') {
        // 安全验收模板没有独立附件列，照片放在对应的检查及整改文字下方。
        const images = evidence.files.filter(file => file.imageKey);
        for (const [column, isReply] of [['H', false], ['I', true]] as const) {
          const selected = images.filter(file => correction(file.field ?? '') === isReply);
          if (selected.length) links[column] = selected;
        }
      } else cells.push(files('J', (field) => !correction(field)), files('K', correction));
      return cells;
    }
    case 'contractor_qualification':
      return [serial, value('applicantUnit'), value('contractScope'), value('reviewer'), approval,
        value('conclusion'), decided, files('H')];
    case 'personnel_qualification': {
      const people = record.content['personnel'];
      const names = Array.isArray(people) ? people.map((person) => person.name).filter(Boolean).join('、') : '';
      return [serial, value('unit'), joined(names, files('C')), value('reviewer'), approval, value('conclusion'), decided];
    }
    case 'equipment':
      return [serial, value('equipmentName'), value('specification'), amount('quantity'), value('unit'),
        value('usagePart'), value('manufacturer'), value('ownerUnit'), value('installUnit'), value('applicantUnit'),
        value('acceptor'), time('entryDate'), time('acceptanceDate') || date, time('annualInspectionUntil'), value('conclusion'), time('exitDate'), files('Q')];
    case 'construction_plan_review': {
      const types = dailyRecordUploadFields(record.groupCode, record.subType)
        .filter((field) => evidence.files.some((file) => file.field === field.code))
        .map((field) => field.label.replace(/(?:审验记录表及报审资料|报审表及报审资料)$/u, ''));
      return [serial, types.join('、'), value('planName'), value('applicantUnit'), value('reviewer'),
        approval, value('conclusion'), files('H')];
    }
    case 'progress_payment': {
      if (evidence.contract) links['B'] = [evidence.contract];
      const ratio = amount('paymentRatio');
      return [serial, value('requestUnit'), amount('contractAmount'), typeof ratio === 'number' ? ratio / 100 : '',
        amount('periodNo'), amount('declaredValue'), amount('supervisorApprovedValue'), amount('auditApprovedValue'),
        amount('ownerAuditValue'), '', amount('payableAmount'), amount('actualPaidAmount'), '', '', '', files('P'), value('notes')];
    }
    case 'investment_advice':
      return [value('number'), value('reason'), amount('amount'), value('advice'),
        value('recipient'), decided];
    case 'site_visa':
      return [serial, date, value('visaParty'), value('content'), value('part'), value('quantityOrAmount'), files('G')];
    case 'price_inquiry':
      return [serial, date, value('department'), value('inquirers'), value('content'), value('method'),
        amount('confirmedPrice'), files('H')];
    case 'design_change':
      return [serial, date, value('issuer'), value('recipient'), joined(value('subject'), value('content')),
        amount('amount'), files('G'), value('notes')];
    case 'schedule_claim':
    case 'cost_claim': {
      const days = code === 'schedule_claim';
      return [serial, value('claimUnit'), time('claimDate'), value('reason'), amount(days ? 'claimDays' : 'claimAmount'),
        value('supervisorOpinion'), value('auditOpinion'), value('ownerOpinion'),
        amount(days ? 'approvedDays' : 'approvedAmount'), time('approvalDate'), files('K')];
    }
    case 'migrant_worker_check':
      return [serial, value('inspector'), time('checkDate'), value('content'), value('issues'), files('F'),
        value('replied'), evidence.replies ?? ''];
    default:
      throw new Error('该台账没有每日记录列映射');
  }
}
