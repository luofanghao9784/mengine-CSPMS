import { apiRequest } from "@/lib/api/client"
import { asObject, runTool, type BusinessTool, type Manifest, type Values, type Workspace } from "./business-api"
import type { Outcome } from "./business-conversation"

const resetOperations = new Set(["platform_user_reset", "member_reset", "platform_contact_reset", "contact_reset"])
const fileDetails: Record<string, string> = {
  platform_file_delete: "platform_file", knowledge_delete: "knowledge_detail", standard_delete: "standard_detail",
  platform_upload: "platform_file", knowledge_upload: "knowledge_detail", standard_upload: "standard_detail",
}
const deletionLists: Record<string, string> = {
  tenant_delete: "tenants",
  platform_party_delete: "platform_parties", party_delete: "parties",
  workers_delete: "workers",
  project_delete: "projects", projects_delete: "projects", qualifications_delete: "qualifications",
  platform_file_delete: "platform_files", knowledge_delete: "knowledge_files", standard_delete: "standards",
}

function check(condition: unknown, message = "回查内容与本次操作不一致"): asserts condition {
  if (!condition) throw new Error(message)
}

function rows(value: unknown) {
  check(Array.isArray(value), "回查未取得完整列表")
  return value.map(asObject)
}

function sameIds(value: unknown, expected: unknown) {
  return Array.isArray(value) && Array.isArray(expected) && value.length === expected.length &&
    expected.every((id) => value.includes(id))
}

function identifier(value: unknown) {
  check(typeof value === "string" && !!value, "无法确定回查对象")
  return value
}

function compare(row: Values, expected: Values, keys: string[]) {
  for (const key of keys) {
    if (expected[key] === undefined) continue
    if (Array.isArray(expected[key])) check(sameIds(row[key], expected[key]))
    else check(row[key] === expected[key])
  }
}

async function read(
  manifest: Manifest, workspace: Workspace, signal: AbortSignal, name: string, args: Values,
) {
  const tool = manifest.tools.find((item) => item.id === name && item.kind === "query" && item.method === "GET")
  check(tool, "没有相应查询权限")
  return runTool(tool, workspace, args, signal)
}

// 没有独立详情页的业务只读必要字段。账号、项目范围与操作资格在服务端重新校验。
async function verification(
  workspace: Workspace, operation: string, ids: string[], args: Values, signal: AbortSignal,
) {
  const query = new URLSearchParams({ scope: workspace.scope, operation, ids: ids.join(",") })
  if (workspace.id) query.set("workspaceId", workspace.id)
  if (operation === "hazard_upload") query.set("uploadItem", identifier(args.uploadItem))
  if (operation.endsWith("contact_reset")) {
    query.set("partyId", identifier(args.partyId))
    query.set("type", identifier(args.type))
    if (workspace.scope === "platform") query.set("tenantId", identifier(args.tenantId))
  }
  const result = await apiRequest<Values>(`/xiaomeng/verification?${query}`, { signal })
  if (!result.ok) throw result.error
  return result.data
}

export async function beforeOperation(
  tool: BusinessTool, args: Values, manifest: Manifest, workspace: Workspace, signal: AbortSignal,
) {
  if (resetOperations.has(tool.id)) {
    const state = await verification(workspace, tool.id, [identifier(args.memberId)], args, signal)
    check(state.marker === null || typeof state.marker === "string", "无法获取重置前的状态")
    return { marker: state.marker }
  }
  const detail = fileDetails[tool.id]
  if (detail && tool.id.endsWith("_delete")) {
    const file = asObject(await read(manifest, workspace, signal, detail, { fileId: args.fileId }))
    check(file.id === args.fileId && file.folderCode, "未找到待删除文件的原目录")
    return { folder: file.folderCode }
  }
}

