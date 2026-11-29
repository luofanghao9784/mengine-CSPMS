/**
 * F-45 台账来源常量：33 个台账代码与 F-44 资料归档目录、每日记录注册表一致。
 */

import { describe, expect, it } from 'vitest';

import { LEDGER_FOLDERS } from './archive-catalog.ts';
import { DAILY_RECORD_SUB_TYPES } from './daily-records-catalog.ts';
import { LEDGER_DEFINITIONS } from './ledgers.ts';

describe('F-45 台账清单与来源', () => {
  it('验收 1：33 个台账，代码与 LEDGER_FOLDERS 完全一致且不重复', () => {
    expect(LEDGER_DEFINITIONS).toHaveLength(33);
    expect(LEDGER_FOLDERS).toHaveLength(33);
    expect(LEDGER_DEFINITIONS.map((item) => item.code)).toEqual(
      LEDGER_FOLDERS.map((item) => item.code),
    );
    expect(new Set(LEDGER_DEFINITIONS.map((item) => item.code)).size).toBe(33);
  });

  it('验收 1：每个记录来源的分组/子类型都在每日记录注册表中', () => {
    const recordsDefinitions = LEDGER_DEFINITIONS.filter(
      (item) => item.source.kind === 'records',
    );
    expect(recordsDefinitions).toHaveLength(22);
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

  it('验收 1：待接入台账都有非空原因，文件类台账没有记录来源', () => {
    const pending = LEDGER_DEFINITIONS.filter((item) => item.source.kind === 'pending');
    const files = LEDGER_DEFINITIONS.filter((item) => item.source.kind === 'files');
    expect(pending).toHaveLength(8);
    expect(files).toHaveLength(3);
    for (const definition of pending) {
      expect(definition.source.kind).toBe('pending');
      if (definition.source.kind === 'pending') {
        expect(definition.source.reason.length).toBeGreaterThan(0);
      }
    }
  });

  it('验收 1：台账目录代码带 F-44 的 ledger. 前缀', () => {
    for (const definition of LEDGER_DEFINITIONS) {
      expect(definition.folderCode).toBe(`ledger.${definition.code}`);
      expect(definition.name.length).toBeGreaterThan(0);
    }
  });
});