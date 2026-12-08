import { afterEach, describe, expect, it } from 'vitest';

import { buildApp, type AppHandle } from './app.ts';
import type { DatabaseCheckResult, DatabaseProbe } from './db/probe.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from './env.ts';

// 全部为编造的测试值，带「测试-」标记。
const FAKE_AUTH_HEADER = 'Bearer 测试-假令牌-不得出现在日志里';
const FAKE_PASSWORD = '测试-假口令-不得出现在日志里';
const FAKE_TOKEN_QUERY = '测试-假令牌-查询参数';
const FAKE_PHONE = '19900001111';
// 假连接串：主机、端口、库名、口令全是编造的，只用于断言「不会被回显」。
const FAKE_DB_PASSWORD = '测试-假数据库口令';
const FAKE_DATABASE_URL = `postgresql://测试_app:${FAKE_DB_PASSWORD}@127.0.0.1:55432/mengine_test`;

const TEST_ENV: ApiEnv = {
  APP_ENV: 'test',
  PORT: 3100,
  HOST: '127.0.0.1',
  LOG_LEVEL: 'trace',
  TOKEN_SECRET: '测试-假签名密钥-0123456789abcdefghijklmnopqrstuvwxyz',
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
};

interface Harness {
  readonly handle: AppHandle;
  readonly logText: () => string;
  readonly logEntries: () => Record<string, unknown>[];
}

let current: Harness | null = null;

/** 假探针：按给定结果回话，不连真实数据库，因此可以在现有 test job 里跑。 */
function fakeProbe(result: DatabaseCheckResult): DatabaseProbe {
  return {
    configured: result.ok || result.reason !== 'not-configured',
    ping: () => Promise.resolve(result),
    close: () => Promise.resolve(),
  };
}

function makeApp(
  overrides: Partial<ApiEnv> = {},
  extra: { readonly database?: DatabaseProbe } = {},
): Harness {
  let text = '';
  const handle = buildApp({
    env: { ...TEST_ENV, ...overrides },
    accessGuardEnabled: false,
    ...(extra.database === undefined ? {} : { database: extra.database }),
    sink: {
      write: (chunk) => {
        text += chunk;
      },
    },
  });
  const harness: Harness = {
    handle,
    logText: () => text,
    logEntries: () =>
      text
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
  current = harness;
  return harness;
}

afterEach(async () => {
  if (current !== null) {
    await current.handle.app.close();
    await current.handle.database.close();
    await current.handle.appDb?.close();
    current = null;
  }
});

describe('GET /healthz', () => {
  it('返回 200 与进程存活状态', async () => {
    const { handle } = makeApp();

    const response = await handle.app.inject({ method: 'GET', url: '/healthz' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    const body = response.json<{ status: string; checks: Record<string, string> }>();
    expect(body.status).toBe('ok');
    expect(body.checks['process']).toBe('up');
  });
});

describe('GET /readyz', () => {
  it('数据库可连时返回 200，并报告 database: up', async () => {
    const { handle } = makeApp({}, { database: fakeProbe({ ok: true }) });

    const response = await handle.app.inject({ method: 'GET', url: '/readyz' });

    expect(response.statusCode).toBe(200);
    const body = response.json<{ status: string; checks: Record<string, string> }>();
    expect(body.status).toBe('ready');
    expect(body.checks['process']).toBe('up');
    expect(body.checks['database']).toBe('up');
  });

  it('数据库连不上时返回 503 统一错误格式，且不回显连接串', async () => {
    const { handle, logEntries } = makeApp(
      { DATABASE_URL: FAKE_DATABASE_URL },
      { database: fakeProbe({ ok: false, reason: 'unreachable' }) },
    );

    const response = await handle.app.inject({
      method: 'GET',
      url: '/readyz',
      headers: { 'x-request-id': 'readyz-db-down' },
    });

    expect(response.statusCode).toBe(503);
    expect(response.headers['content-type']).toContain('application/json');
    const body = response.json<{ code: string; message: string; requestId: string }>();
    expect(body.code).toBe('DATABASE_UNAVAILABLE');
    expect(body.requestId).toBe('readyz-db-down');
    // 连接串里的库名、口令、主机都不能出现在响应里。
    expect(response.body).not.toContain(FAKE_DB_PASSWORD);
    expect(response.body).not.toContain('55432');
    expect(response.body).not.toContain('mengine_test');

    const entry = logEntries().find((item) => item['msg'] === 'readiness check failed');
    expect(entry?.['databaseReason']).toBe('unreachable');
    expect(JSON.stringify(entry)).not.toContain(FAKE_DB_PASSWORD);
  });

  it('未配置 DATABASE_URL 时返回 503，并说明是未配置而不是连不上', async () => {
    const { handle } = makeApp(
      {},
      { database: fakeProbe({ ok: false, reason: 'not-configured' }) },
    );

    const response = await handle.app.inject({ method: 'GET', url: '/readyz' });

    expect(response.statusCode).toBe(503);
    const body = response.json<{ code: string; message: string }>();
    expect(body.code).toBe('DATABASE_UNAVAILABLE');
    expect(body.message).toBe('数据库未配置，服务未就绪');
  });
});

describe('请求 ID', () => {
  it('客户端传入的合法 x-request-id 被沿用', async () => {
    const { handle } = makeApp();

    const response = await handle.app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { 'x-request-id': 'client-req-001' },
    });

    expect(response.headers['x-request-id']).toBe('client-req-001');
    expect(response.json<{ requestId: string }>().requestId).toBe('client-req-001');
  });

  it('未传 x-request-id 时由服务端生成，且响应头与响应体一致', async () => {
    const { handle } = makeApp();

    const response = await handle.app.inject({ method: 'GET', url: '/healthz' });

    const headerId = response.headers['x-request-id'];
    expect(typeof headerId).toBe('string');
    expect(headerId).not.toBe('');
    expect(response.json<{ requestId: string }>().requestId).toBe(headerId);
  });

  it('两次未传 ID 的请求拿到不同的 ID', async () => {
    const { handle } = makeApp();

    const first = await handle.app.inject({ method: 'GET', url: '/healthz' });
    const second = await handle.app.inject({ method: 'GET', url: '/healthz' });

    expect(first.headers['x-request-id']).not.toBe(second.headers['x-request-id']);
  });

  it('超过长度上限的 x-request-id 返回 400 统一错误，且不回显原值', async () => {
    const { handle } = makeApp();
    const tooLong = `req-${'a'.repeat(100)}`;

    const response = await handle.app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { 'x-request-id': tooLong },
    });

    expect(response.statusCode).toBe(400);
    const body = response.json<{ code: string; message: string; requestId: string }>();
    expect(body.code).toBe('INVALID_REQUEST_ID');
    expect(typeof body.message).toBe('string');
    expect(body.requestId).not.toBe(tooLong);
    expect(body.requestId.length).toBeLessThanOrEqual(64);
    expect(response.body).not.toContain(tooLong);
    expect(response.headers['x-request-id']).toBe(body.requestId);
  });

  it('x-request-id 含非法字符时返回 400 统一错误', async () => {
    const { handle } = makeApp();

    const response = await handle.app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { 'x-request-id': 'req 01<script>' },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json<{ code: string }>().code).toBe('INVALID_REQUEST_ID');
  });
});

