/**
 * F-21 演示种子：固定租户名、项目编号、账号键与电话（假数据）。
 */

import type { ProjectStatus } from '../data/types.ts';

export const DEMO_TENANT_A_NAME = '测试-监理公司甲（演示）';
export const DEMO_TENANT_B_NAME = '测试-监理公司乙（演示）';

export const DEMO_PROJECT_CODES = {
  inProgress: 'DEMO-A-01',
  negotiating: 'DEMO-A-02',
  pendingApproval: 'DEMO-A-03',
  closing: 'DEMO-A-04',
  closed: 'DEMO-A-05',
  tenantBInProgress: 'DEMO-B-01',
} as const;

export interface DemoProjectSeedDef {
  readonly code: (typeof DEMO_PROJECT_CODES)[keyof typeof DEMO_PROJECT_CODES];
  readonly name: string;
  readonly targetStatus: ProjectStatus;
}

export const DEMO_TENANT_A_PROJECTS: readonly DemoProjectSeedDef[] = [
  {
    code: DEMO_PROJECT_CODES.inProgress,
    name: '测试-项目进行中（演示）',
    targetStatus: 'in_progress',
  },
  {
    code: DEMO_PROJECT_CODES.negotiating,
    name: '测试-项目商议中（演示）',
    targetStatus: 'negotiating',
  },
  {
    code: DEMO_PROJECT_CODES.pendingApproval,
    name: '测试-项目待审批（演示）',
    targetStatus: 'pending_approval',
  },
  {
    code: DEMO_PROJECT_CODES.closing,
    name: '测试-项目结束申请中（演示）',
    targetStatus: 'closing',
  },
  {
    code: DEMO_PROJECT_CODES.closed,
    name: '测试-项目已结束（演示）',
    targetStatus: 'closed',
  },
] as const;

export const DEMO_TENANT_B_PROJECT: DemoProjectSeedDef = {
  code: DEMO_PROJECT_CODES.tenantBInProgress,
  name: '测试-公司乙进行中（演示）',
  targetStatus: 'in_progress',
};

export type DemoAccountKey =
  | 'a_owner'
  | 'a_user'
  | 'a_readonly'
  | 'a_special'
  | 'a_chief'
  | 'a_prof'
  | 'a_safety'
  | 'a_inspector'
  | 'a_ext_authority'
  | 'a_ext_owner'
  | 'a_ext_contractor'
  | 'b_owner'
  | 'b_chief'
  | 'platform_admin';

export interface DemoAccountDef {
  readonly key: DemoAccountKey;
  /** 11 位假号，1000000 开头。 */
  readonly phone: string;
  readonly displayName: string;
  readonly expectedLandingPath: string;
}

export const DEMO_ACCOUNTS: readonly DemoAccountDef[] = [
  {
    key: 'a_owner',
    phone: '10000001001',
    displayName: '测试-甲主管理员（演示）',
    expectedLandingPath: '/company/overview',
  },
  {
    key: 'a_user',
    phone: '10000001002',
    displayName: '测试-甲普通用户（演示）',
    expectedLandingPath: '/company/overview',
  },
  {
    key: 'a_readonly',
    phone: '10000001003',
    displayName: '测试-甲只读用户（演示）',
    expectedLandingPath: '/company/overview',
  },
  {
    key: 'a_special',
    phone: '10000001004',
    displayName: '测试-甲特殊用户（演示）',
    expectedLandingPath: '/company/overview',
  },
  {
    key: 'a_chief',
    phone: '10000001005',
    displayName: '测试-甲总监岗位（演示）',
    expectedLandingPath: '/company/overview',
  },
  {
    key: 'a_prof',
    phone: '10000001006',
    displayName: '测试-甲专监岗位（演示）',
    expectedLandingPath: '/company/overview',
  },
  {
    key: 'a_safety',
    phone: '10000001007',
    displayName: '测试-甲安监岗位（演示）',
    expectedLandingPath: '/company/overview',
  },
  {
    key: 'a_inspector',
    phone: '10000001008',
    displayName: '测试-甲监理员岗位（演示）',
    expectedLandingPath: '/company/overview',
  },
  {
    key: 'a_ext_authority',
    phone: '10000001009',
    displayName: '测试-甲主管部门外部（演示）',
    expectedLandingPath: '/projects',
  },
  {
    key: 'a_ext_owner',
    phone: '10000001010',
    displayName: '测试-甲建设单位外部（演示）',
    expectedLandingPath: '/projects',
  },
  {
    key: 'a_ext_contractor',
    phone: '10000001011',
    displayName: '测试-甲施工单位外部（演示）',
    expectedLandingPath: '/projects',
  },
  {
    key: 'b_owner',
    phone: '10000001012',
    displayName: '测试-乙主管理员（演示）',
    expectedLandingPath: '/company/overview',
  },
  {
    key: 'b_chief',
    phone: '10000001013',
    displayName: '测试-乙总监（演示）',
    expectedLandingPath: '/company/overview',
  },
  {
    key: 'platform_admin',
    phone: '10000001999',
    displayName: '测试-平台管理员（演示）',
    expectedLandingPath: '/platform/home/users',
  },
] as const;

export const ALL_DEMO_ACCOUNT_KEYS: readonly DemoAccountKey[] = DEMO_ACCOUNTS.map((a) => a.key);

export const DEMO_ACCOUNT_PHONES: ReadonlySet<string> = new Set(DEMO_ACCOUNTS.map((a) => a.phone));

export function demoAccountByKey(key: DemoAccountKey): DemoAccountDef {
  const found = DEMO_ACCOUNTS.find((a) => a.key === key);
  if (found === undefined) {
    throw new Error(`未知账号键 ${key}`);
  }
  return found;
}