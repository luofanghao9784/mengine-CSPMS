import { asObject, runTool, type BusinessTool, type Manifest, type Values, type Workspace } from "./business-api"
import type { Outcome } from "./business-conversation"

// 只用业务回执或已确认的对象定位详情。由当前权限目录提供路径，不采纳模型猜测的回查编号。
const details: Record<string, [string, string]> = {
  tenant: ["tenant_detail", "tenantId"],
  member: ["member_detail", "memberId"],
  platform_user: ["platform_user_detail", "memberId"],
  platform_party: ["platform_party_detail", "partyId"],
  party: ["party_detail", "partyId"],
  worker: ["worker_detail", "workerId"],
  project: ["project_detail", "projectId"],
  platform: ["platform_project_detail", "projectId"],
  record: ["record_detail", "rid"],
  weekly: ["weekly_detail", "wid"],
  monthly: ["monthly_detail", "mid"],
  event: ["event_detail", "id"],
  hazard: ["hazard_detail", "hazardId"],
}

export function receiptQuery(tool: BusinessTool, args: Values, manifest: Manifest, data?: unknown) {
  if (tool.kind !== "operation") return
  const receipt = asObject(data)
  if (tool.id === "profile_save") return { id: "profile", args: {} }
  if (tool.id === "ledger_archive") {
    const folder = manifest.ledgers.find((item) => item.code === args.code)?.folderCode
    if (folder) return { id: "archive_files", args: { folder, page: 1, pageSize: 50 }, expectedId: receipt.id }
  }
  if (tool.id === "approve" || tool.id === "return_report") {
    const ids = tool.id === "approve" ? args.ids : [args.id]
    if (!Array.isArray(ids) || ids.length !== 1) return
    const kind = args.targetType === "daily_record" ? "record" : args.targetType === "weekly_report" ? "weekly" : "monthly"
    const [id, key] = details[kind]!
    return { id, args: { [key]: ids[0] }, expectedId: ids[0] }
  }
  const match = /^(.*)_(create|edit|enable|disable|role|state|close|type|assign|handle|transition|contract|fee_progress|fees|decide)$/u.exec(tool.id)
  if (!match) return
  const detail = details[match[1]!]
  if (!detail) return
  const [query, key] = detail
  const expectedId = args[key] ?? receipt[key] ?? asObject(receipt.member).memberId ??
    receipt.id ?? asObject(receipt.tenant).id ?? asObject(receipt.party).id
  const params: Values = { [key]: expectedId }
  if (query.endsWith("party_detail")) {
    params.type = args.type
    params.tenantId = args.tenantId
  }
  return { id: query, args: params, expectedId }
}

export async function readReceipt(
  completed: Outcome, query: NonNullable<ReturnType<typeof receiptQuery>>, manifest: Manifest,
  workspace: Workspace, signal: AbortSignal,
): Promise<Outcome> {
  const tool = manifest.tools.find((item) => item.id === query.id && item.kind === "query" && item.method === "GET")
  if (!tool) throw new Error("已无权回查详情")
  if (tool.id !== "profile" && !query.expectedId) throw new Error("无法从回执确认办理对象")
  const args: Values = query.args
  let data = await runTool(tool, workspace, args, signal)
  // 项目详情没有合同及进度款。金额从公司总览逐页按同一项目编号核实，只展示目标项目。
  if (completed.tool.id === "project_contract" || completed.tool.id === "project_fee_progress") {
    const overview = manifest.tools.find((item) => item.id === "company_overview" && item.kind === "query" && item.method === "GET")
    if (!overview) throw new Error("当前账号无权回查公司总览中的金额")
    for (let page = 1; ; page++) {
      const list = asObject(await runTool(overview, workspace, { page, pageSize: 50 }, signal))
      const projects = Array.isArray(list.projects) ? list.projects : []
      const project = projects.find((item) => asObject(item).id === query.expectedId)
      if (project) {
        data = { ...asObject(data), contractAmount: project.contractAmount, supervisionFeeProgress: project.supervisionFeeProgress }
        break
      }
      if (!projects.length || !(page * 50 < Number(list.total))) throw new Error("公司总览未找到本项目，无法核对金额")
    }
  }
  const result = asObject(data)
  if (tool.id === "archive_files") {
    const file = Array.isArray(result.items) && result.items.find((item) => asObject(item).id === query.expectedId)
    if (!file || file.originalName !== asObject(completed.data).fileName) throw new Error("归档目录中未核对到本次生成的文件")
    return { tool, manifest, args, data, verification: "已在归档目录中核对文件。" }
  }
  const row = asObject(result.party ?? data)
  const actualId = tool.id === "member_detail" || tool.id === "platform_user_detail" ? row.memberId ?? row.id : row.id
  if (!Object.keys(row).length || (query.expectedId && actualId && actualId !== query.expectedId)) {
    throw new Error("返回的对象与确认对象不符")
  }
  const submitted = completed.args
  const expected: Values = {}
  const mismatch = "回查内容与确认值不一致，请检查最新详情"
  if (tool.id === "record_detail" && submitted.content) {
    const content = asObject(row.content)
    for (const [key, value] of Object.entries(asObject(submitted.content))) {
      if (value != null && typeof value !== "object" && content[key] !== value) throw new Error(mismatch)
    }
  }
  for (const key of Object.keys(completed.tool.body)) {
    const value = submitted[key]
    if (["updatedAt", "reviewVersion", "action", "expectedStatus", "phone", "contactPhone"].includes(key)) continue
    if (value !== undefined && (value === null || typeof value !== "object") && Object.hasOwn(row, key)) expected[key] = value
  }
  if (["record_detail", "weekly_detail", "monthly_detail"].includes(tool.id)) {
    if (completed.tool.id === "approve") expected.status = "approved"
    if (completed.tool.id === "return_report") expected.status = "returned"
    if (submitted.action === "draft" || submitted.action === "submit") {
      expected.status = submitted.action === "draft" ? "draft" : "submitted"
    }
    for (const key of ["periodStart", "periodEnd", "recordDate"]) {
      if (submitted[key]) expected[key] = submitted[key]
    }
  }
  if (completed.tool.id === "project_transition") expected.status = submitted.to
  if (completed.tool.id.endsWith("_enable") || completed.tool.id.endsWith("_disable")) {
    const active = completed.tool.id.endsWith("_enable")
    if (typeof row.isActive === "boolean") expected.isActive = active
    else if (typeof row.memberActive === "boolean") expected.memberActive = active
    else expected.status = active ? "active" : "inactive"
  }
  const mismatches = Object.keys(expected).filter((key) => {
    if (key === "contractAmount" || key === "supervisionFeeProgress") {
      if (row[key] === null || expected[key] === null) return row[key] !== expected[key]
      return Number(row[key]) !== Number(expected[key])
    }
    return expected[key] !== row[key]
  })
  if (mismatches.length) throw new Error(mismatch)
  const verification = Object.keys(expected).length
    ? "已回查，核对字段一致。" : "已回查最新详情，请核对。"
  return { tool, manifest, args, data, verification }
}
