import { archiveDisplayName } from "@/components/archive/archive-api"
import { ActionMenu } from "@/components/business/action-menu"
import { isOfficeFileName, OfficeEditButton } from "@/components/archive/office-editor"
import { canPreviewFile } from "@/components/archive/archive-preview"
import { extensionOfFileName } from "@/components/archive/archive-upload-dialog"
import { PdfPreview } from "@/components/archive/pdf-preview"
import { Button } from "@/components/ui/button"
import { useEffect, useState } from "react"
import { CONSTRUCTION_PURPOSE_OPTIONS } from "../project-home/types"
import { HAZARD_STATUS_OPTIONS, hazardUploadItemLabel } from "../hazards/types"
import { PROJECT_STATUS_TRANSITIONS } from "../company/project-management"
import { findRecordSubType, recordGroupLabel } from "../daily-records/catalog"
import { asObject, businessLabel, fieldsFor, isObjectIdentifier, type BusinessTool, type Manifest, type Values } from "./business-api"
import { displayChoice } from "./business-form"
import "../approvals/approval-print.css"
import styles from "./business.module.css"

const titles: Record<string, string> = {
  accountCounts: "账户统计", accountStatus: "开户状态", activeHazards: "进行中危大工程", activeUserCount: "启用人数",
  actualPaidAmount: "实付金额", applyCost: "申请使用费", applyRemark: "申请说明", approvedCost: "批准费用",
  approvedCount: "已审批数量", assignable: "可分配", assignedAt: "指派时间", assignedBy: "指派人",
  authorityUnit: "主管部门", awaitingReview: "等待复查",
  buildingInvestment: "建安投资", byTenant: "按公司统计", canChangePublication: "可修改公开范围",
  canClose: "可申请结束", canEditGlobalProfile: "可修改全局资料", canManage: "可管理", canModifyToday: "可修改今日天气",
  canResetPassword: "可重置密码", canToggle: "可启停", capabilities: "允许的操作", categories: "类别", cc: "抄送",
  chief: "总监", close: "结束申请", closed: "已办结", closedAt: "办结时间", closing: "申请结束中",
  collectedCount: "已收数量", collectedFee: "已收费用", collectionRate: "收款率", columns: "列名", rows: "数据行",
  companies: "公司", companyCount: "公司数量", companyName: "公司名称", completedAt: "完成时间",
  completedValue: "完成产值", constructedDays: "施工天数", constructionPart: "施工部位", constructionProgress: "施工进度",
  contractCount: "合同数量", contractTotal: "合同总额", contractor: "施工单位", contractorUnit: "施工单位",
  counts: "数量统计", createdByMe: "本人填写", customerTop: "客户排名", dailyWork: "每日工作",
  danger: "危大工程", daysSinceStart: "开工天数", delta: "变化量", draftConclusion: "暂存结论", dueAt: "整改期限",
  excerpt: "摘要", extension: "扩展名", fileCount: "文件数", filled: "已填写", handled: "已处理", hasChildren: "有下级",
  hasSeal: "已上传印章", hasSummarySnapshot: "有审批快照", hazardPart: "危大部位",
  inProgress: "进行中", investment: "投资", investmentProgress: "投资进度", isOwn: "本人填报", isSelf: "本人",
  label: "名称", labor: "劳动力", latest: "最近记录", latestUpdatedAt: "最近更新", machines: "机械设备",
  meta: "版本信息", mimeType: "文件类型", omitted: "未汇总项",
  onSiteCount: "在场人数", overCount: "超额数量", overdue: "已逾期", ownerUnit: "建设单位", part: "部位",
  partyCount: "单位数", partyName: "单位名称", payableAmount: "应付金额",
  pendingEvents: "待处理事件", pendingMetrics: "待办统计", photos: "项目照片", physicalProgressRatio: "形象进度",
  platform: "平台", points: "数据点", positions: "岗位", previousProjects: "原项目",
  progressCount: "进度记录数", progressDescription: "形象进度", progressRate: "进度比例", progressTotal: "进度款合计",
  readOnly: "只读", recipient: "接收人", record: "记录", rectificationCounts: "整改统计", regionPath: "地区",
  review: "待复查", roles: "角色", safetyLog: "安全日志", section: "栏目", siteLocation: "项目地点",
  sourceKind: "来源类型",
  staffCount: "人员数", subTypes: "子类", superDanger: "超危大工程", supervisionCompany: "监理公司",
  supervisionLog: "监理日志", targetDeleted: "原记录已删除", telMasked: "联系电话", tenantActive: "公司启用",
  today: "今天", totalAllCost: "全部费用", totalCost: "费用合计", totalDays: "总天数", totalFee: "费用合计",
  totalProjectCount: "项目总数", totalUserCount: "用户总数", trend: "趋势", updatedByUserName: "更新人",
  usage: "使用情况", userCount: "用户数", validUntil: "有效期至", version: "版本",
  viewer: "当前身份", waiting: "等待处理", waitingCompany: "待公司处理", workName: "工作名称",
  step: "步骤", steps: "流程进度", done: "已完成", note: "说明", memberActive: "成员启用", hasSignature: "已上传签名",
  user: "用户", createdAt: "创建时间", updatedAt: "更新时间", total: "总数",
  count: "数量", items: "明细", children: "子目录", name: "名称", title: "标题", project: "项目",
  projects: "项目列表", tenant: "公司", tenantName: "公司名称", projectName: "项目名称", projectStatus: "项目状态",
  isOwner: "主管理员", roleName: "角色名称", phoneMasked: "联系电话",
  role: "角色", createdByName: "填写人", createdByDisplayName: "填写人",
  submittedAt: "提交时间", decidedAt: "审批时间", decidedByName: "审批人",
  typeLabel: "业务类型", targetSummary: "审批对象", summary: "摘要", returnReason: "退回原因",
  documents: "归档文件", snapshot: "审批快照", archiveCount: "生成或更新的归档数", recordCount: "记录数",
  document: "销项记录", attachments: "附件",
  countByStatus: "状态统计", uploadedAt: "上传时间", uploadedByName: "上传人", downloadCount: "下载次数",
  sizeBytes: "文件大小（字节）", fileName: "文件名", folderName: "目录", folders: "目录", originalName: "原文件名",
  files: "文件", images: "图片", contactPhoneMasked: "联系电话", accounts: "联系人账号", party: "单位",
  canDelete: "可删除", canEdit: "可编辑", memberCount: "成员数", projectCount: "项目数",
  members: "成员", chiefSupervisor: "总监", displayName: "姓名", categoryName: "类别名称", detail: "详情",
  results: "逐项结果", ok: "是否成功", initialPassword: "初始密码", temporaryPassword: "临时密码", message: "提示", sameName: "同名文件数", sameContent: "内容相同文件数",
  reason: "原因", fields: "汇总素材", source: "来源", records: "每日记录", events: "事件",
  receivedFiles: "收到的文件", rectifications: "整改任务", progress: "进度", status: "状态", content: "内容",
  recipients: "可指派施工单位", replies: "整改回复", replyFiles: "回复文件", author: "回复人", at: "回复时间",
  reviewedAt: "复查时间",
}

