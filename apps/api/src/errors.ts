/** 统一错误响应：所有非 2xx 响应都使用 `{ code, message, requestId }` 这个结构。 */
export const ERROR_CODES = {
  invalidRequestId: 'INVALID_REQUEST_ID',
  invalidRequest: 'INVALID_REQUEST',
  notFound: 'NOT_FOUND',
  internalError: 'INTERNAL_ERROR',
  /** 就绪检查失败：数据库连不上或未配置。 */
  databaseUnavailable: 'DATABASE_UNAVAILABLE',
  unauthenticated: 'UNAUTHENTICATED',
  invalidCredentials: 'INVALID_CREDENTIALS',
  accountDisabled: 'ACCOUNT_DISABLED',
  loginRateLimited: 'LOGIN_RATE_LIMITED',
  oldPasswordIncorrect: 'OLD_PASSWORD_INCORRECT',
  passwordConfirmMismatch: 'PASSWORD_CONFIRM_MISMATCH',
  passwordUnchanged: 'PASSWORD_UNCHANGED',
  passwordPolicy: 'PASSWORD_POLICY',
  passwordChangeConflict: 'PASSWORD_CHANGE_CONFLICT',
  forbidden: 'FORBIDDEN',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export interface ErrorBody {
  readonly code: ErrorCode;
  readonly message: string;
  readonly requestId: string;
}

export function buildErrorBody(code: ErrorCode, message: string, requestId: string): ErrorBody {
  return { code, message, requestId };
}
