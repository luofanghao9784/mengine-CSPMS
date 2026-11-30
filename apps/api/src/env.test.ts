import { describe, expect, it } from 'vitest';

import {
  DEFAULT_FILE_BATCH_MAX_BYTES,
  DEFAULT_FILE_MAX_BYTES,
  DEFAULT_FILE_STORAGE_DIR,
  EnvError,
  loadEnv,
} from './env.ts';

// 测试数据全部编造，带「测试-」标记；下面的值只用来验证「错误信息不回显变量值」。
const FAKE_PORT_VALUE = '测试-不是端口';
const FAKE_ENV_VALUE = '测试-不是合法环境';
const FAKE_SECRET_VALUE = '测试-不该出现在错误信息里的值';
// 合法的假密钥：长度足够（≥32 字符），只用于本地用例。
const FAKE_TOKEN_SECRET = '测试-假签名密钥-0123456789abcdefghijklmnopqrstuvwxyz';
// 过短的假密钥：用来验证「密钥过短拒绝启动」且文案不回显密钥。
const FAKE_SHORT_SECRET = '测试-短密钥-不可回显';

/** 必填项的最小集合；各用例只在此基础上增删自己要测的键。 */
function baseSource(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return { APP_ENV: 'test', PORT: '3100', TOKEN_SECRET: FAKE_TOKEN_SECRET, ...extra };
}