// 只在相应查询结果下展示后续动作，工具本身还要与当前权限目录取交集。
const nextTools: Record<string, string[]> = {
  tenants: ["tenant_detail", "platform_project_options", "platform_user_create", "tenant_enable", "tenant_disable"],
  tenant_detail: ["tenant_edit", "tenant_enable", "tenant_disable", "tenant_delete", "platform_users", "platform_projects", "platform_user_create"],
  platform_users: ["platform_user_detail", "platform_user_enable", "platform_user_disable", "platform_user_reset"],
  platform_user_detail: ["platform_user_edit", "platform_user_enable", "platform_user_disable", "platform_user_reset", "platform_user_delete"],
  platform_projects: ["platform_project_detail", "platform_fees"],
  platform_project_detail: ["platform_fees"],
  platform_parties: ["platform_party_detail", "platform_party_state", "platform_contact_create"],
  platform_party_detail: ["platform_party_edit", "platform_party_delete", "platform_contact_create"],
  platform_contacts: ["platform_contact_edit", "platform_contact_reset", "platform_contact_state", "platform_contact_delete"],
  members: ["member_detail", "member_role", "member_enable", "member_disable", "member_signature"],
  member_detail: ["member_edit", "member_role", "member_enable", "member_disable", "member_reset", "member_delete",
    "member_signature", "member_signature_upload", "member_signature_delete"],
  company_overview: ["project_detail", "project_contract", "project_fee_progress"],
  projects: ["project_detail", "project_staff", "project_prices", "project_contract", "project_fee_progress", "project_transition"],
  project_detail: ["project_edit", "project_transition", "project_staff", "staff_add", "project_prices", "project_contract",
    "project_fee_progress", "project_seal", "project_seal_upload", "project_seal_delete", "project_delete"],
  project_staff: ["staff_edit", "staff_remove"],
  parties: ["party_detail", "contact_create"], party_detail: ["party_edit", "contact_create", "party_delete"],
  contacts: ["contact_edit", "contact_reset", "contact_state", "contact_delete"],
  workers: ["worker_detail", "worker_edit", "workers_delete"], worker_detail: ["worker_edit", "workers_delete"],
  profile: ["profile_save"], weather_list: ["weather_edit"], weather_today: ["weather_create", "weather_edit"],
  records: ["record_detail", "records_delete"], record_detail: ["record_edit", "records_delete"],
  qualifications: ["qualification_edit", "qualifications_delete"],
  weekly_reports: ["weekly_detail", "weekly_delete"], weekly_detail: ["weekly_edit", "weekly_delete"],
  monthly_reports: ["monthly_detail", "monthly_delete"], monthly_detail: ["monthly_edit", "monthly_delete"],
  pending: ["approve", "return_report"], instant_pending: ["instant_decide"],
  events: ["event_detail", "event_type", "event_assign", "event_handle"],
  event_detail: ["event_type", "event_assign", "event_handle", "event_upload"],
  recipients: ["event_assign"], replies: ["event_handle"],
  rectifications: ["rectify"], receivedFiles: ["received_preview", "received_download"],
  replyFiles: ["event_preview", "event_download", "event_attachment_delete"],
  files: ["record_preview", "record_download", "record_attachment_delete"],
  attachments: ["record_preview"],
  search: ["archive_preview", "standard_preview"],
  hazards: ["hazard_detail", "hazard_workflow", "hazard_state"],
  hazard_detail: ["hazard_edit", "hazard_workflow", "hazard_state", "hazard_close"],
  hazard_workflow: ["hazard_close"],
  ledgers: ["ledger_records", "ledger_csv", "ledger_archive", "archive_files"],
  ledger_records: ["ledger_csv", "ledger_archive"],
  archive_folders: ["archive_files", "archive_upload"], archive_analyze: ["archive_upload"],
  archive_files: ["archive_preview", "archive_download", "archive_share", "archive_delete"],
  documents: ["archive_preview", "archive_download"], archive_upload: ["archive_preview", "archive_download"],
  weather_export: ["archive_preview", "archive_download"], ledger_archive: ["archive_preview", "archive_download"],
  record_upload: ["record_preview", "record_download"], event_upload: ["event_preview", "event_download"],
  hazard_upload: ["archive_preview", "archive_download"],
  knowledge_upload: ["knowledge_preview", "knowledge_download"], standard_upload: ["standard_preview", "standard_download"],
  platform_upload: ["platform_preview", "platform_download"],
  knowledge_folders: ["knowledge_files", "knowledge_upload"], knowledge_files: ["knowledge_detail", "knowledge_preview", "knowledge_download"],
  knowledge_detail: ["knowledge_preview", "knowledge_download", "knowledge_delete"],
  standard_folders: ["standards"], standards: ["standard_detail", "standard_preview", "standard_download"],
  standard_detail: ["standard_preview", "standard_download", "standard_delete"],
  platform_folders: ["platform_files", "platform_upload"], platform_files: ["platform_file", "platform_preview", "platform_download"],
  platform_file: ["platform_preview", "platform_download", "platform_file_delete"],
  regions: ["regions"], platform_regions: ["platform_regions"],
}

