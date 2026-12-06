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
  /** 未完成强制改密时，除改密/登出/me 外的接口一律拒绝（F-94）。 */
  passwordChangeRequired: 'PASSWORD_CHANGE_REQUIRED',
  /** 连续多次输错旧密码后的改密锁定（账号 + IP 双维，F-94）。 */
  passwordChangeRateLimited: 'PASSWORD_CHANGE_RATE_LIMITED',
  forbidden: 'FORBIDDEN',
  projectNotFound: 'PROJECT_NOT_FOUND',
  projectNotEditable: 'PROJECT_NOT_EDITABLE',
  projectChiefInvalid: 'PROJECT_CHIEF_INVALID',
  projectChiefPositionConflict: 'PROJECT_CHIEF_POSITION_CONFLICT',
  projectCodeConflict: 'PROJECT_CODE_CONFLICT',
  projectDateRangeInvalid: 'PROJECT_DATE_RANGE_INVALID',
  projectTransitionNotAllowed: 'TRANSITION_NOT_ALLOWED',
  projectDeleteNotAllowed: 'PROJECT_DELETE_NOT_ALLOWED',
  /** 该成员已在本项目普通人员岗位在册。 */
  projectStaffAlreadyExists: 'PROJECT_STAFF_ALREADY_EXISTS',
  /** 目标行是总监或外部单位成员，或已移出，不能经普通人员接口调整。 */
  projectStaffTargetNotAllowed: 'PROJECT_STAFF_TARGET_NOT_ALLOWED',
  /** 拟加入的普通人员不是本公司在职内部员工（含他公司成员、外部联系人、停用成员/用户）。 */
  projectStaffInvalid: 'PROJECT_STAFF_INVALID',
  /** 平台侧监理公司（租户）不存在。 */
  tenantNotFound: 'TENANT_NOT_FOUND',
  /** 公司名称已存在。 */
  tenantNameExists: 'TENANT_NAME_EXISTS',
  /** 联系人电话已被其他账号使用；错误文案不得泄露对方公司信息。 */
  tenantPhoneExists: 'TENANT_PHONE_EXISTS',
  /** 公司下仍有未结束项目，不能删除。 */
  tenantHasUnfinishedProjects: 'TENANT_HAS_UNFINISHED_PROJECTS',
  /** 所属公司已停用，登录被拒绝（有意不同于立达的宽松行为）。 */
  tenantDisabled: 'TENANT_DISABLED',
  /** 非平台管理员没有任何公司/项目成员记录，或外部联系人最后一个可用参建单位归属消失，登录被拒绝。 */
  noWorkspace: 'NO_WORKSPACE',
  memberAlreadyExists: 'MEMBER_ALREADY_EXISTS',
  /** 资料编辑的手机号已被其他用户占用；错误码与「已是成员」「并发修改」都不同。 */
  memberPhoneExists: 'MEMBER_PHONE_EXISTS',
  /** 资料编辑携带的 updatedAt 已过期（并发修改）；不得被 200 覆盖。 */
  memberUpdateConflict: 'MEMBER_UPDATE_CONFLICT',
  /** 删除 / 批量删除的目标已经停用（已删除或已被停用），不是可再次删除的启用成员。 */
  memberAlreadyInactive: 'MEMBER_ALREADY_INACTIVE',
  cannotModifySelf: 'CANNOT_MODIFY_SELF',
  cannotModifyOwner: 'CANNOT_MODIFY_OWNER',
  /** 参建单位仍被项目成员或公司外部联系人挂靠，不能删除。 */
  partyInUse: 'PARTY_IN_USE',
  /** 调整关联项目会移除仍有项目成员挂靠的关联。 */
  partyProjectInUse: 'PARTY_PROJECT_IN_USE',
  /** 关联项目不存在或不属于当前公司。 */
  partyProjectInvalid: 'PARTY_PROJECT_INVALID',
  /** 同公司同类型下单位名称重复。 */
  partyNameExists: 'PARTY_NAME_EXISTS',
  /** 联系人账号属于多归属或受保护身份（平台管理员/他公司员工），本公司不能改其全局凭据。 */
  partyAccountProtected: 'PARTY_ACCOUNT_PROTECTED',
  /** 施工人员不存在，或跨公司访问（不泄露别家数据是否存在）。 */
  workerNotFound: 'WORKER_NOT_FOUND',
  /** 花名册「所属单位」不存在、不属于本公司，或不是施工单位。 */
  workerPartyInvalid: 'WORKER_PARTY_INVALID',
  /** 花名册「工作项目」不存在或不属于本公司。 */
  workerProjectInvalid: 'WORKER_PROJECT_INVALID',
  /** 同项目同 period_start 已有周报。 */
  weeklyReportPeriodExists: 'WEEKLY_REPORT_PERIOD_EXISTS',
  /** 周报已通过审批，不能再修改或删除。 */
  reportLocked: 'REPORT_LOCKED',
  /** 已提交或已退回的周报不能改回暂存，需按「保存」重新提交。 */
  reportStatusConflict: 'REPORT_STATUS_CONFLICT',
  /** 只能删除暂存状态的周报。 */
  weeklyReportNotDeletable: 'WEEKLY_REPORT_NOT_DELETABLE',
  /** 每日记录不存在，或不属于当前项目（跨项目/跨公司一律不泄露存在性）。 */
  recordNotFound: 'RECORD_NOT_FOUND',
  /** 施工人员管理的人员不存在，或不属于当前项目（跨项目/跨公司一律不泄露存在性）。 */
  personnelNotFound: 'PERSONNEL_NOT_FOUND',
  /** 每日记录引用的危大工程不存在，或不属于当前项目（跨项目/跨公司一律拒绝）。 */
  hazardReferenceInvalid: 'HAZARD_REFERENCE_INVALID',
  /** 每日记录已审批通过（或非暂存记录被删除），当前不允许写操作。 */
  recordLocked: 'RECORD_LOCKED',
  /** 已提交/已退回的记录不允许改回暂存，只能修改后重新提交。 */
  recordStatusConflict: 'RECORD_STATUS_CONFLICT',
  /** 项目状态不允许新建、修改或删除每日记录或周报。 */
  projectNotWritable: 'PROJECT_NOT_WRITABLE',
  /** 资料文件不存在，或当前用户不可见（跨项目/跨公司、内部文件对外部账号一律不泄露存在性）。 */
  fileNotFound: 'FILE_NOT_FOUND',
  /** 上传文件超过单文件上限。 */
  fileTooLarge: 'FILE_TOO_LARGE',
  /** 扩展名不在白名单，或文件头与扩展名不符。 */
  fileTypeNotAllowed: 'FILE_TYPE_NOT_ALLOWED',
  /** 只有 PDF、JPG 支持在线预览。 */
  previewNotSupported: 'PREVIEW_NOT_SUPPORTED',
  /** 批量下载的文件总大小超过上限（我方口径 500 MiB）。 */
  batchTooLarge: 'BATCH_TOO_LARGE',
  /** 待审批对象不存在，或不属于当前项目（跨项目/跨公司一律不泄露存在性）。 */
  approvalTargetNotFound: 'APPROVAL_TARGET_NOT_FOUND',
  /** 待审批对象当前不是 submitted，或已被并发审批。 */
  approvalStateConflict: 'APPROVAL_STATE_CONFLICT',
  /** 台账代码不在 33 个台账清单内。 */
  ledgerNotFound: 'LEDGER_NOT_FOUND',
  /** 该台账没有每日记录来源（文件类或汇总待接入），不能查询明细或导出。 */
  ledgerNoRecords: 'LEDGER_NO_RECORDS',
  /** 危大工程记录不存在，或不属于当前项目（跨项目/跨公司一律不泄露存在性）。 */
  hazardNotFound: 'HAZARD_NOT_FOUND',
  /** 同一危大工程同一上传项只能有一条附件，并发写入冲突。 */
  hazardAttachmentConflict: 'HAZARD_ATTACHMENT_CONFLICT',
  /** 天气记录不存在，或不属于当前项目（跨项目/跨公司一律不泄露存在性）。 */
  weatherNotFound: 'WEATHER_NOT_FOUND',
  /** 本项目本日天气已填写，不能重复新增。 */
  weatherAlreadyExists: 'WEATHER_ALREADY_EXISTS',
  /** 天气只能修改本日那条。 */
  weatherNotToday: 'WEATHER_NOT_TODAY',
  /** 工作联系单/通知单已审批，不能再修改或删除。 */
  noticeAlreadyDecided: 'NOTICE_ALREADY_DECIDED',
  /** 并发写入同一记录的同一种单据，唯一约束冲突。 */
  noticeConflict: 'NOTICE_CONFLICT',
  /** 每日记录单据图片不存在，或不属于当前项目/当前用户（跨项目、跨公司一律不泄露存在性）。 */
  recordAttachmentNotFound: 'RECORD_ATTACHMENT_NOT_FOUND',
  /** 单据图片的 id 不属于本项目、槽位不符、不是本人暂存行，或不属于这张单据。 */
  recordAttachmentInvalid: 'RECORD_ATTACHMENT_INVALID',
  /** 单据图片超过 9 张（我方口径，立达不限）。 */
  recordAttachmentLimitExceeded: 'RECORD_ATTACHMENT_LIMIT_EXCEEDED',
  /** 图片存储键冲突，重试即可。 */
  recordAttachmentConflict: 'RECORD_ATTACHMENT_CONFLICT',
  /** 记录尾部水印内容超过 100 字（我方口径）。 */
  recordWatermarkTooLong: 'RECORD_WATERMARK_TOO_LONG',
  /** 该子表单按立达口径没有这一项公共尾部，请求里却传了非空值。 */
  recordTailItemNotAllowed: 'RECORD_TAIL_ITEM_NOT_ALLOWED',
  /** 表单专用上传字段不属于该子表单（F-71）。 */
  recordFormUploadNotAllowed: 'RECORD_FORM_UPLOAD_NOT_ALLOWED',
  /** 事件不存在，或不属于当前项目（跨项目/跨公司一律不泄露存在性）。 */
  eventNotFound: 'EVENT_NOT_FOUND',
  /** 事件已完成，不能再处理。 */
  eventAlreadyCompleted: 'EVENT_ALREADY_COMPLETED',
  /** 事件附件不存在，或不属于当前项目的事件（跨项目/跨公司一律不泄露存在性）。 */
  eventAttachmentNotFound: 'EVENT_ATTACHMENT_NOT_FOUND',
  /** 回复文件最多 3 个、图片最多 9 张（立达口径）。 */
  eventAttachmentLimitExceeded: 'EVENT_ATTACHMENT_LIMIT_EXCEEDED',
  /** 附件存储键冲突，重试即可。 */
  eventAttachmentConflict: 'EVENT_ATTACHMENT_CONFLICT',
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
