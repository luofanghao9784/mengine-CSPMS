import { implementedHazardUploadItemKeys } from '../data/hazard-upload-items.ts';

/** 仅登记已有业务接口。路径参数由服务端目录指定，模型只提供候选字段值。 */
export interface ToolField {
  type: 'string' | 'number' | 'boolean' | 'list' | 'object' | 'array';
  required?: boolean;
  nullable?: boolean;
  label?: string;
  options?: (string | number)[];
  fields?: Fields;
}

export type Fields = Record<string, ToolField>;

export interface BusinessTool {
  id: string;
  title: string;
  group: string;
  scope: 'platform' | 'tenant' | 'project';
  kind: 'query' | 'operation';
  permission: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  query: Fields;
  body: Fields;
  transfer?: 'upload' | 'download' | 'preview' | 'csv';
}

const membersQuery: Fields = {
  page: { type: 'number' },
  pageSize: { type: 'number' },
  name: { type: 'string' },
  role: {
    type: 'string',
    options: ['company_admin', 'company_special', 'company_user', 'company_readonly'],
  },
  status: { type: 'string', options: ['active', 'inactive'] },
};

const membersDeleteBody: Fields = {
  ids: { type: 'list', required: true },
};

const memberCreateBody: Fields = {
  phone: { type: 'string', required: true },
  name: { type: 'string', required: true },
  roleCode: {
    type: 'string',
    required: true,
    options: ['company_special', 'company_user', 'company_readonly', 'company_admin'],
  },
  isActive: { type: 'boolean' },
};

const memberRoleBody: Fields = {
  roleCode: {
    type: 'string',
    required: true,
    options: ['company_special', 'company_user', 'company_readonly', 'company_admin'],
  },
};

const memberEditBody: Fields = {
  name: { type: 'string' },
  phone: { type: 'string' },
  updatedAt: { type: 'string' },
};

