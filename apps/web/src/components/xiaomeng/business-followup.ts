import { findRecordSubType, localDateInUtc8 } from "../daily-records/catalog"
import { businessLabel, asObject, FieldIssue, fieldsFor, runTool, type BusinessTool, type ToolField, type Values, type Workspace } from "./business-api"
import { optionsFor, sourceFor } from "./business-form"
import type { Opening, Outcome } from "./business-conversation"
import { selectedValues, summary } from "./business-results"

interface Choice {
  code: string
  name: string
}

export interface FollowUp {
  key: string
  label: string
  question: string
  options?: Choice[]
  type?: ToolField["type"]
}

const details: Record<string, string> = {
  tenant_edit: "tenant_detail", platform_user_edit: "platform_user_detail",
  platform_fees: "platform_project_detail",
  record_edit: "record_detail", hazard_edit: "hazard_detail", profile_save: "profile",
}

// 只从当前权限目录查询原件。版本和角色快照由系统读取，并在本次核对过程中保持不变。
export async function loadOriginal(opening: Opening, workspace: Workspace, signal: AbortSignal, resolved?: Outcome) {
  const { tool, values, manifest } = opening
  const id = details[tool.id]
  if (!id) return
  const source = manifest.tools.find((item) => item.id === id && item.kind === "query" && item.method === "GET")
  if (!source) throw new Error("当前账号不能读取办理所需的原始资料，请检查权限。")
  if (opening.original) return
  if (Object.entries(fieldsFor(source)).some(([key, field]) => field.required && !values[key])) return
  const data = resolved?.tool.id === id ? resolved.data : await runTool(source, workspace, values, signal)
  const row = asObject(data)
  const initial = selectedValues(source, manifest, data, row, values, tool)
  if (!initial) throw new Error("当前状态不允许办理，请重新查询并选择可办理的对象。")
  opening.original = row
  opening.target ||= String(row.name ?? row.projectName ?? row.summary ?? "")
  if (tool.id === "platform_user_edit") {
    if (!row.updatedAt || typeof row.memberActive !== "boolean") throw new Error("无法核对账号版本，请重新选择用户。")
    values.updatedAt = row.updatedAt
    values.rowSnapshot = { roleCode: row.roleCode, active: row.memberActive }
    return
  }
  if (tool.id === "platform_fees") {
    if (!row.reviewVersion) throw new Error("请重新查询项目收费详情。")
    values.kind = "billing"
    values.reviewVersion = row.reviewVersion
    return
  }
  for (const key of Object.keys(tool.body)) {
    if (key === "content" && tool.id === "record_edit") {
      values.content = { ...asObject(initial.content), ...asObject(values.content) }
    } else if (values[key] === undefined && initial[key] !== undefined) {
      values[key] = initial[key]
    }
  }
}

function editKey(tool: BusinessTool, text: string) {
  switch (tool.id) {
    case "platform_contact_edit":
    case "contact_edit": return /手机|电话/u.test(text) ? "phone" : /姓名|名字/u.test(text) ? "name" : "projectIds"
    case "platform_party_edit":
    case "party_edit": return /联系.*电话/u.test(text) ? "contactPhone" : /联系人/u.test(text) ? "contactName" : "name"
    case "platform_user_edit": return /电话|手机/u.test(text) ? "phone" : /角色/u.test(text) ? "roleCode" : "name"
    case "project_edit": return /总监/u.test(text) ? "chiefMemberId" : /开工/u.test(text) ? "startDate" : "name"
    case "tenant_edit": return /电话|手机/u.test(text) ? "contactPhone" : /联系人/u.test(text) ? "contactName" : "name"
    case "worker_edit": return /退场|离场/u.test(text) ? "screenTime" : /进场/u.test(text) ? "entryTime" : "name"
    case "hazard_edit": return /审查|审核/u.test(text) ? "auditConclusion" : "description"
    case "profile_save": return "constructionPurpose"
    default: return ""
  }
}

