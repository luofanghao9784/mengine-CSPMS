import { decodeProtectedHeader, errors, SignJWT, jwtVerify } from 'jose';

import { MAX_TOKEN_TTL_SECONDS, MAX_CLOCK_TOLERANCE_SECONDS, MIN_SECRET_BYTES } from './constants.ts';
import { TokenError } from './errors.ts';

/**
 * 访问令牌：HS256 签名，密钥由调用方从环境变量取来传入，本模块不读环境变量、不读库。
 *
 * 载荷只放 `sub`、`iat`、`exp`、`ver`、`tv`、`sid` 六项：
 * - 不放角色、权限、手机号等业务字段。JWT 载荷只是 base64url 编码，不是加密，
 *   拿到令牌的人都能解开看；权限必须在服务端按库查，不能信令牌里的声明。
 * - `ver` 为载荷格式版本；`tv` 对应 `users.token_version`，改密/停用后旧令牌失效。
 * - `sid` 对应 `auth_sessions.id`，登出只吊销当前会话，不影响同一用户的其它令牌。
 *
 * 失败一律抛 `TokenError`，`code` 区分「格式不对 / 过期 / 签名不对 / 算法被改 / 缺字段」，
 * 不返回 `null`，也不把底层库的 message 透出去（它可能带上令牌片段）。
 */

/** 本模块唯一接受的签名算法；`none` 与其它算法一律拒绝。 */
export const TOKEN_ALGORITHM = 'HS256';

/** 载荷字段白名单；签发只写这些键，校验时也按这份列表判断缺字段。 */
export const TOKEN_CLAIM_KEYS = ['sub', 'iat', 'exp', 'ver', 'tv', 'sid'] as const;

/** 当前载荷格式版本；`ver` 低于此值的令牌一律拒绝。 */
export const CURRENT_TOKEN_PAYLOAD_VERSION = 3;

const MAX_SUBJECT_LENGTH = 256;
const MIN_TTL_SECONDS = 1;

/** 校验通过后返回的载荷；字段与令牌里的一致，不做任何业务扩展。 */
export interface AccessTokenPayload {
  readonly sub: string;
  /** 签发时间，Unix 秒。 */
  readonly iat: number;
  /** 过期时间，Unix 秒。 */
  readonly exp: number;
  /** 载荷格式版本，当前为 3。 */
  readonly ver: number;
  /** 用户 `users.token_version`，改密或停用后旧令牌失效。 */
  readonly tv: number;
  /** 服务端会话 id；登出按此吊销当前会话。 */
  readonly sid: string;
}

export interface SignTokenOptions {
  /** 写入 `tv` 的用户令牌版本号。 */
  readonly tokenVersion: number;
  /** 登录时新建的 `auth_sessions.id`，写入 `sid`。 */
  readonly sessionId: string;
  /**
   * 本次签发的有效期，秒；不传时用服务配置的默认有效期。
   * 登录按「记住登录」选择较短或较长有效期，会话过期时间随之对齐。
   */
  readonly ttlSeconds?: number;
}

export interface TokenServiceConfig {
  /** HS256 密钥，至少 32 字节；由调用方从环境变量取来。 */
  readonly secret: string | Uint8Array;
  /** 有效期，秒。 */
  readonly ttlSeconds: number;
  /** 时钟漂移容忍，秒；默认 0，即不额外放宽。 */
  readonly clockToleranceSeconds?: number;
  /** 写进 `ver` 的载荷格式版本，默认 {@link CURRENT_TOKEN_PAYLOAD_VERSION}。 */
  readonly version?: number;
  /** 取当前时间的函数（毫秒），默认 `Date.now`；只为测试注入，业务代码不要传。 */
  readonly now?: () => number;
}

export interface SignedToken {
  readonly token: string;
  readonly payload: AccessTokenPayload;
}

export interface TokenService {
  /** 签发访问令牌。 */
  sign(subject: string, options: SignTokenOptions): Promise<SignedToken>;
  /** 校验访问令牌；不合法时抛 `TokenError`。 */
  verify(token: string): Promise<AccessTokenPayload>;
  readonly ttlSeconds: number;
  readonly clockToleranceSeconds: number;
  readonly version: number;
}

function assertIntegerInRange(name: string, value: number, min: number, max: number): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new TokenError('TOKEN_CONFIG_INVALID', `令牌配置不合法：${name} 必须是 ${min}-${max} 之间的整数`);
  }
}

