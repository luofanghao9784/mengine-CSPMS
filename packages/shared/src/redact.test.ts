import { describe, expect, it } from 'vitest';

import {
  FULL_MASK_POLICY,
  FULL_MASK_TEXT,
  ID_CARD_POLICY,
  NAME_POLICY,
  PHONE_POLICY,
  redact,
  redactForLog,
  redactIdCard,
  redactName,
  redactPhone,
  redactRecord,
} from './redact.js';

const PHONE = '13800000000';
const ID_CARD = '110101199003071234';
const MASKED_PHONE = '138****0000';
const MASKED_ID_CARD = '************071234';
const MASKED_NAME = '张*';

const BUILT_IN = [
  {
    name: '手机号保留前 3 位与后 4 位',
    fn: redactPhone,
    normal: PHONE,
    masked: MASKED_PHONE,
    short: '1380000',
  },
  { name: '姓名只保留姓', fn: redactName, normal: '张三', masked: MASKED_NAME, short: '张' },
  {
    name: '身份证号只保留后 6 位',
    fn: redactIdCard,
    normal: ID_CARD,
    masked: MASKED_ID_CARD,
    short: '123456',
  },
] as const;

describe('redact：内置策略', () => {
  describe.each(BUILT_IN)('$name', ({ fn, normal, masked, short }) => {
    it('正常值按策略遮罩', () => {
      expect(fn(normal)).toBe(masked);
    });

    it('极短值整体遮罩，一个字符都不保留', () => {
      expect(fn(short)).toBe('*'.repeat(short.length));
    });

    it('空串返回空串', () => {
      expect(fn('')).toBe('');
    });

    it('null 与 undefined 原样返回', () => {
      expect(fn(null)).toBeNull();
      expect(fn(undefined)).toBeUndefined();
    });

    it('布尔、对象、数组、symbol 抛 TypeError', () => {
      expect(() => fn(true)).toThrow(TypeError);
      expect(() => fn({ value: normal })).toThrow(TypeError);
      expect(() => fn([normal])).toThrow(TypeError);
      expect(() => fn(Symbol('value'))).toThrow(TypeError);
    });
  });
});

describe('redact：自定义策略', () => {
  it('数字与 bigint 先转成十进制文本再遮罩', () => {
    expect(redact(13800000000, PHONE_POLICY)).toBe(MASKED_PHONE);
    expect(redact(13800000000n, PHONE_POLICY)).toBe(MASKED_PHONE);
  });

  it('空值、null 与 undefined 原样返回', () => {
    expect(redact('', PHONE_POLICY)).toBe('');
    expect(redact(null, PHONE_POLICY)).toBeNull();
    expect(redact(undefined, PHONE_POLICY)).toBeUndefined();
  });

  it.each([['布尔', true], ['对象', { a: 1 }], ['数组', ['13800000000']], ['函数', () => 1]])(
    '非字符串输入（%s）抛 TypeError',
    (_label, value) => {
      expect(() => redact(value, PHONE_POLICY)).toThrow(TypeError);
    },
  );

  it('按自定义保留位数与遮罩字符遮罩', () => {
    expect(redact('ABCDEFGH', { kind: 'keep-ends', keepStart: 2, keepEnd: 2 })).toBe('AB****GH');
    expect(
      redact('ABCDEFGH', { kind: 'keep-ends', keepStart: 1, keepEnd: 1, maskChar: '#' }),
    ).toBe('A######H');
  });

  it('只保留头部时不留尾巴', () => {
    expect(redact('ABCDE', { kind: 'keep-ends', keepStart: 2, keepEnd: 0 })).toBe('AB***');
  });

  it('整体遮罩使用默认或自定义文案，空串仍是空串', () => {
    expect(redact('任意值', FULL_MASK_POLICY)).toBe(FULL_MASK_TEXT);
    expect(redact('任意值', { kind: 'full', mask: '[已隐藏]' })).toBe('[已隐藏]');
    expect(redact('', FULL_MASK_POLICY)).toBe('');
  });

  it('null 与 undefined 原样返回', () => {
    expect(redact(null, FULL_MASK_POLICY)).toBeNull();
    expect(redact(undefined, NAME_POLICY)).toBeUndefined();
  });

  it.each([
    ['keepStart 不是整数', { kind: 'keep-ends', keepStart: 1.5, keepEnd: 1 }],
    ['keepStart 为负数', { kind: 'keep-ends', keepStart: -1, keepEnd: 1 }],
    ['keepEnd 不是整数', { kind: 'keep-ends', keepStart: 1, keepEnd: 2.5 }],
    ['keepEnd 为负数', { kind: 'keep-ends', keepStart: 1, keepEnd: -2 }],
    ['maskChar 为空串', { kind: 'keep-ends', keepStart: 1, keepEnd: 1, maskChar: '' }],
    ['maskChar 多于一个字符', { kind: 'keep-ends', keepStart: 1, keepEnd: 1, maskChar: '**' }],
    ['整体遮罩文案为空', { kind: 'full', mask: '' }],
  ] as const)('策略参数非法（%s）时抛 RangeError', (_label, policy) => {
    expect(() => redact('ABCDEF', policy)).toThrow(RangeError);
  });
});

