import { describe, expect, it } from 'vitest';

import { PHONE_POLICY, NAME_POLICY, redactRecord } from './redact.js';
import { RoleMatrixError, defineRoleMatrix } from './role-matrix.js';
import type { RoleMatrixConfig } from './role-matrix.js';

// 测试用角色名与资源名只是普通字符串，框架不认识任何具体角色。
const ROLES = ['测试-角色甲', '测试-角色乙'] as const;
const RESOURCES = ['测试-资源A', '测试-资源B'] as const;

const validConfig = (): RoleMatrixConfig<(typeof ROLES)[number], (typeof RESOURCES)[number]> => ({
  table: '测试-权限矩阵',
  roles: ROLES,
  resources: RESOURCES,
  cases: [
    { name: '甲可读 A', role: '测试-角色甲', resource: '测试-资源A', effect: 'allow' },
    { name: '乙读不了 A', role: '测试-角色乙', resource: '测试-资源A', effect: 'deny' },
    { name: '乙可读 B', role: '测试-角色乙', resource: '测试-资源B', effect: 'allow' },
    { name: '甲读不了 B', role: '测试-角色甲', resource: '测试-资源B', effect: 'deny' },
  ],
});

describe('defineRoleMatrix：每个资源都必须有 allow 与 deny', () => {
  it('allow 与 deny 齐备时通过，输出可读表格行', () => {
    const matrix = defineRoleMatrix(validConfig());

    expect(matrix.table).toBe('测试-权限矩阵');
    expect(matrix.rows.map((row) => row.label)).toEqual([
      '[allow] 测试-角色甲 → 测试-资源A：甲可读 A',
      '[deny] 测试-角色乙 → 测试-资源A：乙读不了 A',
      '[allow] 测试-角色乙 → 测试-资源B：乙可读 B',
      '[deny] 测试-角色甲 → 测试-资源B：甲读不了 B',
    ]);
    expect(matrix.cases).toHaveLength(4);
  });

  const missing = [
    {
      label: '缺 deny',
      resource: '测试-资源B',
      cases: [{ name: '乙可读 B', role: '测试-角色乙', resource: '测试-资源B', effect: 'allow' }],
      expected: '资源「测试-资源B」缺少 deny 用例',
    },
    {
      label: '缺 allow',
      resource: '测试-资源A',
      cases: [{ name: '乙读不了 A', role: '测试-角色乙', resource: '测试-资源A', effect: 'deny' }],
      expected: '资源「测试-资源A」缺少 allow 用例',
    },
  ] as const;

  it.each(missing)('某个资源只有一方（$label）时直接失败', ({ resource, cases, expected }) => {
    const build = () =>
      defineRoleMatrix({
        table: `测试-${resource}`,
        roles: ROLES,
        resources: [resource],
        cases: [...cases],
      });

    expect(build).toThrow(RoleMatrixError);
    expect(build).toThrow(expected);
  });

  it('失败时一次性列出全部问题', () => {
    let problems: readonly string[] = [];
    try {
      defineRoleMatrix({
        table: '测试-多处问题',
        roles: ['测试-角色甲', '测试-角色甲'],
        resources: ['测试-资源A', '测试-资源A', '测试-资源B'],
        cases: [
          { name: '重名', role: '测试-角色甲', resource: '测试-资源A', effect: 'allow' },
          { name: '重名', role: '未知角色', resource: '测试-资源A', effect: 'deny' },
          { name: '未声明资源', role: '测试-角色甲', resource: '未知资源', effect: 'deny' },
        ],
      });
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(RoleMatrixError);
      problems = (error as RoleMatrixError).problems;
    }

    expect(problems).toEqual([
      '角色「测试-角色甲」重复声明',
      '资源「测试-资源A」重复声明',
      '用例名「重名」重复声明',
      '用例「重名」使用了未声明的角色「未知角色」',
      '用例「未声明资源」使用了未声明的资源「未知资源」',
      '资源「测试-资源B」缺少 allow 用例',
      '资源「测试-资源B」缺少 deny 用例',
    ]);
  });

  const emptyConfigs = [
    ['表格名', { table: '   ', roles: ROLES, resources: RESOURCES, cases: [] }, '表格名不能为空'],
    ['角色', { table: '测试-空角色', roles: [], resources: RESOURCES, cases: [] }, '角色列表不能为空'],
    ['资源', { table: '测试-空资源', roles: ROLES, resources: [], cases: [] }, '资源列表不能为空'],
    ['用例', { table: '测试-空用例', roles: ROLES, resources: RESOURCES, cases: [] }, '用例列表不能为空'],
  ] as const;

  it.each(emptyConfigs)('%s为空时失败', (_label, config, expected) => {
    expect(() => defineRoleMatrix(config as never)).toThrow(expected);
  });

  it('省略表格名时按资源与角色生成可读表名', () => {
    const { table: _table, ...rest } = validConfig();
    const matrix = defineRoleMatrix(rest);
    expect(matrix.table).toBe('权限矩阵：测试-资源A / 测试-资源B × 测试-角色甲 / 测试-角色乙');
  });
});

describe('框架自身双向用例：矩阵行驱动测试', () => {
  // 用同一个矩阵证明两个方向：allow 行必须放行，deny 行必须被拒。
  const matrix = defineRoleMatrix(validConfig());
  const allowed = new Set(['测试-角色甲:测试-资源A', '测试-角色乙:测试-资源B']);

  it.each(matrix.rows)('$label', ({ effect, role, resource }) => {
    const permitted = allowed.has(`${role}:${resource}`);
    expect(permitted).toBe(effect === 'allow');
  });
});

describe('脱敏双向用例：同一份数据按角色看明文或脱敏值', () => {
  const data = {
    owner: { name: '测试-孙七', phone: '13900000010' },
    items: [{ amount: 300, contact: '13900000011' }],
    total: 300,
  };
  const policy = {
    'owner.name': NAME_POLICY,
    'owner.phone': PHONE_POLICY,
    'items[].contact': { policy: PHONE_POLICY, summaryPaths: ['total', 'items[].amount'] },
  };

  it('有权限的角色看到明文', () => {
    const result = redactRecord(data, policy, { canSeePlaintext: () => true });
    expect(result['owner']).toEqual({ name: '测试-孙七', phone: '13900000010' });
    expect(result['items']).toEqual([{ amount: 300, contact: '13900000011' }]);
    expect(result['total']).toBe(300);
  });

  it('无权限的角色看到脱敏值', () => {
    const result = redactRecord(data, policy, { canSeePlaintext: () => false });
    expect(result['owner']).toEqual({ name: '测****', phone: '139****0010' });
    expect(result['items']).toEqual([{ amount: '***', contact: '139****0011' }]);
    expect(result['total']).toBe('***');
  });

  it('两次调用互不影响，入参未被改动', () => {
    const snapshot = JSON.parse(JSON.stringify(data)) as unknown;
    redactRecord(data, policy, { canSeePlaintext: () => false });
    redactRecord(data, policy, { canSeePlaintext: () => true });
    expect(data).toEqual(snapshot);
  });
});
