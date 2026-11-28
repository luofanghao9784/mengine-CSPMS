import { describe, expect, it } from 'vitest';

import { EnvError, loadEnv } from './env.ts';

// 测试数据全部编造，带「测试-」标记；下面的值只用来验证「错误信息不回显变量值」。
const FAKE_PORT_VALUE = '测试-不是端口';
const FAKE_ENV_VALUE = '测试-不是合法环境';
const FAKE_SECRET_VALUE = '测试-不该出现在错误信息里的值';

describe('loadEnv', () => {
  it('读取合法环境变量，未提供可选项时使用默认值', () => {
    const env = loadEnv({ APP_ENV: 'test', PORT: '3100' });

    expect(env).toEqual({
      APP_ENV: 'test',
      PORT: 3100,
      HOST: '127.0.0.1',
      LOG_LEVEL: 'info',
    });
  });

  it('显式给出的可选项覆盖默认值', () => {
    const env = loadEnv({ APP_ENV: 'production', PORT: '8080', HOST: '0.0.0.0', LOG_LEVEL: 'debug' });

    expect(env.HOST).toBe('0.0.0.0');
    expect(env.LOG_LEVEL).toBe('debug');
  });

  it('忽略未声明过的变量，也不把它们带到返回值里', () => {
    const env = loadEnv({
      APP_ENV: 'test',
      PORT: '3100',
      DATABASE_PASSWORD: FAKE_SECRET_VALUE,
      TOKEN: FAKE_SECRET_VALUE,
    });

    expect(Object.keys(env).sort()).toEqual(['APP_ENV', 'HOST', 'LOG_LEVEL', 'PORT']);
    expect(JSON.stringify(env)).not.toContain(FAKE_SECRET_VALUE);
  });

  it('缺少 APP_ENV 时抛 EnvError，问题列表点名 APP_ENV', () => {
    expect(() => loadEnv({ PORT: '3100' })).toThrow(EnvError);

    const error = catchError({ PORT: '3100' });
    expect(error).toBeInstanceOf(EnvError);
    expect((error as EnvError).problems).toHaveLength(1);
    expect((error as EnvError).problems[0]).toContain('APP_ENV');
  });

  it('缺少 PORT 时抛 EnvError，问题列表点名 PORT', () => {
    const error = catchError({ APP_ENV: 'test' }) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems).toHaveLength(1);
    expect(error.problems[0]).toContain('PORT');
  });

  it('PORT 不是数字时报错，且错误文案不含变量值', () => {
    const error = catchError({ APP_ENV: 'test', PORT: FAKE_PORT_VALUE }) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems[0]).toContain('PORT');
    expect(error.message).not.toContain(FAKE_PORT_VALUE);
    expect(error.problems.join('\n')).not.toContain(FAKE_PORT_VALUE);
  });

  it('PORT 超出端口范围时报错，且错误文案不含变量值', () => {
    const error = catchError({ APP_ENV: 'test', PORT: '测试-65536' }) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems[0]).toContain('PORT');
    expect(error.message).not.toContain('65536');
  });

  it('APP_ENV 不在允许范围时报错，且错误文案不含变量值', () => {
    const error = catchError({ APP_ENV: FAKE_ENV_VALUE, PORT: '3100' }) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems[0]).toContain('APP_ENV');
    expect(error.message).not.toContain(FAKE_ENV_VALUE);
  });

  it('同时有多项问题时一次列出全部问题', () => {
    const error = catchError({ APP_ENV: FAKE_ENV_VALUE, PORT: FAKE_PORT_VALUE }) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems).toHaveLength(2);
    expect(error.problems.join('\n')).toContain('APP_ENV');
    expect(error.problems.join('\n')).toContain('PORT');
    expect(error.message).not.toContain(FAKE_ENV_VALUE);
    expect(error.message).not.toContain(FAKE_PORT_VALUE);
  });

  it('LOG_LEVEL 不在允许范围时报错', () => {
    const error = catchError({ APP_ENV: 'test', PORT: '3100', LOG_LEVEL: '测试-verbose' }) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems[0]).toContain('LOG_LEVEL');
    expect(error.message).not.toContain('测试-verbose');
  });

  it('HOST 为空串时报错', () => {
    const error = catchError({ APP_ENV: 'test', PORT: '3100', HOST: '' }) as EnvError;

    expect(error).toBeInstanceOf(EnvError);
    expect(error.problems[0]).toContain('HOST');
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