describe('redactRecord：按字段路径脱敏记录', () => {
  const policy = {
    'owner.name': NAME_POLICY,
    'owner.phone': PHONE_POLICY,
    'owner.idCard': ID_CARD_POLICY,
    'items[].contact': {
      policy: PHONE_POLICY,
      summaryPaths: ['total', 'items[].amount'],
    },
  } as const;

  const buildRecord = () => ({
    orderNo: 'T-001',
    total: 1200,
    owner: {
      name: '测试-王五',
      phone: '13900000001',
      idCard: '110101199003071234',
      note: '测试-备注',
    },
    items: [
      { amount: 700, contact: '13900000002' },
      { amount: 500, contact: '13900000003' },
    ],
  });

  const ALL_PATHS = [
    'total',
    'owner.name',
    'owner.phone',
    'owner.idCard',
    'owner.note',
    'items.0.amount',
    'items.0.contact',
    'items.1.amount',
    'items.1.contact',
  ];

  const visibleOnly = (paths: readonly string[]) => {
    const allowed = new Set(paths);
    return { canSeePlaintext: (fieldPath: string) => allowed.has(fieldPath) };
  };

  it('无权限时嵌套字段、数组明细与汇总字段都脱敏，未声明字段原样保留', () => {
    const result = redactRecord(buildRecord(), policy);

    expect(result['owner']).toEqual({
      name: '测****',
      phone: '139****0001',
      idCard: MASKED_ID_CARD,
      note: '测试-备注',
    });
    expect(result['items']).toEqual([
      { amount: FULL_MASK_TEXT, contact: '139****0002' },
      { amount: FULL_MASK_TEXT, contact: '139****0003' },
    ]);
    expect(result['total']).toBe(FULL_MASK_TEXT);
    expect(result['orderNo']).toBe('T-001');
  });

  it('有权限时同一份数据拿到全部明文', () => {
    const source = buildRecord();
    const result = redactRecord(source, policy, visibleOnly(ALL_PATHS));
    expect(result).toEqual(source);
  });

  it('明细被遮住时，即使汇总字段本身放行也整体脱敏（避免用合计反推明细）', () => {
    const result = redactRecord(
      buildRecord(),
      policy,
      visibleOnly(['total', 'items.0.amount', 'items.1.amount']),
    );

    expect(result['total']).toBe(FULL_MASK_TEXT);
    expect(result['items']).toEqual([
      { amount: FULL_MASK_TEXT, contact: '139****0002' },
      { amount: FULL_MASK_TEXT, contact: '139****0003' },
    ]);
  });

  it('明细全部放行后汇总字段返回明文', () => {
    const result = redactRecord(
      buildRecord(),
      policy,
      visibleOnly(['total', 'items.0.amount', 'items.0.contact', 'items.1.amount', 'items.1.contact']),
    );
    expect(result['total']).toBe(1200);
  });

  it('未声明任何策略时原样保留', () => {
    expect(redactRecord({ orderNo: 'T-001', remark: '测试-说明' }, {})).toEqual({
      orderNo: 'T-001',
      remark: '测试-说明',
    });
  });

  it('不修改入参，嵌套对象与数组都是新引用', () => {
    const source = buildRecord();
    const result = redactRecord(source, policy);

    expect(source).toEqual(buildRecord());
    expect(result).not.toBe(source);
    expect(result['owner']).not.toBe(source.owner);
    expect(result['items']).not.toBe(source.items);
  });

  it('命中的 null 与 undefined 原样保留，Date 按叶子处理且复制', () => {
    expect(
      redactRecord({ owner: { phone: null, name: undefined } }, { 'owner.phone': PHONE_POLICY, 'owner.name': NAME_POLICY }),
    ).toEqual({ owner: { phone: null, name: undefined } });

    const createdAt = new Date('2026-01-02T03:04:05.000Z');
    expect(redactRecord({ meta: { createdAt } }, { 'meta.createdAt': FULL_MASK_POLICY })).toEqual({
      meta: { createdAt: FULL_MASK_TEXT },
    });
    const kept = redactRecord({ meta: { createdAt } }, {})['meta'] as { createdAt: Date };
    expect(kept.createdAt).not.toBe(createdAt);
    expect(kept.createdAt.getTime()).toBe(createdAt.getTime());
  });

  it('命中的值类型无法脱敏时抛 TypeError', () => {
    expect(() => redactRecord({ owner: { phone: true } }, { 'owner.phone': PHONE_POLICY })).toThrow(
      TypeError,
    );
  });

  it('整体遮罩策略下布尔值也替换成遮罩文案', () => {
    expect(
      redactRecord({ flag: true, custom: false }, { flag: FULL_MASK_POLICY, custom: { kind: 'full', mask: '[已隐藏]' } }),
    ).toEqual({ flag: FULL_MASK_TEXT, custom: '[已隐藏]' });
  });

  it('保留型策略下数字与 bigint 整体替换成 ***', () => {
    const record: Record<string, unknown> = { phone: 13800000000, idCard: 110101199003071234n };
    expect(redactRecord(record, { phone: PHONE_POLICY, idCard: ID_CARD_POLICY })).toEqual({
      phone: FULL_MASK_TEXT,
      idCard: FULL_MASK_TEXT,
    });
  });

  it('支持任意深度通配、显式下标与数组通配路径', () => {
    expect(redactRecord({ a: { b: { contact: '13900000004' } }, contact: '13900000005' }, { '**.contact': PHONE_POLICY })).toEqual({
      a: { b: { contact: '139****0004' } },
      contact: '139****0005',
    });
    expect(
      redactRecord({ items: [{ contact: '13900000006' }, { contact: '13900000007' }] }, { 'items.0.contact': PHONE_POLICY }),
    ).toEqual({ items: [{ contact: '139****0006' }, { contact: '13900000007' }] });
    expect(
      redactRecord({ items: [{ contact: '13900000008' }] }, { 'items.*.contact': PHONE_POLICY }),
    ).toEqual({ items: [{ contact: '139****0008' }] });
  });

  it('路径不匹配时字段保持原样', () => {
    expect(redactRecord({ a: { b: { contact: '13900000009' } } }, { 'a.**.missing': PHONE_POLICY })).toEqual({
      a: { b: { contact: '13900000009' } },
    });
    expect(redactRecord({ items: [{ contact: '13900000012' }] }, { 'items.5.contact': PHONE_POLICY })).toEqual({
      items: [{ contact: '13900000012' }],
    });
  });

  it.each([[''], ['a..b'], ['[]']])('字段路径「%s」不合法时抛 RangeError', (fieldPath) => {
    expect(() => redactRecord({ a: 1 }, { [fieldPath]: PHONE_POLICY })).toThrow(RangeError);
  });

  it('循环引用抛 RangeError', () => {
    const looped: Record<string, unknown> = { name: '测试-循环' };
    looped['self'] = looped;
    expect(() => redactRecord(looped, {})).toThrow(RangeError);

    const inner: Record<string, unknown> = { name: '测试-深层循环' };
    const holder: Record<string, unknown> = { inner };
    inner['back'] = holder;
    expect(() => redactRecord(holder, {})).toThrow(RangeError);
  });
});