function ids(items: unknown) {
  return Array.isArray(items) ? items.map((item) => asObject(item).id).filter(Boolean) : undefined
}

function fillNext(source: string, target: BusinessTool, row: Values, previous: Values) {
  const id = row.id ?? row.memberId ?? row.projectMemberId
  const fields = fieldsFor(target)
  const data: Values = {
    ...previous, id, ids: id ? [id] : undefined, memberId: row.memberId ?? id,
    projectMemberId: row.projectMemberId ?? id, fileId: row.fileId ?? id, weatherId: id,
    workerId: id, rid: id, mid: id, wid: id, attachmentId: id, targetType: row.targetType ?? previous.targetType,
    expectedStatus: "submitted", type: row.type ?? previous.type, reviewVersion: row.reviewVersion ?? previous.reviewVersion,
    updatedAt: row.updatedAt, expectedProjectId: row.projectId, parent: row.code, folder: row.folderCode ?? row.code,
    folderCode: row.folderCode ?? row.code, code: row.code ?? previous.code,
    tenantId: source === "tenants" || source === "tenant_detail" ? id : row.tenantId ?? previous.tenantId,
    projectId: source === "project_staff" ? previous.projectId : id ?? previous.projectId,
    partyId: source.endsWith("contacts") ? previous.partyId : id,
    hazardId: previous.hazardId ?? id,
  }
  if (["replyFiles", "recipients", "replies", "event_upload"].includes(source)) data.id = previous.id
  if (source === "recipients") data.contractorId = id
  if (source === "replies") data.replyId = id
  if (target.id === "event_handle" && source === "event_detail" && Array.isArray(row.replies)) {
    data.replyId = row.replies.find((reply) => reply.passed === null)?.id
  }
  if (source === "weather_today") data.weatherId = asObject(row.record).id
  if (source === "archive_analyze") data.keywords = row.keywords
  if (source === "project_prices") data.projectId = previous.projectId
  if (source === "ledgers" && Array.isArray(row.subTypes) && row.subTypes.length === 1) data.subType = asObject(row.subTypes[0]).code
  if (source === "ledger_records") Object.assign(data, previous)
  if (target.id === "platform_user_edit") data.rowSnapshot = { roleCode: row.roleCode, active: row.memberActive }
  if (target.id.endsWith("_edit") || target.id === "profile_save") {
    for (const key of Object.keys(target.body)) {
      if (row[key] != null && key !== "action" && key !== "rowSnapshot") data[key] = row[key]
    }
    if (target.id === "profile_save") data.constructionPurpose = row.constructionPurpose
    if (target.id === "project_edit") data.chiefMemberId = asObject(row.chiefSupervisor).memberId
    // 记录和报告修改不重送已关联的单据、附件；需要替换时由用户明确填写。
    if (target.id === "hazard_edit" && Array.isArray(row.attachments)) {
      data.attachments = row.attachments.map((file) => ({ uploadItem: file.uploadItem, documentFileId: file.fileId }))
    }
    if (target.id === "platform_user_edit") {
      delete data.roleCode
      delete data.name
    }
    if (target.id === "record_edit") {
      delete data.contactForm
      delete data.notice
      delete data.formUploads
    }
  }
  if (target.id === "archive_share") {
    data.publication = row.publication
    data.sharedPartyIds = row.sharedPartyIds ?? ids(row.sharedParties)
  }
  return Object.fromEntries(Object.keys(fields).filter((key) => data[key] !== undefined).map((key) => [key, data[key]]))
}

