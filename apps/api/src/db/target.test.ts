import { describe, expect, it } from 'vitest';

import {
  DatabaseUrlError,
  TEST_DATABASE_SUFFIX,
  assertIdentifier,
  assertProductionDatabaseUrlWithoutSchema,
  describeResetRefusal,
  describeTarget,
  isTestDatabaseName,
  parseDatabaseUrl,
  splitSchemaFromDatabaseUrl,
} from './target.ts';

// 所有连接串都是编造的，主机固定 127.0.0.1、端口 55432、口令为「测试-」开头的假值。
const FAKE_PASSWORD = '测试-假数据库口令';
const TEST_URL = `postgresql://测试_migrator:${FAKE_PASSWORD}@127.0.0.1:55432/mengine_test`;
const DEV_URL = `postgresql://测试_migrator:${FAKE_PASSWORD}@127.0.0.1:55432/mengine`;

describe('parseDatabaseUrl', () => {
  it('解析出库名、主机与端口，并识别测试库', () => {
    const target = parseDatabaseUrl(TEST_URL);

    expect(target.database).toBe('mengine_test');
    expect(target.host).toBe('127.0.0.1');
    expect(target.port).toBe('55432');
    expect(target.isTestDatabase).toBe(true);
  });

  it('保留连接串原文，供建立连接使用', () => {
    expect(parseDatabaseUrl(TEST_URL).url).toBe(TEST_URL);
  });

  it('未提供端口时按 PostgreSQL 默认端口 5432', () => {
    const target = parseDatabaseUrl(`postgresql://测试_migrator:${FAKE_PASSWORD}@127.0.0.1/mengine_test`);

    expect(target.port).toBe('5432');
  });

  it('库名非测试库时 isTestDatabase 为 false', () => {
    expect(parseDatabaseUrl(DEV_URL).isTestDatabase).toBe(false);
  });

  it('未设置时抛错，错误信息不含连接串', () => {
    expect(() => parseDatabaseUrl(undefined)).toThrow(DatabaseUrlError);
    expect(() => parseDatabaseUrl('   ')).toThrow(DatabaseUrlError);

    const error = catchError(() => parseDatabaseUrl(undefined));
    expect(error.message).toContain('DATABASE_URL');
    expect(error.message).not.toContain(FAKE_PASSWORD);
  });

  it('不是合法 URL 时抛错，且不回显原文', () => {
    const error = catchError(() => parseDatabaseUrl(`测试-不是连接串-${FAKE_PASSWORD}`));

    expect(error).toBeInstanceOf(DatabaseUrlError);
    expect(error.message).not.toContain(FAKE_PASSWORD);
    expect(error.message).not.toContain('测试-不是连接串');
  });

  it('协议不是 postgresql 时拒绝，且不回显原文', () => {
    const error = catchError(() =>
      parseDatabaseUrl(`mysql://测试_migrator:${FAKE_PASSWORD}@127.0.0.1:3306/mengine_test`),
    );

    expect(error).toBeInstanceOf(DatabaseUrlError);
    expect(error.message).toContain('mysql:');
    expect(error.message).not.toContain(FAKE_PASSWORD);
  });

  it('缺少库名时拒绝', () => {
    const error = catchError(() => parseDatabaseUrl(`postgresql://测试_migrator:${FAKE_PASSWORD}@127.0.0.1:55432/`));

    expect(error.message).toContain('库名');
    expect(error.message).not.toContain(FAKE_PASSWORD);
  });

  it('postgres:// 简写同样接受', () => {
    const target = parseDatabaseUrl(`postgres://测试_migrator:${FAKE_PASSWORD}@127.0.0.1:55432/mengine_test`);

    expect(target.isTestDatabase).toBe(true);
  });
});