const companyOverviewQuery: Fields = {
  page: { type: 'number' },
  pageSize: { type: 'number' },
  attention: { type: 'string', options: ['contract_missing', 'progress_missing', 'over_contract'] },
  member: { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
  q: { type: 'string' },
  status: { type: 'string', options: ['in_progress', 'closing'] },
};

const platformFilesQuery: Fields = {
  folder: { type: 'string', required: true },
  from: { type: 'string' },
  to: { type: 'string' },
  keyword: { type: 'string' },
  page: { type: 'number' },
  pageSize: { type: 'number' },
};

const platformPricesQuery: Fields = {
  status: {
    type: 'string',
    options: ['in_progress', 'closing', 'closed'],
  },
  billing: { type: 'string', options: ['missing', 'below', 'above', 'matched'] },
  companyPage: { type: 'number' },
  historyPage: { type: 'number' },
  from: { type: 'string' },
  to: { type: 'string' },
  tenantId: { type: 'string' },
  q: { type: 'string' },
  page: { type: 'number' },
  pageSize: { type: 'number' },
};

const platformRegionsQuery: Fields = {
  parent: { type: 'string' },
};

const tenantsQuery: Fields = {
  q: { type: 'string' },
  page: { type: 'number' },
  pageSize: { type: 'number' },
};

const tenantCreateBody: Fields = {
  name: { type: 'string', required: true },
  contactName: { type: 'string', required: true },
  contactPhone: { type: 'string', required: true },
  remark: { type: 'string' },
  isActive: { type: 'boolean' },
};

const platformPartiesQuery: Fields = {
  type: { type: 'string', required: true, options: ['authority', 'owner', 'contractor'] },
  page: { type: 'number' },
  pageSize: { type: 'number' },
  tenantId: { type: 'string' },
  name: { type: 'string' },
  level: { type: 'number' },
};

const platformPartyCreateQuery: Fields = {
  tenantId: { type: 'string', required: true },
};

const platformPartyCreateBody: Fields = {
  type: { type: 'string', required: true, options: ['authority', 'owner', 'contractor'] },
  name: { type: 'string', required: true },
  creditCode: { type: 'string', nullable: true },
  region: { type: 'string', nullable: true },
  regionCodes: { type: 'list', nullable: true },
  contactName: { type: 'string', nullable: true },
  contactPhone: { type: 'string', nullable: true },
  remark: { type: 'string', nullable: true },
  isActive: { type: 'boolean' },
  projectIds: { type: 'list' },
  firstContact: {
    type: 'object',
    fields: {
      name: { type: 'string', required: true },
      phone: { type: 'string', required: true },
      projectIds: { type: 'list' },
      partyAccess: { type: 'number' },
    },
  },
};

const platformContactCreateQuery: Fields = {
  type: { type: 'string', required: true, options: ['authority', 'owner', 'contractor'] },
  tenantId: { type: 'string', required: true },
};

const platformContactCreateBody: Fields = {
  name: { type: 'string', required: true },
  phone: { type: 'string', required: true },
  projectIds: { type: 'list' },
  partyAccess: { type: 'number' },
};

const platformContactEditBody: Fields = {
  name: { type: 'string' },
  phone: { type: 'string' },
  projectIds: { type: 'list' },
  partyAccess: { type: 'number' },
};

const platformPartyStateBody: Fields = {
  isActive: { type: 'boolean', required: true },
};

const platformPartyEditBody: Fields = {
  name: { type: 'string' },
  creditCode: { type: 'string', nullable: true },
  region: { type: 'string', nullable: true },
  regionCodes: { type: 'list', nullable: true },
  contactName: { type: 'string', nullable: true },
  contactPhone: { type: 'string', nullable: true },
  remark: { type: 'string', nullable: true },
  projectIds: { type: 'list' },
};

const platformProjectOptionsQuery: Fields = {
  tenantId: { type: 'string', required: true },
  page: { type: 'number' },
  pageSize: { type: 'number' },
};

const platformUsersQuery: Fields = {
  page: { type: 'number' },
  pageSize: { type: 'number' },
  name: { type: 'string' },
};

const platformUsersDeleteBody: Fields = {
  memberIds: { type: 'list', required: true },
};

const platformUserCreateBody: Fields = {
  tenantId: { type: 'string', required: true },
  phone: { type: 'string', required: true },
  name: { type: 'string', required: true },
  roleCode: {
    type: 'string',
    required: true,
    options: ['company_special', 'company_user', 'company_readonly'],
  },
  active: { type: 'boolean' },
};

const platformUserEnableBody: Fields = {
  confirmEnableAccount: { type: 'boolean' },
};

const platformUserEditBody: Fields = {
  name: { type: 'string' },
  phone: { type: 'string' },
  roleCode: { type: 'string', options: ['company_special', 'company_user', 'company_readonly'] },
  active: { type: 'boolean' },
  acknowledgeGlobalEffect: { type: 'boolean' },
  updatedAt: { type: 'string', required: true },
  rowSnapshot: {
    type: 'object',
    required: true,
    fields: {
      roleCode: { type: 'string', required: true },
      active: { type: 'boolean', required: true },
    },
  },
};

const platformFeesBody: Fields = {
  kind: { type: 'string', required: true, options: ['billing'] },
  reviewVersion: { type: 'string', required: true },
  amount: { type: 'number', required: true, nullable: true, label: '累计实收（分）' },
  feePerDay: { type: 'number', required: true, nullable: true },
  note: { type: 'string', required: true },
};

const platformProjectsQuery: Fields = {
  q: { type: 'string' },
  tenantId: { type: 'string' },
  page: { type: 'number' },
  pageSize: { type: 'number' },
  status: {
    type: 'string',
    options: ['in_progress', 'closing', 'closed'],
  },
};

const projectsQuery: Fields = {
  page: { type: 'number' },
  pageSize: { type: 'number' },
  name: { type: 'string' },
  status: {
    type: 'string',
    options: ['in_progress', 'closing', 'closed'],
  },
};

const projectCreateBody: Fields = {
  name: { type: 'string', required: true },
  startDate: { type: 'string', required: true },
  endDate: { type: 'string', nullable: true },
  chiefMemberId: { type: 'string', nullable: true },
  staff: {
    type: 'array',
    fields: {
      tenantMemberId: { type: 'string', required: true },
      position: {
        type: 'string',
        required: true,
        options: ['prof_supervisor', 'safety_supervisor', 'inspector'],
      },
    },
  },
  cost: { type: 'number', nullable: true },
};

const projectEditBody: Fields = {
  name: { type: 'string' },
  startDate: { type: 'string' },
  endDate: { type: 'string', nullable: true },
  chiefMemberId: { type: 'string', nullable: true },
  cost: { type: 'number', nullable: true },
};

const projectContractBody: Fields = {
  contractAmount: { type: 'string', required: true, nullable: true },
};

const projectFeeProgressBody: Fields = {
  supervisionFeeProgress: { type: 'string', required: true, nullable: true },
};

const projectTransitionBody: Fields = {
  to: {
    type: 'string',
    required: true,
    label: '下一状态',
    options: ['in_progress', 'closing', 'closed'],
  },
  reason: { type: 'string' },
};

const staffAddBody: Fields = {
  tenantMemberId: { type: 'string', required: true },
  position: {
    type: 'string',
    required: true,
    options: ['prof_supervisor', 'safety_supervisor', 'inspector'],
  },
};

const staffEditBody: Fields = {
  destinationProjectId: { type: 'string' },
  position: {
    type: 'string',
    required: true,
    options: ['prof_supervisor', 'safety_supervisor', 'inspector'],
  },
};

const profileSaveBody: Fields = {
  constructionUnit: { type: 'string', nullable: true },
  agentConstructionUnit: { type: 'string', nullable: true },
  constructionPurpose: { type: 'number', required: true, nullable: true, options: [0, 1, 2, 3] },
  designUnit: { type: 'string', nullable: true },
  constructionSite: { type: 'string', nullable: true },
  surveyUnit: { type: 'string', nullable: true },
  generalConstructionUnit: { type: 'string', nullable: true },
  auditUnit: { type: 'string', nullable: true },
  totalInvestmentScale: { type: 'string', nullable: true },
  testingUnit: { type: 'string', nullable: true },
  buildingInstallationInvestment: { type: 'string', nullable: true },
  buildingUnit: { type: 'string', nullable: true },
  provisionalSum: { type: 'string', nullable: true },
  startTime: { type: 'string', nullable: true },
  endTime: { type: 'string', nullable: true },
  structuralType: { type: 'string', nullable: true },
  basicType: { type: 'string', nullable: true },
  numberOfLayers: { type: 'string', nullable: true },
  buildingHeight: { type: 'string', nullable: true },
  floorArea: { type: 'string', nullable: true },
  undergroundArea: { type: 'string', nullable: true },
  civilAirDefenseLevel: { type: 'string', nullable: true },
  seismicFortificationCategory: { type: 'string', nullable: true },
  subpartProjects: {
    type: 'array',
    fields: {
      subpartProjectName: {
        type: 'string',
        required: true,
        options: ['土石方工程', '桩基（独基）工程', '基础工程（含地梁、承台、底板及地下室）', '主体工程', '钢结构工程', '二次结构', '室外装修（含屋面防水、外墙装饰）', '室内装饰工程', '消防工程', '给排水工程', '暖通工程', '电气工程', '外电工程', '智能化工程', '室外工程', '暂列金额项', '其他'],
      },
      quantityOfWork: { type: 'string', nullable: true },
      budgetAmount: { type: 'string', nullable: true },
      plannedStartTime: { type: 'string', nullable: true },
      plannedCompletionTime: { type: 'string', nullable: true },
      actualStartTime: { type: 'string', nullable: true },
      actualCompletionTime: { type: 'string', nullable: true },
      settlementAmount: { type: 'string', nullable: true },
      remark: { type: 'string', nullable: true },
    },
  },
};

const progressSaveBody: Fields = {
  ratio: { type: 'string', required: true, nullable: true },
};

const weatherListQuery: Fields = {
  page: { type: 'number' },
  pageSize: { type: 'number' },
};

const weatherCreateBody: Fields = {
  weather: {
    type: 'string',
    required: true,
    options: ['晴', '阴', '小雨', '中雨', '大雨', '雨夹雪', '冰雹', '小雪', '大雪', '凝冻'],
  },
  windPower: { type: 'number', required: true },
  maximumTemperature: { type: 'number', required: true },
  minimumTemperature: { type: 'number', required: true },
};

const partiesQuery: Fields = {
  type: { type: 'string', required: true, options: ['authority', 'owner', 'contractor'] },
  search: { type: 'string' },
  page: { type: 'number' },
  pageSize: { type: 'number' },
};

const partyDetailQuery: Fields = {
  type: { type: 'string', required: true, options: ['authority', 'owner', 'contractor'] },
};

const partyEditBody: Fields = {
  name: { type: 'string' },
  creditCode: { type: 'string', nullable: true },
  region: { type: 'string', nullable: true },
  regionCodes: { type: 'list', nullable: true },
  contactName: { type: 'string', nullable: true },
  contactPhone: { type: 'string', nullable: true },
  remark: { type: 'string', nullable: true },
  isActive: { type: 'boolean' },
  projectIds: { type: 'list' },
};

const workersQuery: Fields = {
  partyId: { type: 'string' },
  projectId: { type: 'string' },
  onSite: { type: 'string', options: ['true', 'false'] },
  page: { type: 'number' },
  pageSize: { type: 'number' },
  name: { type: 'string' },
};

const workerCreateBody: Fields = {
  name: { type: 'string', required: true },
  gender: { type: 'string', nullable: true, options: ['male', 'female'] },
  hometown: { type: 'string', nullable: true },
  entryTime: { type: 'string', nullable: true },
  screenTime: { type: 'string', nullable: true },
  tel: { type: 'string', nullable: true },
  partyId: { type: 'string', nullable: true },
  projectId: { type: 'string', nullable: true },
  position: { type: 'string', nullable: true },
  isMigrantWorker: { type: 'boolean' },
  isUnpaidWages: { type: 'boolean' },
  isSignAContract: { type: 'boolean' },
};

const workerEditBody: Fields = {
  expectedProjectId: { type: 'string', nullable: true },
  name: { type: 'string' },
  gender: { type: 'string', nullable: true, options: ['male', 'female'] },
  hometown: { type: 'string', nullable: true },
  entryTime: { type: 'string', nullable: true },
  screenTime: { type: 'string', nullable: true },
  tel: { type: 'string', nullable: true },
  partyId: { type: 'string', nullable: true },
  projectId: { type: 'string', nullable: true },
  position: { type: 'string', nullable: true },
  isMigrantWorker: { type: 'boolean' },
  isUnpaidWages: { type: 'boolean' },
  isSignAContract: { type: 'boolean' },
};

const reportSourceQuery: Fields = {
  kind: { type: 'string', required: true, options: ['weekly', 'monthly'] },
  from: { type: 'string', required: true },
  to: { type: 'string', required: true },
};

const recordsQuery: Fields = {
  groupCode: {
    type: 'string',
    required: true,
    options: ['construction', 'inspection', 'side_station', 'material_inspection', 'sampling', 'review', 'acceptance', 'check', 'meeting', 'payment_claim', 'document', 'other'],
  },
  subType: { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
  status: { type: 'string', options: ['draft', 'submitted', 'approved', 'returned'] },
  view: { type: 'string', options: ['reported', 'mineReturned'] },
  page: { type: 'number' },
  pageSize: { type: 'number' },
};

const recordCreateBody: Fields = {
  groupCode: {
    type: 'string',
    required: true,
    options: ['construction', 'inspection', 'side_station', 'material_inspection', 'sampling', 'review', 'acceptance', 'check', 'meeting', 'payment_claim', 'document', 'other'],
  },
  subType: { type: 'string', required: true },
  recordDate: { type: 'string', required: true },
  formatting: { type: 'object' },
  content: { type: 'object', required: true },
  action: { type: 'string', required: true, options: ['draft', 'submit'] },
  contactForm: {
    type: 'object',
    nullable: true,
    fields: {
      processingTime: { type: 'string', required: true },
      recipient: { type: 'string', nullable: true },
      cc: { type: 'string', nullable: true },
      formatting: { type: 'object' },
      reason: { type: 'string', required: true, label: '事由' },
      content: { type: 'string', nullable: true },
      archive: { type: 'boolean', required: true },
      isQuality: { type: 'boolean', required: true },
      isSafety: { type: 'boolean', required: true },
      imageIds: { type: 'list' },
    },
  },
  notice: {
    type: 'object',
    nullable: true,
    fields: {
      processingTime: { type: 'string', required: true },
      recipient: { type: 'string', nullable: true },
      cc: { type: 'string', nullable: true },
      formatting: { type: 'object' },
      reason: { type: 'string', required: true, label: '事由' },
      content: { type: 'string', nullable: true },
      archive: { type: 'boolean', required: true },
      isQuality: { type: 'boolean', required: true },
      isSafety: { type: 'boolean', required: true },
      imageIds: { type: 'list' },
    },
  },
  fileIds: { type: 'list' },
  imageIds: { type: 'list' },
  watermark: { type: 'string', nullable: true },
  formUploads: { type: 'object' },
};

const recordEditBody: Fields = {
  groupCode: {
    type: 'string',
    options: ['construction', 'inspection', 'side_station', 'material_inspection', 'sampling', 'review', 'acceptance', 'check', 'meeting', 'payment_claim', 'document', 'other'],
  },
  subType: { type: 'string' },
  recordDate: { type: 'string', required: true },
  formatting: { type: 'object' },
  content: { type: 'object', required: true },
  action: { type: 'string', required: true, options: ['draft', 'submit'] },
  contactForm: {
    type: 'object',
    nullable: true,
    fields: {
      processingTime: { type: 'string', required: true },
      recipient: { type: 'string', nullable: true },
      cc: { type: 'string', nullable: true },
      formatting: { type: 'object' },
      reason: { type: 'string', required: true, label: '事由' },
      content: { type: 'string', nullable: true },
      archive: { type: 'boolean', required: true },
      isQuality: { type: 'boolean', required: true },
      isSafety: { type: 'boolean', required: true },
      imageIds: { type: 'list' },
    },
  },
  notice: {
    type: 'object',
    nullable: true,
    fields: {
      processingTime: { type: 'string', required: true },
      recipient: { type: 'string', nullable: true },
      cc: { type: 'string', nullable: true },
      formatting: { type: 'object' },
      reason: { type: 'string', required: true, label: '事由' },
      content: { type: 'string', nullable: true },
      archive: { type: 'boolean', required: true },
      isQuality: { type: 'boolean', required: true },
      isSafety: { type: 'boolean', required: true },
      imageIds: { type: 'list' },
    },
  },
  fileIds: { type: 'list' },
  imageIds: { type: 'list' },
  watermark: { type: 'string', nullable: true },
  formUploads: { type: 'object' },
};

const qualificationEditBody: Fields = {
  position: { type: 'string', nullable: true },
  name: { type: 'string' },
  phone: { type: 'string', nullable: true },
  certName: { type: 'string', nullable: true },
  certNo: { type: 'string', nullable: true },
  validUntil: { type: 'string', nullable: true },
  handlingStatus: { type: 'string', nullable: true },
  leaveTime: { type: 'string', nullable: true },
};

const ledgerRecordsQuery: Fields = {
  subType: { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
  status: { type: 'string', options: ['submitted', 'approved', 'returned'] },
  page: { type: 'number' },
  pageSize: { type: 'number' },
};

const ledgerArchiveBody: Fields = {
  subType: { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
};

const ledgerCsvQuery: Fields = {
  subType: { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
  status: { type: 'string', options: ['submitted', 'approved', 'returned'] },
};

const weeklyReportsQuery: Fields = {
  from: { type: 'string' },
  to: { type: 'string' },
  status: { type: 'string', options: ['draft', 'submitted', 'approved', 'returned'] },
  view: { type: 'string', options: ['reported', 'mineReturned'] },
  page: { type: 'number' },
  pageSize: { type: 'number' },
};

const weeklyCreateBody: Fields = {
  action: { type: 'string', required: true, options: ['draft', 'submit'] },
  formatting: { type: 'object' },
  fileIds: { type: 'list' },
  periodStart: { type: 'string', required: true },
  periodEnd: { type: 'string', required: true },
  progressCompleted: { type: 'string', nullable: true },
  progressNextWeek: { type: 'string', nullable: true },
  progressComparison: { type: 'string', nullable: true },
  constructionSafetyReview: { type: 'string', nullable: true },
  progressQualityControl: { type: 'string', nullable: true },
  safetySupervision: { type: 'string', nullable: true },
  issueProgress: { type: 'string', nullable: true },
  issueQuality: { type: 'string', nullable: true },
  issueSafety: { type: 'string', nullable: true },
  issuePayment: { type: 'string', nullable: true },
  issueContract: { type: 'string', nullable: true },
  supervisionFocus: { type: 'string', nullable: true },
  internalManagement: { type: 'string', nullable: true },
};

const weeklyEditBody: Fields = {
  action: { type: 'string', options: ['draft', 'submit'] },
  formatting: { type: 'object' },
  fileIds: { type: 'list' },
  periodStart: { type: 'string' },
  periodEnd: { type: 'string' },
  progressCompleted: { type: 'string', nullable: true },
  progressNextWeek: { type: 'string', nullable: true },
  progressComparison: { type: 'string', nullable: true },
  constructionSafetyReview: { type: 'string', nullable: true },
  progressQualityControl: { type: 'string', nullable: true },
  safetySupervision: { type: 'string', nullable: true },
  issueProgress: { type: 'string', nullable: true },
  issueQuality: { type: 'string', nullable: true },
  issueSafety: { type: 'string', nullable: true },
  issuePayment: { type: 'string', nullable: true },
  issueContract: { type: 'string', nullable: true },
  supervisionFocus: { type: 'string', nullable: true },
  internalManagement: { type: 'string', nullable: true },
};

const monthlyCreateBody: Fields = {
  action: { type: 'string', required: true, options: ['draft', 'submit'] },
  formatting: { type: 'object' },
  fileIds: { type: 'list' },
  periodStart: { type: 'string', required: true },
  periodEnd: { type: 'string', required: true },
  finishedProgress: { type: 'string', nullable: true },
  nextMonthPlanProgress: { type: 'string', nullable: true },
  progressComparison: { type: 'string', nullable: true },
  safetyManagementReview: { type: 'string', nullable: true },
  progressControlWork: { type: 'string', nullable: true },
  qualityControlWork: { type: 'string', nullable: true },
  safetySupervisionWork: { type: 'string', nullable: true },
  progressControlProblem: { type: 'string', nullable: true },
  qualityControlProblem: { type: 'string', nullable: true },
  safetyManagementProblem: { type: 'string', nullable: true },
  measurementPaymentProblem: { type: 'string', nullable: true },
  contractManagementProblem: { type: 'string', nullable: true },
  supervisionEmphasis: { type: 'string', nullable: true },
  internalManagementEmphasis: { type: 'string', nullable: true },
};

const monthlyEditBody: Fields = {
  action: { type: 'string', options: ['draft', 'submit'] },
  formatting: { type: 'object' },
  fileIds: { type: 'list' },
  periodStart: { type: 'string' },
  periodEnd: { type: 'string' },
  finishedProgress: { type: 'string', nullable: true },
  nextMonthPlanProgress: { type: 'string', nullable: true },
  progressComparison: { type: 'string', nullable: true },
  safetyManagementReview: { type: 'string', nullable: true },
  progressControlWork: { type: 'string', nullable: true },
  qualityControlWork: { type: 'string', nullable: true },
  safetySupervisionWork: { type: 'string', nullable: true },
  progressControlProblem: { type: 'string', nullable: true },
  qualityControlProblem: { type: 'string', nullable: true },
  safetyManagementProblem: { type: 'string', nullable: true },
  measurementPaymentProblem: { type: 'string', nullable: true },
  contractManagementProblem: { type: 'string', nullable: true },
  supervisionEmphasis: { type: 'string', nullable: true },
  internalManagementEmphasis: { type: 'string', nullable: true },
};

const pendingQuery: Fields = {
  targetType: { type: 'string', required: true, options: ['daily_record', 'weekly_report', 'monthly_report'] },
  groupCode: {
    type: 'string',
    options: ['construction', 'inspection', 'side_station', 'material_inspection', 'sampling', 'review', 'acceptance', 'check', 'meeting', 'payment_claim', 'document', 'other'],
  },
  page: { type: 'number' },
  pageSize: { type: 'number' },
};

const approveBody: Fields = {
  targetType: { type: 'string', required: true, options: ['daily_record', 'weekly_report', 'monthly_report'] },
  ids: { type: 'list', required: true },
  expectedStatus: { type: 'string', required: true, options: ['submitted'] },
};

const returnReportBody: Fields = {
  targetType: { type: 'string', required: true, options: ['daily_record', 'weekly_report', 'monthly_report'] },
  id: { type: 'string', required: true },
  reason: { type: 'string', required: true, label: '退回原因' },
  expectedStatus: { type: 'string', required: true, options: ['submitted'] },
};

const instantDecideBody: Fields = {
  decision: { type: 'string', required: true, options: ['approved', 'rejected'] },
};

const eventsQuery: Fields = {
  date: { type: 'string' },
  filter: {
    type: 'string',
    options: ['all', 'pending', 'handled', 'open', 'overdue', 'waiting', 'review'],
  },
  page: { type: 'number' },
  pageSize: { type: 'number' },
};

const eventTypeBody: Fields = {
  isQuality: { type: 'boolean', required: true },
  isSafety: { type: 'boolean', required: true },
};

const eventHandleBody: Fields = {
  conclusion: { type: 'string', required: true },
  replyId: { type: 'string' },
  passed: { type: 'boolean' },
  draft: { type: 'boolean', required: true },
};

const eventAssignBody: Fields = {
  contractorId: { type: 'string', required: true, label: '整改施工单位 ID' },
  dueDate: { type: 'string', required: true },
};

const rectifyBody: Fields = {
  content: { type: 'string', required: true },
};

const hazardsQuery: Fields = {
  category: { type: 'number' },
  page: { type: 'number' },
  pageSize: { type: 'number' },
};

const hazardCloseBody: Fields = {
  note: { type: 'string', required: true },
};

const hazardCreateBody: Fields = {
  category: { type: 'number', required: true },
  content: { type: 'string', required: true },
  part: { type: 'string', required: true },
  isSuperDanger: { type: 'boolean', required: true },
  description: { type: 'string', nullable: true },
  constructionPlanName: { type: 'string', nullable: true },
  approvalUnit: { type: 'string', nullable: true },
  approvalTime: { type: 'string', nullable: true },
  reviewer: { type: 'string', nullable: true },
  auditConclusion: { type: 'string', nullable: true },
  argumentSituation: { type: 'string', nullable: true },
  reviewStatus: { type: 'string', nullable: true },
  declarationDate: { type: 'string', required: true },
  isPass: { type: 'boolean', nullable: true },
  passingTime: { type: 'string', nullable: true },
  status: { type: 'number', options: [0, 1, 2] },
  attachments: {
    type: 'array',
    fields: {
      uploadItem: { type: 'string', required: true, options: [...implementedHazardUploadItemKeys()] },
      documentFileId: { type: 'string', required: true },
    },
  },
};

const hazardStateBody: Fields = {
  status: { type: 'number', required: true, options: [0, 1, 2] },
};

const archiveFilesQuery: Fields = {
  folder: { type: 'string', required: true },
  from: { type: 'string' },
  to: { type: 'string' },
  page: { type: 'number' },
  pageSize: { type: 'number' },
};

const archiveShareBody: Fields = {
  publication: { type: 'string', required: true, options: ['public', 'internal', 'specific'] },
  sharedPartyIds: { type: 'list', required: true, label: '特定公开单位 ID（其他范围留空）' },
};

const archiveBatchBody: Fields = {
  fileIds: { type: 'list', required: true },
};

const searchQuery: Fields = {
  scope: { type: 'string', options: ['all', 'project', 'company', 'platform'] },
  q: { type: 'string', required: true },
  page: { type: 'number' },
  pageSize: { type: 'number' },
};

const platformUploadBody: Fields = {
  fileName: { type: 'string' },
  folderCode: { type: 'string', required: true },
  publication: { type: 'string', options: ['kb_normal', 'kb_internal', 'kb_public', 'kb_company'] },
};

const eventUploadQuery: Fields = {
  kind: { type: 'string', required: true, options: ['reply_file', 'image'] },
};

const recordUploadQuery: Fields = {
  slot: {
    type: 'string',
    required: true,
    options: ['contact_form_image', 'notice_image', 'record_file', 'record_image', 'form_file', 'form_image'],
  },
};

const hazardUploadBody: Fields = {
  uploadItem: { type: 'string', required: true, options: [...implementedHazardUploadItemKeys()] },
  fileName: { type: 'string' },
};

const archiveAnalyzeBody: Fields = {
  fileName: { type: 'string' },
};

const archiveUploadBody: Fields = {
  fileName: { type: 'string' },
  folderCode: { type: 'string', required: true },
  publication: { type: 'string', options: ['internal', 'public', 'specific'] },
  sharedPartyIds: { type: 'list' },
  keywords: { type: 'list' },
};

export const BUSINESS_TOOLS: readonly BusinessTool[] = [
  {
    id: 'members', title: '公司成员列表', group: '公司成员',
    scope: 'tenant', kind: 'query', permission: 'company.member.view',
    method: 'GET', path: '/company/members',
    query: membersQuery, body: {},
  },
  {
    id: 'member_roles', title: '成员角色和可分配权限', group: '公司成员',
    scope: 'tenant', kind: 'query', permission: 'company.member.view',
    method: 'GET', path: '/company/members/roles',
    query: {}, body: {},
  },
  {
    id: 'members_delete', title: '批量删除公司成员', group: '公司成员',
    scope: 'tenant', kind: 'operation', permission: 'company.member.manage',
    method: 'POST', path: '/company/members/batch-delete',
    query: {}, body: membersDeleteBody,
  },
  {
    id: 'member_signature', title: '查看成员签名', group: '公司成员',
    scope: 'tenant', kind: 'query', permission: 'company.member.view',
    method: 'GET', path: '/company/members/:memberId/signature',
    query: {}, body: {}, transfer: 'preview',
  },
  {
    id: 'member_signature_delete', title: '删除成员签名', group: '公司成员',
    scope: 'tenant', kind: 'operation', permission: 'company.member.manage',
    method: 'DELETE', path: '/company/members/:memberId/signature',
    query: {}, body: {},
  },
  {
    id: 'member_delete', title: '删除公司成员', group: '公司成员',
    scope: 'tenant', kind: 'operation', permission: 'company.member.manage',
    method: 'DELETE', path: '/company/members/:memberId',
    query: {}, body: {},
  },
  {
    id: 'member_detail', title: '成员详情', group: '公司成员',
    scope: 'tenant', kind: 'query', permission: 'company.member.view',
    method: 'GET', path: '/company/members/:memberId',
    query: {}, body: {},
  },
  {
    id: 'member_create', title: '添加公司成员', group: '公司成员',
    scope: 'tenant', kind: 'operation', permission: 'company.member.manage',
    method: 'POST', path: '/company/members',
    query: {}, body: memberCreateBody,
  },
  {
    id: 'member_role', title: '调整公司成员角色', group: '公司成员',
    scope: 'tenant', kind: 'operation', permission: 'company.member.manage',
    method: 'PATCH', path: '/company/members/:memberId/role',
    query: {}, body: memberRoleBody,
  },
  {
    id: 'member_edit', title: '修改成员基本资料', group: '公司成员',
    scope: 'tenant', kind: 'operation', permission: 'company.member.manage',
    method: 'PATCH', path: '/company/members/:memberId',
    query: {}, body: memberEditBody,
  },
  {
    id: 'member_reset', title: '重置成员密码', group: '公司成员',
    scope: 'tenant', kind: 'operation', permission: 'company.member.manage',
    method: 'POST', path: '/company/members/:memberId/reset-password',
    query: {}, body: {},
  },
  {
    id: 'member_disable', title: '停用公司成员', group: '公司成员',
    scope: 'tenant', kind: 'operation', permission: 'company.member.manage',
    method: 'POST', path: '/company/members/:memberId/deactivate',
    query: {}, body: {},
  },
  {
    id: 'member_enable', title: '启用公司成员', group: '公司成员',
    scope: 'tenant', kind: 'operation', permission: 'company.member.manage',
    method: 'POST', path: '/company/members/:memberId/activate',
    query: {}, body: {},
  },
  {
    id: 'company_overview', title: '公司项目总览与统计', group: '公司总览',
    scope: 'tenant', kind: 'query', permission: 'company.overview.view',
    method: 'GET', path: '/company/overview',
    query: companyOverviewQuery, body: {},
  },
  {
    id: 'company_performance', title: '人员履职统计', group: '公司总览',
    scope: 'tenant', kind: 'query', permission: 'company.member.view',
    method: 'GET', path: '/company/overview/staff',
    query: companyOverviewQuery, body: {},
  },
  {
    id: 'company_tasks', title: '公司待办事项', group: '公司总览',
    scope: 'tenant', kind: 'query', permission: 'company.project.manage',
    method: 'GET', path: '/company/overview/tasks',
    query: companyOverviewQuery, body: {},
  },
  {
    id: 'platform_home', title: '平台首页', group: '平台总览',
    scope: 'platform', kind: 'query', permission: 'platformAdmin',
    method: 'GET', path: '/platform/home',
    query: {}, body: {},
  },
  {
    id: 'platform_folders', title: '平台知识目录', group: '平台知识库',
    scope: 'platform', kind: 'query', permission: 'platformAdmin',
    method: 'GET', path: '/platform/knowledge/folders',
    query: {}, body: {},
  },
  {
    id: 'platform_files', title: '平台知识文件列表', group: '平台知识库',
    scope: 'platform', kind: 'query', permission: 'platformAdmin',
    method: 'GET', path: '/platform/knowledge/files',
    query: platformFilesQuery, body: {},
  },
  {
    id: 'platform_file', title: '平台知识文件详情', group: '平台知识库',
    scope: 'platform', kind: 'query', permission: 'platformAdmin',
    method: 'GET', path: '/platform/knowledge/files/:fileId',
    query: {}, body: {},
  },
  {
    id: 'platform_download', title: '下载平台知识文件', group: '平台知识库',
    scope: 'platform', kind: 'query', permission: 'platformAdmin',
    method: 'GET', path: '/platform/knowledge/files/:fileId/download',
    query: {}, body: {}, transfer: 'download',
  },
  {
    id: 'platform_preview', title: '预览平台知识文件', group: '平台知识库',
    scope: 'platform', kind: 'query', permission: 'platformAdmin',
    method: 'GET', path: '/platform/knowledge/files/:fileId/preview',
    query: {}, body: {}, transfer: 'preview',
  },
  {
    id: 'platform_file_delete', title: '删除平台知识文件', group: '平台知识库',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'DELETE', path: '/platform/knowledge/files/:fileId',
    query: {}, body: {},
  },
  {
    id: 'platform_users_stats', title: '平台用户统计', group: '平台总览',
    scope: 'platform', kind: 'query', permission: 'platformAdmin',
    method: 'GET', path: '/platform/home/user-stats',
    query: {}, body: {},
  },
  {
    id: 'platform_prices', title: '价格分析及历史', group: '平台总览',
    scope: 'platform', kind: 'query', permission: 'platformAdmin',
    method: 'GET', path: '/platform/home/price-stats',
    query: platformPricesQuery, body: {},
  },
  {
    id: 'platform_regions', title: '平台行政区划', group: '单位账户',
    scope: 'platform', kind: 'query', permission: 'platformAdmin',
    method: 'GET', path: '/platform/party-regions',
    query: platformRegionsQuery, body: {},
  },
  {
    id: 'tenants', title: '监理公司列表', group: '监理公司',
    scope: 'platform', kind: 'query', permission: 'platformAdmin',
    method: 'GET', path: '/platform/tenants',
    query: tenantsQuery, body: {},
  },
  {
    id: 'tenant_detail', title: '监理公司详情', group: '监理公司',
    scope: 'platform', kind: 'query', permission: 'platformAdmin',
    method: 'GET', path: '/platform/tenants/:tenantId',
    query: {}, body: {},
  },
  {
    id: 'tenant_create', title: '新建监理公司', group: '监理公司',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'POST', path: '/platform/tenants',
    query: {}, body: tenantCreateBody,
  },
  {
    id: 'tenant_edit', title: '编辑监理公司', group: '监理公司',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'PATCH', path: '/platform/tenants/:tenantId',
    query: {}, body: tenantCreateBody,
  },
  {
    id: 'tenant_enable', title: '启用监理公司', group: '监理公司',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'POST', path: '/platform/tenants/:tenantId/activate',
    query: {}, body: {},
  },
  {
    id: 'tenant_disable', title: '停用监理公司', group: '监理公司',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'POST', path: '/platform/tenants/:tenantId/deactivate',
    query: {}, body: {},
  },
  {
    id: 'tenant_delete', title: '删除监理公司', group: '监理公司',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'DELETE', path: '/platform/tenants/:tenantId',
    query: {}, body: {},
  },
  {
    id: 'platform_parties', title: '主管部门、建设及施工单位账户列表', group: '单位账户',
    scope: 'platform', kind: 'query', permission: 'platformAdmin',
    method: 'GET', path: '/platform/party-accounts',
    query: platformPartiesQuery, body: {},
  },
  {
    id: 'platform_party_create', title: '新增参建单位及首个联系人', group: '单位账户',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'POST', path: '/platform/parties',
    query: platformPartyCreateQuery, body: platformPartyCreateBody,
  },
  {
    id: 'platform_contact_create', title: '开通单位联系人账号', group: '单位账户',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'POST', path: '/platform/parties/:partyId/contacts',
    query: platformContactCreateQuery, body: platformContactCreateBody,
  },
  {
    id: 'platform_contact_edit', title: '编辑单位联系人及授权项目', group: '单位账户',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'PATCH', path: '/platform/parties/:partyId/contacts/:memberId',
    query: platformContactCreateQuery, body: platformContactEditBody,
  },
  {
    id: 'platform_party_state', title: '启用或停用参建单位', group: '单位账户',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'PATCH', path: '/platform/parties/:partyId/status',
    query: platformContactCreateQuery, body: platformPartyStateBody,
  },
  {
    id: 'platform_party_delete', title: '删除参建单位', group: '单位账户',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'DELETE', path: '/platform/parties/:partyId',
    query: platformContactCreateQuery, body: {},
  },
  {
    id: 'platform_contact_state', title: '启用或停用单位联系人', group: '单位账户',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'PATCH', path: '/platform/parties/:partyId/contacts/:memberId/status',
    query: platformContactCreateQuery, body: platformPartyStateBody,
  },
  {
    id: 'platform_contact_delete', title: '删除单位联系人', group: '单位账户',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'DELETE', path: '/platform/parties/:partyId/contacts/:memberId',
    query: platformContactCreateQuery, body: {},
  },
  {
    id: 'platform_party_edit', title: '修改参建单位资料', group: '单位账户',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'PATCH', path: '/platform/parties/:partyId',
    query: platformContactCreateQuery, body: platformPartyEditBody,
  },
  {
    id: 'platform_contact_reset', title: '重置单位联系人密码', group: '单位账户',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'POST', path: '/platform/parties/:partyId/contacts/:memberId/reset-password',
    query: platformContactCreateQuery, body: {},
  },
  {
    id: 'platform_party_detail', title: '参建单位与联系人详情', group: '单位账户',
    scope: 'platform', kind: 'query', permission: 'platformAdmin',
    method: 'GET', path: '/platform/parties/:partyId',
    query: platformContactCreateQuery, body: {},
  },
  {
    id: 'platform_project_options', title: '公司可选项目', group: '单位账户',
    scope: 'platform', kind: 'query', permission: 'platformAdmin',
    method: 'GET', path: '/platform/project-options',
    query: platformProjectOptionsQuery, body: {},
  },
  {
    id: 'platform_users', title: '平台用户列表', group: '平台用户',
    scope: 'platform', kind: 'query', permission: 'platformAdmin',
    method: 'GET', path: '/platform/users',
    query: platformUsersQuery, body: {},
  },
  {
    id: 'platform_user_detail', title: '平台用户详情及版本', group: '平台用户',
    scope: 'platform', kind: 'query', permission: 'platformAdmin',
    method: 'GET', path: '/platform/users/:memberId',
    query: {}, body: {},
  },
  {
    id: 'platform_users_delete', title: '批量删除平台用户', group: '平台用户',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'POST', path: '/platform/users/batch-delete',
    query: {}, body: platformUsersDeleteBody,
  },
  {
    id: 'platform_user_create', title: '新增平台用户', group: '平台用户',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'POST', path: '/platform/users',
    query: {}, body: platformUserCreateBody,
  },
  {
    id: 'platform_user_reset', title: '重置启用中的公司管理员密码', group: '平台用户',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'POST', path: '/platform/users/:memberId/reset-password',
    query: {}, body: {},
  },
  {
    id: 'platform_user_enable', title: '启用平台用户', group: '平台用户',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'POST', path: '/platform/users/:memberId/activate',
    query: {}, body: platformUserEnableBody,
  },
  {
    id: 'platform_user_disable', title: '停用平台用户', group: '平台用户',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'POST', path: '/platform/users/:memberId/deactivate',
    query: {}, body: {},
  },
  {
    id: 'platform_user_delete', title: '删除平台用户', group: '平台用户',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'DELETE', path: '/platform/users/:memberId',
    query: {}, body: {},
  },
  {
    id: 'platform_user_edit', title: '编辑平台用户资料与角色', group: '平台用户',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'PATCH', path: '/platform/users/:memberId',
    query: {}, body: platformUserEditBody,
  },
  {
    id: 'platform_fees', title: '登记项目收费', group: '项目收费',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'POST', path: '/platform/projects/:projectId/fees',
    query: {}, body: platformFeesBody,
  },
  {
    id: 'platform_projects', title: '项目收费列表', group: '项目收费',
    scope: 'platform', kind: 'query', permission: 'platformAdmin',
    method: 'GET', path: '/platform/projects',
    query: platformProjectsQuery, body: {},
  },
  {
    id: 'platform_project_detail', title: '项目收费详情', group: '项目收费',
    scope: 'platform', kind: 'query', permission: 'platformAdmin',
    method: 'GET', path: '/platform/projects/:projectId',
    query: {}, body: {},
  },
  {
    id: 'chief_candidates', title: '项目总监与员工候选', group: '公司项目',
    scope: 'tenant', kind: 'query', permission: 'company.project.manage',
    method: 'GET', path: '/company/projects/chief-candidates',
    query: {}, body: {},
  },
  {
    id: 'projects', title: '公司项目列表', group: '公司项目',
    scope: 'tenant', kind: 'query', permission: 'company.project.view',
    method: 'GET', path: '/company/projects',
    query: projectsQuery, body: {},
  },
  {
    id: 'project_detail', title: '项目详情', group: '公司项目',
    scope: 'tenant', kind: 'query', permission: 'company.project.view',
    method: 'GET', path: '/company/projects/:projectId',
    query: {}, body: {},
  },
  {
    id: 'project_create', title: '创建项目', group: '公司项目',
    scope: 'tenant', kind: 'operation', permission: 'company.project.manage',
    method: 'POST', path: '/company/projects',
    query: {}, body: projectCreateBody,
  },
  {
    id: 'project_edit', title: '编辑项目及总监', group: '公司项目',
    scope: 'tenant', kind: 'operation', permission: 'company.project.manage',
    method: 'PATCH', path: '/company/projects/:projectId',
    query: {}, body: projectEditBody,
  },
  {
    id: 'project_prices', title: '项目价格与协商记录', group: '公司项目',
    scope: 'tenant', kind: 'query', permission: 'company.project.manage',
    method: 'GET', path: '/company/projects/:projectId/prices',
    query: {}, body: {},
  },
  {
    id: 'project_contract', title: '更新合同金额', group: '公司项目',
    scope: 'tenant', kind: 'operation', permission: 'company.project.manage',
    method: 'PATCH', path: '/company/projects/:projectId/contract-amount',
    query: {}, body: projectContractBody,
  },
  {
    id: 'project_fee_progress', title: '更新监理费进度', group: '公司项目',
    scope: 'tenant', kind: 'operation', permission: 'company.project.manage',
    method: 'PATCH', path: '/company/projects/:projectId/supervision-fee-progress',
    query: {}, body: projectFeeProgressBody,
  },
  {
    id: 'projects_close', title: '批量申请结束项目', group: '公司项目',
    scope: 'tenant', kind: 'operation', permission: 'company.project.manage',
    method: 'POST', path: '/company/projects/batch-close',
    query: {}, body: membersDeleteBody,
  },
  {
    id: 'projects_delete', title: '批量删除项目', group: '公司项目',
    scope: 'tenant', kind: 'operation', permission: 'company.project.delete',
    method: 'POST', path: '/company/projects/batch-delete',
    query: {}, body: membersDeleteBody,
  },
  {
    id: 'project_transition', title: '项目状态流转、申请结束、办结或重开', group: '公司项目',
    scope: 'tenant', kind: 'operation', permission: 'company.project.manage',
    method: 'POST', path: '/company/projects/:projectId/transitions',
    query: {}, body: projectTransitionBody,
  },
  {
    id: 'project_delete', title: '删除项目', group: '公司项目',
    scope: 'tenant', kind: 'operation', permission: 'company.project.delete',
    method: 'DELETE', path: '/company/projects/:projectId',
    query: {}, body: {},
  },
  {
    id: 'project_seal', title: '查看项目印章', group: '公司项目',
    scope: 'tenant', kind: 'query', permission: 'company.project.view',
    method: 'GET', path: '/company/projects/:projectId/seal',
    query: {}, body: {}, transfer: 'preview',
  },
  {
    id: 'project_seal_delete', title: '删除项目印章', group: '公司项目',
    scope: 'tenant', kind: 'operation', permission: 'company.project.manage',
    method: 'DELETE', path: '/company/projects/:projectId/seal',
    query: {}, body: {},
  },
  {
    id: 'project_staff', title: '项目人员列表', group: '项目人员',
    scope: 'tenant', kind: 'query', permission: 'company.project.manage',
    method: 'GET', path: '/company/projects/:projectId/staff',
    query: {}, body: {},
  },
  {
    id: 'staff_add', title: '添加项目人员', group: '项目人员',
    scope: 'tenant', kind: 'operation', permission: 'company.project.manage',
    method: 'POST', path: '/company/projects/:projectId/staff',
    query: {}, body: staffAddBody,
  },
  {
    id: 'staff_edit', title: '调岗或调往其他项目', group: '项目人员',
    scope: 'tenant', kind: 'operation', permission: 'company.project.manage',
    method: 'PATCH', path: '/company/projects/:projectId/staff/:projectMemberId',
    query: {}, body: staffEditBody,
  },
  {
    id: 'staff_remove', title: '移除项目人员', group: '项目人员',
    scope: 'tenant', kind: 'operation', permission: 'company.project.manage',
    method: 'DELETE', path: '/company/projects/:projectId/staff/:projectMemberId',
    query: {}, body: {},
  },
  {
    id: 'project_tasks', title: '项目待办事项', group: '项目首页',
    scope: 'project', kind: 'query', permission: 'project.home.view',
    method: 'GET', path: '/projects/:pid/home/tasks',
    query: {}, body: {},
  },
  {
    id: 'project_home', title: '项目首页、进度与统计', group: '项目首页',
    scope: 'project', kind: 'query', permission: 'project.home.view',
    method: 'GET', path: '/projects/:pid/home',
    query: {}, body: {},
  },
  {
    id: 'profile', title: '工程概况和分部工程', group: '项目首页',
    scope: 'project', kind: 'query', permission: 'project.home.view',
    method: 'GET', path: '/projects/:pid/home/profile',
    query: {}, body: {},
  },
  {
    id: 'profile_save', title: '保存工程概况和分部工程', group: '项目首页',
    scope: 'project', kind: 'operation', permission: 'project.record.update_any',
    method: 'PUT', path: '/projects/:pid/home/profile',
    query: {}, body: profileSaveBody,
  },
  {
    id: 'progress_save', title: '更新工程进度比例', group: '项目首页',
    scope: 'project', kind: 'operation', permission: 'project.record.update_any',
    method: 'PUT', path: '/projects/:pid/home/progress-ratio',
    query: {}, body: progressSaveBody,
  },
  {
    id: 'weather_list', title: '天气记录列表', group: '天气',
    scope: 'project', kind: 'query', permission: 'project.home.view',
    method: 'GET', path: '/projects/:pid/weather',
    query: weatherListQuery, body: {},
  },
  {
    id: 'weather_today', title: '查询今天天气记录', group: '天气',
    scope: 'project', kind: 'query', permission: 'project.record.create',
    method: 'GET', path: '/projects/:pid/weather/today',
    query: {}, body: {},
  },
  {
    id: 'weather_create', title: '填写今天天气', group: '天气',
    scope: 'project', kind: 'operation', permission: 'project.record.create',
    method: 'POST', path: '/projects/:pid/weather',
    query: {}, body: weatherCreateBody,
  },
  {
    id: 'weather_edit', title: '修改天气记录', group: '天气',
    scope: 'project', kind: 'operation', permission: 'project.record.create',
    method: 'PUT', path: '/projects/:pid/weather/:weatherId',
    query: {}, body: weatherCreateBody,
  },
  {
    id: 'regions', title: '行政区划', group: '单位管理',
    scope: 'tenant', kind: 'query', permission: 'company.party.view',
    method: 'GET', path: '/company/party-regions',
    query: platformRegionsQuery, body: {},
  },
  {
    id: 'parties', title: '主管部门、建设及施工单位列表', group: '单位管理',
    scope: 'tenant', kind: 'query', permission: 'company.party.view',
    method: 'GET', path: '/company/parties',
    query: partiesQuery, body: {},
  },
  {
    id: 'party_detail', title: '参建单位和联系人详情', group: '单位管理',
    scope: 'tenant', kind: 'query', permission: 'company.party.view',
    method: 'GET', path: '/company/parties/:partyId',
    query: partyDetailQuery, body: {},
  },
  {
    id: 'party_create', title: '新增参建单位及首个联系人', group: '单位管理',
    scope: 'tenant', kind: 'operation', permission: 'company.party.manage',
    method: 'POST', path: '/company/parties',
    query: {}, body: platformPartyCreateBody,
  },
  {
    id: 'party_edit', title: '编辑参建单位', group: '单位管理',
    scope: 'tenant', kind: 'operation', permission: 'company.party.manage',
    method: 'PATCH', path: '/company/parties/:partyId',
    query: partyDetailQuery, body: partyEditBody,
  },
  {
    id: 'party_delete', title: '删除参建单位', group: '单位管理',
    scope: 'tenant', kind: 'operation', permission: 'company.party.manage',
    method: 'DELETE', path: '/company/parties/:partyId',
    query: partyDetailQuery, body: {},
  },
  {
    id: 'contact_create', title: '新增单位联系人账号', group: '单位管理',
    scope: 'tenant', kind: 'operation', permission: 'company.party.manage',
    method: 'POST', path: '/company/parties/:partyId/contacts',
    query: partyDetailQuery, body: platformContactCreateBody,
  },
  {
    id: 'contact_edit', title: '修改单位联系人及项目授权', group: '单位管理',
    scope: 'tenant', kind: 'operation', permission: 'company.party.manage',
    method: 'PATCH', path: '/company/parties/:partyId/contacts/:memberId',
    query: partyDetailQuery, body: platformContactEditBody,
  },
  {
    id: 'contact_reset', title: '重置联系人密码', group: '单位管理',
    scope: 'tenant', kind: 'operation', permission: 'company.party.manage',
    method: 'POST', path: '/company/parties/:partyId/contacts/:memberId/reset-password',
    query: partyDetailQuery, body: {},
  },
  {
    id: 'contact_state', title: '启用或停用联系人', group: '单位管理',
    scope: 'tenant', kind: 'operation', permission: 'company.party.manage',
    method: 'PATCH', path: '/company/parties/:partyId/contacts/:memberId/status',
    query: partyDetailQuery, body: platformPartyStateBody,
  },
  {
    id: 'contact_delete', title: '删除联系人', group: '单位管理',
    scope: 'tenant', kind: 'operation', permission: 'company.party.manage',
    method: 'DELETE', path: '/company/parties/:partyId/contacts/:memberId',
    query: partyDetailQuery, body: {},
  },
  {
    id: 'workers', title: '施工人员列表', group: '施工人员',
    scope: 'tenant', kind: 'query', permission: 'company.worker.view',
    method: 'GET', path: '/company/workers',
    query: workersQuery, body: {},
  },
  {
    id: 'worker_detail', title: '施工人员详情', group: '施工人员',
    scope: 'tenant', kind: 'query', permission: 'company.worker.view',
    method: 'GET', path: '/company/workers/:workerId',
    query: {}, body: {},
  },
  {
    id: 'worker_create', title: '添加施工人员', group: '施工人员',
    scope: 'tenant', kind: 'operation', permission: 'company.worker.manage',
    method: 'POST', path: '/company/workers',
    query: {}, body: workerCreateBody,
  },
  {
    id: 'worker_edit', title: '修改施工人员、进退场及合同情况', group: '施工人员',
    scope: 'tenant', kind: 'operation', permission: 'company.worker.manage',
    method: 'PATCH', path: '/company/workers/:workerId',
    query: {}, body: workerEditBody,
  },
  {
    id: 'workers_delete', title: '批量删除施工人员', group: '施工人员',
    scope: 'tenant', kind: 'operation', permission: 'company.worker.manage',
    method: 'POST', path: '/company/workers/delete',
    query: {}, body: membersDeleteBody,
  },
  {
    id: 'report_source', title: '查询周报月报汇总素材', group: '每日记录',
    scope: 'project', kind: 'query', permission: 'project.record.view',
    method: 'GET', path: '/projects/:pid/records/report-source',
    query: reportSourceQuery, body: {},
  },
  {
    id: 'records', title: '每日记录列表', group: '每日记录',
    scope: 'project', kind: 'query', permission: 'project.record.view',
    method: 'GET', path: '/projects/:pid/records',
    query: recordsQuery, body: {},
  },
  {
    id: 'record_hazards', title: '填报可选危大工程', group: '每日记录',
    scope: 'project', kind: 'query', permission: 'project.record.create',
    method: 'GET', path: '/projects/:pid/daily-records/hazard-options',
    query: {}, body: {},
  },
  {
    id: 'record_contractors', title: '填报可选施工单位', group: '每日记录',
    scope: 'project', kind: 'query', permission: 'project.record.create',
    method: 'GET', path: '/projects/:pid/daily-records/contractor-options',
    query: {}, body: {},
  },
  {
    id: 'record_units', title: '填报可选发文单位', group: '每日记录',
    scope: 'project', kind: 'query', permission: 'project.record.create',
    method: 'GET', path: '/projects/:pid/daily-records/unit-options',
    query: {}, body: {},
  },
  {
    id: 'record_detail', title: '每日记录与单据详情', group: '每日记录',
    scope: 'project', kind: 'query', permission: 'project.record.view',
    method: 'GET', path: '/projects/:pid/records/:rid',
    query: {}, body: {},
  },
  {
    id: 'record_create', title: '新增或提交每日记录、联系单和通知单', group: '每日记录',
    scope: 'project', kind: 'operation', permission: 'project.record.create',
    method: 'POST', path: '/projects/:pid/records',
    query: {}, body: recordCreateBody,
  },
  {
    id: 'record_edit', title: '修改暂存或退回重提每日记录及单据', group: '每日记录',
    scope: 'project', kind: 'operation', permission: 'project.record.update_own',
    method: 'PATCH', path: '/projects/:pid/records/:rid',
    query: {}, body: recordEditBody,
  },
  {
    id: 'records_delete', title: '批量删除每日记录', group: '每日记录',
    scope: 'project', kind: 'operation', permission: 'project.record.update_own',
    method: 'POST', path: '/projects/:pid/records/batch-delete',
    query: {}, body: membersDeleteBody,
  },
  {
    id: 'qualifications', title: '资格审查人员列表', group: '人员资格',
    scope: 'project', kind: 'query', permission: 'project.record.view',
    method: 'GET', path: '/projects/:pid/qualification-personnel',
    query: weatherListQuery, body: {},
  },
  {
    id: 'qualification_edit', title: '编辑人员资格及离场情况', group: '人员资格',
    scope: 'project', kind: 'operation', permission: 'project.record.update_own',
    method: 'PATCH', path: '/projects/:pid/qualification-personnel/:id',
    query: {}, body: qualificationEditBody,
  },
  {
    id: 'qualifications_delete', title: '批量删除资格人员', group: '人员资格',
    scope: 'project', kind: 'operation', permission: 'project.record.update_own',
    method: 'POST', path: '/projects/:pid/qualification-personnel/batch-delete',
    query: {}, body: membersDeleteBody,
  },
  {
    id: 'ledgers', title: '台账目录与统计', group: '台账',
    scope: 'project', kind: 'query', permission: 'project.ledger.view',
    method: 'GET', path: '/projects/:pid/ledgers',
    query: {}, body: {},
  },
  {
    id: 'ledger_records', title: '查询台账明细', group: '台账',
    scope: 'project', kind: 'query', permission: 'project.ledger.view',
    method: 'GET', path: '/projects/:pid/ledgers/:code/records',
    query: ledgerRecordsQuery, body: {},
  },
  {
    id: 'ledger_archive', title: '生成 Excel 台账并归档', group: '台账',
    scope: 'project', kind: 'operation', permission: 'project.archive.upload',
    method: 'POST', path: '/projects/:pid/ledgers/:code/archive',
    query: {}, body: ledgerArchiveBody,
  },
  {
    id: 'ledger_csv', title: '导出 CSV 台账并登记下载量', group: '台账',
    scope: 'project', kind: 'operation', permission: 'project.ledger.view',
    method: 'POST', path: '/projects/:pid/ledgers/:code/exports',
    query: ledgerCsvQuery, body: {}, transfer: 'csv',
  },
  {
    id: 'weekly_reports', title: '监理周报列表', group: '监理周报',
    scope: 'project', kind: 'query', permission: 'project.record.view',
    method: 'GET', path: '/projects/:pid/weekly-reports',
    query: weeklyReportsQuery, body: {},
  },
  {
    id: 'weekly_detail', title: '周报详情', group: '监理周报',
    scope: 'project', kind: 'query', permission: 'project.record.view',
    method: 'GET', path: '/projects/:pid/weekly-reports/:wid',
    query: {}, body: {},
  },
  {
    id: 'weekly_create', title: '暂存或提交周报', group: '监理周报',
    scope: 'project', kind: 'operation', permission: 'project.record.create',
    method: 'POST', path: '/projects/:pid/weekly-reports',
    query: {}, body: weeklyCreateBody,
  },
  {
    id: 'weekly_edit', title: '编辑或重新提交周报', group: '监理周报',
    scope: 'project', kind: 'operation', permission: 'project.record.update_own',
    method: 'PATCH', path: '/projects/:pid/weekly-reports/:wid',
    query: {}, body: weeklyEditBody,
  },
  {
    id: 'weekly_delete', title: '批量删除周报', group: '监理周报',
    scope: 'project', kind: 'operation', permission: 'project.record.update_own',
    method: 'POST', path: '/projects/:pid/weekly-reports/batch-delete',
    query: {}, body: membersDeleteBody,
  },
  {
    id: 'monthly_reports', title: '监理月报列表', group: '监理月报',
    scope: 'project', kind: 'query', permission: 'project.record.view',
    method: 'GET', path: '/projects/:pid/monthly-reports',
    query: weeklyReportsQuery, body: {},
  },
  {
    id: 'monthly_detail', title: '月报详情', group: '监理月报',
    scope: 'project', kind: 'query', permission: 'project.record.view',
    method: 'GET', path: '/projects/:pid/monthly-reports/:mid',
    query: {}, body: {},
  },
  {
    id: 'monthly_create', title: '暂存或提交月报', group: '监理月报',
    scope: 'project', kind: 'operation', permission: 'project.record.create',
    method: 'POST', path: '/projects/:pid/monthly-reports',
    query: {}, body: monthlyCreateBody,
  },
  {
    id: 'monthly_edit', title: '编辑或重新提交月报', group: '监理月报',
    scope: 'project', kind: 'operation', permission: 'project.record.update_own',
    method: 'PATCH', path: '/projects/:pid/monthly-reports/:mid',
    query: {}, body: monthlyEditBody,
  },
  {
    id: 'monthly_delete', title: '批量删除月报', group: '监理月报',
    scope: 'project', kind: 'operation', permission: 'project.record.update_own',
    method: 'POST', path: '/projects/:pid/monthly-reports/batch-delete',
    query: {}, body: membersDeleteBody,
  },
  {
    id: 'pending', title: '待审批每日记录、周报、月报', group: '总监审批',
    scope: 'project', kind: 'query', permission: 'project.approval.view',
    method: 'GET', path: '/projects/:pid/approvals/pending',
    query: pendingQuery, body: {},
  },
  {
    id: 'approve', title: '审批通过并生成日志或报表归档', group: '总监审批',
    scope: 'project', kind: 'operation', permission: 'project.approval.decide',
    method: 'POST', path: '/projects/:pid/approvals/approve',
    query: {}, body: approveBody,
  },
  {
    id: 'return_report', title: '退回每日记录或周月报', group: '总监审批',
    scope: 'project', kind: 'operation', permission: 'project.approval.decide',
    method: 'POST', path: '/projects/:pid/approvals/return',
    query: {}, body: returnReportBody,
  },
  {
    id: 'approval_logs', title: '审批历史、快照与归档', group: '总监审批',
    scope: 'project', kind: 'query', permission: 'project.approval.view',
    method: 'GET', path: '/projects/:pid/approvals/logs',
    query: weatherListQuery, body: {},
  },
  {
    id: 'instant_pending', title: '待即时审批的通知单和联系单', group: '总监审批',
    scope: 'project', kind: 'query', permission: 'project.approval.view',
    method: 'GET', path: '/projects/:pid/approvals/instant',
    query: {}, body: {},
  },
  {
    id: 'instant_decide', title: '通过或驳回通知单和联系单', group: '总监审批',
    scope: 'project', kind: 'operation', permission: 'project.approval.decide',
    method: 'POST', path: '/projects/:pid/approvals/instant/:id/decision',
    query: {}, body: instantDecideBody,
  },
  {
    id: 'events', title: '事件提醒与整改列表', group: '事件整改',
    scope: 'project', kind: 'query', permission: 'project.event.view',
    method: 'GET', path: '/projects/:pid/events',
    query: eventsQuery, body: {},
  },
  {
    id: 'event_detail', title: '事件详情及整改记录', group: '事件整改',
    scope: 'project', kind: 'query', permission: 'project.event.view',
    method: 'GET', path: '/projects/:pid/events/:id',
    query: {}, body: {},
  },
  {
    id: 'event_type', title: '修改质量安全分类', group: '事件整改',
    scope: 'project', kind: 'operation', permission: 'project.event.manage',
    method: 'PATCH', path: '/projects/:pid/events/:id/type',
    query: {}, body: eventTypeBody,
  },
  {
    id: 'event_handle', title: '暂存或提交事件处理与复查结论', group: '事件整改',
    scope: 'project', kind: 'operation', permission: 'project.event.manage',
    method: 'POST', path: '/projects/:pid/events/:id/handle',
    query: {}, body: eventHandleBody,
  },
  {
    id: 'event_assign', title: '指派整改单位与期限', group: '事件整改',
    scope: 'project', kind: 'operation', permission: 'project.event.manage',
    method: 'POST', path: '/projects/:pid/events/:id/assign',
    query: {}, body: eventAssignBody,
  },
  {
    id: 'rectify', title: '提交施工单位整改回复', group: '事件整改',
    scope: 'project', kind: 'operation', permission: 'project.home.view',
    method: 'POST', path: '/projects/:pid/rectifications/:id/reply',
    query: {}, body: rectifyBody,
  },
  {
    id: 'event_download', title: '下载事件附件', group: '事件整改',
    scope: 'project', kind: 'query', permission: 'project.event.view',
    method: 'GET', path: '/projects/:pid/events/:id/attachments/:attachmentId/download',
    query: {}, body: {}, transfer: 'download',
  },
  {
    id: 'event_preview', title: '预览事件附件', group: '事件整改',
    scope: 'project', kind: 'query', permission: 'project.event.view',
    method: 'GET', path: '/projects/:pid/events/:id/attachments/:attachmentId/preview',
    query: {}, body: {}, transfer: 'preview',
  },
  {
    id: 'event_attachment_delete', title: '删除事件附件', group: '事件整改',
    scope: 'project', kind: 'operation', permission: 'project.event.manage',
    method: 'DELETE', path: '/projects/:pid/events/:id/attachments/:attachmentId',
    query: {}, body: {},
  },
  {
    id: 'record_download', title: '下载记录或报告附件', group: '每日记录',
    scope: 'project', kind: 'query', permission: 'project.record.view',
    method: 'GET', path: '/projects/:pid/record-attachments/:id/download',
    query: {}, body: {}, transfer: 'download',
  },
  {
    id: 'record_preview', title: '预览记录或报告附件', group: '每日记录',
    scope: 'project', kind: 'query', permission: 'project.record.view',
    method: 'GET', path: '/projects/:pid/record-attachments/:id/preview',
    query: {}, body: {}, transfer: 'preview',
  },
  {
    id: 'record_attachment_delete', title: '删除记录或报告附件', group: '每日记录',
    scope: 'project', kind: 'operation', permission: 'project.record.create',
    method: 'DELETE', path: '/projects/:pid/record-attachments/:id',
    query: {}, body: {},
  },
  {
    id: 'hazard_types', title: '危大类别及资料类型', group: '危大工程',
    scope: 'project', kind: 'query', permission: 'project.hazard.view',
    method: 'GET', path: '/projects/:pid/hazards/types',
    query: {}, body: {},
  },
  {
    id: 'hazards', title: '危大工程列表', group: '危大工程',
    scope: 'project', kind: 'query', permission: 'project.hazard.view',
    method: 'GET', path: '/projects/:pid/hazards',
    query: hazardsQuery, body: {},
  },
  {
    id: 'hazard_detail', title: '危大工程详情', group: '危大工程',
    scope: 'project', kind: 'query', permission: 'project.hazard.view',
    method: 'GET', path: '/projects/:pid/hazards/:hazardId',
    query: {}, body: {},
  },
  {
    id: 'hazard_workflow', title: '危大工程流程跟踪', group: '危大工程',
    scope: 'project', kind: 'query', permission: 'project.hazard.view',
    method: 'GET', path: '/projects/:pid/hazards/:hazardId/workflow',
    query: {}, body: {},
  },
  {
    id: 'hazard_close', title: '危大工程销项', group: '危大工程',
    scope: 'project', kind: 'operation', permission: 'project.hazard.manage',
    method: 'POST', path: '/projects/:pid/hazards/:hazardId/close',
    query: {}, body: hazardCloseBody,
  },
  {
    id: 'hazard_create', title: '添加危大工程', group: '危大工程',
    scope: 'project', kind: 'operation', permission: 'project.hazard.manage',
    method: 'POST', path: '/projects/:pid/hazards',
    query: {}, body: hazardCreateBody,
  },
  {
    id: 'hazard_edit', title: '修改危大工程及审查资料', group: '危大工程',
    scope: 'project', kind: 'operation', permission: 'project.hazard.manage',
    method: 'PUT', path: '/projects/:pid/hazards/:hazardId',
    query: {}, body: hazardCreateBody,
  },
  {
    id: 'hazard_state', title: '调整危大工程状态', group: '危大工程',
    scope: 'project', kind: 'operation', permission: 'project.hazard.manage',
    method: 'PATCH', path: '/projects/:pid/hazards/:hazardId/status',
    query: {}, body: hazardStateBody,
  },
  {
    id: 'hazard_upload_delete', title: '删除临时危大资料', group: '危大工程',
    scope: 'project', kind: 'operation', permission: 'project.hazard.manage',
    method: 'DELETE', path: '/projects/:pid/hazards/uploads/:fileId',
    query: {}, body: {},
  },
  {
    id: 'archive_folders', title: '归档目录与统计', group: '资料归档',
    scope: 'project', kind: 'query', permission: 'project.archive.view',
    method: 'GET', path: '/projects/:pid/archive/folders',
    query: {}, body: {},
  },
  {
    id: 'archive_files', title: '归档文件列表（含监理日志、安全日志和报表）', group: '资料归档',
    scope: 'project', kind: 'query', permission: 'project.archive.view',
    method: 'GET', path: '/projects/:pid/archive/files',
    query: archiveFilesQuery, body: {},
  },
  {
    id: 'archive_recipients', title: '特定公开可选单位', group: '资料归档',
    scope: 'project', kind: 'query', permission: 'project.archive.upload',
    method: 'GET', path: '/projects/:pid/archive/recipients',
    query: {}, body: {},
  },
  {
    id: 'archive_share', title: '修改归档资料公开范围', group: '资料归档',
    scope: 'project', kind: 'operation', permission: 'project.archive.upload',
    method: 'PATCH', path: '/projects/:pid/archive/files/:fileId/publication',
    query: {}, body: archiveShareBody,
  },
  {
    id: 'archive_download', title: '下载归档文件', group: '资料归档',
    scope: 'project', kind: 'query', permission: 'project.archive.view',
    method: 'GET', path: '/projects/:pid/archive/files/:fileId/download',
    query: {}, body: {}, transfer: 'download',
  },
  {
    id: 'archive_preview', title: '预览归档文件', group: '资料归档',
    scope: 'project', kind: 'query', permission: 'project.archive.view',
    method: 'GET', path: '/projects/:pid/archive/files/:fileId/preview',
    query: {}, body: {}, transfer: 'preview',
  },
  {
    id: 'received_download', title: '下载收到的文件', group: '资料归档',
    scope: 'project', kind: 'query', permission: 'project.home.view',
    method: 'GET', path: '/projects/:pid/received-files/:fileId/download',
    query: {}, body: {}, transfer: 'download',
  },
  {
    id: 'received_preview', title: '预览收到的文件', group: '资料归档',
    scope: 'project', kind: 'query', permission: 'project.home.view',
    method: 'GET', path: '/projects/:pid/received-files/:fileId/preview',
    query: {}, body: {}, transfer: 'preview',
  },
  {
    id: 'archive_delete', title: '删除归档资料', group: '资料归档',
    scope: 'project', kind: 'operation', permission: 'project.archive.upload',
    method: 'DELETE', path: '/projects/:pid/archive/files/:fileId',
    query: {}, body: {},
  },
  {
    id: 'weather_export', title: '导出天气台账并归档', group: '天气',
    scope: 'project', kind: 'operation', permission: 'project.archive.upload',
    method: 'POST', path: '/projects/:pid/weather/export',
    query: {}, body: {},
  },
  {
    id: 'archive_batch', title: '批量下载归档文件', group: '资料归档',
    scope: 'project', kind: 'query', permission: 'project.archive.view',
    method: 'POST', path: '/projects/:pid/archive/files/batch-download',
    query: {}, body: archiveBatchBody, transfer: 'download',
  },
  {
    id: 'search', title: '跨项目、公司、平台搜索文件', group: '全域搜索',
    scope: 'project', kind: 'query', permission: 'project.search.use',
    method: 'GET', path: '/projects/:pid/search/files',
    query: searchQuery, body: {},
  },
  {
    id: 'knowledge_folders', title: '公司知识库目录', group: '公司知识库',
    scope: 'tenant', kind: 'query', permission: 'company.knowledge.view',
    method: 'GET', path: '/company/knowledge/folders',
    query: {}, body: {},
  },
  {
    id: 'knowledge_files', title: '公司知识库文件列表', group: '公司知识库',
    scope: 'tenant', kind: 'query', permission: 'company.knowledge.view',
    method: 'GET', path: '/company/knowledge/files',
    query: platformFilesQuery, body: {},
  },
  {
    id: 'knowledge_detail', title: '公司知识文件详情', group: '公司知识库',
    scope: 'tenant', kind: 'query', permission: 'company.knowledge.view',
    method: 'GET', path: '/company/knowledge/files/:fileId',
    query: {}, body: {},
  },
  {
    id: 'knowledge_download', title: '下载公司知识文件', group: '公司知识库',
    scope: 'tenant', kind: 'query', permission: 'company.knowledge.view',
    method: 'GET', path: '/company/knowledge/files/:fileId/download',
    query: {}, body: {}, transfer: 'download',
  },
  {
    id: 'knowledge_preview', title: '预览公司知识文件', group: '公司知识库',
    scope: 'tenant', kind: 'query', permission: 'company.knowledge.view',
    method: 'GET', path: '/company/knowledge/files/:fileId/preview',
    query: {}, body: {}, transfer: 'preview',
  },
  {
    id: 'knowledge_delete', title: '删除公司知识文件', group: '公司知识库',
    scope: 'tenant', kind: 'operation', permission: 'company.knowledge.manage',
    method: 'DELETE', path: '/company/knowledge/files/:fileId',
    query: {}, body: {},
  },
  {
    id: 'standard_folders', title: '规范目录', group: '规范查询',
    scope: 'project', kind: 'query', permission: 'project.standard.view',
    method: 'GET', path: '/projects/:pid/standards/folders',
    query: {}, body: {},
  },
  {
    id: 'standards', title: '规范文件列表', group: '规范查询',
    scope: 'project', kind: 'query', permission: 'project.standard.view',
    method: 'GET', path: '/projects/:pid/standards/files',
    query: platformFilesQuery, body: {},
  },
  {
    id: 'standard_detail', title: '规范文件详情', group: '规范查询',
    scope: 'project', kind: 'query', permission: 'project.standard.view',
    method: 'GET', path: '/projects/:pid/standards/files/:fileId',
    query: {}, body: {},
  },
  {
    id: 'standard_download', title: '下载规范文件', group: '规范查询',
    scope: 'project', kind: 'query', permission: 'project.standard.view',
    method: 'GET', path: '/projects/:pid/standards/files/:fileId/download',
    query: {}, body: {}, transfer: 'download',
  },
  {
    id: 'standard_preview', title: '预览规范文件', group: '规范查询',
    scope: 'project', kind: 'query', permission: 'project.standard.view',
    method: 'GET', path: '/projects/:pid/standards/files/:fileId/preview',
    query: {}, body: {}, transfer: 'preview',
  },
  {
    id: 'standard_delete', title: '删除可管理的规范文件', group: '规范查询',
    scope: 'project', kind: 'operation', permission: 'project.standard.view',
    method: 'DELETE', path: '/projects/:pid/standards/files/:fileId',
    query: {}, body: {},
  },
  {
    id: 'member_signature_upload', title: '上传或替换成员签名', group: '公司成员',
    scope: 'tenant', kind: 'operation', permission: 'company.member.manage',
    method: 'PUT', path: '/company/members/:memberId/signature',
    query: {}, body: {}, transfer: 'upload',
  },
  {
    id: 'platform_upload', title: '上传平台知识文件', group: '平台知识库',
    scope: 'platform', kind: 'operation', permission: 'platformAdmin',
    method: 'POST', path: '/platform/knowledge/files',
    query: {}, body: platformUploadBody, transfer: 'upload',
  },
  {
    id: 'project_seal_upload', title: '上传或替换项目印章', group: '公司项目',
    scope: 'tenant', kind: 'operation', permission: 'company.project.manage',
    method: 'PUT', path: '/company/projects/:projectId/seal',
    query: {}, body: {}, transfer: 'upload',
  },
  {
    id: 'event_upload', title: '上传整改回复附件或图片', group: '事件整改',
    scope: 'project', kind: 'operation', permission: 'project.event.manage',
    method: 'POST', path: '/projects/:pid/events/:id/attachments',
    query: eventUploadQuery, body: {}, transfer: 'upload',
  },
  {
    id: 'record_upload', title: '上传记录、单据或报告附件', group: '每日记录',
    scope: 'project', kind: 'operation', permission: 'project.record.create',
    method: 'POST', path: '/projects/:pid/record-attachments',
    query: recordUploadQuery, body: {}, transfer: 'upload',
  },
  {
    id: 'hazard_upload', title: '上传危大工程资料', group: '危大工程',
    scope: 'project', kind: 'operation', permission: 'project.hazard.manage',
    method: 'POST', path: '/projects/:pid/hazards/attachments',
    query: {}, body: hazardUploadBody, transfer: 'upload',
  },
  {
    id: 'archive_analyze', title: '智能识别归档目录与文件查重', group: '资料归档',
    scope: 'project', kind: 'query', permission: 'project.archive.upload',
    method: 'POST', path: '/projects/:pid/archive/files',
    query: {}, body: archiveAnalyzeBody, transfer: 'upload',
  },
  {
    id: 'archive_upload', title: '上传并归档项目资料或项目照片', group: '资料归档',
    scope: 'project', kind: 'operation', permission: 'project.archive.upload',
    method: 'POST', path: '/projects/:pid/archive/files',
    query: {}, body: archiveUploadBody, transfer: 'upload',
  },
  {
    id: 'knowledge_upload', title: '上传公司知识文件', group: '公司知识库',
    scope: 'tenant', kind: 'operation', permission: 'company.knowledge.manage',
    method: 'POST', path: '/company/knowledge/files',
    query: {}, body: platformUploadBody, transfer: 'upload',
  },
  {
    id: 'standard_upload', title: '上传规范文件', group: '规范查询',
    scope: 'project', kind: 'operation', permission: 'project.archive.upload',
    method: 'POST', path: '/projects/:pid/standards/files',
    query: {}, body: archiveAnalyzeBody, transfer: 'upload',
  },
];
