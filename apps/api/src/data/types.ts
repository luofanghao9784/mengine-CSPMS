import type { Formatting } from './formatting.ts';
import type { NoticeContactFormRecord } from './notice-contact-forms.ts';
import type { RecordTailAttachmentSummary } from './record-attachments.ts';

export interface UserRecord {
  readonly id: string;
  readonly phone: string;
  readonly displayName: string;
  readonly isActive: boolean;
  readonly isPlatformAdmin: boolean;
  readonly tokenVersion: number;
  readonly idCardLast6: string | null;
  /** F-94：管理员重置密码 / 新建账号初始口令后为 true，本人改密成功后清除。 */
  readonly mustChangePassword: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 仅供登录校验；不得在业务接口响应中返回。 */
export interface UserCredential {
  readonly id: string;
  readonly phone: string;
  readonly passwordHash: string;
  readonly isActive: boolean;
  readonly tokenVersion: number;
}

export interface TenantRecord {
  readonly id: string;
  readonly name: string;
  readonly isActive: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface TenantMemberRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly kind: 'staff' | 'external';
  readonly roleId: string | null;
  readonly roleCode: string | null;
  readonly isOwner: boolean;
  readonly partyId: string | null;
  readonly isActive: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 成员规则用：操作者在本租户的成员快照。 */
export interface MemberRuleActor {
  readonly tenantId: string;
  readonly isOwner: boolean;
}

/** 将要创建/修改/删除的 `company_admin` 成员上下文。 */
export interface CompanyAdminTarget {
  readonly tenantId: string;
  readonly roleCode: string;
}

export type ProjectStatus =
  | 'in_progress'
  | 'closing'
  | 'closed';

export interface ProjectRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly code: string;
  readonly name: string;
  readonly status: ProjectStatus;
  readonly startDate: string;
  readonly endDate: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export type PartyType = 'authority' | 'owner' | 'contractor';

export interface PartyRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly type: PartyType;
  readonly name: string;
  readonly creditCode: string | null;
  readonly region: string | null;
  /**
   * F-97-10：主管部门结构化地区路径（省/市/区代码，1–3 段）。
   * `level` 由路径长度导出，不落库；旧 `region` 自由文本原样保留。
   */
  readonly regionCodes: readonly string[] | null;
  readonly contactName: string | null;
  readonly contactPhone: string | null;
  readonly remark: string | null;
  readonly isActive: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 参建单位列表项：附带关联项目，供公司侧列表与编辑弹窗使用。 */
export interface PartyListItem extends PartyRecord {
  readonly projectIds: readonly string[];
  readonly projectCount: number;
  /**
   * 施工人数（F-97-3）：本租户花名册中 `party_id` 指向该单位的现存行数。
   * 三种单位类型都会返回该字段；非施工单位通常为 0，前端只在施工 tab 显示。
   * 计数与项目关联、联系人无关，零人时为整数 0，不会为 null。
   */
  readonly workerCount: number;
  readonly onSiteCount: number;
  /**
   * F-97-9：该单位是否有未软删的外部联系人账号。
   * `unopened` 包含「只有旧文字联系人」与「新建但未开户」两种情况；旧文字不自动开户。
   */
  readonly accountStatus: 'opened' | 'unopened';
}

/**
 * F-97-6 单位详情里的「已开账号」：本租户未软删的外部成员。
 * `phone` 是用户表原始号码，仅供路由用公共脱敏工具转成 `phoneMasked`，不得直接返回。
 */
export interface PartyDetailAccount {
  readonly memberId: string;
  readonly name: string;
  readonly phone: string;
  readonly isActive: boolean;
  /** 访问位原样返回；NULL 表示历史账号沿用原外部角色权限。 */
  readonly partyAccess: number | null;
  /** F-97-9：该联系人在本单位的活跃个人项目集合；单位候选项目另列。 */
  readonly projectIds: readonly string[];
}

/** F-97-6 单位详情里的项目关系：只含本租户现存项目。 */
export interface PartyDetailProject {
  readonly id: string;
  readonly name: string;
}

/** F-97-6 单位详情：单位资料、已开账号与项目关系分开返回。 */
export interface PartyDetail {
  readonly party: PartyListItem;
  readonly accounts: readonly PartyDetailAccount[];
  readonly projects: readonly PartyDetailProject[];
}

export type ProjectPosition =
  | 'chief_supervisor'
  | 'prof_supervisor'
  | 'safety_supervisor'
  | 'inspector'
  | 'external';

export type DailyRecordStatus = 'draft' | 'submitted' | 'approved' | 'returned';

/** F-37 每日记录：content 由后端按分组/子类型校验后原样落库。 */
export interface DailyRecordRecord {
  readonly formatting?: Formatting;
  readonly id: string;
  readonly tenantId: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly groupCode: string;
  readonly subType: string;
  readonly recordDate: string;
  readonly content: Readonly<Record<string, unknown>>;
  readonly summary: string;
  readonly status: DailyRecordStatus;
  readonly createdByUserId: string;
  readonly createdByName: string;
  readonly createdByMe: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly submittedAt: Date | null;
  readonly decidedAt: Date | null;
  readonly decidedByUserId: string | null;
  readonly returnReason: string | null;
  /** F-56 公共尾部；列表接口不读取，详情接口才有值。 */
  readonly contactForm?: NoticeContactFormRecord | null;
  readonly notice?: NoticeContactFormRecord | null;
  /** F-65 记录尾部上传文件 / 图片；列表接口不读取，详情接口才有值。 */
  readonly files?: readonly RecordTailAttachmentSummary[];
  readonly images?: readonly RecordTailAttachmentSummary[];
  /** F-65 水印内容；列表接口不读取。 */
  readonly watermark?: string | null;
  /** F-71 表单专用上传字段；列表接口不读取，按字段代码分组。 */
  readonly formUploads?: Readonly<Record<string, readonly RecordTailAttachmentSummary[]>>;
}

export interface ProjectMemberRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly projectId: string;
  readonly tenantMemberId: string;
  readonly position: ProjectPosition;
  readonly roleId: string;
  readonly roleCode: string;
  readonly partyId: string | null;
  readonly isActive: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}