export function summary(row: Values, index: number) {
  const caption = row.message || row.name || row.reason || row.displayName || row.fileName || row.title || row.summary || row.targetSummary ||
    row.projectName || row.categoryName || row.content || row.typeLabel || row.label || row.weather
  if (typeof row.ok === "boolean") {
    const result = row.ok ? "成功" : "失败"
    return typeof caption === "string" ? result + " · " + archiveDisplayName(caption) : result
  }
  const date = row.recordDate || row.periodStart || row.date
  return [typeof caption === "string" && archiveDisplayName(caption), date, row.status && displayChoice(row.status)]
    .filter(Boolean).join(" · ") || `第 ${index + 1} 项`
}

export function Details({ value, manifest, actions, source = "" }: {
  value: unknown
  manifest: Manifest
  source?: string
  actions?: (source: string, row: Values) => React.ReactNode
}) {
  if (value === null) return <>空</>
  if (value === undefined) return null
  if (typeof value !== "object") return <>{typeof value === "boolean" ? displayChoice(value) : String(value)}</>
  if (Array.isArray(value)) {
    if (!value.length) return <>无</>
    return <div className={styles.rows}>
      {value.filter(item => !Array.isArray(item) || item[0] !== "单据编号").map((item, i) => typeof item === "object" && item ?
        <details key={i}><summary>{summary(item, i)}</summary>
          {actions?.(source, item)}
          <Details value={item} source={source} manifest={manifest} actions={actions} />
        </details> : <span key={i}>{String(item)}</span>)}
    </div>
  }
  const row = asObject(value)
  const hiddenColumn = Array.isArray(row.columns) ? row.columns.indexOf("通知单编号") : -1
  const sub = findRecordSubType(String(row.groupCode), String(row.subType))
  const canPrint = source === "approval_logs" && row.snapshot && manifest.tools.some((entry) => entry.id === "archive_download")
    && manifest.tools.some((entry) => entry.id === "records")
  return <dl className={styles.data}>
    {Object.entries(row).map(([key, raw]) => {
      let item = raw
      if (hiddenColumn >= 0 && Array.isArray(raw)) {
        if (key === "columns") item = raw.filter((_, index) => index !== hiddenColumn)
        if (key === "rows") item = raw.map(cells => Array.isArray(cells) ? cells.filter((_, index) => index !== hiddenColumn) : cells)
      }
      if (source === "formUploads" && Array.isArray(raw) && raw.every(id => typeof id === "string")) {
        item = "已选 " + raw.length + " 个附件"
      }
      if (isObjectIdentifier(key) || ["idCard", "idCardLast6", "employeeCode", "projectCode", "reviewVersion"].includes(key)) return null
      let next = key
      if (["items", "folders", "children", "staff"].includes(key) || (source === "company_overview" && key === "projects")) next = source
      if (key === "accounts") next = source === "platform_party_detail" ? "platform_contacts" : "contacts"
      if (key === "party") next = source
      if (key === "images") next = source === "event_detail" ? "replyFiles" : "files"
      if (key === "attachments" && source.startsWith("hazard_")) next = "documents"
      if (key === "attachments" && source === "approval_logs" && row.targetType !== "daily_record" &&
        (!Array.isArray(row.documents) || !row.documents.length)) next = ""
      const nested = item && typeof item === "object"
      const closeout = source === "hazard_workflow" && key === "document" && typeof item === "string"
      const label = businessLabel(manifest.labels[key] ?? titles[key] ?? key)
      const group = key === "groupCode" && typeof item === "string" ? recordGroupLabel(item) : undefined
      const ledger = row.code && source.startsWith("ledger_")
        ? manifest.ledgers.find((item) => item.code === row.code) : undefined
      const subtype = key === "subType" ? sub?.label ?? ledger?.subTypes.find((entry) => entry.code === item)?.label : undefined
      const folder = ["folder", "folderCode"].includes(key)
        ? [...manifest.archiveFolders, ...manifest.knowledgeFolders].find((entry) => entry.code === item)?.name : undefined
      const category = key === "category" ? manifest.hazards.find((entry) => entry.value === item)?.name : undefined
      const purpose = key === "constructionPurpose"
        ? CONSTRUCTION_PURPOSE_OPTIONS.find((option) => option.value === item)?.label : undefined
      const hazardStatus = key === "status" && source.startsWith("hazard")
        ? HAZARD_STATUS_OPTIONS.find((option) => option.value === String(item))?.label : undefined
      const upload = key === "uploadItem" && typeof item === "string" ? hazardUploadItemLabel(item) : undefined
      const fileName = (key === "fileName" || key === "originalName") && typeof item === "string" ? archiveDisplayName(item) : undefined
      const description = fileName ?? group ?? subtype ?? folder ?? category ?? purpose ?? hazardStatus ?? upload ?? (key === "code" ? ledger?.name : undefined)
      if (!description && ["code", "folderCode", "folder"].includes(key)) return null
      const readable = ["status", "roleCode", "action", "targetType", "decision", "publication", "type", "queue", "position"].includes(key)
      return <div key={key} className={nested ? styles.block : undefined}>
        <dt>{label}
          {Boolean(canPrint) && key === "snapshot" && <Button size="xs" variant="outline" type="button" onClick={(event) => {
            const content = event.currentTarget.parentElement?.nextElementSibling
            if (!content) return
            content.setAttribute("data-approval-copy", "")
            try {
              content.ownerDocument.defaultView?.print()
            } finally {
              content.removeAttribute("data-approval-copy")
            }
          }}>打印审批记录</Button>}
        </dt>
        <dd>
          {closeout ? actions?.("documents", { fileId: item, fileName: "危大工程销项记录.docx" }) ?? "已归档" :
            description ?? (/password/iu.test(key) ? <details><summary>查看{label}</summary>{String(item)}</details> :
            key === "content" && sub ? <dl className={styles.data}>
              {sub.fields.filter(field => !isObjectIdentifier(field.id)).map((field) => <div key={field.id}><dt>{field.label}</dt>
                <dd><Details manifest={manifest} value={asObject(item)[field.id]} /></dd></div>)}
            </dl> :
              readable && typeof item === "string" ? displayChoice(item) :
                <Details value={item} source={next} manifest={manifest} actions={actions} />)}
          {key === "party" && actions?.(next, asObject(item))}
        </dd>
      </div>
    })}
  </dl>
}