export function checkDetails(opening: Opening, text: string) {
  const { tool, values, manifest, original } = opening
  if (tool.id.endsWith("party_create")) {
    const withoutContact = /(?:不|无需|别|免)(?:用|要)?(?:开通|设立|设|创建|新增|添加|建|填|提供)?(?:首个|首位)?联系人/u.test(text)
    if (withoutContact) delete values.firstContact
    else if (/(?:首个|首位|新增|建立|添加|开通).{0,3}联系人/u.test(text)) values.firstContact ??= {}
  }
  if (tool.id === "weather_edit") {
    const wind = Number(values.windPower)
    if (values.windPower != null && (!Number.isInteger(wind) || wind < 0 || wind > 17)) {
      throw new FieldIssue("windPower", "风力应为 0 至 17 级的整数")
    }
    for (const key of ["maximumTemperature", "minimumTemperature"]) {
      if (Math.abs(Number(values[key])) > 99.9) throw new FieldIssue(key, "气温需在 -99.9 到 99.9 度之间")
    }
  }
  if (tool.id === "platform_user_edit" && original && Number(original.companyCount) > 1) {
    const globalChange = ["name", "phone"].some((key) =>
      values[key] !== undefined && values[key] !== original[key])
    if (globalChange && values.acknowledgeGlobalEffect !== true) {
      throw new Error("这次资料变更会影响该用户所在的所有公司。请在表单中确认影响范围，再核对操作。")
    }
  }
  if (tool.id === "hazard_create" || (tool.id === "hazard_edit" && values.hazardId)) {
    const category = manifest.hazards.find((item) => item.value === values.category)
    if (!category) throw new FieldIssue("category", "请选择危大类别")
    const item = category.children.find((entry) => entry.value === values.content)
    if (!item) throw new FieldIssue("content", "请选择危大工程内容")
    values.isSuperDanger = item.is_super_danger
  }
  if (original && tool.id === "record_edit" && /改|调整|补充/u.test(text)) {
    const sub = findRecordSubType(String(values.groupCode), String(values.subType))
    const fields = sub?.fields ?? []
    const changed = fields.some(({ id }) =>
      JSON.stringify(asObject(values.content)[id]) !== JSON.stringify(asObject(original.content)[id]))
    if (!changed && values.recordDate === original.recordDate) {
      const field = fields.find((item) => text.includes(item.label)) ?? fields.find((item) => item.type === "textarea") ?? fields[0]
      throw new FieldIssue(field ? `content.${field.id}` : "content", "请补充要修改的记录内容")
    }
  }
  if (original && ["hazard_edit", "profile_save", "tenant_edit"].includes(tool.id)) {
    const changed = Object.keys(tool.body).some((key) => key !== "attachments" && values[key] !== undefined &&
      JSON.stringify(values[key]) !== JSON.stringify(original[key]))
    if (!changed) throw new FieldIssue(editKey(tool, text), "请说明要修改的内容")
  }
  if (values.periodStart && values.periodEnd && tool.id === "weekly_create") {
    const days = (Date.parse(String(values.periodEnd)) - Date.parse(String(values.periodStart))) / 86400000
    if (!(days >= 0 && days < 7)) throw new FieldIssue("periodEnd", "周报周期需为 1 至 7 天")
  }
  if (values.action === "submit" && (tool.id === "weekly_create" || tool.id === "monthly_create")) {
    const required = tool.id === "weekly_create"
      ? ["progressCompleted", "progressNextWeek", "supervisionFocus"] : ["supervisionEmphasis"]
    for (const key of required) {
      if (!String(values[key] ?? "").trim()) throw new FieldIssue(key, "提交前请补充必填内容")
    }
  }
  for (const key of ["phone", "contactPhone", "firstContact.phone"]) {
    const phone = key === "firstContact.phone" ? asObject(values.firstContact).phone : values[key]
    if (phone && !/^\S{3,20}$/u.test(String(phone))) throw new FieldIssue(key, "电话号码应为 3 至 20 位且不含空格")
  }
}

const labels: Record<string, string> = {
  tenantId: "监理公司", partyId: "参建单位", projectId: "项目", memberId: "成员",
  projectMemberId: "项目人员", projectIds: "要授权的项目", chiefMemberId: "新总监",
  code: "台账", part: "危大工程部位", folderCode: "上传目录", category: "危大工程类别", note: "说明", weatherId: "天气记录",
  hazardId: "危大工程", rid: "每日记录", id: "事件", workerId: "施工人员",
  "firstContact.name": "首个联系人的姓名", "firstContact.phone": "首个联系人的电话",
}