describe('未知路由', () => {
  it('返回 404 统一错误格式', async () => {
    const { handle } = makeApp();

    const response = await handle.app.inject({ method: 'GET', url: '/no-such-route' });

    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toContain('application/json');
    const body = response.json<{ code: string; message: string; requestId: string }>();
    expect(body.code).toBe('NOT_FOUND');
    expect(body.requestId).toBe(response.headers['x-request-id']);
    expect(response.body).not.toContain('"stack"');
  });

  it('404 的 message 里不会回显敏感查询参数的值', async () => {
    const { handle } = makeApp();

    const response = await handle.app.inject({
      method: 'GET',
      url: `/no-such-route?token=${FAKE_TOKEN_QUERY}`,
    });

    expect(response.statusCode).toBe(404);
    expect(response.json<{ message: string }>().message).toBe(
      '未找到路由：GET /no-such-route?token=***',
    );
    expect(response.body).not.toContain(FAKE_TOKEN_QUERY);
  });
});

describe('异常处理', () => {
  it('路由抛出异常时返回统一 500 格式，日志有堆栈', async () => {
    const { handle, logEntries } = makeApp();
    handle.app.get('/boom-测试', async () => {
      throw new Error('测试-故意抛出的异常');
    });

    const response = await handle.app.inject({
      method: 'GET',
      url: '/boom-测试',
      headers: { 'x-request-id': 'boom-req-01' },
    });

    expect(response.statusCode).toBe(500);
    const body = response.json<{ code: string; message: string; requestId: string }>();
    expect(body.code).toBe('INTERNAL_ERROR');
    expect(body.requestId).toBe('boom-req-01');
    expect(response.body).not.toContain('测试-故意抛出的异常');

    const errorEntry = logEntries().find((entry) => entry['level'] === 'error');
    expect(errorEntry).toBeDefined();
    expect(errorEntry?.['requestId']).toBe('boom-req-01');
    expect(String(errorEntry?.['stack'])).toContain('测试-故意抛出的异常');
  });

  it('异常日志里不出现请求头中的 authorization 与 password', async () => {
    const { handle, logText } = makeApp();
    handle.app.post('/boom-sensitive-测试', async (request) => {
      // 把请求体、请求头带进异常对象，模拟真实代码里常见的「错误上挂上下文」。
      throw Object.assign(new Error('测试-带敏感上下文的异常'), {
        password: FAKE_PASSWORD,
        headers: request.headers,
      });
    });

    const response = await handle.app.inject({
      method: 'POST',
      url: `/boom-sensitive-测试?token=${FAKE_TOKEN_QUERY}`,
      headers: { authorization: FAKE_AUTH_HEADER, 'x-request-id': 'boom-req-02' },
      payload: { password: FAKE_PASSWORD },
    });

    expect(response.statusCode).toBe(500);
    expect(response.json<{ code: string }>().code).toBe('INTERNAL_ERROR');

    const text = logText();
    expect(text).not.toContain(FAKE_PASSWORD);
    expect(text).not.toContain('测试-假令牌');
    expect(text).not.toContain(FAKE_TOKEN_QUERY);
  });
});