function Preview({ blob }: { blob: Blob }) {
  const [url, setUrl] = useState("")
  const [text, setText] = useState("")
  useEffect(() => {
    const next = URL.createObjectURL(blob)
    setUrl(next)
    if (blob.type.startsWith("text/")) void blob.text().then(setText, () => setText("无法读取文本"))
    return () => URL.revokeObjectURL(next)
  }, [blob])
  if (blob.type.startsWith("image/")) return <img className={styles.photo} alt="文件预览" src={url} />
  if (blob.type.startsWith("text/")) return <pre className="whitespace-pre-wrap">{text}</pre>
  if (blob.type.startsWith("application/pdf")) return url && <PdfPreview compatibility className={styles.preview} title="文件预览" url={url} />
  return <p>当前格式不支持在线预览，请使用下载工具查看。</p>
}

function permits(source: string, row: Values, id: string | undefined) {
  const flags = asObject(row.capabilities)
  switch (id) {
    case "rectify":
      return row.status !== 1 && !(Array.isArray(row.replies) && row.replies.some((reply) => reply.passed === null))
    case "event_handle":
    case "event_upload":
      if (source === "event_detail" && (row.contractor || (row.sourceKind === "notice" && row.hazardPart))) {
        return Array.isArray(row.replies) && row.replies.some((reply) => reply.passed === null)
      }
      return true
    case "platform_user_reset": return flags.canResetPassword === true
    case "platform_user_edit": return flags.canEdit === true
    case "platform_user_disable": return flags.canToggle === true && row.status === "active"
    case "platform_user_enable": return flags.canToggle === true && row.status === "inactive"
    case "platform_user_delete":
    case "platform_users_delete": return flags.canDelete === true
    case "project_seal_delete": return row.hasSeal === true
    case "member_signature_delete": return row.hasSignature === true
    case "projects_close": return row.canClose === true
    case "projects_delete":
    case "project_delete":
    case "member_delete":
    case "members_delete": return row.canDelete === true
    case "project_transition": {
      const transitions = PROJECT_STATUS_TRANSITIONS[row.status as keyof typeof PROJECT_STATUS_TRANSITIONS]
      return Boolean(transitions?.length)
    }
    default: return true
  }
}