// 批量办理部分失败时，只核对回执中明确成功的项。失败项仍由对话层提示并停止后续步骤。
function confirmedIds(args: Values, receipt: Values) {
  const supplied = args.ids ?? args.memberIds ?? [args.memberId ?? args.partyId ?? args.projectId ?? args.fileId ?? args.tenantId]
  check(Array.isArray(supplied) && supplied.length > 0, "缺少核对清单")
  const targets = supplied.map(identifier)
  if (receipt.results === undefined) return targets
  const results = rows(receipt.results)
  const returned = results.map((item) => identifier(item.memberId ?? item.id))
  check(sameIds(returned, targets) && new Set(returned).size === targets.length, "批量回执与确认清单不一致")
  return returned.filter((_, index) => results[index]!.ok === true)
}

export async function verifyOperation(
  outcome: Outcome, workspace: Workspace, signal: AbortSignal, before?: { marker?: unknown; folder?: unknown },
): Promise<string | undefined> {
  const { tool, args, manifest, file } = outcome
  const id = tool.id
  const receipt = asObject(outcome.data)
  const get = async (name: string, params: Values = {}) => asObject(await read(manifest, workspace, signal, name, params))
  // 不允许根据“首页没找到”推断删除成功。跨页重号、总数变化或漏页时均停止。
  async function find(name: string, params: Values, ids: string[]) {
    const seen = new Set<string>()
    const wanted = new Set(ids)
    const found = new Map<string, Values>()
    let total: number | undefined
    for (let page = 1; ; page++) {
      const data = await get(name, { ...params, page, pageSize: 50 })
      check(typeof data.total === "number" && Number.isSafeInteger(data.total) && data.total >= 0)
      total ??= data.total
      check(data.total === total && (data.page === undefined || data.page === page), "回查时列表发生变化")
      const items = rows(data.items)
      for (const row of items) {
        const value = identifier(row.id)
        check(!seen.has(value), "回查分页出现重复对象")
        seen.add(value)
        if (wanted.has(value)) found.set(value, row)
      }
      check(seen.size <= total)
      if (seen.size === total || found.size === wanted.size) return found
      check(items.length, "回查未读完所有结果")
    }
  }

  if (resetOperations.has(id)) {
    const state = await verification(workspace, id, [identifier(args.memberId)], args, signal)
    check(before && "marker" in before && typeof state.marker === "string" && state.marker !== before.marker,
      "未核对到本次重置事件")
    return "已回查本次重置记录，账号需在登录时改密。"
  }
  if (["platform_user_delete", "platform_users_delete", "member_delete", "members_delete"].includes(id)) {
    // 账号删除只停用本公司的成员关系。不能把仍然可查的历史成员误判成删除失败。
    const ids = confirmedIds(args, receipt)
    if (!ids.length) return
    for (const memberId of ids) {
      if (id.startsWith("platform_")) {
        const member = await get("platform_user_detail", { memberId })
        check(member.memberId === memberId && member.memberActive === false)
      } else {
        const member = await get("member_detail", { memberId })
        check(member.id === memberId && member.status === "inactive")
      }
    }
    return `已回查，${ids.length} 个成员的公司关系已停用。`
  }
  const list = deletionLists[id]
  if (list || id === "projects_close") {
    const ids = confirmedIds(args, receipt)
    if (ids.length === 0) return
    const filters: Values = {}
    if (args.type) filters.type = args.type
    if (id === "platform_party_delete") filters.tenantId = args.tenantId
    if (fileDetails[id]) filters.folder = identifier(before?.folder)
    const found = await find(list ?? "projects", filters, ids)
    if (id === "projects_close") {
      check(ids.every((value) => found.get(value)?.status === "closing"), "部分项目未进入申请结束状态")
      return `已回查，${ids.length} 个项目已申请结束。`
    }
    check(found.size === 0, "仍能查到应已删除的对象")
    return `已回查，原列表中已无本次删除的 ${ids.length} 项。`
  }
  if (["records_delete", "weekly_delete", "monthly_delete"].includes(id)) {
    const ids = confirmedIds(args, receipt)
    for (let start = 0; start < ids.length; start += 50) {
      const state = await verification(workspace, id, ids.slice(start, start + 50), args, signal)
      check(state.remaining === 0, "仍能查到应已删除的记录")
    }
    return `已回查，逐项核对了 ${ids.length} 条已删除记录。`
  }
  if (["record_attachment_delete", "hazard_upload_delete", "archive_delete", "record_upload", "hazard_upload"].includes(id)) {
    const deleted = id.endsWith("_delete")
    const target = identifier(deleted ? args.fileId ?? args.id : receipt.id)
    const state = await verification(workspace, id, [target], args, signal)
    if (deleted) {
      check(state.file === null, "仍能查到本次删除的文件")
      return "已回查，文件已删除。"
    }
    const saved = asObject(state.file)
    check(saved.id === target && saved.sizeBytes === file?.size && saved.fileName === receipt.fileName)
    if (id === "record_upload") check(saved.slot === args.slot)
    else check(saved.staged === true && state.folderMatches === true && receipt.uploadItem === args.uploadItem)
    return "已回查临时文件的名称、大小和用途。"
  }
  if (id === "instant_decide") {
    const state = await verification(workspace, id, [identifier(args.id)], args, signal)
    check(receipt.id === args.id && state.decision === args.decision && state.eventId === receipt.eventId)
    check(args.decision === "approved" ? !!state.eventId : state.eventId === null)
    return "已回查单据审批结论和关联事件。"
  }

  if (/^(?:platform_)?contact_(?:create|edit|state|delete)$/u.test(id)) {
    const parent = await get(id.startsWith("platform_") ? "platform_party_detail" : "party_detail", args)
    check(asObject(parent.party).id === args.partyId)
    const saved = asObject(receipt.account)
    const memberId = identifier(args.memberId ?? saved.memberId)
    const contact = rows(parent.accounts).find((item) => item.memberId === memberId)
    if (id.endsWith("_delete")) {
      check(!contact, "原单位仍存在该联系人")
      return "已回查原单位，联系人已移除。"
    }
    check(contact && saved.memberId === memberId)
    compare(contact, saved, ["name", "phoneMasked", "isActive", "partyAccess", "projectIds"])
    compare(contact, args, ["name", "isActive", "partyAccess", "projectIds"])
    return "已回查原单位，联系人资料、启用状态与项目授权一致。"
  }
  if (id === "staff_add" || id === "staff_edit" || id === "staff_remove") {
    const destination = args.destinationProjectId ?? args.projectId
    const staff = rows((await get("project_staff", { projectId: destination })).staff)
    if (id === "staff_remove") {
      check(args.projectMemberId && !staff.some((person) => person.id === args.projectMemberId))
      return "已回查项目人员名单，该成员已移除。"
    }
    const memberId = identifier(receipt.id)
    const member = staff.find((person) => person.id === memberId)
    check(member && member.tenantMemberId === receipt.tenantMemberId && member.position === receipt.position)
    compare(member, args, ["tenantMemberId", "position"])
    if (destination !== args.projectId) {
      const original = await get("project_staff", { projectId: args.projectId })
      check(!rows(original.staff).some((person) => person.id === args.projectMemberId))
    } else if (id === "staff_edit") check(memberId === args.projectMemberId)
    return "已回查项目人员归属及岗位。"
  }
  if (id.startsWith("member_signature_") || id.startsWith("project_seal_")) {
    const seal = id.startsWith("project_seal_")
    const upload = id.endsWith("_upload")
    const detail = await get(seal ? "project_detail" : "member_detail", args)
    check(detail.id === (seal ? args.projectId : args.memberId) && detail[seal ? "hasSeal" : "hasSignature"] === upload)
    if (!upload) return "已回查，原对象已无该图片。"
    const image = await read(manifest, workspace, signal, seal ? "project_seal" : "member_signature", args)
    check(file && image instanceof Blob && image.size > 0 && file.size === image.size)
    const original = new Uint8Array(await file.arrayBuffer())
    const current = new Uint8Array(await image.arrayBuffer())
    check(current.every((byte, index) => original[index] === byte), "图片内容与上传文件不一致")
    return "已回查，保存的图片与本次上传文件内容一致。"
  }
  if (id === "progress_save") {
    const home = await get("project_home")
    const ratio = asObject(home.profile).physicalProgressRatio
    check(asObject(home.project).id === workspace.id && ratio != null && Number(ratio) === Number(args.ratio))
    return "已回查，项目进度与填写值一致。"
  }
  if (id === "weather_create" || id === "weather_edit") {
    const weatherId = identifier(args.weatherId ?? receipt.id)
    const saved = id === "weather_create" ? asObject((await get("weather_today")).record)
      : (await find("weather_list", {}, [weatherId])).get(weatherId)
    check(saved && saved.id === weatherId && saved.recordDate === receipt.recordDate)
    compare(saved, args, ["weather", "windPower"])
    // 数据库存储一位小数，接口用十进制字符串返回温度。
    for (const key of ["maximumTemperature", "minimumTemperature"]) {
      check(saved[key] != null && saved[key] !== "" && Number(saved[key]) === args[key])
    }
    return "已回查天气日期、天气状况、风力和气温。"
  }
  if (id === "qualification_edit") {
    const person = identifier(args.id)
    const saved = (await find("qualifications", {}, [person])).get(person)
    check(saved && saved.id === receipt.id)
    compare(saved, args, Object.keys(tool.body))
    return "已回查资格人员的修改内容。"
  }
  if (id === "rectify") {
    const home = await get("project_home")
    const event = rows(home.rectifications).find((item) => item.id === args.id)
    check(event && rows(event.replies).some((item) => item.id === receipt.id && item.content === args.content))
    return "已回查原事件，本次整改回复已保存。"
  }
  if (id === "event_upload" || id === "event_attachment_delete") {
    const event = await get("event_detail", { id: args.id })
    check(event.id === args.id)
    const files = [...rows(event.images), ...rows(event.replyFiles)]
    const target = identifier(args.attachmentId ?? receipt.id)
    const saved = files.find((item) => item.id === target)
    if (id === "event_attachment_delete") {
      check(!saved)
      return "已回查原事件，附件已删除。"
    }
    check(saved && saved.fileName === receipt.fileName && saved.sizeBytes === file?.size)
    check(rows(args.kind === "image" ? event.images : event.replyFiles).includes(saved))
    return "已回查原事件，附件类型、名称和大小一致。"
  }
  if (id === "ledger_csv") {
    const card = rows((await get("ledgers")).items).find((item) => item.code === args.code)
    check(card && typeof receipt.downloadCount === "number" && Number(card.downloadCount) >= receipt.downloadCount)
    return "已回查台账，下载次数已登记。"
  }
  if (fileDetails[id] || ["archive_upload", "archive_share", "weather_export"].includes(id)) {
    const fileId = identifier(args.fileId ?? receipt.id)
    const detail = fileDetails[id]
    const folder = identifier(args.folderCode ?? receipt.folderCode)
    const saved = detail ? await get(detail, { fileId }) : (await find("archive_files", { folder }, [fileId])).get(fileId)
    check(saved && saved.id === fileId && saved.folderCode === folder)
    compare(saved, receipt, ["fileName", "originalName", "sizeBytes", "publication", "sharedPartyIds"])
    compare(saved, args, ["publication", "sharedPartyIds"])
    if (file) check(saved.sizeBytes === file.size)
    return id === "archive_share" ? "已回查资料公开范围和共享单位。" : "已回查文件目录、名称和大小。"
  }
}
