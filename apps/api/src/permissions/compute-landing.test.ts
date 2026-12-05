import { describe, expect, it } from 'vitest';

import { computeLanding } from './compute-landing.ts';

describe('computeLanding：第 14 条', () => {
  it('有公司角色 → /company/overview', () => {
    expect(
      computeLanding({
        isPlatformAdmin: false,
        tenants: [{ role: 'company_user' }],
        projects: [],
      }),
    ).toEqual({ path: '/company/overview' });
  });

  it('无公司角色且仅 1 个项目 → /projects/:pid/home', () => {
    expect(
      computeLanding({
        isPlatformAdmin: false,
        tenants: [{ role: null }],
        projects: [{ projectId: '00000000-0000-4000-8000-000000000001' }],
      }),
    ).toEqual({ path: '/projects/00000000-0000-4000-8000-000000000001/home' });
  });

  it('无公司角色且多项目 → /projects', () => {
    expect(
      computeLanding({
        isPlatformAdmin: false,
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
        isPlatformAdmin: false,
        tenants: [],
        projects: [],
      }),
    ).toEqual({ path: '/projects' });
  });

  it('纯平台管理员（无公司角色）→ /platform/home/users', () => {
    expect(
      computeLanding({
        isPlatformAdmin: true,
        tenants: [],
        projects: [],
      }),
    ).toEqual({ path: '/platform/home/users' });
    expect(
      computeLanding({
        isPlatformAdmin: true,
        tenants: [{ role: null }],
        projects: [{ projectId: '00000000-0000-4000-8000-000000000001' }],
      }),
    ).toEqual({ path: '/platform/home/users' });
  });

  it('平台管理员同时有公司角色 → 仍按公司落点', () => {
    expect(
      computeLanding({
        isPlatformAdmin: true,
        tenants: [{ role: 'company_admin' }],
        projects: [],
      }),
    ).toEqual({ path: '/company/overview' });
  });
});

describe('computeLanding：F-97-4 外部账号落点', () => {
  const pid = '00000000-0000-4000-8000-000000000001';

  it('单项目只开首页 → /home', () => {
    expect(
      computeLanding({
        isPlatformAdmin: false,
        tenants: [{ role: null }],
        projects: [{ projectId: pid, permissions: ['project.home.view'] }],
      }),
    ).toEqual({ path: `/projects/${pid}/home` });
  });

  it('单项目只开归档 → 归档页', () => {
    expect(
      computeLanding({
        isPlatformAdmin: false,
        tenants: [{ role: null }],
        projects: [{ projectId: pid, permissions: ['project.archive.view'] }],
      }),
    ).toEqual({ path: `/projects/${pid}/archive` });
  });

  it('单项目只开事件 → 事件页', () => {
    expect(
      computeLanding({
        isPlatformAdmin: false,
        tenants: [{ role: null }],
        projects: [{ projectId: pid, permissions: ['project.event.view'] }],
      }),
    ).toEqual({ path: `/projects/${pid}/events` });
  });

  it('单项目同时可读时仍优先首页', () => {
    expect(
      computeLanding({
        isPlatformAdmin: false,
        tenants: [{ role: null }],
        projects: [
          {
            projectId: pid,
            permissions: ['project.home.view', 'project.event.view', 'project.archive.view'],
          },
        ],
      }),
    ).toEqual({ path: `/projects/${pid}/home` });
  });

  it('单项目但有效权限为空 → /projects', () => {
    expect(
      computeLanding({
        isPlatformAdmin: false,
        tenants: [{ role: null }],
        projects: [{ projectId: pid, permissions: [] }],
      }),
    ).toEqual({ path: '/projects' });
  });

  it('多项目 → /projects；零项目 → /projects', () => {
    expect(
      computeLanding({
        isPlatformAdmin: false,
        tenants: [{ role: null }],
        projects: [
          { projectId: pid, permissions: ['project.archive.view'] },
          {
            projectId: '00000000-0000-4000-8000-000000000002',
            permissions: ['project.event.view'],
          },
        ],
      }),
    ).toEqual({ path: '/projects' });
    expect(
      computeLanding({
        isPlatformAdmin: false,
        tenants: [{ role: null }],
        projects: [],
      }),
    ).toEqual({ path: '/projects' });
  });

  it('旧调用不带 permissions 时仍落 /home', () => {
    expect(
      computeLanding({
        isPlatformAdmin: false,
        tenants: [{ role: null }],
        projects: [{ projectId: pid }],
      }),
    ).toEqual({ path: `/projects/${pid}/home` });
  });
});