function relatedTools(tool: BusinessTool, manifest: Manifest, result: Values, source: string, row: Values) {
  if (["recipients", "replies", "replyFiles"].includes(source) && tool.id !== "event_detail") return []
  if (source === "replies" && row.passed !== null) return []
  const related = nextTools[source] ?? []
  return manifest.tools.filter((next) => {
    if (!related.includes(next.id) || !permits(source, row, next.id)) return false
    if (source === "search" && next.id !== (row.source === "project" ? "archive_preview" : "standard_preview")) return false
    if (next.id.endsWith("_preview")) {
      if (!row.fileId && !row.id) return false
      const extension = typeof row.extension === "string" ? row.extension :
        typeof row.fileName === "string" ? extensionOfFileName(row.fileName) : null
      const folder = typeof row.folderCode === "string" ? row.folderCode : null
      const image = extension === "png" && (next.id === "record_preview" || next.id === "event_preview")
      if (extension && !image && !canPreviewFile(extension, folder)) return false
    }
    if (["event_assign", "event_handle", "event_upload"].includes(next.id) && result.status === 1) return false
    if (source === "events" && row.status === 1 && next.id !== "event_detail") return false
    if (source === "weather_today" && (next.id === "weather_edit") !== Boolean(row.filled)) return false
    if (next.id === "project_edit" && row.status === "closed") return false
    if (next.id === "platform_fees" && (row.tenantActive === false || !["in_progress", "closing", "closed"].includes(String(row.status)))) return false
    if (next.id === "archive_share" && row.canChangePublication === false) return false
    if (next.id === "member_edit" && row.canEditProfile === false) return false
    if (next.id.endsWith("_delete") && row.canDelete === false &&
      !["project_seal_delete", "member_signature_delete"].includes(next.id)) return false
    if (next.id.endsWith("_edit") && (row.canEdit === false || row.status === "approved")) return false
    if (source === "ledgers" && next.id !== "archive_files" && !manifest.ledgers.some((l) => l.code === row.code)) return false
    if (next.id === "archive_upload" && Array.isArray(row.children) && row.children.length) return false
    if (next.id === "knowledge_upload" && row.readOnly === true) return false
    if (next.id.endsWith("_enable") && (row.status === "active" || row.isActive === true)) return false
    if (next.id.endsWith("_disable") && (row.status === "inactive" || row.isActive === false)) return false
    return true
  })
}