/**
 * 密钥校验。失败文案只说长度不够或全为空白，不回显密钥内容——
 * 环境变量校验阶段会把这条错误写进启动日志，日志里不能出现密钥。
 */
function normalizeSecret(secret: string | Uint8Array): Uint8Array {
  const bytes = typeof secret === 'string' ? new TextEncoder().encode(secret) : secret;
  if (bytes.byteLength < MIN_SECRET_BYTES) {
    throw new TokenError(
      'TOKEN_CONFIG_INVALID',
      `令牌配置不合法：HS256 签名密钥不得少于 ${MIN_SECRET_BYTES} 字节`,
    );
  }
  // 一串空格长度达标但没有任何熵，等同于没配密钥，启动阶段就拒掉。
  if (bytes.every((byte) => byte === 0x20)) {
    throw new TokenError('TOKEN_CONFIG_INVALID', '令牌配置不合法：HS256 签名密钥不能全是空白字符');
  }
  return bytes;
}

function assertSubject(subject: string): void {
  if (subject.length === 0) {
    throw new TokenError('TOKEN_SUBJECT_INVALID', '令牌主体不能为空');
  }
  if (subject.length > MAX_SUBJECT_LENGTH) {
    throw new TokenError('TOKEN_SUBJECT_INVALID', `令牌主体过长：不得超过 ${MAX_SUBJECT_LENGTH} 个字符`);
  }
  // 控制字符在日志、CSV 导出、终端里都会出问题，签发前就拒绝。
  // 用码位判断而不是正则，避免「控制字符正则」这类容易写错的模式。
  for (const character of subject) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x20 || codePoint === 0x7f) {
      throw new TokenError('TOKEN_SUBJECT_INVALID', '令牌主体不能包含控制字符');
    }
  }
}

function assertSessionId(sessionId: string): void {
  if (sessionId.length === 0 || sessionId.length > MAX_SUBJECT_LENGTH) {
    throw new TokenError('TOKEN_CLAIM_INVALID', '令牌会话 ID 长度不合法');
  }
  for (const character of sessionId) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x20 || codePoint === 0x7f) {
      throw new TokenError('TOKEN_CLAIM_INVALID', '令牌会话 ID 不能包含控制字符');
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 取一个必须是整数的载荷字段；缺失或类型不符都抛 `TOKEN_CLAIM_INVALID`。 */
function readIntegerClaim(payload: Record<string, unknown>, name: string): number {
  const value = payload[name];
  if (value === undefined) {
    throw new TokenError('TOKEN_CLAIM_INVALID', `令牌载荷缺少字段 ${name}`);
  }
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new TokenError('TOKEN_CLAIM_INVALID', `令牌载荷的 ${name} 必须是整数`);
  }
  return value;
}

/** 把 jose 返回的载荷收成 `AccessTokenPayload`；类型不符时抛 `TOKEN_CLAIM_INVALID`。 */
function toAccessTokenPayload(payload: unknown): AccessTokenPayload {
  if (!isRecord(payload)) {
    throw new TokenError('TOKEN_CLAIM_INVALID', '令牌载荷不是对象');
  }
  const sub = payload['sub'];
  if (typeof sub !== 'string' || sub.length === 0) {
    throw new TokenError('TOKEN_CLAIM_INVALID', '令牌载荷的 sub 必须是非空字符串');
  }
  const sid = payload['sid'];
  if (typeof sid !== 'string' || sid.length === 0) {
    throw new TokenError('TOKEN_CLAIM_INVALID', '令牌载荷的 sid 必须是非空字符串');
  }
  return {
    sub,
    iat: readIntegerClaim(payload, 'iat'),
    exp: readIntegerClaim(payload, 'exp'),
    ver: readIntegerClaim(payload, 'ver'),
    tv: readIntegerClaim(payload, 'tv'),
    sid,
  };
}

