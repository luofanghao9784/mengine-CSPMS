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
const FAKE_PHONE = '19900001111';
const ENCODED_FAKE_PHONE = '%31%39%39%30%30%30%30%31%31%31%31';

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

  it('整体遮住任意查询键下含手机号的值', () => {
    expect(
      sanitizeUrl(
        `/items?type=owner&name=${FAKE_PHONE}&keyword=测试-假手机号+${FAKE_PHONE}&token=${FAKE_TOKEN_QUERY}&page=2`,
      ),
    ).toBe('/items?type=owner&name=***&keyword=***&token=***&page=2');
  });

  it('UUID 里恰好出现 11 位数字后接字母时不误遮', () => {
    const uuid = '8c006693-c1f5-4a21-a116-19900001111a';
    const url = `/company/parties/${uuid}?partyId=${uuid}&name=${FAKE_PHONE}`;
    expect(sanitizeUrl(url)).toBe(`/company/parties/${uuid}?partyId=${uuid}&name=***`);
    expect(buildErrorLog(new Error(`单位 ${uuid} 手机号 ${FAKE_PHONE}`), 'req-uuid')['message']).toBe(
      `单位 ${uuid} 手机号 ***`,
    );
  });

  it('UUID 的百分号编码路径段不误遮，夹在文字里的 UUID 形态片段仍按手机号遮', () => {
    const uuid = '8c006693-c1f5-4a21-a116-19900001111a';
    const encodedPath = `/company/parties/${uuid.replace('-c1f5', '%2Dc1f5')}`;
    expect(sanitizeUrl(encodedPath)).toBe(encodedPath);
    expect(sanitizeUrl(`/items?name=x${uuid}`)).toBe('/items?name=***');
    expect(buildErrorLog(new Error(`x${uuid}`), 'req-uuid2')['message']).toBe(
      'x8c006693-c1f5-4a21-a116-***a',
    );
  });

  it('遮住 URL 编码的查询值里的手机号', () => {
    expect(sanitizeUrl(`/items?keyword=测试-假手机号%3D${ENCODED_FAKE_PHONE}`)).toBe(
      '/items?keyword=***',
    );
  });

  it('保留前后紧邻数字或不足 11 位的数字串', () => {
    const url = `/items?before=0${FAKE_PHONE}&after=${FAKE_PHONE}0&short=${FAKE_PHONE.slice(0, -1)}`;
    expect(sanitizeUrl(url)).toBe(url);
  });

  it('只遮住路径段里的手机号', () => {
    expect(sanitizeUrl(`/no-such/测试-假手机号-${FAKE_PHONE}-末尾`)).toBe(
      '/no-such/测试-假手机号-***-末尾',
    );
  });

  it('遮住编码路径段里的手机号并保留周围编码', () => {
    const url = `/items/%e6%b5%8b%e8%af%95%2f${ENCODED_FAKE_PHONE}+%2B/${FAKE_PHONE}%30?type=owner`;
    expect(sanitizeUrl(url)).toBe(`/items/%e6%b5%8b%e8%af%95%2f***+%2B/${FAKE_PHONE}%30?type=owner`);
  });

  const uuid = '8c006693-c1f5-4a21-a116-19900001111a';
  const encodedUuid = uuid.replace('-c1f5', '%2dc1f5');

  it.each([
    ['UUID 后有编码空格和号码', `${uuid}%2013800138000%2b`, `${uuid}%20***%2b`],
    ['编码 UUID 后有部分编码的号码', `${encodedUuid}%20%31%33800138000`, `${encodedUuid}%20***`],
    ['号码在 UUID 前', `13800138000%20${encodedUuid}`, `***%20${encodedUuid}`],
    [
      '编码中文和表情后有两个号码',
      `%E4%B8%AD%F0%9F%A7%AA%31%33800138000%2f测试${FAKE_PHONE}%2B`,
      '%E4%B8%AD%F0%9F%A7%AA***%2f测试***%2B',
    ],
    ['只有编码 UUID', encodedUuid, encodedUuid],
    ['路径段解码失败时按原文识别号码', `%E0%A4%A-${FAKE_PHONE}%2B`, '%E0%A4%A-***%2B'],
  ])('%s', (_label, segment, expected) => {
    expect(sanitizeUrl(`/items/${segment}`)).toBe(`/items/${expected}`);
  });

  it('不含手机号或敏感键的 URL 逐字保留', () => {
    const url = '/items/%e6%b5%8b%e8%af%95%2F+//?keyword=%2b+%20&&flag&keyword=a=b&empty=&';
    expect(sanitizeUrl(url)).toBe(url);
  });

  it('查询值解码失败时按原文识别手机号', () => {
    expect(sanitizeUrl(`/items?bad=%E0%A4%A&keyword=%E0%A4%A+测试-假手机号-${FAKE_PHONE}`)).toBe(
      '/items?bad=%E0%A4%A&keyword=***',
    );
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

  it('只替换错误消息和堆栈里的手机号', () => {
    const error = new Error(`测试-假手机号 ${FAKE_PHONE} 格式非法`);
    error.stack = `Error: ${error.message}\n    at 测试-查找假手机号-${FAKE_PHONE} (fake.ts:1:1)`;

    const entry = buildErrorLog(error, 'req-11');

    expect(entry['message']).toBe('测试-假手机号 *** 格式非法');
    expect(entry['stack']).toBe(
      'Error: 测试-假手机号 *** 格式非法\n    at 测试-查找假手机号-*** (fake.ts:1:1)',
    );
  });

  it.each([
    ['数字', 13800138000, '***', '***'],
    ['对象', { toString: () => '号码13800138000' }, '号码***', '号码***'],
    ['undefined', undefined, 'undefined', ''],
    ['null', null, 'null', ''],
  ])('转成字符串后脱敏错误消息和堆栈（%s）', (_label, value, message, stack) => {
    const error = Object.assign(new Error(), { message: value, stack: value });
    const entry = buildErrorLog(error, 'req-测试-非字符串错误');

    expect(entry['message']).toBe(message);
    expect(entry['stack']).toBe(stack);
  });

  it('原样保留无手机号的错误消息与堆栈', () => {
    const error = new Error('测试-内部错误');
    error.stack = 'Error: 测试-内部错误\n    at 测试 (fake.ts:12:30)';

    const entry = buildErrorLog(error, 'req-12');

    expect(entry['message']).toBe(error.message);
    expect(entry['stack']).toBe(error.stack);
  });

  it('遮住非 Error 抛出值转成字符串后的手机号', () => {
    const error = { toString: () => `测试-假手机号 ${FAKE_PHONE} 的错误` };
    const entry = buildErrorLog(error, 'req-13');

    expect(entry['errorName']).toBe('object');
    expect(entry['message']).toBe('测试-假手机号 *** 的错误');
    expect(entry['stack']).toBe('');
  });
});