export function linksTo(source: BusinessTool, target: BusinessTool) {
  return nextTools[source.id]?.includes(target.id) ?? false
}

// 修改单据等操作需要详情里的字段和版本，列表行不能直接代替详情。
export function relatedDetail(source: BusinessTool, target: BusinessTool, manifest: Manifest) {
  const links = nextTools[source.id] ?? []
  if (links.includes(target.id)) return
  return manifest.tools.find((tool) => tool.kind === "query" && tool.method === "GET" &&
    links.includes(tool.id) && tool.id.endsWith("_detail") && nextTools[tool.id]?.includes(target.id))
}

// 对话引用沿用结果卡片的状态、权限及字段映射，不能用模型提供的 ID 替换用户选中的对象。
export function selectedValues(tool: BusinessTool, manifest: Manifest, data: unknown, row: Values, args: Values, next: BusinessTool) {
  if (!relatedTools(tool, manifest, asObject(data), tool.id, row).some((item) => item.id === next.id)) return
  return fillNext(tool.id, next, row, args)
}

// 只使用加载工具清单时已选的工作范围，不能从模型返回的路径或参数切换公司和项目。
function editFile(source: string, manifest: Manifest, tools: BusinessTool[], row: Values, args: Values) {
  const workspace = manifest.workspace
  const fileId = row.fileId ?? row.id
  if (!workspace || typeof fileId !== "string" || typeof row.fileName !== "string" || row.archiveFolderName) return null
  const name = typeof row.extension === "string" ? row.fileName + "." + row.extension : row.fileName
  if (!isOfficeFileName(name)) return null
  const preview = tools.find(tool => tool.id.endsWith("_preview"))?.id
  if (workspace.scope === "platform" && preview === "platform_preview") {
    return <OfficeEditButton path="/platform/office" fileId={fileId} name={name} />
  }
  if (!workspace.id) return null
  if (workspace.scope === "tenant" && preview === "knowledge_preview" && row.canDelete !== false) {
    return <OfficeEditButton path="/company/office" tenantId={workspace.id} fileId={fileId} name={name} />
  }
  if (workspace.scope !== "project") return null
  const base = "/projects/" + workspace.id + "/office/"
  if (preview === "standard_preview" && row.source !== "platform" && row.canDelete !== false) {
    return <OfficeEditButton path={base + "knowledge"} fileId={fileId} name={name} />
  }
  if (source === "hazard_upload" && preview === "archive_preview") {
    return <OfficeEditButton path={base + "hazard"} fileId={fileId} name={name} />
  }
  if (preview === "record_preview") {
    return <OfficeEditButton path={base + "record"} fileId={fileId} name={name} />
  }
  if (preview === "event_preview" && typeof args.id === "string") {
    return <OfficeEditButton path={base + "event"} eventId={args.id} fileId={fileId} name={name} />
  }
  return null
}

