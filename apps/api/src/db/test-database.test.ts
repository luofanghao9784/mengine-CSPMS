/**
 * 测试库隔离的纯逻辑用例（F-13）：不需要真实数据库，在现有 `test` job 里真实执行。
 */

import { describe, expect, it } from 'vitest';

import {
  RUN_SCHEMA_PREFIX,
  createRunSchemaName,
  resolveTestDatabase,
  withSchema,
} from './test-database.ts';
import { TEST_DATABASE_SUFFIX, parseDatabaseUrl } from './target.ts';

// 编造的连接串，主机与端口固定 127.0.0.1:55432，口令为「测试-」开头的假值。
const FAKE_PASSWORD = '测试-假数据库口令';
const TEST_URL = `postgresql://测试_migrator:${FAKE_PASSWORD}@127.0.0.1:55432/mengine_test`;
const NON_TEST_URL = `postgresql://测试_migrator:${FAKE_PASSWORD}@127.0.0.1:55432/mengine`;

describe('createRunSchemaName', () => {
  it('以 test_ 开头，只含小写字母与数字', () => {
    const schema = createRunSchemaName();

    expect(schema.startsWith(RUN_SCHEMA_PREFIX)).toBe(true);
    expect(schema).toMatch(/^test_[0-9a-f]+$/u);
  });

  it('两次生成的名字不同，两组并发运行不会撞在一起', () => {
    const names = new Set(Array.from({ length: 200 }, () => createRunSchemaName()));

    expect(names.size).toBe(200);
  });
});

describe('withSchema', () => {
  it('把 schema 写进连接串的查询参数', () => {
    const url = withSchema(TEST_URL, 'test_abc123');

    expect(new URL(url).searchParams.get('schema')).toBe('test_abc123');
  });

  it('已有 schema 参数时覆盖，避免两次运行共用同一个 schema', () => {
    const url = withSchema(`${TEST_URL}?schema=public`, 'test_abc123');

    expect(new URL(url).searchParams.get('schema')).toBe('test_abc123');
  });

  it('schema 名含非法字符时拒绝，不把外部输入拼进连接串', () => {
    expect(() => withSchema(TEST_URL, 'public"; DROP SCHEMA x; --')).toThrow();
    expect(() => withSchema(TEST_URL, 'Test_Abc')).toThrow();
  });
});

describe('resolveTestDatabase', () => {
  it('没有连接串时给出跳过原因，且原因里写明跳过', () => {
    const decision = resolveTestDatabase({}, 'test_fixed');

    expect(decision.config).toBeNull();
    expect(decision.reason).toContain('跳过');
    expect(decision.reason).toContain('TEST_DATABASE_URL');
  });

  it('库名不以 _test 结尾时拒绝启用，原因里点名库名', () => {
    const decision = resolveTestDatabase({ DATABASE_URL: NON_TEST_URL }, 'test_fixed');

    expect(decision.config).toBeNull();
    expect(decision.reason).toContain('mengine');
    expect(decision.reason).toContain(TEST_DATABASE_SUFFIX);
  });

  it('连接串不合法时拒绝启用，且不回显串内容', () => {
    const decision = resolveTestDatabase({ DATABASE_URL: `测试-坏串-${FAKE_PASSWORD}` }, 'test_fixed');

    expect(decision.config).toBeNull();
    expect(decision.reason).not.toContain(FAKE_PASSWORD);
  });

  it('测试库被接受，并使用传入的 schema', () => {
    const decision = resolveTestDatabase({ DATABASE_URL: TEST_URL }, 'test_fixed');

    expect(decision.config?.schema).toBe('test_fixed');
    expect(decision.config?.target.database).toBe('mengine_test');
    expect(decision.config?.migrationUrl).toBe(TEST_URL);
    expect(decision.config?.appUrl).toBeNull();
    expect(decision.reason).toBe('');
  });

  it('MIGRATION_DATABASE_URL 优先于 DATABASE_URL（迁移角色与应用角色分离）', () => {
    const migrationUrl = `postgresql://测试_migrator:${FAKE_PASSWORD}@127.0.0.1:55432/mengine_test`;
    const appUrl = `postgresql://测试_app:${FAKE_PASSWORD}@127.0.0.1:55432/mengine_test`;

    const decision = resolveTestDatabase(
      { DATABASE_URL: appUrl, MIGRATION_DATABASE_URL: migrationUrl, APP_DATABASE_URL: appUrl },
      'test_fixed',
    );

    expect(decision.config?.migrationUrl).toBe(migrationUrl);
    expect(decision.config?.appUrl).toBe(appUrl);
  });

  it('TEST_DATABASE_URL 优先级最高：.env 里的开发库连接串不会被测试用上', () => {
    const devUrl = `postgresql://测试_migrator:${FAKE_PASSWORD}@127.0.0.1:55432/mengine`;
    const testUrl = `postgresql://测试_migrator:${FAKE_PASSWORD}@127.0.0.1:55432/mengine_test`;

    const decision = resolveTestDatabase(
      { DATABASE_URL: devUrl, TEST_DATABASE_URL: testUrl },
      'test_fixed',
    );

    expect(decision.config?.migrationUrl).toBe(testUrl);
    expect(decision.config?.target.database).toBe('mengine_test');
  });

  it('只有 APP_DATABASE_URL 不算配置了测试库', () => {
    const decision = resolveTestDatabase({ APP_DATABASE_URL: TEST_URL }, 'test_fixed');

    expect(decision.config).toBeNull();
  });

  it('解析出的目标仍能按同一套规则判定是否为测试库', () => {
    const decision = resolveTestDatabase({ DATABASE_URL: TEST_URL }, 'test_fixed');
    const target = parseDatabaseUrl(decision.config?.migrationUrl ?? '');

    expect(target.isTestDatabase).toBe(true);
  });
});
