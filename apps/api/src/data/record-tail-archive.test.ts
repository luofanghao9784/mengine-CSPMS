/**
 * F-68 子表单 → 立达目录对照表单元用例（不连数据库）。
 *
 * 逐条断言任务说明里的 19 个映射；其余已实现子表单一律返回「不归档」。
 */

import { describe, expect, it } from 'vitest';

import { DAILY_RECORD_SUB_TYPES } from './daily-records-catalog.ts';
import { isArchiveFolderCode } from './archive-catalog.ts';
import {
  RECORD_TAIL_ARCHIVE_TARGETS,
  archiveFileName,
  findRecordTailArchiveTarget,
} from './record-tail-archive.ts';

const EXPECTED: ReadonlyArray<readonly [string, string, string | null, string | null]> = [
  ['sampling', 'witness', 'f92', null],
  ['sampling', 'parallel', 'f94', null],
  ['payment_claim', 'construction_payment', 'f81', null],
  ['payment_claim', 'other_payment', 'f82', null],
  ['payment_claim', 'cost_claim', 'f84', null],
  ['payment_claim', 'schedule_claim', 'f83', null],
  ['meeting', 'first_site', 'f104', null],
  ['meeting', 'regular', 'f107', 'f108'],
  ['meeting', 'topic', 'f111', 'f112'],
  ['material_inspection', 'entry', 'f75', null],
  ['acceptance', 'inspection_lot', 'f76', null],
  ['acceptance', 'hazard', 'f234', null],
  ['acceptance', 'equipment_entry', 'f73', null],
  ['acceptance', 'division', null, 'f34'],
  ['acceptance', 'unit', null, 'f41'],
  ['document', 'design_change', 'f54', null],
  ['document', 'site_visa', 'f54', null],
  ['document', 'price_inquiry', 'f77', null],
  ['review', 'company_qualification', 'f70', null],
];

describe('F-68 记录尾部归档目录对照表', () => {
  it('19 个子表单逐条与立达目录一致', () => {
    const actual = RECORD_TAIL_ARCHIVE_TARGETS.map((target) => [
      target.groupCode,
      target.subType,
      target.fileFolderCode,
      target.imageFolderCode,
    ]);
    expect(actual).toEqual(EXPECTED);
  });

  it('目录代码都是现有归档目录，f54 本身就是立达指定的目录', () => {
    for (const target of RECORD_TAIL_ARCHIVE_TARGETS) {
      for (const code of [target.fileFolderCode, target.imageFolderCode]) {
        if (code !== null) expect(isArchiveFolderCode(code)).toBe(true);
      }
    }
    expect(findRecordTailArchiveTarget('document', 'design_change')).toEqual({
      fileFolderCode: 'f54',
      imageFolderCode: null,
    });
    expect(findRecordTailArchiveTarget('document', 'site_visa')).toEqual({
      fileFolderCode: 'f54',
      imageFolderCode: null,
    });
  });

  it('其余子表单返回「不归档」', () => {
    for (const [groupCode, subTypes] of Object.entries(DAILY_RECORD_SUB_TYPES)) {
      for (const subType of subTypes) {
        const expected = EXPECTED.find(
          ([expectedGroup, expectedSubType]) =>
            expectedGroup === groupCode && expectedSubType === subType,
        );
        const target = findRecordTailArchiveTarget(groupCode, subType);
        if (expected === undefined) {
          expect(target).toEqual({ fileFolderCode: null, imageFolderCode: null });
        } else {
          expect(target).toEqual({
            fileFolderCode: expected[2],
            imageFolderCode: expected[3],
          });
        }
      }
    }
  });
});

describe('F-68 归档副本文件名', () => {
  it('与归档页一致：去掉最终扩展名，保留原文件名到 original_name', () => {
    expect(archiveFileName('演示取样甲（测试）.pdf')).toBe('演示取样甲（测试）');
    expect(archiveFileName('演示照片（测试）.jpeg')).toBe('演示照片（测试）');
    expect(archiveFileName('演示照片（测试）.png')).toBe('演示照片（测试）');
    expect(archiveFileName('演示无扩展名（测试）')).toBe('演示无扩展名（测试）');
  });

  it('超长文件名按 120 字符截断且不再拼接扩展名', () => {
    const originalName = `${'演'.repeat(130)}.pdf`;
    const fileName = archiveFileName(originalName);

    expect([...fileName]).toHaveLength(120);
    expect(fileName).toBe('演'.repeat(120));
    expect(fileName.endsWith('.pdf')).toBe(false);
  });
});
