/** 数据访问层与成员规则的类型化错误；消息不含口令、哈希或连接串。 */

export const DATA_ERROR_CODES = {
  notOwner: 'DATA_NOT_OWNER',
  wrongTenant: 'DATA_WRONG_TENANT',
  cannotManageCompanyAdmin: 'DATA_CANNOT_MANAGE_COMPANY_ADMIN',
  transferInvalidTarget: 'DATA_TRANSFER_INVALID_TARGET',
  cannotDeactivateOwner: 'DATA_CANNOT_DEACTIVATE_OWNER',
  userNotFound: 'DATA_USER_NOT_FOUND',
  userInactive: 'DATA_USER_INACTIVE',
  memberNotFound: 'DATA_MEMBER_NOT_FOUND',
  memberInactive: 'DATA_MEMBER_INACTIVE',
  memberAlreadyExists: 'DATA_MEMBER_ALREADY_EXISTS',
  /** 资料编辑要改的手机号已被其他用户占用（不区分公司、不泄露持有者信息）。 */
  memberPhoneExists: 'DATA_MEMBER_PHONE_EXISTS',
  /** 资料编辑携带的 updatedAt 与库中 users.updated_at 不一致（并发修改）。 */
  memberUpdateConflict: 'DATA_MEMBER_UPDATE_CONFLICT',
  cannotAssignCompanyAdminDirectly: 'DATA_CANNOT_ASSIGN_COMPANY_ADMIN_DIRECTLY',
  tenantExists: 'DATA_TENANT_EXISTS',
  memberKindPositionMismatch: 'DATA_MEMBER_KIND_POSITION_MISMATCH',
  invalidPositionRole: 'DATA_INVALID_POSITION_ROLE',
  /** 外部联系人访问位非法，或该单位类型（施工单位）不允许提交访问位。 */
  invalidPartyAccess: 'DATA_INVALID_PARTY_ACCESS',
  projectNotFound: 'DATA_PROJECT_NOT_FOUND',
  projectClosed: 'DATA_PROJECT_CLOSED',
  invalidDateRange: 'DATA_INVALID_DATE_RANGE',
  projectCodeConflict: 'DATA_PROJECT_CODE_CONFLICT',
  memberHasActiveProjectPosition: 'DATA_MEMBER_HAS_ACTIVE_PROJECT_POSITION',
  staffInvalid: 'DATA_STAFF_INVALID',
  /** 该成员已在本项目普通人员岗位在册。 */
  staffAlreadyActive: 'DATA_STAFF_ALREADY_ACTIVE',
  /** 目标行是总监/外部单位成员或已移出，不能经普通人员接口调整。 */
  staffTargetNotAllowed: 'DATA_STAFF_TARGET_NOT_ALLOWED',
  /** 目标项目成员不存在，或不属于当前项目/公司（不泄露跨公司存在性）。 */
  staffMemberNotFound: 'DATA_STAFF_MEMBER_NOT_FOUND',
  permissionDenied: 'DATA_PERMISSION_DENIED',
  recordNotFound: 'DATA_RECORD_NOT_FOUND',
  recordLocked: 'DATA_RECORD_LOCKED',
  recordStatusConflict: 'DATA_RECORD_STATUS_CONFLICT',
  projectNotWritable: 'DATA_PROJECT_NOT_WRITABLE',
  hazardReferenceInvalid: 'DATA_HAZARD_REFERENCE_INVALID',
  personnelNotFound: 'DATA_PERSONNEL_NOT_FOUND',
  noticeAlreadyDecided: 'DATA_NOTICE_ALREADY_DECIDED',
  noticeConflict: 'DATA_NOTICE_CONFLICT',
  recordAttachmentInvalid: 'DATA_RECORD_ATTACHMENT_INVALID',
  recordAttachmentLimitExceeded: 'DATA_RECORD_ATTACHMENT_LIMIT_EXCEEDED',
  recordFormUploadNotAllowed: 'DATA_RECORD_FORM_UPLOAD_NOT_ALLOWED',
  watermarkTooLong: 'DATA_RECORD_WATERMARK_TOO_LONG',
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