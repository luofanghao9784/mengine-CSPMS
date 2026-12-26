import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { createCanvas } from '@napi-rs/canvas';
import { expect, it } from 'vitest';
import { fromBufferPromise } from 'yauzl';

import { recordCells, type LedgerLinks } from '../data/ledger-fields.ts';
import { ledgerWorkbook } from './ledger-workbook.ts';

it('检查记录、签到及整改照片分别嵌入本栏，保留检查正文、普通文件和下一条记录', async () => {
  const fileStorageDir = await mkdtemp(join(tmpdir(), 'ledger-photos-'));
  try {
    const horizontal = createCanvas(640, 320).toBuffer('image/jpeg');
    const vertical = createCanvas(320, 640).toBuffer('image/png');
    await writeFile(join(fileStorageDir, 'inspection'), horizontal);
    await writeFile(join(fileStorageDir, 'sign-in'), vertical);
    await writeFile(join(fileStorageDir, 'reply'), horizontal);
    const links: LedgerLinks = {};
    const first = recordCells('check', {
      id: '测试检查', groupCode: 'check', subType: 'external', status: 'approved',
      recordDate: '2026-04-01', summary: '', createdByName: '测试人员', createdByUserId: '测试用户',
      submittedAt: null, decidedAt: null, content: { reason: '测试检查', record: '测试检查内容' },
    }, {
      approver: null, hazard_no: null, contract: null, conclusion: null, replies: '测试回复',
      files: [
        { id: '测试1', name: '测试现场.jpg', field: 'external_check_record', kind: 'record', imageKey: 'inspection' },
        { id: '测试2', name: '测试签到.png', field: 'sign_in_photos', kind: 'record', imageKey: 'sign-in' },
        { id: '测试3', name: '测试附件.pdf', field: null, kind: 'record' },
        { id: '测试4', name: '测试整改.jpg', field: 'event_image', kind: 'event', imageKey: 'reply' },
      ],
    }, 1, links);
    const second = [2, '测试下一条', '', '', '', '', ''];
    const stream = await ledgerWorkbook('check', {
      projectName: '测试项目', rows: [first, second], total: 2, links: [links, {}],
    }, '测试项目', { fileStorageDir, fileMaxBytes: 1024 * 1024 });
    const zip = await fromBufferPromise(await buffer(stream), { lazyEntries: true });
    const parts = new Map<string, Buffer>();
    try {
      for await (const entry of zip.eachEntry()) {
        parts.set(entry.fileName, await buffer(await zip.openReadStreamPromise(entry)));
      }
    } finally {
      zip.close();
    }
    const sheet = parts.get('xl/worksheets/sheet1.xml')!.toString();
    expect(sheet).toContain('测试检查内容\n测试附件.pdf');
    expect(sheet).toContain('<hyperlink ref="E4"');
    expect(sheet).not.toContain('测试现场.jpg');
    expect(sheet).toContain('<mergeCell ref="A4:A6"/>');
    expect(sheet).toContain('<c r="B7"');
    const drawings = parts.get('xl/drawings/drawing1.xml')!.toString();
    const anchors = [...drawings.matchAll(/<xdr:col>(\d+)<\/xdr:col>.*?<xdr:row>(\d+)<\/xdr:row>/gu)];
    expect(anchors.map(match => match.slice(1))).toEqual([['4', '4'], ['6', '4'], ['4', '5']]);
    expect(parts.get('xl/media/photo1.jpg')).toEqual(horizontal);
    expect(parts.get('xl/media/photo2.png')).toEqual(vertical);
    expect(parts.get('xl/media/photo3.jpg')).toEqual(horizontal);
  } finally {
    await rm(fileStorageDir, { recursive: true, force: true });
  }
});
