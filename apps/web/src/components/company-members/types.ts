export type CompanyMemberStatus = "active" | "inactive"

export type CompanyMemberRoleCode =
  | "company_admin"
  | "company_special"
  | "company_user"
  | "company_readonly"

export interface CompanyMemberRow {
  id: string
  employeeCode: string
  name: string
  roleCode: string
  roleName: string
  phoneMasked: string
  isOwner: boolean
  status: CompanyMemberStatus
  isSelf: boolean
  /** 后端按当前调用者与目标身份计算；只有 true 时才允许出现删除入口。 */
  canDelete: boolean
  createdAt: string
}

export interface CompanyMembersViewer {
  isOwner: boolean
  canManage: boolean
}

/** 角色列表接口返回项：`assignable` 才允许出现在新增/改角色下拉。 */
export interface CompanyMemberRoleOption {
  code: CompanyMemberRoleCode
  name: string
  assignable: boolean
}

export interface CompanyMembersRoles {
  roles: CompanyMemberRoleOption[]
}

export interface CompanyMembersList {
  items: CompanyMemberRow[]
  total: number
  page: number
  pageSize: number
  viewer: CompanyMembersViewer
}

export interface CompanyMembersListParams {
  page: number
  pageSize: number
  name?: string
  roleCode?: string
  status?: CompanyMemberStatus
}

export interface CompanyMemberCreateInput {
  phone: string
  name: string
  roleCode: CompanyMemberRoleCode
  isActive: boolean
}

/** 新建用户时服务端只在此响应里返回一次初始口令；已存在电话只追加成员关系，没有该字段。 */
export interface CompanyMemberCreateResult extends CompanyMemberRow {
  temporaryPassword?: string
}

/**
 * 成员详情：在列表字段上补充身份证后 6 位与资料更新时间。
 * 响应只有掩码手机号（`phoneMasked`），没有完整号码；`updatedAt` 用于保存时的并发校验。
 */
export interface CompanyMemberDetail extends CompanyMemberRow {
  /** 有管理权限时为 6 位明文；仅查看权限时为后端用公共函数脱敏后的值。 */
  idCardLast6: string | null
  updatedAt: string
  /** F-95e：是否已有电子签名；不返回存储键或文件内容。 */
  hasSignature: boolean
  /** F-95e：当前调用者能否编辑该目标资料/签名；与后端同一套锁定规则，不说明原因。 */
  canEditProfile: boolean
}

/** 资料编辑只提交姓名、新手机号、身份证后 6 位与详情里读到的 `updatedAt`。 */
export interface CompanyMemberProfileUpdateInput {
  name?: string
  phone?: string
  idCardLast6?: string | null
  updatedAt?: string
}

/** 接口错误附带业务码，便于页面按 `MEMBER_PHONE_EXISTS` / `MEMBER_UPDATE_CONFLICT` 给出提示。 */
export interface CompanyMemberApiError {
  message: string
  code?: string
}

/** 单条删除成功只回 id，页面随后重新拉列表。 */
export interface CompanyMemberDeleteResult {
  id: string
  ok: true
}

/** 批量删除逐项结果：成功项不回滚，失败项带 code/message。 */
export interface CompanyMemberBatchDeleteItem {
  id: string
  ok: boolean
  code?: string
  message?: string
}

export interface CompanyMembersBatchDeleteResult {
  results: CompanyMemberBatchDeleteItem[]
}

/** F-95e：上传/删除签名后只返回是否已有签名，不回传存储键或文件内容。 */
export interface CompanyMemberSignatureState {
  hasSignature: boolean
}

/** F-95e：签名预览通过带鉴权的 fetch 取 blob，令牌不放进 URL。 */
export interface CompanyMemberSignatureBlob {
  blob: Blob
}

export interface CompanyMembersApi {
  listRoles(): Promise<
    { ok: true; data: CompanyMembersRoles } | { ok: false; error: { message: string } }
  >
  list(params: CompanyMembersListParams): Promise<
    { ok: true; data: CompanyMembersList } | { ok: false; error: { message: string } }
  >
  get(memberId: string): Promise<
    { ok: true; data: CompanyMemberDetail } | { ok: false; error: CompanyMemberApiError }
  >
  updateProfile(
    memberId: string,
    input: CompanyMemberProfileUpdateInput,
  ): Promise<
    { ok: true; data: CompanyMemberDetail } | { ok: false; error: CompanyMemberApiError }
  >
  create(input: CompanyMemberCreateInput): Promise<
    { ok: true; data: CompanyMemberCreateResult } | { ok: false; error: { message: string } }
  >
  setRole(
    memberId: string,
    roleCode: CompanyMemberRoleCode,
  ): Promise<{ ok: true; data: CompanyMemberRow } | { ok: false; error: { message: string } }>
  setActive(
    memberId: string,
    active: boolean,
  ): Promise<{ ok: true; data: CompanyMemberRow } | { ok: false; error: { message: string } }>
  resetPassword(memberId: string): Promise<
    { ok: true; data: { temporaryPassword: string } } | { ok: false; error: { message: string } }
  >
  remove(memberId: string): Promise<
    { ok: true; data: CompanyMemberDeleteResult } | { ok: false; error: CompanyMemberApiError }
  >
  batchDelete(ids: string[]): Promise<
    { ok: true; data: CompanyMembersBatchDeleteResult } | { ok: false; error: { message: string } }
  >
  /** F-95e：上传/替换电子签名；任意文件类型与大小由后端/基础设施决定，前端不做校验。 */
  uploadSignature(memberId: string, file: File): Promise<
    | { ok: true; data: CompanyMemberSignatureState }
    | { ok: false; error: CompanyMemberApiError }
  >
  /** F-95e：清空电子签名。 */
  removeSignature(memberId: string): Promise<
    | { ok: true; data: CompanyMemberSignatureState }
    | { ok: false; error: CompanyMemberApiError }
  >
  /** F-95e：带权限读取签名内容用于预览。 */
  getSignature(memberId: string): Promise<
    | { ok: true; data: CompanyMemberSignatureBlob }
    | { ok: false; error: CompanyMemberApiError }
  >
}