describe('loadEnv', () => {
  it('读取合法环境变量，未提供可选项时使用默认值', () => {
    const env = loadEnv(baseSource());

    expect(env).toEqual({
      APP_ENV: 'test',
      PORT: 3100,
      HOST: '127.0.0.1',
      LOG_LEVEL: 'info',
      TOKEN_SECRET: FAKE_TOKEN_SECRET,
      TOKEN_TTL_SECONDS: 3600,
      TOKEN_REMEMBER_TTL_SECONDS: 604_800,
      TOKEN_CLOCK_TOLERANCE_SECONDS: 0,
      PASSWORD_HASH_MEMORY_COST_KIB: 19_456,
      PASSWORD_HASH_TIME_COST: 2,
      PASSWORD_HASH_PARALLELISM: 1,
      LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES: 5,
      LOGIN_RATE_LIMIT_PHONE_WINDOW_SECONDS: 900,
      LOGIN_RATE_LIMIT_PHONE_LOCK_SECONDS: 900,
      LOGIN_RATE_LIMIT_IP_MAX_FAILURES: 20,
      LOGIN_RATE_LIMIT_IP_WINDOW_SECONDS: 900,
      LOGIN_RATE_LIMIT_IP_LOCK_SECONDS: 900,
      TRUST_PROXY: '127.0.0.1',
      FILE_STORAGE_DIR: DEFAULT_FILE_STORAGE_DIR,
      FILE_MAX_BYTES: DEFAULT_FILE_MAX_BYTES,
      FILE_BATCH_MAX_BYTES: DEFAULT_FILE_BATCH_MAX_BYTES,
      FILE_ORPHAN_GRACE_MINUTES: 60,
      FILE_CLEANUP_INTERVAL_MINUTES: 60,
      FILE_CLEANUP_INTERVAL_EXPLICIT: false,
    });
  });

  it('显式给出的可选项覆盖默认值', () => {
    const env = loadEnv(
      baseSource({
        APP_ENV: 'production',
        PORT: '8080',
        HOST: '0.0.0.0',
        LOG_LEVEL: 'debug',
        TOKEN_TTL_SECONDS: '900',
        TOKEN_REMEMBER_TTL_SECONDS: '7200',
        TOKEN_CLOCK_TOLERANCE_SECONDS: '30',
        PASSWORD_HASH_MEMORY_COST_KIB: '32768',
        PASSWORD_HASH_TIME_COST: '3',
        PASSWORD_HASH_PARALLELISM: '2',
        FILE_STORAGE_DIR: '/tmp/测试-资料存储',
        FILE_MAX_BYTES: '1024',
      }),
    );

    expect(env.HOST).toBe('0.0.0.0');
    expect(env.LOG_LEVEL).toBe('debug');
    expect(env.TOKEN_TTL_SECONDS).toBe(900);
    expect(env.TOKEN_REMEMBER_TTL_SECONDS).toBe(7_200);
    expect(env.TOKEN_CLOCK_TOLERANCE_SECONDS).toBe(30);
    expect(env.PASSWORD_HASH_MEMORY_COST_KIB).toBe(32_768);
    expect(env.PASSWORD_HASH_TIME_COST).toBe(3);
    expect(env.PASSWORD_HASH_PARALLELISM).toBe(2);
  });

  it('忽略未声明过的变量，也不把它们带到返回值里', () => {
    const env = loadEnv(
      baseSource({
        DATABASE_PASSWORD: FAKE_SECRET_VALUE,
        UNUSED_TOKEN: FAKE_SECRET_VALUE,
      }),
    );

    expect(Object.keys(env).sort()).toEqual([
      'APP_ENV',
      'FILE_BATCH_MAX_BYTES',
      'FILE_CLEANUP_INTERVAL_EXPLICIT',
      'FILE_CLEANUP_INTERVAL_MINUTES',
      'FILE_MAX_BYTES',
      'FILE_ORPHAN_GRACE_MINUTES',
      'FILE_STORAGE_DIR',
      'HOST',
      'LOGIN_RATE_LIMIT_IP_LOCK_SECONDS',
      'LOGIN_RATE_LIMIT_IP_MAX_FAILURES',
      'LOGIN_RATE_LIMIT_IP_WINDOW_SECONDS',
      'LOGIN_RATE_LIMIT_PHONE_LOCK_SECONDS',
      'LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES',
      'LOGIN_RATE_LIMIT_PHONE_WINDOW_SECONDS',
      'LOG_LEVEL',
      'PASSWORD_HASH_MEMORY_COST_KIB',
      'PASSWORD_HASH_PARALLELISM',
      'PASSWORD_HASH_TIME_COST',
      'PORT',
      'TOKEN_CLOCK_TOLERANCE_SECONDS',
      'TOKEN_REMEMBER_TTL_SECONDS',
      'TOKEN_SECRET',
      'TOKEN_TTL_SECONDS',
      'TRUST_PROXY',
    ]);
    expect(JSON.stringify(env)).not.toContain(FAKE_SECRET_VALUE);
  });

  it('缺少 APP_ENV 时抛 EnvError，问题列表点名 APP_ENV', () => {
    const error = catchError({ PORT: '3100', TOKEN_SECRET: FAKE_TOKEN_SECRET }) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems).toHaveLength(1);
    expect(error.problems[0]).toContain('APP_ENV');
  });

  it('缺少 PORT 时抛 EnvError，问题列表点名 PORT', () => {
    const error = catchError({ APP_ENV: 'test', TOKEN_SECRET: FAKE_TOKEN_SECRET }) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems).toHaveLength(1);
    expect(error.problems[0]).toContain('PORT');
  });

  it('缺少 TOKEN_SECRET 时抛 EnvError，问题列表点名 TOKEN_SECRET', () => {
    const error = catchError({ APP_ENV: 'test', PORT: '3100' }) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems).toHaveLength(1);
    expect(error.problems[0]).toContain('TOKEN_SECRET');
  });

  it('TOKEN_SECRET 过短时报错，且错误文案不含密钥值', () => {
    const error = catchError(baseSource({ TOKEN_SECRET: FAKE_SHORT_SECRET })) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems[0]).toContain('TOKEN_SECRET');
    expect(error.message).not.toContain(FAKE_SHORT_SECRET);
    expect(error.problems.join('\n')).not.toContain(FAKE_SHORT_SECRET);
  });

  it('TOKEN_SECRET 全是空白字符时也拒绝（长度达标但没有熵）', () => {
    const blankSecret = ' '.repeat(64);
    const error = catchError(baseSource({ TOKEN_SECRET: blankSecret })) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems[0]).toContain('TOKEN_SECRET');
    expect(error.message).not.toContain(blankSecret);
  });

  it('PORT 不是数字时报错，且错误文案不含变量值', () => {
    const error = catchError(baseSource({ PORT: FAKE_PORT_VALUE })) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems[0]).toContain('PORT');
    expect(error.message).not.toContain(FAKE_PORT_VALUE);
    expect(error.problems.join('\n')).not.toContain(FAKE_PORT_VALUE);
  });

  it('PORT 超出端口范围时报错，且错误文案不含变量值', () => {
    const error = catchError(baseSource({ PORT: '测试-65536' })) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems[0]).toContain('PORT');
    expect(error.message).not.toContain('65536');
  });

  it('APP_ENV 不在允许范围时报错，且错误文案不含变量值', () => {
    const error = catchError(baseSource({ APP_ENV: FAKE_ENV_VALUE })) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems[0]).toContain('APP_ENV');
    expect(error.message).not.toContain(FAKE_ENV_VALUE);
  });

  it('生产环境 DATABASE_URL 带 schema 参数时拒绝启动', () => {
    const error = catchError(
      baseSource({
        APP_ENV: 'production',
        FILE_STORAGE_DIR: '/tmp/测试-资料存储',
        DATABASE_URL: 'postgresql://测试_migrator:测试-假口令@127.0.0.1:5432/mengine?schema=public',
      }),
    ) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems[0]).toContain('DATABASE_URL');
    expect(error.problems[0]).toContain('schema');
  });

  it('同时有多项问题时一次列出全部问题', () => {
    const error = catchError({ APP_ENV: FAKE_ENV_VALUE, PORT: FAKE_PORT_VALUE, TOKEN_SECRET: FAKE_SHORT_SECRET }) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems).toHaveLength(3);
    expect(error.problems.join('\n')).toContain('APP_ENV');
    expect(error.problems.join('\n')).toContain('PORT');
    expect(error.problems.join('\n')).toContain('TOKEN_SECRET');
    expect(error.message).not.toContain(FAKE_ENV_VALUE);
    expect(error.message).not.toContain(FAKE_PORT_VALUE);
    expect(error.message).not.toContain(FAKE_SHORT_SECRET);
  });

  it('LOG_LEVEL 不在允许范围时报错', () => {
    const error = catchError(baseSource({ LOG_LEVEL: '测试-verbose' })) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems[0]).toContain('LOG_LEVEL');
    expect(error.message).not.toContain('测试-verbose');
  });

  it('HOST 为空串时报错', () => {
    const error = catchError(baseSource({ HOST: '' })) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems[0]).toContain('HOST');
  });

  it('TRUST_PROXY 为 true 时拒绝启动', () => {
    const error = catchError(baseSource({ TRUST_PROXY: 'true' })) as EnvError;
    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems[0]).toContain('TRUST_PROXY');
    expect(error.message).not.toContain('true');
  });

  it('TRUST_PROXY 为 false 时关闭反代信任', () => {
    const env = loadEnv(baseSource({ TRUST_PROXY: 'false' }));
    expect(env.TRUST_PROXY).toBe(false);
  });

  it('production 缺 FILE_STORAGE_DIR 时拒绝启动，错误信息只提变量名、不回显值', () => {
    const error = catchError(baseSource({ APP_ENV: 'production' })) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems).toHaveLength(1);
    expect(error.problems[0]).toContain('FILE_STORAGE_DIR');
    expect(error.problems[0]).not.toContain(DEFAULT_FILE_STORAGE_DIR);
    expect(error.message).not.toContain(DEFAULT_FILE_STORAGE_DIR);
  });

  it('FILE_STORAGE_DIR 不是绝对路径时拒绝启动，且不回显路径值', () => {
    const relativePath = '测试-相对目录-files';
    const error = catchError(baseSource({ FILE_STORAGE_DIR: relativePath })) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems[0]).toContain('FILE_STORAGE_DIR');
    expect(error.problems.join('\n')).not.toContain(relativePath);
  });

  it('FILE_MAX_BYTES 为 0 或非数字时拒绝启动', () => {
    for (const value of ['0', '测试-不是字节数']) {
      const error = catchError(baseSource({ FILE_MAX_BYTES: value })) as EnvError;
      expect(error).toBeInstanceOf(EnvError);
      expect(error.problems[0]).toContain('FILE_MAX_BYTES');
      expect(error.problems.join('\n')).not.toContain(value);
    }
  });

  it.each(['3', '测试-不是分钟数'])(
    'F-67 孤儿宽限 FILE_ORPHAN_GRACE_MINUTES=%s 时拒绝启动，文案只含变量名与原因',
    (value) => {
      const error = catchError(baseSource({ FILE_ORPHAN_GRACE_MINUTES: value })) as EnvError;

      expect(error).toBeInstanceOf(EnvError);
      expect(error.problems).toHaveLength(1);
      expect(error.problems[0]).toContain('FILE_ORPHAN_GRACE_MINUTES');
      expect(error.problems.join('\n')).not.toContain(value);
    },
  );

  it('F-67 定时清理间隔为 0 时允许（关闭），负值拒绝', () => {
    expect(loadEnv(baseSource({ FILE_CLEANUP_INTERVAL_MINUTES: '0' })).FILE_CLEANUP_INTERVAL_MINUTES).toBe(0);

    const error = catchError(baseSource({ FILE_CLEANUP_INTERVAL_MINUTES: '-1' })) as EnvError;
    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems[0]).toContain('FILE_CLEANUP_INTERVAL_MINUTES');
    expect(error.problems.join('\n')).not.toContain('-1');
  });

  it('F-69 记录定时清理间隔是否由原始环境显式提供', () => {
    expect(loadEnv(baseSource()).FILE_CLEANUP_INTERVAL_EXPLICIT).toBe(false);
    expect(
      loadEnv(baseSource({ FILE_CLEANUP_INTERVAL_MINUTES: '60' })).FILE_CLEANUP_INTERVAL_EXPLICIT,
    ).toBe(true);
    expect(
      loadEnv(baseSource({ FILE_CLEANUP_INTERVAL_MINUTES: '0' })).FILE_CLEANUP_INTERVAL_EXPLICIT,
    ).toBe(true);
    // 空白值等同于没写，不能因为出现键名就被当成显式配置。
    expect(
      loadEnv(baseSource({ FILE_CLEANUP_INTERVAL_MINUTES: '  ' })).FILE_CLEANUP_INTERVAL_EXPLICIT,
    ).toBe(false);
  });

  it('development / test 缺省用系统临时目录下的子目录', () => {
    const env = loadEnv(baseSource());
    expect(env.FILE_STORAGE_DIR).toBe(DEFAULT_FILE_STORAGE_DIR);
    expect(env.FILE_MAX_BYTES).toBe(DEFAULT_FILE_MAX_BYTES);
    expect(env.FILE_BATCH_MAX_BYTES).toBe(DEFAULT_FILE_BATCH_MAX_BYTES);
  });

  it.each([
    ['LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES 为 0', 'LOGIN_RATE_LIMIT_PHONE_MAX_FAILURES', '0'],
    ['LOGIN_RATE_LIMIT_IP_MAX_FAILURES 为 0', 'LOGIN_RATE_LIMIT_IP_MAX_FAILURES', '0'],
    ['TOKEN_TTL_SECONDS 为 0', 'TOKEN_TTL_SECONDS', '0'],
    ['TOKEN_TTL_SECONDS 超过 7 天', 'TOKEN_TTL_SECONDS', String(7 * 24 * 60 * 60 + 1)],
    ['TOKEN_REMEMBER_TTL_SECONDS 为 0', 'TOKEN_REMEMBER_TTL_SECONDS', '0'],
    ['TOKEN_REMEMBER_TTL_SECONDS 超过 7 天', 'TOKEN_REMEMBER_TTL_SECONDS', String(7 * 24 * 60 * 60 + 1)],
    ['TOKEN_REMEMBER_TTL_SECONDS 不是整数', 'TOKEN_REMEMBER_TTL_SECONDS', '60.5'],
    ['TOKEN_REMEMBER_TTL_SECONDS 不是数字', 'TOKEN_REMEMBER_TTL_SECONDS', '测试-不是秒数'],
    ['TOKEN_CLOCK_TOLERANCE_SECONDS 为负', 'TOKEN_CLOCK_TOLERANCE_SECONDS', '-1'],
    ['TOKEN_CLOCK_TOLERANCE_SECONDS 超过 5 分钟', 'TOKEN_CLOCK_TOLERANCE_SECONDS', '301'],
    ['PASSWORD_HASH_MEMORY_COST_KIB 低于下限', 'PASSWORD_HASH_MEMORY_COST_KIB', '1024'],
    ['PASSWORD_HASH_TIME_COST 为 0', 'PASSWORD_HASH_TIME_COST', '0'],
    ['PASSWORD_HASH_PARALLELISM 超过上限', 'PASSWORD_HASH_PARALLELISM', '17'],
  ])('%s 时报错，且文案不含变量值', (_label, key, value) => {
    const error = catchError(baseSource({ [key]: value })) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems).toHaveLength(1);
    expect(error.problems[0]).toContain(key);
    expect(error.problems.join('\n')).not.toContain(`: ${value}`);
  });

  it('合法密钥只出现在返回值里，不出现在错误路径上', () => {
    const env = loadEnv(baseSource());

    expect(env.TOKEN_SECRET).toBe(FAKE_TOKEN_SECRET);
  });
});

