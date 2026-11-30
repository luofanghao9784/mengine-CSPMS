/**
 * F-48 台账清单与来源：33 张台账逐张核对名称、顺序与目录代码，
 * 并与 F-48 立达目录树、每日记录注册表保持一致。
 */

import { describe, expect, it } from 'vitest';

import { isArchiveFolderCode, isLeafArchiveFolderCode } from './archive-catalog.ts';
import { LIDA_LEDGER_CARDS } from './archive-tree.ts';
import { DAILY_RECORD_SUB_TYPES } from './daily-records-catalog.ts';
import { LEDGER_DEFINITIONS } from './ledgers.ts';

/** 立达台账查询页 33 张卡片（order、名称、目录 id），逐字照抄 lida-ledgers-33.json。 */
const EXPECTED_LEDGERS = [
  { code: 'hazard_inspection', folderId: 236, name: '危大工程巡视检查记录台账' },
  { code: 'hazard_side_station', folderId: 237, name: '危大工程旁站记录台账' },
  { code: 'hazard_acceptance', folderId: 238, name: '危大工程验收记录台账' },
  { code: 'quality_notice', folderId: 245, name: '质量通知单台账' },
  { code: 'safety_notice', folderId: 246, name: '安全通知单台账' },
  { code: 'contact_sheet', folderId: 248, name: '工作联系单台账' },
  { code: 'nonconformity', folderId: 121, name: '不合格项（质量/安全）处理台账' },
  { code: 'side_station', folderId: 249, name: '旁站记录台账' },
  { code: 'check', folderId: 255, name: '周检、专项、外部检查台账' },
  { code: 'meeting', folderId: 257, name: '会议台账' },
  { code: 'material_entry', folderId: 119, name: '材料、构配件、设备进场报验台账' },
  { code: 'witness_sampling', folderId: 120, name: '见证取样送检台账' },
  { code: 'safety_acceptance', folderId: 262, name: '安全验收台账' },
  { code: 'inspection_lot_acceptance', folderId: 263, name: '检验批、分项工程验收台账' },
  { code: 'division_acceptance', folderId: 264, name: '分部工程验收台账' },
  { code: 'unit_acceptance', folderId: 265, name: '单位工程验收台账' },
  { code: 'contractor_qualification', folderId: 124, name: '总、分包单位资质报审台账' },
  { code: 'personnel_qualification', folderId: 125, name: '总、分包单位人员资质报审台账' },
  { code: 'equipment', folderId: 126, name: '施工机械、设备、仪器管理台账' },
  { code: 'contractor_personnel', folderId: 268, name: '施工单位人员台账' },
  { code: 'technical_documents', folderId: 127, name: '工程技术文件资料台账' },
  { code: 'contract', folderId: 128, name: '合同台账' },
  { code: 'construction_plan_review', folderId: 243, name: '施工方案类审核台账' },
  {
    code: 'supervision_plans',
    folderId: 244,
    name: '监理规划、见证取样计划、实施细则、旁站方案台账',
  },
  {
    code: 'progress_payment',
    folderId: 122,
    name: '工程进度款支付台账（实际完成产值，应付金额、实际支付金额）',
  },
  { code: 'investment_advice', folderId: 247, name: '投资控制建议书台账' },
  { code: 'site_visa', folderId: 258, name: '工程签证台账' },
  { code: 'price_inquiry', folderId: 259, name: '认质询价台账' },
  { code: 'design_change', folderId: 123, name: '设计变更单台账' },
  { code: 'schedule_claim', folderId: 260, name: '工期索赔台账' },
  { code: 'cost_claim', folderId: 261, name: '费用索赔台账' },
  { code: 'migrant_worker_check', folderId: 256, name: '农民工情况检查台账' },
  { code: 'weather', folderId: 269, name: '天气情况台账' },
] as const;

