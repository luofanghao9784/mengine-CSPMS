import { randomUUID } from 'node:crypto';

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import '../session/session-types.ts';

import { passwordHashPolicyFrom, tokenServiceConfigFrom } from '../auth/config.ts';
/** 登录「账号不存在」分支用的固定假哈希，使校验耗时接近真实路径。 */
const DUMMY_LOGIN_PASSWORD_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$VGVzdFNhbHQ$VGVzdEhhc2hWYWx1ZVRlc3RBcHB0ZXN0';
import { MAX_PASSWORD_BYTES, MAX_PASSWORD_CHARS, MAX_PHONE_CHARS } from '../auth/constants.ts';
import { createAuthSession, findAuthSessionForUser, revokeAllAuthSessionsForUser, revokeAuthSession } from '../data/auth-sessions.ts';
import { isDbUnavailableError } from '../data/db-unavailable.ts';
import {
  isLoginBlockedByDisabledTenants,
  isLoginBlockedByNoEffectiveAffiliation,
  isLoginBlockedByNoWorkspace,
} from '../data/tenant-access.ts';
import { hashPassword, verifyPassword } from '../auth/password.ts';
import { PasswordError } from '../auth/errors.ts';
import { createTokenService, type TokenService } from '../auth/token.ts';
import type { Db } from '../data/db.ts';
import {
  changeUserPassword,
  findCredentialById,
  findCredentialByPhone,
  recordAuthEvent,
  updatePasswordHash,
} from '../data/users.ts';
import { ERROR_CODES, buildErrorBody } from '../errors.ts';
import type { AppLogger } from '../logging.ts';
import type { ApiEnv } from '../env.ts';
import {
  checkLoginRateLimit,
  checkPasswordChangeRateLimit,
  clearLoginFailuresForPhone,
  clearPasswordChangeFailuresForUser,
  loginRateLimitPolicyFrom,
  recordLoginFailure,
  recordPasswordChangeFailure,
} from '../session/rate-limit.ts';

const MIN_NEW_PASSWORD_CHARS = 8;

const loginBodySchema = z.object({
  phone: z.string().min(1).max(MAX_PHONE_CHARS),
  password: z.string().min(1).max(MAX_PASSWORD_CHARS),
  /** 「记住登录」：签发的令牌与服务端会话使用较长有效期。缺省按不记住处理。 */
  remember: z.boolean().optional().default(false),
  wechat: z.boolean().optional().default(false),
});

const changePasswordBodySchema = z.object({
  oldPassword: z.string().min(1).max(MAX_PASSWORD_CHARS),
  newPassword: z.string().min(1).max(MAX_PASSWORD_CHARS),
  confirmPassword: z.string().min(1).max(MAX_PASSWORD_CHARS),
});

const INVALID_CREDENTIALS_MESSAGE = '未能获取您的权限信息，请确认用户名或密码是否正确';
const LOGIN_RATE_LIMITED_MESSAGE = '尝试次数过多，请稍后再试';
const PASSWORD_CHANGE_RATE_LIMITED_MESSAGE = '修改密码尝试次数过多，请稍后再试';

export interface AuthRoutesDeps {
  readonly env: ApiEnv;
  readonly db: Db | null;
  readonly logger: AppLogger;
  readonly tokenService: TokenService;
}

function databaseUnavailable(reply: FastifyReply, requestId: string): void {
  reply
    .code(503)
    .type('application/json; charset=utf-8')
    .send(buildErrorBody(ERROR_CODES.databaseUnavailable, '数据库不可用，服务未就绪', requestId));
}

function passwordChangeConflict(reply: FastifyReply, requestId: string): void {
  reply
    .code(409)
    .type('application/json; charset=utf-8')
    .send(buildErrorBody(ERROR_CODES.passwordChangeConflict, '密码已变更，请重新登录后再试', requestId));
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): { ok: true; data: T } | { ok: false } {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return { ok: false };
  }
  return { ok: true, data: parsed.data };
}