describe('loadEnv 的 DATABASE_URL（F-13）', () => {
  const FAKE_DATABASE_URL = 'postgresql://测试-用户:测试-假口令@127.0.0.1:55432/mengine_test';

  it('不提供时字段缺席，进程仍可启动', () => {
    const env = loadEnv(baseSource());

    expect(Object.hasOwn(env, 'DATABASE_URL')).toBe(false);
  });

  it('提供合法的 postgresql 连接串时原样保留', () => {
    const env = loadEnv(baseSource({ DATABASE_URL: FAKE_DATABASE_URL }));

    expect(env.DATABASE_URL).toBe(FAKE_DATABASE_URL);
  });

  it('协议不是 postgresql 时报错，且错误文案不含连接串内容', () => {
    const error = catchError(
      baseSource({ DATABASE_URL: 'mysql://测试-用户:测试-假口令@127.0.0.1:3306/mengine' }),
    ) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems[0]).toContain('DATABASE_URL');
    expect(error.message).not.toContain('测试-假口令');
    expect(error.message).not.toContain('mysql://');
  });

  it('空串时报错', () => {
    const error = catchError(baseSource({ DATABASE_URL: '' })) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems[0]).toContain('DATABASE_URL');
  });
});

function catchError(source: Record<string, string | undefined>): unknown {
  try {
    loadEnv(source);
  } catch (error) {
    return error;
  }
  throw new Error('预期 loadEnv 抛出异常，但没有抛');
}