describe('redactRecord：规则命中容器时整体脱敏（失败即脱敏）', () => {
  const summaryRule = { policy: PHONE_POLICY, summaryPaths: ['total'] };

  describe('对象容器：同一份数据按权限两个方向', () => {
    const record = {
      contact: { name: '测试-容器', phone: '13900000020' },
      total: 900,
    };
    const policy = { contact: summaryRule };

    it('无权限时容器整体替换成 ***，内部字段一个都不泄露，汇总字段同时遮罩', () => {
      const result = redactRecord(record, policy);

      expect(result['contact']).toBe(FULL_MASK_TEXT);
      expect(result['total']).toBe(FULL_MASK_TEXT);
    });

    it('有权限时容器原样返回，汇总字段保持明文', () => {
      const result = redactRecord(record, policy, { canSeePlaintext: () => true });

      expect(result['contact']).toEqual({ name: '测试-容器', phone: '13900000020' });
      expect(result['total']).toBe(900);
    });
  });

  describe('数组容器：同一份数据按权限两个方向', () => {
    const record = {
      history: [{ contact: '13900000021' }, { contact: '13900000022' }],
      total: 900,
    };
    const policy = { history: summaryRule };

    it('无权限时数组整体替换成 ***，数组长度与元素都不泄露，汇总字段同时遮罩', () => {
      const result = redactRecord(record, policy);

      expect(result['history']).toBe(FULL_MASK_TEXT);
      expect(result['total']).toBe(FULL_MASK_TEXT);
    });

    it('有权限时数组原样返回，汇总字段保持明文', () => {
      const result = redactRecord(record, policy, { canSeePlaintext: () => true });

      expect(result['history']).toEqual([{ contact: '13900000021' }, { contact: '13900000022' }]);
      expect(result['total']).toBe(900);
    });
  });

  it('容器命中规则时不再递归，内部的子字段规则不会把容器拆开', () => {
    // 同时声明容器规则与更深一层的规则：容器不可见时整体遮蔽，深层规则无从泄露。
    const result = redactRecord(
      { contact: { phone: '13900000023' }, total: 900 },
      { contact: summaryRule, 'contact.phone': PHONE_POLICY },
    );

    expect(result['contact']).toBe(FULL_MASK_TEXT);
    expect(result['total']).toBe(FULL_MASK_TEXT);
  });

  it('容器可见但内部明细不可见时，内部按明细规则脱敏且汇总仍遮罩', () => {
    const visible = new Set(['contact', 'total']);
    const result = redactRecord(
      { contact: { phone: '13900000024' }, total: 900 },
      { 'contact.phone': { policy: PHONE_POLICY, summaryPaths: ['total'] } },
      { canSeePlaintext: (fieldPath) => visible.has(fieldPath) },
    );

    expect(result['contact']).toEqual({ phone: '139****0024' });
    expect(result['total']).toBe(FULL_MASK_TEXT);
  });

  it('容器可见时返回深拷贝，不与入参共享引用', () => {
    const contact = { name: '测试-容器', phone: '13900000025' };
    const record: Record<string, unknown> = { contact };
    const result = redactRecord(record, { contact: PHONE_POLICY }, { canSeePlaintext: () => true });

    expect(result['contact']).toEqual(contact);
    expect(result['contact']).not.toBe(contact);
  });
});

