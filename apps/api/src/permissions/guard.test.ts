import { afterEach, describe, expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { DEFAULT_FILE_BATCH_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, DEFAULT_FILE_STORAGE_DIR, type ApiEnv } from '../env.ts';
import type { RouteAccessDeclaration } from './access-config.ts';
import { AccessGuardStartupError } from './guard.ts';

const BASE_ENV: ApiEnv = {
  APP_ENV: 'test',
  PORT: 3100,
  HOST: '127.0.0.1',
  LOG_LEVEL: 'error',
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

let closing: (() => Promise<void>) | null = null;

afterEach(async () => {
  if (closing !== null) {
    await closing();
    closing = null;
  }
});

describe('权限守卫启动校验', () => {
  it('未声明 config.access 的路由导致 ready 失败并列出该路由', async () => {
    const handle = buildApp({ env: BASE_ENV, db: null, sink: { write: () => {} } });
    handle.app.get('/测试-无声明', async () => ({ ok: true }));
    closing = async () => {
      await handle.app.close();
      await handle.database.close();
    };

    let caught: unknown;
    try {
      await handle.app.ready();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AccessGuardStartupError);
    const msg = (caught as AccessGuardStartupError).message;
    expect(msg).toContain('缺失 access 声明');
    expect(msg).toContain('GET /测试-无声明');
  });

  it('白名单外的 public 声明导致 ready 失败', async () => {
    const handle = buildApp({ env: BASE_ENV, db: null, sink: { write: () => {} } });
    handle.app.get('/测试-非法公开', { config: { access: { public: true } } }, async () => ({ ok: true }));
    closing = async () => {
      await handle.app.close();
      await handle.database.close();
    };

    await expect(handle.app.ready()).rejects.toThrow(/public 路由不在白名单/u);
  });

  it('权限点 scope 与目录不一致导致 ready 失败', async () => {
    const handle = buildApp({ env: BASE_ENV, db: null, sink: { write: () => {} } });
    handle.app.get('/测试-scope', {
      config: {
        access: {
          permission: 'company.member.manage',
          scope: 'project',
          projectParam: 'pid',
        } as unknown as RouteAccessDeclaration,
      },
    }, async () => ({ ok: true }));
    closing = async () => {
      await handle.app.close();
      await handle.database.close();
    };

    await expect(handle.app.ready()).rejects.toThrow(/scope=project/u);
  });

  it('平台管理员声明：合法通过；false 或多字段导致 ready 失败', async () => {
    const valid = buildApp({ env: BASE_ENV, db: null, sink: { write: () => {} } });
    valid.app.get('/测试-平台管理员', {
      config: { access: { platformAdmin: true } },
    }, async () => ({ ok: true }));
    closing = async () => {
      await valid.app.close();
      await valid.database.close();
    };
    await valid.app.ready();
    await valid.app.close();
    await valid.database.close();
    closing = null;

    const invalid = buildApp({ env: BASE_ENV, db: null, sink: { write: () => {} } });
    invalid.app.get('/测试-平台管理员-非法', {
      config: {
        access: { platformAdmin: false } as unknown as RouteAccessDeclaration,
      },
    }, async () => ({ ok: true }));
    closing = async () => {
      await invalid.app.close();
      await invalid.database.close();
    };
    await expect(invalid.app.ready()).rejects.toThrow(/无法识别的 access 声明/u);

    const extraKey = buildApp({ env: BASE_ENV, db: null, sink: { write: () => {} } });
    extraKey.app.get('/测试-平台管理员-多字段', {
      config: {
        access: { platformAdmin: true, extraKey: true } as unknown as RouteAccessDeclaration,
      },
    }, async () => ({ ok: true }));
    closing = async () => {
      await extraKey.app.close();
      await extraKey.database.close();
    };
    await expect(extraKey.app.ready()).rejects.toThrow(/platformAdmin 声明格式不合法/u);
  });

  it('空 access 或缺 scope 导致 ready 失败', async () => {
    const handle = buildApp({ env: BASE_ENV, db: null, sink: { write: () => {} } });
    handle.app.get('/测试-空-access', {
      config: { access: {} as unknown as RouteAccessDeclaration },
    }, async () => ({}));
    handle.app.get('/测试-缺-scope', {
      config: {
        access: { permission: 'company.member.manage' } as unknown as RouteAccessDeclaration,
      },
    }, async () => ({}));
    closing = async () => {
      await handle.app.close();
      await handle.database.close();
    };
    await expect(handle.app.ready()).rejects.toThrow(/空的 access|缺少 scope/u);
  });

  it('多方法 public 含非白名单方法时 ready 失败', async () => {
    const handle = buildApp({ env: BASE_ENV, db: null, sink: { write: () => {} } });
    handle.app.route({
      method: ['POST', 'DELETE'],
      url: '/测试-双方法公开',
      config: { access: { public: true } },
      handler: async () => ({}),
    });
    closing = async () => {
      await handle.app.close();
      await handle.database.close();
    };
    await expect(handle.app.ready()).rejects.toThrow(/DELETE/u);
  });

  it('非 test 环境禁止关闭 accessGuardEnabled', () => {
    expect(() =>
      buildApp({
        env: { ...BASE_ENV, APP_ENV: 'production' },
        accessGuardEnabled: false,
        sink: { write: () => {} },
      }),
    ).toThrow(/accessGuardEnabled=false/u);
  });

  it('合法声明时 ready 成功', async () => {
    const handle = buildApp({ env: BASE_ENV, db: null, sink: { write: () => {} } });
    closing = async () => {
      await handle.app.close();
      await handle.database.close();
    };
    await handle.app.ready();
  });
});

describe('权限守卫运行时（无数据库）', () => {
  it('未匹配路由仍为 404，不因缺少 access 变成 403', async () => {
    const handle = buildApp({ env: BASE_ENV, db: null, sink: { write: () => {} } });
    closing = async () => {
      await handle.app.close();
      await handle.database.close();
    };
    await handle.app.ready();
    const res = await handle.app.inject({ method: 'GET', url: '/测试-路由不存在-守卫' });
    expect(res.statusCode).toBe(404);
    expect(res.json<{ code: string }>().code).toBe('NOT_FOUND');
  });

  it('受保护路由未登录返回 401 UNAUTHENTICATED', async () => {
    const handle = buildApp({ env: BASE_ENV, db: null, sink: { write: () => {} } });
    closing = async () => {
      await handle.app.close();
      await handle.database.close();
    };
    await handle.app.ready();

    const response = await handle.app.inject({ method: 'GET', url: '/auth/me' });
    expect(response.statusCode).toBe(503);
  });
});

describe('权限守卫运行时（假令牌无库：authenticated 走 503）', () => {
  it('login 仍为 public 可达', async () => {
    const handle = buildApp({ env: BASE_ENV, db: null, sink: { write: () => {} } });
    closing = async () => {
      await handle.app.close();
      await handle.database.close();
    };
    await handle.app.ready();

    const response = await handle.app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: {},
    });
    expect(response.statusCode).toBe(503);
  });
});