function assertNewPasswordPolicy(password: string): string | null {
  if (password.length < MIN_NEW_PASSWORD_CHARS) {
    return '新密码长度不得少于 8 位';
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    return `新密码过长：UTF-8 编码后不得超过 ${MAX_PASSWORD_BYTES} 字节`;
  }
  return null;
}

interface IssuedAuthSession {
  readonly token: string;
  readonly expiresAt: string;
}

class LoginCredentialChanged extends Error {}
class LoginAccountDisabled extends Error {}

async function findLoginBlock(db: Db, userId: string) {
  // F-88：公司停用时吊销已有会话，登录时再检查是否还有可用公司。
  if (await isLoginBlockedByDisabledTenants(db, userId)) {
    return { code: ERROR_CODES.tenantDisabled, message: '所属公司已停用，请联系平台管理员' };
  }
  // PC-3：拒绝从未关联公司或项目的账号登录。
  if (await isLoginBlockedByNoWorkspace(db, userId)) {
    return { code: ERROR_CODES.noWorkspace, message: '当前账号未关联公司或项目，无法登录，请联系管理员' };
  }
  // F-97-7 / PC-57 ⑪：拒绝已失去最后一个可用归属的外部联系人登录。
  if (await isLoginBlockedByNoEffectiveAffiliation(db, userId)) {
    return { code: ERROR_CODES.noWorkspace, message: '当前账号暂无可用的参建单位归属，无法登录，请联系管理员' };
  }
  return null;
}

/** 签发令牌并写入服务端会话；登录与强制改密后重新签发共用同一套写法。 */
async function issueAuthSession(
  db: Db,
  deps: AuthRoutesDeps,
  userId: string,
  tokenVersion: number,
  ttlSeconds: number,
  isWechat: boolean,
): Promise<IssuedAuthSession> {
  const sessionId = randomUUID();
  const signed = await deps.tokenService.sign(userId, {
    tokenVersion,
    sessionId,
    ttlSeconds,
  });
  await createAuthSession(db, {
    id: sessionId,
    userId,
    isWechat,
    expiresAt: new Date(signed.payload.exp * 1000),
  });
  return {
    token: signed.token,
    expiresAt: new Date(signed.payload.exp * 1000).toISOString(),
  };
}