/** jose 的错误按类型折叠成我们的 `TokenErrorCode`；不认识的错误按校验失败处理，不吞掉。 */
function mapJoseError(error: unknown): TokenError {
  if (error instanceof TokenError) return error;
  if (error instanceof errors.JWTExpired) {
    return new TokenError('TOKEN_EXPIRED', '令牌已过期', { cause: error });
  }
  if (error instanceof errors.JWSSignatureVerificationFailed) {
    return new TokenError('TOKEN_SIGNATURE_INVALID', '令牌签名校验失败', { cause: error });
  }
  if (error instanceof errors.JOSEAlgNotAllowed) {
    return new TokenError('TOKEN_ALGORITHM_NOT_ALLOWED', '令牌签名算法不被允许', { cause: error });
  }
  if (error instanceof errors.JWTClaimValidationFailed) {
    return new TokenError('TOKEN_CLAIM_INVALID', '令牌字段校验失败', { cause: error });
  }
  if (error instanceof errors.JOSEError) {
    return new TokenError('TOKEN_MALFORMED', '令牌格式不合法', { cause: error });
  }
  return new TokenError('TOKEN_VERIFICATION_FAILED', '令牌校验失败', { cause: error });
}

/**
 * 创建令牌服务。配置不合法（密钥太短、有效期或漂移容忍越界）时立即抛错，
 * 让进程在启动阶段就失败，而不是等到签发第一个令牌才发现。
 */
export function createTokenService(config: TokenServiceConfig): TokenService {
  const secret = normalizeSecret(config.secret);
  assertIntegerInRange('ttlSeconds', config.ttlSeconds, MIN_TTL_SECONDS, MAX_TOKEN_TTL_SECONDS);
  const clockToleranceSeconds = config.clockToleranceSeconds ?? 0;
  assertIntegerInRange('clockToleranceSeconds', clockToleranceSeconds, 0, MAX_CLOCK_TOLERANCE_SECONDS);
  const version = config.version ?? CURRENT_TOKEN_PAYLOAD_VERSION;
  assertIntegerInRange('version', version, 1, Number.MAX_SAFE_INTEGER);
  const now = config.now ?? Date.now;

  return {
    ttlSeconds: config.ttlSeconds,
    clockToleranceSeconds,
    version,

    async sign(subject: string, options: SignTokenOptions): Promise<SignedToken> {
      assertSubject(subject);
      assertSessionId(options.sessionId);
      assertIntegerInRange('tokenVersion', options.tokenVersion, 0, Number.MAX_SAFE_INTEGER);
      const ttlSeconds = options.ttlSeconds ?? config.ttlSeconds;
      assertIntegerInRange('ttlSeconds', ttlSeconds, MIN_TTL_SECONDS, MAX_TOKEN_TTL_SECONDS);
      const issuedAt = Math.floor(now() / 1000);
      const expiresAt = issuedAt + ttlSeconds;
      let token: string;
      try {
        token = await new SignJWT({ ver: version, tv: options.tokenVersion, sid: options.sessionId })
          .setProtectedHeader({ alg: TOKEN_ALGORITHM, typ: 'JWT' })
          .setSubject(subject)
          .setIssuedAt(issuedAt)
          .setExpirationTime(expiresAt)
          .sign(secret);
      } catch (error) {
        throw new TokenError('TOKEN_SIGN_FAILED', '令牌签发失败', { cause: error });
      }
      return {
        token,
        payload: {
          sub: subject,
          iat: issuedAt,
          exp: expiresAt,
          ver: version,
          tv: options.tokenVersion,
          sid: options.sessionId,
        },
      };
    },

    async verify(token: string): Promise<AccessTokenPayload> {
      // 先单独读头部：`alg: none` 与其他算法必须在验签前就拒掉，
      // 由我们自己判定，不依赖底层库对不同算法的报错差异。
      let algorithm: unknown;
      try {
        algorithm = decodeProtectedHeader(token).alg;
      } catch (error) {
        throw new TokenError('TOKEN_MALFORMED', '令牌格式不合法', { cause: error });
      }
      if (algorithm !== TOKEN_ALGORITHM) {
        throw new TokenError('TOKEN_ALGORITHM_NOT_ALLOWED', '令牌签名算法不被允许');
      }
      let payload: unknown;
      try {
        const result = await jwtVerify(token, secret, {
          algorithms: [TOKEN_ALGORITHM],
          requiredClaims: [...TOKEN_CLAIM_KEYS],
          clockTolerance: clockToleranceSeconds,
          currentDate: new Date(now()),
        });
        payload = result.payload;
      } catch (error) {
        throw mapJoseError(error);
      }
      const parsed = toAccessTokenPayload(payload);
      if (parsed.ver !== version) {
        throw new TokenError('TOKEN_CLAIM_INVALID', '令牌载荷格式版本不匹配');
      }
      return parsed;
    },
  };
}