describe('F-48 台账清单与来源', () => {
  it('验收 2：33 张台账的名称、顺序与目录代码逐张对齐立达', () => {
    expect(LIDA_LEDGER_CARDS).toHaveLength(33);
    expect(LEDGER_DEFINITIONS).toHaveLength(33);
    expect(LEDGER_DEFINITIONS.map((item) => item.code)).toEqual(
      EXPECTED_LEDGERS.map((item) => item.code),
    );
    expect(LEDGER_DEFINITIONS.map((item) => item.name)).toEqual(
      EXPECTED_LEDGERS.map((item) => item.name),
    );
    expect(LEDGER_DEFINITIONS.map((item) => item.folderCode)).toEqual(
      EXPECTED_LEDGERS.map((item) => `f${item.folderId}`),
    );
    expect(new Set(LEDGER_DEFINITIONS.map((item) => item.code)).size).toBe(33);
  });

  it('验收 2：每张台账的目录都存在且是叶子目录，卡片顺序与立达一致', () => {
    for (const definition of LEDGER_DEFINITIONS) {
      expect(isArchiveFolderCode(definition.folderCode)).toBe(true);
      expect(isLeafArchiveFolderCode(definition.folderCode)).toBe(true);
    }
    expect(LIDA_LEDGER_CARDS.map((card) => card.order)).toEqual(
      Array.from({ length: 33 }, (_, index) => index + 1),
    );
  });

  it('验收：记录来源的分组/子类型都在每日记录注册表中，拆分为三个验收台账', () => {
    const recordsDefinitions = LEDGER_DEFINITIONS.filter(
      (item) => item.source.kind === 'records',
    );
    expect(recordsDefinitions).toHaveLength(26);
    for (const definition of recordsDefinitions) {
      if (definition.source.kind !== 'records') continue;
      expect(DAILY_RECORD_SUB_TYPES[definition.source.groupCode]).toBeDefined();
      for (const subType of definition.source.subTypes) {
        expect(DAILY_RECORD_SUB_TYPES[definition.source.groupCode]).toContain(subType);
      }
      expect(definition.subTypes.map((item) => item.code)).toEqual([
        ...definition.source.subTypes,
      ]);
    }
  });

  it('验收：不合格项合并为一张待接入台账，检验批/分部/单位拆成三张验收台账', () => {
    const merged = LEDGER_DEFINITIONS.find((item) => item.code === 'nonconformity');
    expect(merged?.name).toBe('不合格项（质量/安全）处理台账');
    expect(merged?.source).toEqual({ kind: 'pending', reason: '不合格项的来源口径未获取' });

    const byCode = new Map(LEDGER_DEFINITIONS.map((item) => [item.code, item.source]));
    expect(byCode.get('inspection_lot_acceptance')).toEqual({
      kind: 'records',
      groupCode: 'acceptance',
      subTypes: ['inspection_lot'],
    });
    expect(byCode.get('division_acceptance')).toEqual({
      kind: 'records',
      groupCode: 'acceptance',
      subTypes: ['division'],
    });
    expect(byCode.get('unit_acceptance')).toEqual({
      kind: 'records',
      groupCode: 'acceptance',
      subTypes: ['unit'],
    });
    expect(LEDGER_DEFINITIONS.map((item) => item.code as string)).not.toContain(
      'quality_nonconformity',
    );
    expect(LEDGER_DEFINITIONS.map((item) => item.code as string)).not.toContain(
      'safety_nonconformity',
    );
    expect(LEDGER_DEFINITIONS.map((item) => item.code as string)).not.toContain(
      'division_unit_acceptance',
    );
  });

  it('验收：待接入台账都有非空原因，文件类台账没有记录来源', () => {
    const pending = LEDGER_DEFINITIONS.filter((item) => item.source.kind === 'pending');
    const files = LEDGER_DEFINITIONS.filter((item) => item.source.kind === 'files');
    expect(pending).toHaveLength(1);
    expect(files).toHaveLength(3);
    for (const definition of pending) {
      expect(definition.source.kind).toBe('pending');
      if (definition.source.kind === 'pending') {
        expect(definition.source.reason.length).toBeGreaterThan(0);
      }
    }
  });

  it('F-62：通知单两张台账与施工单位人员台账改用新来源', () => {
    const byCode = new Map(LEDGER_DEFINITIONS.map((item) => [item.code, item.source]));
    expect(byCode.get('quality_notice')).toEqual({ kind: 'notices', category: 'quality' });
    expect(byCode.get('safety_notice')).toEqual({ kind: 'notices', category: 'safety' });
    expect(byCode.get('contractor_personnel')).toEqual({ kind: 'personnel' });
    expect(byCode.get('nonconformity')).toEqual({
      kind: 'pending',
      reason: '不合格项的来源口径未获取',
    });
  });
});