export function BusinessResult({ data, tool, args, manifest, open, pick, pickSource }: {
  data: unknown
  tool: BusinessTool
  args: Values
  manifest: Manifest
  pick?: (id: string, name: string) => void
  pickSource?: string
  open: (tool: BusinessTool, args: Values, title: string) => void
}) {
  if (data instanceof Blob) return <Preview blob={data} />
  const result = asObject(data)
  const actions = (source: string, row: Values) => {
    if (pick) {
      const allowed = tool.id.endsWith("party_detail") ? source.endsWith("contacts") :
        tool.id === "project_home" ? source === (pickSource === "rectify" ? "rectifications" : "receivedFiles") :
          tool.id === "event_detail" ? source === (pickSource === "event_assign" ? "recipients" :
            pickSource === "event_handle" ? "replies" : "replyFiles") :
            [tool.id, "members"].includes(source)
      if (source === "replies" && row.passed !== null) return null
      const id = row.id ?? row.memberId ?? row.fileId ?? row.eventId
      if (!allowed || typeof id !== "string" || !permits(source, row, pickSource)) return null
      return <div className={styles.links}>
        <button type="button" onClick={() => pick(id, summary(row, 0))}>选用并返回</button>
      </div>
    }
    const buttons = relatedTools(tool, manifest, result, source, row)
    if (!buttons.length) return null
    return (
      <div className={styles.links}>
        <ActionMenu keepMounted>
          {tool.id !== "approval_logs" && editFile(source, manifest, buttons, row, args)}
          {buttons.map((next) => (
            <button key={next.id} type="button" onClick={() => open(next, fillNext(source, next, row, args),
              summary(row, 0))}>
              {next.title}
            </button>
          ))}
        </ActionMenu>
      </div>
    )
  }
  const showActions = !Array.isArray(result.items) && !result.folders && !result.party && !result.staff ||
    tool.id === "ledger_records"
  return <>
    {tool.kind === "query" && result.total === 0 && (
      <p role="status" className={styles.tip}>当前业务范围内没有符合条件的记录，请调整查询条件。</p>
    )}
    {showActions && actions(tool.id, result)}
    <Details manifest={manifest} source={tool.id} value={data} actions={actions} />
  </>
}