const questions: Record<string, string> = {
  projectIds: "这个联系人可以访问哪些项目？本次选择会替换原有授权，多个项目请用顿号分隔。",
  chiefMemberId: "要由谁担任总监？",
  screenTime: "这名施工人员哪天退场？",
  constructionPurpose: "工程的建设用途是哪一类？",
  isSafety: "这起事件也属于安全问题吗？",
  isQuality: "这起事件也属于质量问题吗？",
  periodStart: "周报从哪天开始？也可以一次回复起止日期。",
  periodEnd: "周报到哪天结束？",
  slot: "这份附件要用在哪里？",
  uploadItem: "要上传哪一类危大工程资料？",
  folderCode: "文件要存到哪个目录？",
  "$file": "请选择本地文件。选好后，再核对文件和办理内容。",
}

export async function askFor(
  opening: Opening, cause: unknown, text: string, workspace: Workspace, signal: AbortSignal,
): Promise<FollowUp | undefined> {
  const { tool, manifest, values } = opening
  if (!(cause instanceof FieldIssue)) return
  const key = cause.key || editKey(tool, text)
  if (!key) return
  const [parent, child] = key.split(".")
  let field = fieldsFor(tool)[parent!]
  let label = businessLabel(labels[key] ?? field?.label ?? manifest.labels[key] ?? key)
  let options: Choice[] | undefined
  if (child && parent === "content") {
    const sub = findRecordSubType(String(values.groupCode), String(values.subType))
    const item = sub?.fields.find((entry) => entry.id === child)
    if (!item || item.type === "table" || item.type === "checklist" || item.type === "hazard") return
    label = item.label
    field = { type: item.type === "boolean" ? "boolean" : "string" }
    if (item.type === "select") options = item.options.map((entry) => ({ code: entry.value, name: entry.label }))
  } else if (child) field = field?.fields?.[child]
  if (key === "name") {
    if (tool.id.startsWith("tenant_")) label = "监理公司名称"
    else if (tool.id.includes("party_")) label = "参建单位名称"
    else if (tool.id.startsWith("project_")) label = "项目名称"
    else label = "姓名"
  }
  if (field) options ??= optionsFor(key, field, opening)
  const linkedOnly = key === "projectIds" && tool.id.endsWith("contact_edit") && values.type !== "authority"
  const source = linkedOnly ? sourceFor("memberId", tool) : sourceFor(key, tool)
  const lookup = manifest.tools.find((entry) => entry.id === source && entry.kind === "query" && entry.method === "GET")
  if (lookup) {
    const fields = fieldsFor(lookup)
    const params: Values = {}
    for (const name of ["type", "tenantId", "projectId", "partyId", "groupCode"]) {
      if (values[name] && Object.hasOwn(fields, name)) params[name] = values[name]
    }
    if (lookup.query.pageSize) params.pageSize = 50
    if (!Object.entries(fields).some(([name, spec]) => spec.required && !params[name])) {
      const data = asObject(await runTool(lookup, workspace, params, signal))
      const rows = linkedOnly ? data.projects : data.items ?? data.members ?? data.staff ?? data.accounts ?? data.projects
      if (linkedOnly && Array.isArray(data.accounts)) {
        const account = data.accounts.find((row) => row.memberId === values.memberId)
        if (account) opening.target = [asObject(data.party).name, account.name].filter(Boolean).join(" · ")
      }
      if (linkedOnly && (!Array.isArray(rows) || !rows.length)) {
        return { key, label, question: "该单位没有可授权的关联项目，请先为单位关联项目。", options: [] }
      }
      if (Array.isArray(rows)) options = rows.flatMap((row, index) => {
        const code = key === "projectMemberId" ? row.projectMemberId ?? row.id : row.memberId ?? row.id
        return typeof code === "string" ? [{ code, name: summary(row, index) }] : []
      })
    }
  }
  if (source && !lookup) throw new Error(`当前账号无权查询${label}，请核对业务范围。`)
  if (key === "$file") label = "附件"
  let question = questions[key] ?? (options ? `请选择${label}。` : `请告诉我${label}。`)
  if (tool.id.startsWith("monthly_")) question = question.replace("周报", "月报")
  if (key === "roleCode" && tool.id.startsWith("platform_user_") && /公司管理员/u.test(text)) {
    question = "这里不能分配公司管理员角色。请选择可用角色，或取消办理。"
  }
  if (tool.id === "record_edit" && child) question = `请告诉我修改后的${label}。`
  if (/需为|应为|需在/u.test(cause.message)) {
    question = `${cause.message}。${question}`
  }
  return { key, label, question, options, type: field?.type }
}

