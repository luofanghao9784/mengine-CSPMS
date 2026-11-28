import { describe, expect, it } from 'vitest';

import { computeLanding } from './compute-landing.ts';

describe('computeLanding：第 14 条', () => {
  it('有公司角色 → /company/overview', () => {
    expect(
      computeLanding({
        tenants: [{ role: 'company_user' }],
        projects: [],
      }),
    ).toEqual({ path: '/company/overview' });
  });

  it('无公司角色且仅 1 个项目 → /projects/:pid/home', () => {
    expect(
      computeLanding({
        tenants: [{ role: null }],
        projects: [{ projectId: '00000000-0000-4000-8000-000000000001' }],
      }),
    ).toEqual({ path: '/projects/00000000-0000-4000-8000-000000000001/home' });
  });

  it('无公司角色且多项目 → /projects', () => {
    expect(
      computeLanding({
        tenants: [],
        projects: [
          { projectId: '00000000-0000-4000-8000-000000000001' },
          { projectId: '00000000-0000-4000-8000-000000000002' },
        ],
      }),
    ).toEqual({ path: '/projects' });
  });

  it('什么都没有 → /projects', () => {
    expect(
      computeLanding({
        tenants: [],
        projects: [],
      }),
    ).toEqual({ path: '/projects' });
  });
});