describe('请求体与坏输入', () => {
  it('坏 JSON 返回 400 统一错误格式', async () => {
    const { handle } = makeApp();
    handle.app.post('/echo-测试', async (request) => ({ ok: true, hasBody: request.body !== undefined }));

    const response = await handle.app.inject({
      method: 'POST',
      url: '/echo-测试',
      headers: { 'content-type': 'application/json', 'x-request-id': 'bad-json-01' },
      payload: '{"broken": ',
    });

    expect(response.statusCode).toBe(400);
    const body = response.json<{ code: string; message: string; requestId: string }>();
    expect(body.code).toBe('INVALID_REQUEST');
    expect(body.message).toBe('有字段未填写或格式错误！');
    expect(body.requestId).toBe('bad-json-01');
  });

  it('合法 JSON 正常通过，证明上一条的 400 来自坏输入而非路由本身', async () => {
    const { handle } = makeApp();
    handle.app.post('/echo-测试', async () => ({ ok: true }));

    const response = await handle.app.inject({
      method: 'POST',
      url: '/echo-测试',
      headers: { 'content-type': 'application/json' },
      payload: { name: '测试-名称' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ ok: boolean }>().ok).toBe(true);
  });

  it('不存在的 HTTP 方法同样走 404 统一错误', async () => {
    const { handle } = makeApp();

    const response = await handle.app.inject({ method: 'DELETE', url: '/healthz' });

    expect(response.statusCode).toBe(404);
    expect(response.json<{ code: string }>().code).toBe('NOT_FOUND');
  });
});

describe('访问日志', () => {
  it('每个请求写一条访问日志，带 requestId 与状态码', async () => {
    const { handle, logEntries } = makeApp();

    await handle.app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { 'x-request-id': 'access-log-01' },
    });

    const entry = logEntries().find(
      (item) => item['msg'] === 'request completed' && item['requestId'] === 'access-log-01',
    );
    expect(entry).toBeDefined();
    expect(entry?.['method']).toBe('GET');
    expect(entry?.['url']).toBe('/healthz');
    expect(entry?.['statusCode']).toBe(200);
    expect(typeof entry?.['durationMs']).toBe('number');
  });

  it('访问日志里看不到 authorization 与 password 明文', async () => {
    const { handle, logText } = makeApp();

    await handle.app.inject({
      method: 'GET',
      url: `/healthz?token=${FAKE_TOKEN_QUERY}&password=${FAKE_PASSWORD}`,
      headers: { authorization: FAKE_AUTH_HEADER, 'x-request-id': 'access-log-02' },
    });

    const text = logText();
    expect(text).not.toContain(FAKE_AUTH_HEADER);
    expect(text).not.toContain('测试-假口令');
    expect(text).not.toContain(FAKE_TOKEN_QUERY);
  });

  it('遮住访问日志和 404 提示 URL 里的手机号', async () => {
    const { handle, logText, logEntries } = makeApp();

    const rosterResponse = await handle.app.inject({
      method: 'GET',
      url: `/platform/party-accounts?type=owner&name=${FAKE_PHONE}`,
    });
    expect(rosterResponse.statusCode).toBe(503);
    expect(rosterResponse.json<{ code: string }>().code).toBe('DATABASE_UNAVAILABLE');
    expect(logText()).not.toContain(FAKE_PHONE);
    expect(logText()).toContain('***');

    const response = await handle.app.inject({ method: 'GET', url: `/no-such/${FAKE_PHONE}` });

    expect(response.statusCode).toBe(404);
    expect(response.json<{ message: string }>().message).toBe('未找到路由：GET /no-such/***');
    expect(logText()).not.toContain(FAKE_PHONE);
    const urls = logEntries()
      .filter((entry) => entry['msg'] === 'request completed')
      .map((entry) => entry['url']);
    expect(urls).toEqual(['/platform/party-accounts?type=owner&name=***', '/no-such/***']);
  });

  it('requestId 出现在访问日志里，和响应头一致', async () => {
    const { handle, logEntries } = makeApp();

    const response = await handle.app.inject({ method: 'GET', url: '/readyz' });
    const requestId = response.headers['x-request-id'];

    const entry = logEntries().find(
      (item) => item['msg'] === 'request completed' && item['url'] === '/readyz',
    );
    expect(entry?.['requestId']).toBe(requestId);
  });
});
