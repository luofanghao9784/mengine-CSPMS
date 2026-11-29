import { decodeJwt, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';

import { MAX_CLOCK_TOLERANCE_SECONDS, MAX_TOKEN_TTL_SECONDS, MIN_SECRET_BYTES } from './constants.ts';
import { TokenError } from './errors.ts';
import {
  type AccessTokenPayload,
  CURRENT_TOKEN_PAYLOAD_VERSION,
  TOKEN_ALGORITHM,
  TOKEN_CLAIM_KEYS,
  createTokenService,
} from './token.ts';

const SIGN_OPTS = { tokenVersion: 3, sessionId: '测试-会话-id-0001' } as const;

// 全部是编造的测试值，带「测试-」标记；密钥只用于本地用例，不指向任何真实环境。
const FAKE_SECRET = '测试-假签名密钥-0123456789abcdefghijklmnopqrstuvwxyz';
const FAKE_OTHER_SECRET = '测试-另一个假密钥-zyxwvutsrqponmlkjihgfedcba9876543210';
const FAKE_SUBJECT = '测试-用户-id-0001';

/** 固定时钟，用例不依赖真实时间。 */
const FIXED_NOW_MS = 1_700_000_000_000;
const FIXED_NOW_SECONDS = FIXED_NOW_MS / 1000;

const BASE_CONFIG = {
  secret: FAKE_SECRET,
  ttlSeconds: 3600,
  clockToleranceSeconds: 0,
  now: () => FIXED_NOW_MS,
} as const;

async function captureError(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('预期抛出异常，但没有抛');
}

function expectTokenError(error: unknown, code: TokenError['code']): void {
  expect(error).toBeInstanceOf(TokenError);
  expect((error as TokenError).code).toBe(code);
}

/** 用同一份假密钥在测试里手工签一个令牌，模拟「外部系统或旧版本签出的令牌」。 */
function signRaw(
  payload: Record<string, unknown>,
  options: { secret?: string; alg?: string } = {},
): Promise<string> {
  const secret = new TextEncoder().encode(options.secret ?? FAKE_SECRET);
  return new SignJWT(payload).setProtectedHeader({ alg: options.alg ?? 'HS256', typ: 'JWT' }).sign(secret);
}

function base64url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

/** 造一个头部声明 `alg: none` 的令牌，签名段由调用方给出（空串或伪造值）。 */
function noneToken(signature: string): string {
  const header = base64url(JSON.stringify({ alg: 'none', typ: 'JWT' }));
  const payload = base64url(
    JSON.stringify({
      sub: FAKE_SUBJECT,
      ver: CURRENT_TOKEN_PAYLOAD_VERSION,
      tv: 0,
      sid: SIGN_OPTS.sessionId,
      iat: FIXED_NOW_SECONDS,
      exp: FIXED_NOW_SECONDS + 3600,
    }),
  );
  return `${header}.${payload}.${signature}`;
}

describe('createTokenService：签发', () => {
  it('签发的令牌能通过同一服务的校验，并带回白名单内的六个字段', async () => {
    const service = createTokenService(BASE_CONFIG);

    const { token, payload } = await service.sign(FAKE_SUBJECT, SIGN_OPTS);
    const verified = await service.verify(token);

    expect(verified).toEqual({
      sub: FAKE_SUBJECT,
      iat: FIXED_NOW_SECONDS,
      exp: FIXED_NOW_SECONDS + 3600,
      ver: CURRENT_TOKEN_PAYLOAD_VERSION,
      tv: SIGN_OPTS.tokenVersion,
      sid: SIGN_OPTS.sessionId,
    });
    expect(payload).toEqual(verified);
  });

  it('令牌头部只声明 HS256', async () => {
    const service = createTokenService(BASE_CONFIG);

    const { token } = await service.sign(FAKE_SUBJECT, SIGN_OPTS);
    const [header] = token.split('.');

    expect(JSON.parse(Buffer.from(header ?? '', 'base64url').toString('utf8'))).toEqual({
      alg: TOKEN_ALGORITHM,
      typ: 'JWT',
    });
  });

  it('令牌载荷只含 sub / iat / exp / ver / tv / sid 六个字段', async () => {
    const service = createTokenService(BASE_CONFIG);

    const { token } = await service.sign(FAKE_SUBJECT, SIGN_OPTS);

    expect(Object.keys(decodeJwt(token)).sort()).toEqual([...TOKEN_CLAIM_KEYS].sort());
  });

  it('有效期可配置，exp 跟着 ttl 走', async () => {
    const service = createTokenService({ ...BASE_CONFIG, ttlSeconds: 90 });

    const { token } = await service.sign(FAKE_SUBJECT, SIGN_OPTS);

    expect(decodeJwt(token)['exp']).toBe(FIXED_NOW_SECONDS + 90);
  });

  it('有效期可按次覆盖，exp 使用本次传入的 ttl', async () => {
    const service = createTokenService(BASE_CONFIG);

    const { token, payload } = await service.sign(FAKE_SUBJECT, { ...SIGN_OPTS, ttlSeconds: 604_800 });

    expect(payload.exp - payload.iat).toBe(604_800);
    expect(decodeJwt(token)['exp']).toBe(FIXED_NOW_SECONDS + 604_800);
  });

  it('按次传入的 ttl 越界时抛 TOKEN_CONFIG_INVALID', async () => {
    const service = createTokenService(BASE_CONFIG);

    expectTokenError(
      await captureError(() => service.sign(FAKE_SUBJECT, { ...SIGN_OPTS, ttlSeconds: 0 })),
      'TOKEN_CONFIG_INVALID',
    );
    expectTokenError(
      await captureError(() =>
        service.sign(FAKE_SUBJECT, { ...SIGN_OPTS, ttlSeconds: MAX_TOKEN_TTL_SECONDS + 1 }),
      ),
      'TOKEN_CONFIG_INVALID',
    );
  });

  it('载荷版本可配置，并写入 ver', async () => {
    const service = createTokenService({ ...BASE_CONFIG, version: 7 });

    const { token } = await service.sign(FAKE_SUBJECT, SIGN_OPTS);

    expect((await service.verify(token)).ver).toBe(7);
    expect((await service.verify(token)).tv).toBe(SIGN_OPTS.tokenVersion);
    expect((await service.verify(token)).sid).toBe(SIGN_OPTS.sessionId);
  });

  it.each([
    ['空主体', ''],
    ['超长主体', 't'.repeat(257)],
    ['含控制字符的主体', '测试-用户\u0000-0001'],
  ])('%s 时抛 TOKEN_SUBJECT_INVALID', async (_label, subject) => {
    const service = createTokenService(BASE_CONFIG);

    expectTokenError(await captureError(() => service.sign(subject, SIGN_OPTS)), 'TOKEN_SUBJECT_INVALID');
  });
});

describe('createTokenService：配置校验', () => {
  it('密钥缺失（空串）时拒绝创建服务', () => {
    expect(() => createTokenService({ ...BASE_CONFIG, secret: '' })).toThrow(TokenError);
  });

  it('密钥短于 32 字节时拒绝创建服务', () => {
    const shortSecret = 'a'.repeat(MIN_SECRET_BYTES - 1);

    expect(() => createTokenService({ ...BASE_CONFIG, secret: shortSecret })).toThrow(TokenError);
    expect(() => createTokenService({ ...BASE_CONFIG, secret: shortSecret })).toThrow(/密钥/);
  });

  it('密钥错误信息里不回显密钥内容', () => {
    const shortSecret = '测试-泄漏';

    expect(() => createTokenService({ ...BASE_CONFIG, secret: shortSecret })).toThrow(TokenError);
    try {
      createTokenService({ ...BASE_CONFIG, secret: shortSecret });
    } catch (error) {
      expect((error as TokenError).message).not.toContain(shortSecret);
    }
  });

  it('密钥全是空白字符时拒绝创建服务（长度达标但没有熵）', () => {
    expect(() => createTokenService({ ...BASE_CONFIG, secret: ' '.repeat(64) })).toThrow(TokenError);
  });

  it.each([
    ['ttlSeconds 为 0', { ttlSeconds: 0 }],
    ['ttlSeconds 超过上限', { ttlSeconds: MAX_TOKEN_TTL_SECONDS + 1 }],
    ['ttlSeconds 不是整数', { ttlSeconds: 1.5 }],
    ['clockToleranceSeconds 为负', { clockToleranceSeconds: -1 }],
    ['clockToleranceSeconds 超过上限', { clockToleranceSeconds: MAX_CLOCK_TOLERANCE_SECONDS + 1 }],
    ['version 为 0', { version: 0 }],
  ])('%s 时抛 TOKEN_CONFIG_INVALID', (_label, overrides) => {
    expect(() => createTokenService({ ...BASE_CONFIG, ...overrides })).toThrow(TokenError);
    try {
      createTokenService({ ...BASE_CONFIG, ...overrides });
    } catch (error) {
      expectTokenError(error, 'TOKEN_CONFIG_INVALID');
    }
  });

  it('未传时钟漂移容忍时默认为 0', () => {
    const service = createTokenService({ secret: FAKE_SECRET, ttlSeconds: 60 });

    expect(service.clockToleranceSeconds).toBe(0);
  });
});

describe('createTokenService：校验通过（双向权限用例的正向）', () => {
  it('有效令牌通过校验', async () => {
    const service = createTokenService(BASE_CONFIG);
    const { token } = await service.sign(FAKE_SUBJECT, SIGN_OPTS);

    await expect(service.verify(token)).resolves.toMatchObject({ sub: FAKE_SUBJECT });
  });

  it('换一个实例、同一份密钥也能校验通过（签发与校验可分离部署）', async () => {
    const issuer = createTokenService(BASE_CONFIG);
    const verifier = createTokenService({ ...BASE_CONFIG, ttlSeconds: 60 });

    const { token } = await issuer.sign(FAKE_SUBJECT, SIGN_OPTS);

    await expect(verifier.verify(token)).resolves.toMatchObject({ sub: FAKE_SUBJECT });
  });
});

describe('createTokenService：校验失败（双向权限用例的反向）', () => {
  it('过期令牌抛 TOKEN_EXPIRED', async () => {
    const service = createTokenService({ ...BASE_CONFIG, ttlSeconds: 60 });
    const { token } = await service.sign(FAKE_SUBJECT, SIGN_OPTS);

    const later = createTokenService({
      ...BASE_CONFIG,
      ttlSeconds: 60,
      now: () => FIXED_NOW_MS + 61_000,
    });

    expectTokenError(await captureError(() => later.verify(token)), 'TOKEN_EXPIRED');
  });

  it('签名密钥不一致时抛 TOKEN_SIGNATURE_INVALID', async () => {
    const service = createTokenService(BASE_CONFIG);
    const { token } = await service.sign(FAKE_SUBJECT, SIGN_OPTS);

    const other = createTokenService({ ...BASE_CONFIG, secret: FAKE_OTHER_SECRET });

    expectTokenError(await captureError(() => other.verify(token)), 'TOKEN_SIGNATURE_INVALID');
  });

  it('改过载荷（篡改 sub）的令牌抛 TOKEN_SIGNATURE_INVALID', async () => {
    const service = createTokenService(BASE_CONFIG);
    const { token } = await service.sign(FAKE_SUBJECT, SIGN_OPTS);

    const [header, , signature] = token.split('.');
    const forgedPayload = base64url(
      JSON.stringify({
        sub: '测试-伪造用户',
        ver: CURRENT_TOKEN_PAYLOAD_VERSION,
        tv: 0,
        sid: SIGN_OPTS.sessionId,
        iat: FIXED_NOW_SECONDS,
        exp: FIXED_NOW_SECONDS + 3600,
      }),
    );
    const tampered = `${header}.${forgedPayload}.${signature}`;

    expectTokenError(await captureError(() => service.verify(tampered)), 'TOKEN_SIGNATURE_INVALID');
  });

  it('改过载荷（给令牌塞进角色字段）的令牌抛 TOKEN_SIGNATURE_INVALID', async () => {
    const service = createTokenService(BASE_CONFIG);
    const { token } = await service.sign(FAKE_SUBJECT, SIGN_OPTS);

    const [header, , signature] = token.split('.');
    const forgedPayload = base64url(
      JSON.stringify({
        sub: FAKE_SUBJECT,
        ver: CURRENT_TOKEN_PAYLOAD_VERSION,
        tv: 0,
        sid: SIGN_OPTS.sessionId,
        iat: FIXED_NOW_SECONDS,
        exp: FIXED_NOW_SECONDS + 3600,
        roles: ['admin'],
      }),
    );

    expectTokenError(
      await captureError(() => service.verify(`${header}.${forgedPayload}.${signature}`)),
      'TOKEN_SIGNATURE_INVALID',
    );
  });

  it.each([
    ['alg 改成 none（无签名）', () => noneToken('')],
    ['alg 改成 none（带伪造签名段）', () => noneToken('AAAA')],
    [
      'alg 改成 HS256 以外的算法',
      () =>
        signRaw(
          {
            sub: FAKE_SUBJECT,
            ver: CURRENT_TOKEN_PAYLOAD_VERSION,
            tv: 0,
            sid: SIGN_OPTS.sessionId,
            iat: FIXED_NOW_SECONDS,
            exp: FIXED_NOW_SECONDS + 3600,
          },
          { alg: 'HS384' },
        ),
    ],
  ])('%s 时抛 TOKEN_ALGORITHM_NOT_ALLOWED', async (_label, makeToken) => {
    const service = createTokenService(BASE_CONFIG);
    const token = await makeToken();

    expectTokenError(await captureError(() => service.verify(token)), 'TOKEN_ALGORITHM_NOT_ALLOWED');
  });

  it.each([
    [
      '缺 sub',
      { ver: CURRENT_TOKEN_PAYLOAD_VERSION, tv: 0, sid: SIGN_OPTS.sessionId, iat: FIXED_NOW_SECONDS, exp: FIXED_NOW_SECONDS + 3600 },
    ],
    [
      '缺 exp',
      { sub: FAKE_SUBJECT, ver: CURRENT_TOKEN_PAYLOAD_VERSION, tv: 0, sid: SIGN_OPTS.sessionId, iat: FIXED_NOW_SECONDS },
    ],
    [
      '缺 iat',
      { sub: FAKE_SUBJECT, ver: CURRENT_TOKEN_PAYLOAD_VERSION, tv: 0, sid: SIGN_OPTS.sessionId, exp: FIXED_NOW_SECONDS + 3600 },
    ],
    [
      '缺 ver',
      { sub: FAKE_SUBJECT, tv: 0, sid: SIGN_OPTS.sessionId, iat: FIXED_NOW_SECONDS, exp: FIXED_NOW_SECONDS + 3600 },
    ],
    [
      '缺 tv',
      { sub: FAKE_SUBJECT, ver: CURRENT_TOKEN_PAYLOAD_VERSION, sid: SIGN_OPTS.sessionId, iat: FIXED_NOW_SECONDS, exp: FIXED_NOW_SECONDS + 3600 },
    ],
    [
      '缺 sid',
      { sub: FAKE_SUBJECT, ver: CURRENT_TOKEN_PAYLOAD_VERSION, tv: 0, iat: FIXED_NOW_SECONDS, exp: FIXED_NOW_SECONDS + 3600 },
    ],
    [
      'ver 是字符串',
      { sub: FAKE_SUBJECT, ver: '2', tv: 0, sid: SIGN_OPTS.sessionId, iat: FIXED_NOW_SECONDS, exp: FIXED_NOW_SECONDS + 3600 },
    ],
    [
      'tv 是字符串',
      { sub: FAKE_SUBJECT, ver: CURRENT_TOKEN_PAYLOAD_VERSION, tv: '0', sid: SIGN_OPTS.sessionId, iat: FIXED_NOW_SECONDS, exp: FIXED_NOW_SECONDS + 3600 },
    ],
    [
      'sid 是空串',
      { sub: FAKE_SUBJECT, ver: CURRENT_TOKEN_PAYLOAD_VERSION, tv: 0, sid: '', iat: FIXED_NOW_SECONDS, exp: FIXED_NOW_SECONDS + 3600 },
    ],
    [
      'sub 是空串',
      {
        sub: '',
        ver: CURRENT_TOKEN_PAYLOAD_VERSION,
        tv: 0,
        sid: SIGN_OPTS.sessionId,
        iat: FIXED_NOW_SECONDS,
        exp: FIXED_NOW_SECONDS + 3600,
      },
    ],
    [
      'ver 为旧格式 2（无 sid）',
      { sub: FAKE_SUBJECT, ver: 2, tv: 0, iat: FIXED_NOW_SECONDS, exp: FIXED_NOW_SECONDS + 3600 },
    ],
    [
      'ver 为旧格式 1',
      { sub: FAKE_SUBJECT, ver: 1, tv: 0, iat: FIXED_NOW_SECONDS, exp: FIXED_NOW_SECONDS + 3600 },
    ],
  ])('%s 时抛 TOKEN_CLAIM_INVALID', async (_label, payload) => {
    const service = createTokenService(BASE_CONFIG);
    const token = await signRaw(payload);

    expectTokenError(await captureError(() => service.verify(token)), 'TOKEN_CLAIM_INVALID');
  });

  it.each([
    ['空串', ''],
    ['只有两段', `${base64url(JSON.stringify({ alg: 'HS256' }))}.${base64url(JSON.stringify({ sub: 'u' }))}`],
    ['四段', 'a.b.c.d'],
    ['完全不是 JWT', '测试-不是令牌'],
    ['头部不是 JSON', `not-json.${base64url(JSON.stringify({ sub: 'u' }))}.sig`],
  ])('%s 时抛 TOKEN_MALFORMED', async (_label, token) => {
    const service = createTokenService(BASE_CONFIG);

    expectTokenError(await captureError(() => service.verify(token)), 'TOKEN_MALFORMED');
  });

  it('各类失败的 code 互不相同，调用方可区分处理', async () => {
    const service = createTokenService({ ...BASE_CONFIG, ttlSeconds: 60 });
    const { token } = await service.sign(FAKE_SUBJECT, SIGN_OPTS);
    const later = createTokenService({ ...BASE_CONFIG, ttlSeconds: 60, now: () => FIXED_NOW_MS + 61_000 });
    const otherSecret = createTokenService({ ...BASE_CONFIG, secret: FAKE_OTHER_SECRET });

    const codes = await Promise.all([
      captureError(() => later.verify(token)).then((error) => (error as TokenError).code),
      captureError(() => otherSecret.verify(token)).then((error) => (error as TokenError).code),
      captureError(() => service.verify('测试-不是令牌')).then((error) => (error as TokenError).code),
      captureError(() => service.verify(`${base64url(JSON.stringify({ alg: 'none' }))}.e30.`)).then(
        (error) => (error as TokenError).code,
      ),
    ]);

    expect(codes).toEqual([
      'TOKEN_EXPIRED',
      'TOKEN_SIGNATURE_INVALID',
      'TOKEN_MALFORMED',
      'TOKEN_ALGORITHM_NOT_ALLOWED',
    ]);
    expect(new Set(codes).size).toBe(codes.length);
  });
});

describe('createTokenService：时钟漂移容忍', () => {
  it('默认为 0 时，刚过期 1 秒的令牌就判过期', async () => {
    const issuer = createTokenService({ ...BASE_CONFIG, ttlSeconds: 60 });
    const { token } = await issuer.sign(FAKE_SUBJECT, SIGN_OPTS);

    const verifier = createTokenService({
      ...BASE_CONFIG,
      ttlSeconds: 60,
      now: () => FIXED_NOW_MS + 61_000,
    });

    expectTokenError(await captureError(() => verifier.verify(token)), 'TOKEN_EXPIRED');
  });

  it('容忍窗口内的过期令牌被接受', async () => {
    const issuer = createTokenService({ ...BASE_CONFIG, ttlSeconds: 60 });
    const { token } = await issuer.sign(FAKE_SUBJECT, SIGN_OPTS);

    const verifier = createTokenService({
      ...BASE_CONFIG,
      ttlSeconds: 60,
      clockToleranceSeconds: 10,
      now: () => FIXED_NOW_MS + 65_000,
    });

    await expect(verifier.verify(token)).resolves.toMatchObject({ sub: FAKE_SUBJECT });
  });

  it('超出容忍窗口仍然判过期', async () => {
    const issuer = createTokenService({ ...BASE_CONFIG, ttlSeconds: 60 });
    const { token } = await issuer.sign(FAKE_SUBJECT, SIGN_OPTS);

    const verifier = createTokenService({
      ...BASE_CONFIG,
      ttlSeconds: 60,
      clockToleranceSeconds: 10,
      now: () => FIXED_NOW_MS + 71_000,
    });

    expectTokenError(await captureError(() => verifier.verify(token)), 'TOKEN_EXPIRED');
  });
});

describe('失败路径都是类型化错误且不回显敏感值', () => {
  it('校验失败的 TokenError 文案里不含令牌串', async () => {
    const service = createTokenService(BASE_CONFIG);
    const { token } = await service.sign(FAKE_SUBJECT, SIGN_OPTS);
    const otherSecret = createTokenService({ ...BASE_CONFIG, secret: FAKE_OTHER_SECRET });

    const error = (await captureError(() => otherSecret.verify(token))) as TokenError;

    expect(error).toBeInstanceOf(TokenError);
    expect(error.message).not.toContain(token);
    expect(error.message).not.toContain(token.split('.')[2] ?? '');
  });

  it('格式错误时也不把原令牌回显到错误文案里', async () => {
    const service = createTokenService(BASE_CONFIG);
    const fakeToken = '测试-假令牌-不得出现在错误文案里';

    const error = (await captureError(() => service.verify(fakeToken))) as TokenError;

    expect(error.code).toBe('TOKEN_MALFORMED');
    expect(error.message).not.toContain(fakeToken);
  });

  it('所有失败路径都抛错，没有返回 null 的路径', async () => {
    const service = createTokenService(BASE_CONFIG);
    const otherSecret = createTokenService({ ...BASE_CONFIG, secret: FAKE_OTHER_SECRET });
    const { token } = await service.sign(FAKE_SUBJECT, SIGN_OPTS);

    const results = await Promise.all(
      [
        () => service.verify(''),
        () => otherSecret.verify(token),
        () => service.sign('', SIGN_OPTS),
      ].map(async (run) => {
        const value: unknown = await run().then(
          () => 'resolved',
          (error: unknown) => error,
        );
        return value;
      }),
    );

    for (const value of results) {
      expect(value).not.toBeNull();
      expect(value).not.toBeUndefined();
      expect(value).toBeInstanceOf(TokenError);
    }
  });
});

describe('令牌载荷不含业务字段', () => {
  it('即使调用方想在载荷里塞角色与手机号，签出的令牌里也没有这些键', async () => {
    const service = createTokenService(BASE_CONFIG);

    const { token } = await service.sign(FAKE_SUBJECT, SIGN_OPTS);
    const payload: AccessTokenPayload = await service.verify(token);

    expect(Object.keys(payload).sort()).toEqual(['exp', 'iat', 'sid', 'sub', 'tv', 'ver']);
    for (const forbidden of ['role', 'roles', 'permissions', 'phone', 'mobile', 'name', 'orgId']) {
      expect(payload).not.toHaveProperty(forbidden);
    }
  });

  it('令牌串的载荷段解码后不含角色、权限、手机号等键', async () => {
    const service = createTokenService(BASE_CONFIG);

    const { token } = await service.sign(FAKE_SUBJECT, SIGN_OPTS);
    const rawPayload = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>;

    expect(Object.keys(rawPayload).sort()).toEqual(['exp', 'iat', 'sid', 'sub', 'tv', 'ver']);
    expect(JSON.stringify(rawPayload)).not.toMatch(/role|permission|phone|mobile/iu);
  });
});