describe('isTestDatabaseName', () => {
  it('以 _test 结尾且前缀非空的库名算测试库', () => {
    expect(isTestDatabaseName('mengine_test')).toBe(true);
    expect(isTestDatabaseName(`a${TEST_DATABASE_SUFFIX}`)).toBe(true);
  });

  it('只有后缀本身、或后缀出现在中间时都不算', () => {
    expect(isTestDatabaseName(TEST_DATABASE_SUFFIX)).toBe(false);
    expect(isTestDatabaseName('mengine_test_backup')).toBe(false);
    expect(isTestDatabaseName('mengine')).toBe(false);
    expect(isTestDatabaseName('mengine_test ')).toBe(false);
  });
});

describe('describeResetRefusal', () => {
  it('测试库放行，返回 null', () => {
    expect(describeResetRefusal(parseDatabaseUrl(TEST_URL))).toBeNull();
  });

  it('非测试库拒绝，原因里点名库名与后缀约定', () => {
    const reason = describeResetRefusal(parseDatabaseUrl(DEV_URL));

    expect(reason).not.toBeNull();
    expect(reason).toContain('mengine');
    expect(reason).toContain(TEST_DATABASE_SUFFIX);
    expect(reason).not.toContain(FAKE_PASSWORD);
  });

  it('名为 production 的库同样被拒绝（不靠 APP_ENV 判断）', () => {
    const reason = describeResetRefusal(
      parseDatabaseUrl(`postgresql://测试_migrator:${FAKE_PASSWORD}@127.0.0.1:55432/production`),
    );

    expect(reason).toContain('production');
  });

  it('名字里带 test 但不以 _test 结尾仍然拒绝', () => {
    const reason = describeResetRefusal(
      parseDatabaseUrl(`postgresql://测试_migrator:${FAKE_PASSWORD}@127.0.0.1:55432/mengine_test_backup`),
    );

    expect(reason).not.toBeNull();
  });
});

describe('describeTarget', () => {
  it('只含主机、端口与库名，不含凭据', () => {
    const description = describeTarget(parseDatabaseUrl(TEST_URL));

    expect(description).toBe('127.0.0.1:55432/mengine_test');
    expect(description).not.toContain(FAKE_PASSWORD);
    expect(description).not.toContain('测试_migrator');
  });
});

describe('assertIdentifier', () => {
  it('合法标识符原样返回', () => {
    expect(assertIdentifier('public', 'schema 名')).toBe('public');
    expect(assertIdentifier('test_1a2b', 'schema 名')).toBe('test_1a2b');
  });

  it('含引号、分号、空白或数字开头时抛错', () => {
    for (const bad of ['public"; DROP SCHEMA x; --', '1abc', 'a b', '', 'a-b']) {
      expect(() => assertIdentifier(bad, 'schema 名')).toThrow();
    }
  });
});

describe('splitSchemaFromDatabaseUrl', () => {
  it('剥离 schema 查询参数并供 search_path 使用', () => {
    const withSchema = `${TEST_URL}?schema=test_ab12`;
    const split = splitSchemaFromDatabaseUrl(withSchema);

    expect(split.searchPath).toBe('test_ab12');
    expect(new URL(split.connectionString).searchParams.get('schema')).toBeNull();
    expect(new URL(split.connectionString).pathname).toBe('/mengine_test');
  });

  it('无 schema 参数时 searchPath 为 null', () => {
    expect(splitSchemaFromDatabaseUrl(TEST_URL).searchPath).toBeNull();
  });
});

describe('assertProductionDatabaseUrlWithoutSchema', () => {
  it('生产环境拒绝带 schema 的连接串', () => {
    expect(() =>
      assertProductionDatabaseUrlWithoutSchema(`${TEST_URL}?schema=public`, 'production'),
    ).toThrow(DatabaseUrlError);
  });

  it('非生产环境允许 schema 参数', () => {
    expect(() =>
      assertProductionDatabaseUrlWithoutSchema(`${TEST_URL}?schema=test_ab12`, 'test'),
    ).not.toThrow();
  });
});

function catchError(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  throw new Error('预期抛出异常，但没有抛');
}
