import { describe, expect, it } from 'vitest';

import {
  buildAccessLog,
  buildErrorLog,
  createLogger,
  sanitizeUrl,
  type AppLogger,
  type LogLevel,
} from './logging.ts';

// 全部为编造的测试值，带「测试-」标记，不对应任何真实账号或凭据。
const FAKE_AUTH_HEADER = 'Bearer 测试-假令牌-不应出现在日志里';
const FAKE_PASSWORD = '测试-假口令-不应出现在日志里';
const FAKE_TOKEN_QUERY = '测试-假令牌-查询参数';

interface Captured {
  readonly entries: Record<string, unknown>[];
  readonly text: string;
}

function capture(level: LogLevel = 'trace'): { logger: AppLogger; captured: Captured } {
  let text = '';
  const logger = createLogger(level, {
    write: (chunk) => {
      text += chunk;
    },
  });
  const captured: Captured = {
    get entries() {
      return text
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    },
    get text() {
      return text;
    },
  };
  return { logger, captured };
}

describe('createLogger', () => {
  it('按阈值过滤低级别日志', () => {
    const { logger, captured } = capture('warn');

    logger.info({ requestId: 'req-1' }, '不应写入');
    logger.error({ requestId: 'req-1' }, '应写入');

    expect(captured.entries.map((entry) => entry['level'])).toEqual(['error']);
  });

  it('输出 JSON 行，包含级别、时间与消息', () => {
    const { logger, captured } = capture('info');

    logger.info({ requestId: 'req-2' }, '已处理');

    expect(captured.entries).toHaveLength(1);
    const entry = captured.entries[0] ?? {};
    expect(entry['level']).toBe('info');
    expect(entry['msg']).toBe('已处理');
    expect(entry['requestId']).toBe('req-2');
    expect(typeof entry['time']).toBe('string');
  });

  it('键名带 password / token / authorization 的字段被整体遮罩', () => {
    const { logger, captured } = capture('info');

    logger.info(
      {
        requestId: 'req-3',
        password: FAKE_PASSWORD,
        accessToken: FAKE_TOKEN_QUERY,
        Authorization: FAKE_AUTH_HEADER,
      },
      '含敏感字段',
    );

    expect(captured.text).not.toContain(FAKE_PASSWORD);
    expect(captured.text).not.toContain(FAKE_TOKEN_QUERY);
    expect(captured.text).not.toContain('测试-假令牌');
    const entry = captured.entries[0] ?? {};
    expect(entry['password']).toBe('***');
    expect(entry['accessToken']).toBe('***');
    expect(entry['Authorization']).toBe('***');
  });

  it('silent 级别不写任何日志', () => {
    const { logger, captured } = capture('silent');

    logger.error({ requestId: 'req-4' }, '静默');

    expect(captured.text).toBe('');
  });
});

describe('sanitizeUrl', () => {
  it('无查询参数时原样返回', () => {
    expect(sanitizeUrl('/healthz')).toBe('/healthz');
  });

  it('保留普通查询参数', () => {
    expect(sanitizeUrl('/items?page=2&size=10')).toBe('/items?page=2&size=10');
  });

  it('遮住 token / password 类查询参数的值', () => {
    expect(sanitizeUrl(`/items?page=2&token=${FAKE_TOKEN_QUERY}&password=${FAKE_PASSWORD}`)).toBe(
      '/items?page=2&token=***&password=***',
    );
  });

  it('不带等号的参数原样保留', () => {
    expect(sanitizeUrl('/items?flag&token=abc')).toBe('/items?flag&token=***');
  });
});

describe('buildAccessLog', () => {
  it('按白名单保留请求头，authorization 与 token 永不写入', () => {
    const entry = buildAccessLog({
      requestId: 'req-5',
      method: 'GET',
      url: '/healthz',
      statusCode: 200,
      durationMs: 12,
      headers: {
        'content-type': 'application/json',
        'user-agent': 'vitest',
        authorization: FAKE_AUTH_HEADER,
        token: FAKE_TOKEN_QUERY,
        cookie: '测试-假会话=1',
        'x-custom': '不应记录',
      },
      remoteAddress: '127.0.0.1',
    });
    const text = JSON.stringify(entry);

    expect(entry['requestId']).toBe('req-5');
    expect(entry['method']).toBe('GET');
    expect(entry['statusCode']).toBe(200);
    expect(entry['durationMs']).toBe(12);
    expect(entry['headers']).toEqual({ 'content-type': 'application/json', 'user-agent': 'vitest' });
    expect(text).not.toContain(FAKE_AUTH_HEADER);
    expect(text).not.toContain('测试-假令牌');
    expect(text).not.toContain('测试-假会话');
    expect(text).not.toContain('不应记录');
  });

  it('数组形式的请求头合并成逗号分隔的字符串', () => {
    const entry = buildAccessLog({
      requestId: 'req-6',
      method: 'POST',
      url: '/healthz',
      statusCode: 201,
      durationMs: 3,
      headers: { accept: ['application/json', 'text/plain'] },
    });

    expect(entry['headers']).toEqual({ accept: 'application/json, text/plain' });
  });

  it('URL 里的敏感查询参数在访问日志里同样被遮住', () => {
    const entry = buildAccessLog({
      requestId: 'req-7',
      method: 'GET',
      url: `/healthz?token=${FAKE_TOKEN_QUERY}`,
      statusCode: 200,
      durationMs: 1,
      headers: {},
    });

    expect(entry['url']).toBe('/healthz?token=***');
    expect(JSON.stringify(entry)).not.toContain(FAKE_TOKEN_QUERY);
  });
});

describe('buildErrorLog', () => {
  it('保留错误名、消息与堆栈', () => {
    const error = new Error('测试-内部错误');
    const entry = buildErrorLog(error, 'req-8');

    expect(entry['requestId']).toBe('req-8');
    expect(entry['errorName']).toBe('Error');
    expect(entry['message']).toBe('测试-内部错误');
    expect(String(entry['stack'])).toContain('Error');
  });

  it('错误对象上挂的 authorization 不会被序列化进日志', () => {
    const error = Object.assign(new Error('测试-带附加字段的错误'), {
      config: { headers: { authorization: FAKE_AUTH_HEADER } },
      password: FAKE_PASSWORD,
    });

    const text = JSON.stringify(buildErrorLog(error, 'req-9'));

    expect(text).not.toContain(FAKE_AUTH_HEADER);
    expect(text).not.toContain(FAKE_PASSWORD);
  });

  it('非 Error 的抛出值也能安全记录', () => {
    const entry = buildErrorLog('测试-字符串抛出值', 'req-10');

    expect(entry['requestId']).toBe('req-10');
    expect(entry['errorName']).toBe('string');
    expect(entry['message']).toBe('测试-字符串抛出值');
    expect(entry['stack']).toBe('');
  });
});
