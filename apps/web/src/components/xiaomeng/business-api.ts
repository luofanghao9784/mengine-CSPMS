import {
  API_BASE_URL, apiRequest, captureTokenGeneration, notifyUnauthorizedForRequest,
} from "@/lib/api/client"
import { getToken } from "@/lib/api/token-store"
import { archiveDisplayName, parseContentDispositionFileName } from "../archive/archive-api"

export type Values = Record<string, unknown>
export type Fields = Record<string, ToolField>
export interface ToolField {
  type: "string" | "number" | "boolean" | "list" | "array" | "object"
  required?: boolean
  nullable?: boolean
  label?: string
  options?: (string | number)[]
  fields?: Fields
}

export interface Workspace {
  scope: "platform" | "tenant" | "project"
  id?: string
}

export interface BusinessTool {
  id: string
  scope: Workspace["scope"]
  title: string
  group: string
  kind: "operation" | "query"
  method: string
  path: string
  body: Fields
  query: Fields
  transfer?: "preview" | "download" | "upload" | "csv"
}

interface Option {
  code: string
  name: string
}

export interface Manifest {
  workspace?: Workspace
  tools: BusinessTool[]
  labels: Record<string, string>
  hazards: { value: number; name: string; children: { value: string; is_super_danger: boolean }[] }[]
  knowledgeFolders: Option[]
  archiveFolders: (Option & { leaf: boolean })[]
  ledgers: (Option & { folderCode?: string; subTypes: { code: string; label: string }[] })[]
}

export function asObject(value: unknown): Values {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Values : {}
}

export function isObjectIdentifier(key: string) {
  return /^(?:id|ids|rid|wid|mid|pid)$|Ids?$/u.test(key)
}

export function businessLabel(label: string) {
  return label.replace(/ ID(?: 列表)?$/u, "").replace(/编码$/u, "").replace("危大类别编号", "危大类别")
}

export function fieldsFor(tool: BusinessTool): Fields {
  const fields: Fields = {}
  for (const [, key] of tool.path.matchAll(/:(\w+)/gu)) {
    if (key && key !== "pid") fields[key] = { type: "string", required: true }
  }
  return { ...fields, ...tool.query, ...tool.body }
}

export class FieldIssue extends Error {
  readonly key: string

  constructor(key: string, message: string) {
    super(message)
    this.key = key
  }
}

const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu

// 只替换目录内的单段路径参数。公司和项目来自选中的工作范围，不能通过模型参数替换。
export function requestPath(tool: BusinessTool, workspace: Workspace, args: Values) {
  if (tool.scope !== workspace.scope || (workspace.scope !== "platform" && !uuid.test(workspace.id ?? ""))) {
    throw new Error("请重新选择业务范围")
  }
  if (tool.id.endsWith("_edit") && tool.method === "PATCH") {
    const changed = Object.keys(tool.body).some((key) =>
      !["updatedAt", "rowSnapshot", "expectedProjectId"].includes(key) && args[key] !== undefined)
    if (!changed) throw new FieldIssue("", "请补充要修改的内容")
  }
  const path = tool.path.replace(/:(\w+)/gu, (_, key: string) => {
    const value = key === "pid" ? workspace.id : args[key]
    if (typeof value !== "string" || !(key === "code" ? /^[\w-]+$/u : uuid).test(value)) {
      throw new Error("请从查询结果中选择要办理的对象")
    }
    return value
  })
  const query = new URLSearchParams()
  for (const key of Object.keys(tool.query)) {
    if (args[key] !== undefined) query.set(key, String(args[key]))
  }
  return query.size ? `${path}?${query}` : path
}

async function transferFile(
  tool: BusinessTool, path: string, body: Values, tenantId: string | undefined, signal: AbortSignal, file?: File,
) {
  const generation = captureTokenGeneration()
  const token = getToken()
  if (!token) throw new Error("请重新登录")
  const headers = new Headers({ Authorization: `Bearer ${token}` })
  if (tenantId) headers.set("X-Tenant-Id", tenantId)
  let payload: BodyInit | undefined
  if (tool.transfer === "upload") {
    if (!file) throw new Error("请先选择文件")
    const form = new FormData()
    if (tool.id === "archive_analyze") form.append("analyze", "true")
    for (const [key, value] of Object.entries(body)) {
      if (key === "keywords" && Array.isArray(value)) {
        for (const word of value) form.append(key, word)
      } else {
        form.append(key, String(value))
      }
    }
    form.append("file", file)
    payload = form
  } else if (tool.method === "POST") {
    headers.set("Content-Type", "application/json")
    payload = JSON.stringify(body)
  }
  const response = await fetch(API_BASE_URL.replace(/\/$/u, "") + path, {
    method: tool.method, headers, body: payload, signal, redirect: "error",
  })
  if (response.status === 401) notifyUnauthorizedForRequest(generation)
  const json = response.headers.get("content-type")?.includes("application/json")
  if (!response.ok) {
    const message = json && (await response.json()).message
    throw new Error(message || "文件处理失败，请检查权限与文件格式")
  }
  if (response.status === 204) return null
  if (tool.transfer === "upload") return json ? response.json() : null
  const blob = await response.blob()
  if (tool.transfer === "preview") return blob
  const fileName = parseContentDispositionFileName(response.headers.get("content-disposition")) ??
    (tool.id === "archive_batch" ? "归档资料.zip" : "下载文件")
  const { saveBlob } = await import("../archive/archive-page")
  saveBlob(blob, archiveDisplayName(fileName))
  return { fileName, sizeBytes: blob.size }
}

export async function runTool(
  tool: BusinessTool, workspace: Workspace, args: Values, signal: AbortSignal, file?: File,
): Promise<unknown> {
  const path = requestPath(tool, workspace, args)
  const tenantId = workspace.scope === "tenant" ? workspace.id : undefined
  const body = Object.fromEntries(Object.keys(tool.body).filter((key) => args[key] !== undefined)
    .map((key) => [key, args[key]]))
  if (tool.transfer === "csv") {
    const { exportLedger } = await import("./business-ledger")
    return exportLedger(workspace.id!, args, signal)
  }
  if (tool.transfer) return transferFile(tool, path, body, tenantId, signal, file)
  const result = await apiRequest<unknown>(path, {
    method: tool.method, tenantId, signal, timeoutMs: 90000,
    body: Object.keys(tool.body).length ? body : undefined,
  })
  if (!result.ok) throw result.error
  return result.data
}