export function registerAuthRoutes(app: FastifyInstance, deps: AuthRoutesDeps): void {
  const passwordPolicy = passwordHashPolicyFrom(deps.env);
  const loginRateLimitPolicy = loginRateLimitPolicyFrom(deps.env);

  const requireDb = async (request: FastifyRequest, reply: FastifyReply): Promise<Db | null> => {
    if (deps.db === null) {
      databaseUnavailable(reply, request.id);
      return null;
    }
    return deps.db;
  };

  const handleDbError = (request: FastifyRequest, reply: FastifyReply, error: unknown): boolean => {
    if (isDbUnavailableError(error)) {
      deps.logger.warn(
        { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
        'database query failed',
      );
      databaseUnavailable(reply, request.id);
      return true;
    }
    return false;
  };

  app.post('/auth/login', { config: { access: { public: true } } }, async (request, reply) => {
    const db = await requireDb(request, reply);
    if (db === null) {
      return;
    }

    const parsed = parseBody(loginBodySchema, request.body);
    if (!parsed.ok) {
      reply
        .code(400)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.invalidRequest, '有字段未填写或格式错误！', request.id));
      return;
    }

    const { phone, password, remember } = parsed.data;
    const sourceIp = request.ip;

    let rateGate;
    try {
      rateGate = await checkLoginRateLimit(
      db,
      loginRateLimitPolicy,
      phone,
      sourceIp,
        deps.env.APP_ENV,
      );
    } catch (error) {
      if (handleDbError(request, reply, error)) {
        return;
      }
      throw error;
    }
    if (rateGate.blocked) {
      reply
        .code(429)
        .header('Retry-After', String(rateGate.retryAfterSeconds))
        .type('application/json; charset=utf-8')
        .send(
          buildErrorBody(ERROR_CODES.loginRateLimited, LOGIN_RATE_LIMITED_MESSAGE, request.id),
        );
      return;
    }

    let credential;
    try {
      credential = await findCredentialByPhone(db, phone);
    } catch (error) {
      if (handleDbError(request, reply, error)) {
        return;
      }
      throw error;
    }
    const hashToVerify = credential?.passwordHash ?? DUMMY_LOGIN_PASSWORD_HASH;
    let verification;
    try {
      verification = await verifyPassword(hashToVerify, password, passwordPolicy);
    } catch (error) {
      deps.logger.error(
        { requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' },
        'login password verify failed',
      );
      reply
        .code(500)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.internalError, '服务器内部错误', request.id));
      return;
    }

    if (!verification.ok || credential === null) {
      await recordLoginFailure(db, loginRateLimitPolicy, phone, sourceIp, deps.env.APP_ENV);
      reply
        .code(401)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.invalidCredentials, INVALID_CREDENTIALS_MESSAGE, request.id));
      return;
    }

    if (!credential.isActive) {
      reply
        .code(403)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.accountDisabled, '账号已停用，请联系公司管理员', request.id));
      return;
    }

    let credentialBeforeRehash;
    try {
      credentialBeforeRehash = verification.needsRehash ? await findCredentialById(db, credential.id) : null;
    } catch (error) {
      if (handleDbError(request, reply, error)) {
        return;
      }
      throw error;
    }
    if (credentialBeforeRehash !== null && !credentialBeforeRehash.isActive) {
      reply
        .code(403)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.accountDisabled, '账号已停用，请联系公司管理员', request.id));
      return;
    }

    let expectedPasswordHash = credential.passwordHash;
    if (verification.needsRehash) {
      try {
        const upgraded = await hashPassword(password, passwordPolicy);
        const updated = await updatePasswordHash(db, credential.id, credential.passwordHash, upgraded);
        if (updated) {
          expectedPasswordHash = upgraded;
        } else {
          deps.logger.warn(
            { requestId: request.id, userId: credential.id },
            'login password rehash skipped',
          );
        }
      } catch (error) {
        deps.logger.error(
          {
            requestId: request.id,
            userId: credential.id,
            errorName: error instanceof Error ? error.name : 'unknown',
          },
          'login password rehash failed',
        );
      }
    }

    let login;
    try {
      const block = await findLoginBlock(db, credential.id);
      login = await db.transaction(async (tx) => {
        // 按验密时的用户 ID 加锁，直到会话写入完成；凭据变动优先于门闸结果。
        const { rows: [current] } = await tx.query<{
          id: string;
          phone: string;
          password_hash: string;
          token_version: number;
          is_active: boolean;
          display_name: string;
          must_change_password: boolean;
        }>(
          `SELECT id, phone, password_hash, token_version, is_active, display_name, must_change_password
           FROM users WHERE id = $1 FOR SHARE`,
          [credential.id],
        );
        if (current !== undefined && !current.is_active) {
          // 与改动前口径一致：验密后被停用仍回 403 ACCOUNT_DISABLED。
          throw new LoginAccountDisabled();
        }
        if (
          current === undefined ||
          current.phone !== credential.phone ||
          current.password_hash !== expectedPasswordHash ||
          current.token_version !== credential.tokenVersion
        ) {
          throw new LoginCredentialChanged();
        }
        if (block !== null) {
          return { block };
        }

        const issued = await issueAuthSession(
          tx,
          deps,
          credential.id,
          credential.tokenVersion,
          remember ? deps.env.TOKEN_REMEMBER_TTL_SECONDS : deps.env.TOKEN_TTL_SECONDS,
          parsed.data.wechat,
        );
        await clearLoginFailuresForPhone(tx, phone);
        return {
          issued,
          mustChangePassword: current.must_change_password,
          user: { id: current.id, displayName: current.display_name },
        };
      });
    } catch (error) {
      if (error instanceof LoginAccountDisabled) {
        reply
          .code(403)
          .type('application/json; charset=utf-8')
          .send(buildErrorBody(ERROR_CODES.accountDisabled, '账号已停用，请联系公司管理员', request.id));
        return;
      }
      if (error instanceof LoginCredentialChanged) {
        reply
          .code(401)
          .type('application/json; charset=utf-8')
          .send(buildErrorBody(ERROR_CODES.invalidCredentials, INVALID_CREDENTIALS_MESSAGE, request.id));
        return;
      }
      if (handleDbError(request, reply, error)) {
        return;
      }
      throw error;
    }
    if (login.block !== undefined) {
      reply
        .code(403)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(login.block.code, login.block.message, request.id));
      return;
    }

    reply.type('application/json; charset=utf-8').send({
      token: login.issued.token,
      expiresAt: login.issued.expiresAt,
      mustChangePassword: login.mustChangePassword,
      user: login.user,
    });
  });

  app.post('/auth/change_password', { config: { access: { authenticated: true } } }, async (request, reply) => {
    const db = await requireDb(request, reply);
    if (db === null || request.session === undefined) {
      return;
    }

    const parsed = parseBody(changePasswordBodySchema, request.body);
    if (!parsed.ok) {
      reply
        .code(400)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.invalidRequest, '有字段未填写或格式错误！', request.id));
      return;
    }

    const { oldPassword, newPassword, confirmPassword } = parsed.data;

    if (newPassword !== confirmPassword) {
      reply
        .code(400)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.passwordConfirmMismatch, '两次输入的密码不一致', request.id));
      return;
    }

    if (oldPassword === newPassword) {
      reply
        .code(400)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.passwordUnchanged, '新密码不能与当前密码相同', request.id));
      return;
    }

    const policyMessage = assertNewPasswordPolicy(newPassword);
    if (policyMessage !== null) {
      reply
        .code(400)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.passwordPolicy, policyMessage, request.id));
      return;
    }

    const sessionTokenVersion = request.session.tokenVersion;
    const credential = await findCredentialById(db, request.session.userId);
    if (credential === null || !credential.isActive) {
      reply
        .code(401)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.unauthenticated, '未认证', request.id));
      return;
    }
    // F-90-HD-6c：以通过鉴权的会话版本为准；鉴权后版本已变（重置口令、强制下线等）即视为冲突。
    if (credential.tokenVersion !== sessionTokenVersion) {
      passwordChangeConflict(reply, request.id);
      return;
    }

    // 改密限流先于旧密码校验：锁定期内即使旧密码正确也拒绝（F-94 / M2）。
    let changeGate;
    try {
      changeGate = await checkPasswordChangeRateLimit(
        db,
        loginRateLimitPolicy,
        request.session.userId,
        request.ip,
        deps.env.APP_ENV,
      );
    } catch (error) {
      if (handleDbError(request, reply, error)) {
        return;
      }
      throw error;
    }
    if (changeGate.blocked) {
      reply
        .code(429)
        .header('Retry-After', String(changeGate.retryAfterSeconds))
        .type('application/json; charset=utf-8')
        .send(
          buildErrorBody(
            ERROR_CODES.passwordChangeRateLimited,
            PASSWORD_CHANGE_RATE_LIMITED_MESSAGE,
            request.id,
          ),
        );
      return;
    }

    let oldCheck;
    try {
      oldCheck = await verifyPassword(credential.passwordHash, oldPassword, passwordPolicy);
    } catch (error) {
      deps.logger.error({ requestId: request.id, errorName: error instanceof Error ? error.name : 'unknown' }, 'change password verify failed');
      reply
        .code(500)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.internalError, '服务器内部错误', request.id));
      return;
    }

    if (!oldCheck.ok) {
      try {
        await recordPasswordChangeFailure(
          db,
          request.session.userId,
          request.ip,
          deps.env.APP_ENV,
        );
      } catch (error) {
        if (handleDbError(request, reply, error)) {
          return;
        }
        throw error;
      }
      reply
        .code(400)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.oldPasswordIncorrect, '原密码不正确', request.id));
      return;
    }

    let newHash: string;
    try {
      newHash = await hashPassword(newPassword, passwordPolicy);
    } catch (error) {
      if (error instanceof PasswordError && (error.code === 'PASSWORD_TOO_LONG' || error.code === 'PASSWORD_EMPTY')) {
        reply
          .code(400)
          .type('application/json; charset=utf-8')
          .send(buildErrorBody(ERROR_CODES.passwordPolicy, error.message, request.id));
        return;
      }
      throw error;
    }

    const sessionUserId = request.session.userId;
    // 强制改密：本次请求进来时标志为 true 才重新签发会话，用户改完直接进入系统。
    const mustIssueNewSession = request.session.mustChangePassword === true;
    const previousSessionId = request.session.sessionId;
    // 重签沿用原会话的「记住登录」选择：只有原令牌有效期正好等于记住登录时长才继续用长时长；
    // 对不上（普通会话，或配置已变更）一律按普通时长签发，绝不把短会话延长成记住登录。
    const reissueTtlSeconds =
      request.session.tokenTtlSeconds === deps.env.TOKEN_REMEMBER_TTL_SECONDS
        ? deps.env.TOKEN_REMEMBER_TTL_SECONDS
        : deps.env.TOKEN_TTL_SECONDS;

    let changed;
    try {
      changed = await db.transaction(async (tx) => {
        const updated = await changeUserPassword(tx, {
          userId: sessionUserId,
          expectedTokenVersion: sessionTokenVersion,
          expectedPasswordHash: credential.passwordHash,
          passwordHash: newHash,
        });
        if (updated === null) {
          return null;
        }
        // 改密成功后该用户所有旧会话立即失效；与改密写入同事务，失败整体回滚。
        await revokeAllAuthSessionsForUser(tx, sessionUserId);
        await clearPasswordChangeFailuresForUser(tx, sessionUserId);
        await recordAuthEvent(tx, {
          eventType: 'password_change',
          actorUserId: sessionUserId,
          targetUserId: sessionUserId,
          ipAddress: request.ip,
        });
        // 强制改密后紧接着签发新会话；签发失败同样触发回滚，旧会话不会被误吊销。
        let issued: IssuedAuthSession | null = null;
        if (mustIssueNewSession) {
          const previous = await findAuthSessionForUser(tx, previousSessionId, sessionUserId);
          if (!previous) throw new Error('改密前的会话不存在');
          issued = await issueAuthSession(
            tx, deps, updated.id, updated.tokenVersion, reissueTtlSeconds, previous.isWechat,
          );
        }
        return { updated, issued };
      });
    } catch (error) {
      if (handleDbError(request, reply, error)) {
        return;
      }
      throw error;
    }
    if (changed === null) {
      passwordChangeConflict(reply, request.id);
      return;
    }
    if (changed.issued !== null) {
      reply.type('application/json; charset=utf-8').send({
        token: changed.issued.token,
        expiresAt: changed.issued.expiresAt,
        mustChangePassword: false,
        user: { id: changed.updated.id, displayName: changed.updated.displayName },
      });
      return;
    }
    reply.code(204).send();
  });

  app.post('/auth/logout', { config: { access: { authenticated: true } } }, async (request, reply) => {
    const db = await requireDb(request, reply);
    if (db === null || request.session === undefined) {
      return;
    }

    let revoked;
    try {
      revoked = await revokeAuthSession(db, {
        sessionId: request.session.sessionId,
        userId: request.session.userId,
      });
    } catch (error) {
      if (handleDbError(request, reply, error)) {
        return;
      }
      throw error;
    }

    // 鉴权与吊销之间会话被并发吊销时按未认证处理，重复登出同一令牌即走这里或前置 401。
    if (!revoked) {
      reply
        .code(401)
        .type('application/json; charset=utf-8')
        .send(buildErrorBody(ERROR_CODES.unauthenticated, '未认证', request.id));
      return;
    }
    reply.code(204).send();
  });
}

export function createTokenServiceFromEnv(env: ApiEnv): TokenService {
  return createTokenService(tokenServiceConfigFrom(env));
}