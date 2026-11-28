import { describe, expect, it } from 'vitest';

import type { Db } from '../data/db.ts';
import { resolveProjectAccess, resolveTenantAccess } from './resolve.ts';

const failingDb: Db = {
  query: () => Promise.reject(Object.assign(new Error('测试-库不可达'), { code: 'ECONNREFUSED' })),
  transaction: () => Promise.reject(Object.assign(new Error('测试-库不可达'), { code: 'ECONNREFUSED' })),
  close: () => Promise.resolve(),
};

const SAMPLE_USER = '00000000-0000-4000-8000-000000000011';
const SAMPLE_TENANT = '00000000-0000-4000-8000-000000000022';
const SAMPLE_PROJECT = '00000000-0000-4000-8000-000000000033';

describe('resolve* 数据库不可用', () => {
  it('resolveTenantAccess 抛出连接类错误，不吞异常', async () => {
    await expect(resolveTenantAccess(failingDb, SAMPLE_USER, SAMPLE_TENANT)).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });
  });

  it('resolveProjectAccess 抛出连接类错误，不吞异常', async () => {
    await expect(resolveProjectAccess(failingDb, SAMPLE_USER, SAMPLE_PROJECT)).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });
  });
});