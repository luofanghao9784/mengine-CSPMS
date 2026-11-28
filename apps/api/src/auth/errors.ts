/**
 * 鉴权库的类型化错误。
 *
 * 所有错误文案都是**固定字符串**：不拼接口令、令牌、哈希或密钥，也不拼接底层库的 message。
 * 这样调用方把 `error.message` 直接写进响应或日志时，不会带出敏感值。
 * 底层异常仍然通过 `cause` 保留，只供服务端排障使用，不参与任何对外文案。
 */

/** 口令相关错误码。 */
export type PasswordErrorCode =
  | 'PASSWORD_PARAMETERS_INVALID'
  | 'PASSWORD_EMPTY'
  | 'PASSWORD_TOO_LONG'
  | 'PASSWORD_HASH_INVALID'
  | 'PASSWORD_HASH_FAILED';

/** 令牌相关错误码；每个失败原因一个码，调用方可据此区分处理。 */
export type TokenErrorCode =
  | 'TOKEN_CONFIG_INVALID'
  | 'TOKEN_SUBJECT_INVALID'
  | 'TOKEN_MALFORMED'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_SIGNATURE_INVALID'
  | 'TOKEN_ALGORITHM_NOT_ALLOWED'
  | 'TOKEN_CLAIM_INVALID'
  | 'TOKEN_SIGN_FAILED'
  | 'TOKEN_VERIFICATION_FAILED';

export type AuthErrorCode = PasswordErrorCode | TokenErrorCode;

/** 鉴权库错误的基类；`code` 是稳定的程序判别依据，`message` 不含任何敏感值。 */
export class AuthError extends Error {
  readonly code: AuthErrorCode;

  constructor(code: AuthErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AuthError';
    this.code = code;
  }
}

/** 口令哈希、校验与参数识别中的错误。 */
export class PasswordError extends AuthError {
  constructor(code: PasswordErrorCode, message: string, options?: ErrorOptions) {
    super(code, message, options);
    this.name = 'PasswordError';
  }
}

/** 令牌签发与校验中的错误。 */
export class TokenError extends AuthError {
  constructor(code: TokenErrorCode, message: string, options?: ErrorOptions) {
    super(code, message, options);
    this.name = 'TokenError';
  }
}
