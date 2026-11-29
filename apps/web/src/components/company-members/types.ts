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
  createdAt: string
}

export interface CompanyMembersViewer {
  isOwner: boolean
  canManage: boolean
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
  password: string
  roleCode: CompanyMemberRoleCode
  isActive: boolean
}

export interface CompanyMembersApi {
  list(params: CompanyMembersListParams): Promise<
    { ok: true; data: CompanyMembersList } | { ok: false; error: { message: string } }
  >
  create(input: CompanyMemberCreateInput): Promise<
    { ok: true; data: CompanyMemberRow } | { ok: false; error: { message: string } }
  >
  setRole(
    memberId: string,
    roleCode: CompanyMemberRoleCode,
  ): Promise<{ ok: true; data: CompanyMemberRow } | { ok: false; error: { message: string } }>
  setActive(
    memberId: string,
    active: boolean,
  ): Promise<{ ok: true; data: CompanyMemberRow } | { ok: false; error: { message: string } }>
}
