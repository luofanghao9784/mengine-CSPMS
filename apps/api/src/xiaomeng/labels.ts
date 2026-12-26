import { fieldLabel } from '../data/document-fields.ts';
import type { BusinessTool, Fields } from './catalog.ts';

const labels: Record<string, string> = {
  id: '对象 ID', ids: '对象 ID 列表', page: '页码', pageSize: '每页条数', q: '关键词', search: '搜索词',
  role: '角色', roleCode: '公司角色', status: '状态', isActive: '是否启用',
  updatedAt: '更新时间（版本）', attention: '关注项', member: '成员', from: '起始日期', to: '截止日期',
  folder: '目录编码', keyword: '关键词', billing: '计费情况', companyPage: '公司页码', historyPage: '历史页码',
  tenantId: '公司 ID', parent: '上级区划编码', contactName: '联系人', contactPhone: '联系电话',
  level: '层级', creditCode: '统一社会信用代码', region: '地区', regionCodes: '省市区编码',
  projectIds: '项目 ID 列表', firstContact: '首个联系人', partyAccess: '单位权限值（0 至 7）',
  memberId: '成员 ID', memberIds: '成员 ID 列表', active: '启用账号', confirmEnableAccount: '确认启用关联账号',
  acknowledgeGlobalEffect: '确认影响该用户的全部公司', rowSnapshot: '原始角色和状态', queue: '审批队列',
  handler: '处理方', action: '操作方式', reviewVersion: '审核版本', kind: '类型', feePerDay: '每日费用（分）',
  note: '说明', startDate: '开工日期', endDate: '结束日期', chiefMemberId: '总监成员 ID', staff: '项目人员',
  tenantMemberId: '公司成员 ID', position: '岗位', cost: '使用费用（分）', amount: '金额（分）',
  contractAmount: '合同金额（元）', supervisionFeeProgress: '监理费进度款（元）',
  destinationProjectId: '调入项目 ID', projectMemberId: '项目成员 ID', subpartProjects: '分部工程',
  projectName: '工程名称',
  constructionUnit: '建设单位',
  agentConstructionUnit: '代建单位',
  constructionPurpose: '建设用途',
  designUnit: '设计单位',
  constructionSite: '建设地点',
  surveyUnit: '勘察单位',
  generalConstructionUnit: '总建筑面积',
  auditUnit: '审计单位',
  totalInvestmentScale: '总投资（元）',
  testingUnit: '检测单位',
  buildingInstallationInvestment: '建安投资（元）',
  buildingUnit: '施工单位',
  provisionalSum: '监理合同金额（元）',
  supervisionUnit: '监理单位',
  startTime: '计划开工日期',
  endTime: '计划竣工日期',
  structuralType: '结构类型',
  basicType: '基础类型',
  numberOfLayers: '层数',
  buildingHeight: '建筑高度',
  floorArea: '地上面积',
  undergroundArea: '地下面积',
  civilAirDefenseLevel: '人防等级',
  seismicFortificationCategory: '抗震等级',
  subpartProjectName: '工程名称',
  quantityOfWork: '工程量',
  budgetAmount: '预算金额',
  plannedStartTime: '计划开工时间',
  plannedCompletionTime: '计划完工时间',
  actualStartTime: '实际开工时间',
  actualCompletionTime: '实际完工时间',
  settlementAmount: '结算金额',
  remark: '备注',
  ratio: '工程进度比例', weather: '天气', windPower: '风力', maximumTemperature: '最高温度', minimumTemperature: '最低温度',
  weatherId: '天气记录 ID', partyId: '参建单位 ID', projectId: '项目 ID', onSite: '是否在场',
  gender: '性别', hometown: '籍贯', entryTime: '进场日期', screenTime: '退场日期', tel: '联系电话',
  isMigrantWorker: '是否农民工', isUnpaidWages: '是否欠薪', isSignAContract: '是否签订合同',
  expectedProjectId: '原项目 ID', workerId: '施工人员 ID', groupCode: '记录分组', subType: '记录子类',
  view: '查看范围', recordDate: '记录日期', formatting: '富文本格式', contactForm: '工作联系单',
  processingTime: '处理时间', archive: '是否归档', isQuality: '质量问题', isSafety: '安全问题',
  imageIds: '图片 ID 列表', notice: '监理通知单', fileIds: '文件 ID 列表', watermark: '水印内容',
  formUploads: '表单附件', certName: '证书名称', certNo: '证书编号', handlingStatus: '办理状态',
  leaveTime: '离场时间', periodStart: '报告开始日期', periodEnd: '报告结束日期', targetType: '审批对象类型',
  expectedStatus: '审批前状态', decision: '审批决定', date: '日期', filter: '筛选条件', replyId: '回复 ID',
  passed: '复查通过', draft: '是否暂存', contractorId: '施工单位 ID', dueDate: '整改期限', isSuperDanger: '是否超过一定规模',
  constructionPlanName: '施工方案名称', approvalUnit: '审批单位', approvalTime: '审批时间',
  auditConclusion: '审核结论', argumentSituation: '论证情况', reviewStatus: '审核状态', declarationDate: '申报日期',
  isPass: '是否通过', passingTime: '通过日期', attachments: '附件', uploadItem: '资料类别', documentFileId: '资料文件 ID',
  publication: '公开范围', sharedPartyIds: '特定公开单位 ID', scope: '搜索范围', fileName: '文件名',
  folderCode: '目录编码', slot: '附件用途', keywords: '关键词', fileId: '文件 ID', attachmentId: '附件 ID',
  rid: '每日记录 ID', wid: '周报 ID', mid: '月报 ID', hazardId: '危大工程 ID', code: '台账编码',
  type: '单位类型', content: '内容', reason: '原因', name: '名称', phone: '手机号', category: '危大类别编号',
};

export function labelFor(key: string): string {
  return labels[key] ?? fieldLabel(key);
}

export function toolLabels(tools: readonly BusinessTool[]) {
  const result: Record<string, string> = {};
  function addFields(fields: Fields) {
    for (const [key, field] of Object.entries(fields)) {
      result[key] = labelFor(key);
      if (field.fields) addFields(field.fields);
    }
  }
  for (const tool of tools) {
    for (const [, key] of tool.path.matchAll(/:(\w+)/gu)) {
      if (key && key !== 'pid') result[key] = labelFor(key);
    }
    addFields(tool.query);
    addFields(tool.body);
  }
  return result;
}
