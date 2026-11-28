/** 数据访问层与成员规则的类型化错误；消息不含口令、哈希或连接串。 */

export const DATA_ERROR_CODES = {
  notOwner: 'DATA_NOT_OWNER',
  wrongTenant: 'DATA_WRONG_TENANT',
  cannotManageCompanyAdmin: 'DATA_CANNOT_MANAGE_COMPANY_ADMIN',
  transferInvalidTarget: 'DATA_TRANSFER_INVALID_TARGET',
  cannotDeactivateOwner: 'DATA_CANNOT_DEACTIVATE_OWNER',
  userNotFound: 'DATA_USER_NOT_FOUND',
  memberNotFound: 'DATA_MEMBER_NOT_FOUND',
} as const;

export type DataErrorCode = (typeof DATA_ERROR_CODES)[keyof typeof DATA_ERROR_CODES];

export class DataError extends Error {
  readonly code: DataErrorCode;

  constructor(code: DataErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DataError';
    this.code = code;
  }
}