describe('redactForLog：日志脱敏', () => {
  it('递归替换敏感键，非敏感键保持不变', () => {
    const result = redactForLog({
      requestId: 'test-req-1',
      password: 'p@ssw0rd',
      user: { token: 'tok', name: '测试-赵六', nested: { Authorization: 'Bearer test' } },
      list: [{ secret: 's1', ok: 1 }],
    });

    expect(result).toEqual({
      requestId: 'test-req-1',
      password: FULL_MASK_TEXT,
      user: { token: FULL_MASK_TEXT, name: '测试-赵六', nested: { Authorization: FULL_MASK_TEXT } },
      list: [{ secret: FULL_MASK_TEXT, ok: 1 }],
    });
  });

  it('不修改入参', () => {
    const source = { password: 'p@ssw0rd', keep: 'ok' };
    redactForLog(source);
    expect(source.password).toBe('p@ssw0rd');
  });

  it('标量与 null 原样返回，Date 复制一份', () => {
    expect(redactForLog('text')).toBe('text');
    expect(redactForLog(7)).toBe(7);
    expect(redactForLog(null)).toBeNull();
    expect(redactForLog(undefined)).toBeUndefined();

    const date = new Date('2026-02-03T00:00:00.000Z');
    const copied = redactForLog(date);
    expect(copied).not.toBe(date);
    expect((copied as Date).getTime()).toBe(date.getTime());
  });

  it('不支持的对象替换成说明文本', () => {
    expect(redactForLog(new Map([['k', 'v']]))).toBe('[未支持的对象：Map]');
  });

  it('循环引用替换成标记，不死循环', () => {
    const looped: Record<string, unknown> = { name: '测试-循环' };
    looped['self'] = looped;
    expect(redactForLog(looped)).toEqual({ name: '测试-循环', self: '[循环引用]' });

    const list: unknown[] = ['测试-数组'];
    list.push(list);
    expect(redactForLog(list)).toEqual(['测试-数组', '[循环引用]']);
  });
});