function dateValue(text: string) {
  const now = localDateInUtc8()
  if (text === "今天" || text === "今日") return now
  const match = /^(\d{4})[-./年](\d{1,2})[-./月](\d{1,2})日?$/u.exec(text)
  if (!match) return
  const date = `${match[1]}-${match[2]!.padStart(2, "0")}-${match[3]!.padStart(2, "0")}`
  if (Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) throw new Error("请核对日期。")
  return date
}

// 明确的单字段回答在当前窗口解析，复杂描述继续由模型按原工具提取增量字段。
export function localAnswer(prompt: FollowUp, text: string, choice?: Choice): Values | undefined {
  const { key, label, type, options } = prompt
  if (key === "$file" || /^(?:确认|确定|同意|执行|提交|保存|好的|取消|下一步)[。！]?$/u.test(text)) return
  let raw = text.trim().replace(/[。！]$/u, "")
  if (!choice && raw.startsWith(label)) raw = raw.slice(label.length).replace(/^(?:是|为|改为|改成|[：:])\s*/u, "")
  if (/(?:phone|Phone)$/u.test(key)) raw = raw.replace(/^(?:手机号?|电话)(?:是|为|[：:])?\s*/u, "")
  if (key === "contactName" || key === "firstContact.name") raw = raw.replace(/^联系人(?:叫|是|为|[：:])\s*/u, "")
  if (!raw) return
  let value: unknown
  if (options) {
    const picks = !choice && type === "list" ? raw.split(/[、，,]/u) : [raw]
    const codes: string[] = []
    for (const part of picks) {
      const name = part.trim()
      const index = /^(?:第)?(\d+|[一二三四五六七八九十])(?:个|项|条)?$/u.exec(name)
      const position = index && (Number(index[1]) || "一二三四五六七八九十".indexOf(index[1]!) + 1)
      const matches = options.filter((item) => item.name === name || item.name.split(" · ")[0] === name)
      if (!index && !matches.length && name.length >= 2 && !key.endsWith("Id") && !key.endsWith("Ids")) {
        matches.push(...options.filter((item) => item.name.includes(name)))
      }
      if (!choice && matches.length > 1) throw new Error("有同名选项，请核对后按序号选择。")
      const pick = choice ?? matches[0] ?? (position ? options[position - 1] : undefined)
      if (!pick) {
        if (index) throw new Error("序号超出范围，请重新选择。")
        if (key === "$row") throw new Error("请按本页序号选择办理对象，或取消本次办理。")
        if (key === "projectIds" && !/编号|授权|访问|允许|撤销|取消|清空/u.test(raw)) throw new Error("请从可授权项目中选择，多个序号请用顿号分隔。")
        return
      }
      codes.push(pick.code)
    }
    value = type === "list" ? [...new Set(codes)] : codes[0]
    if (type === "boolean") value = value === "true"
    if (type === "number") value = Number(value)
  } else if (key === "periodStart" || key === "periodEnd") {
    const range = raw.split(/\s*(?:至|到|~|～)\s*/u)
    if (range.length === 2) {
      const start = dateValue(range[0]!)
      const end = dateValue(range[1]!)
      if (start && end) return { periodStart: start, periodEnd: end }
    }
    value = dateValue(raw)
  } else if (/Date$|Time$/u.test(key)) value = dateValue(raw)
  else if (type === "number") {
    if (!/^-?\d+(\.\d+)?(?:级|度|℃)?$/u.test(raw)) return
    value = Number.parseFloat(raw)
  } else if (/(?:phone|Phone)$/u.test(key)) {
    if (/^[+\d()\s-]+$/u.test(raw) && !/^[+\d()-]{3,20}$/u.test(raw)) {
      throw new Error("请核对电话长度，并去掉空格。")
    }
    if (!/^[+\d()-]{3,20}$/u.test(raw)) return
    value = raw
  } else if (key === "content" || type !== "string" || key.endsWith("Id") || /[，,；;？?\n]|^(?:请|帮我|查|换个|换成|改成|取消|删除|提交|返回|新建|我想|再)/u.test(raw)) return
  else value = raw
  if (value === undefined) return
  const [parent, child] = key.split(".")
  return child ? { [parent!]: { [child]: value } } : { [key]: value }
}
