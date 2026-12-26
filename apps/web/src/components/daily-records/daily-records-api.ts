import { apiRequest, API_BASE_URL, type ApiResult } from "@/lib/api/client"
import { getToken } from "@/lib/api/token-store"

import type {
  DailyRecordItem,
  DailyRecordsBlobResult,
  DailyRecordWriteInput,
  DailyRecordsApi,
  DailyRecordsList,
  DailyRecordsListParams,
  DailyRecordsResult,
  HazardOption,
  NoticeContactFormImage,
  NoticeContactFormKind,
  RecordFormUploadSlot,
  RecordTailAttachmentSlot,
} from "./types"

function recordsPath(projectId: string): string {
  return `/projects/${encodeURIComponent(projectId)}/records`
}

function recordPath(projectId: string, recordId: string): string {
  return `${recordsPath(projectId)}/${encodeURIComponent(recordId)}`
}

function buildListPath(params: DailyRecordsListParams): string {
  const search = new URLSearchParams({
    groupCode: params.groupCode,
    page: String(params.page),
    pageSize: String(params.pageSize),
  })
  if (params.subType !== undefined && params.subType.length > 0) search.set("subType", params.subType)
  if (params.from !== undefined && params.from.length > 0) search.set("from", params.from)
  if (params.to !== undefined && params.to.length > 0) search.set("to", params.to)
  if (params.view !== undefined) search.set("view", params.view)
  if (params.status !== undefined) search.set("status", params.status)
  return `${recordsPath(params.projectId)}?${search.toString()}`
}

function adapt<T>(result: ApiResult<T>): DailyRecordsResult<T> {
  return result.ok ? { ok: true, data: result.data } : { ok: false, error: { message: result.error.message } }
}

function contractorOptionsPath(projectId: string): string {
  return `/projects/${encodeURIComponent(projectId)}/daily-records/contractor-options`
}

function hazardOptionsPath(projectId: string): string {
  return `/projects/${encodeURIComponent(projectId)}/daily-records/hazard-options`
}

function unitOptionsPath(projectId: string): string {
  return `/projects/${encodeURIComponent(projectId)}/daily-records/unit-options`
}

function recordAttachmentsPath(projectId: string, suffix = ""): string {
  return `/projects/${encodeURIComponent(projectId)}/record-attachments${suffix}`
}

const SLOT_BY_KIND: Readonly<Record<NoticeContactFormKind, string>> = {
  contact_form: "contact_form_image",
  notice: "notice_image",
}

async function responseErrorMessage(response: Response): Promise<string> {
  try {
    const payload: unknown = await response.json()
    if (typeof payload === "object" && payload !== null && "message" in payload) {
      const message = (payload as { message?: unknown }).message
      if (typeof message === "string" && message.length > 0) return message
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  return response.statusText.length > 0 ? response.statusText : "请求失败"
}

async function fetchBlob(path: string): Promise<DailyRecordsBlobResult> {
  const token = getToken()
  if (token === null) return { ok: false, error: { message: "未登录" } }
  const response = await globalThis.fetch(`${API_BASE_URL.replace(/\/$/u, "")}${path}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!response.ok) {
    return { ok: false, error: { message: await responseErrorMessage(response) } }
  }
  return { ok: true, blob: await response.blob() }
}

/** F-64/F-65 共用：按槽位把单个文件上传到暂存（multipart）。 */
async function uploadAttachment(
  projectId: string,
  slot: string,
  file: File,
): Promise<DailyRecordsResult<NoticeContactFormImage>> {
  const token = getToken()
  if (token === null) return { ok: false, error: { message: "未登录" } }
  const form = new FormData()
  form.append("file", file)
  const response = await globalThis.fetch(
    `${API_BASE_URL.replace(/\/$/u, "")}${recordAttachmentsPath(
      projectId,
      `?slot=${encodeURIComponent(slot)}`,
    )}`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    },
  )
  if (!response.ok) {
    return { ok: false, error: { message: await responseErrorMessage(response) } }
  }
  return { ok: true, data: (await response.json()) as NoticeContactFormImage }
}

/** 真实接口适配器；组件用例通过 props 注入假实现，不发请求。 */
export function previewRecordAttachment(projectId: string, attachmentId: string) {
  return fetchBlob(recordAttachmentsPath(projectId, `/${encodeURIComponent(attachmentId)}/preview`))
}

export function createDailyRecordsApi(
  request: <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<ApiResult<T>> = apiRequest,
): DailyRecordsApi {
  return {
    list: async (params) => adapt(await request<DailyRecordsList>(buildListPath(params))),
    get: async (projectId, recordId) =>
      adapt(await request<DailyRecordItem>(recordPath(projectId, recordId))),
    create: async (projectId, input: DailyRecordWriteInput) =>
      adapt(await request<DailyRecordItem>(recordsPath(projectId), { method: "POST", body: input })),
    update: async (projectId, recordId, input: DailyRecordWriteInput) =>
      adapt(await request<DailyRecordItem>(recordPath(projectId, recordId), { method: "PATCH", body: input })),
    batchDelete: async (projectId, ids) => {
      const result = await request<undefined>(`${recordsPath(projectId)}/batch-delete`, {
        method: "POST",
        body: { ids },
      })
      return result.ok ? { ok: true, data: null } : { ok: false, error: { message: result.error.message } }
    },
    hazardOptions: async (projectId) => {
      const result = await request<{ items: HazardOption[] }>(hazardOptionsPath(projectId))
      if (!result.ok) return { ok: false, error: { message: result.error.message } }
      return { ok: true, data: result.data.items }
    },
    contractorOptions: async (projectId) => {
      const result = await request<{ items: string[] }>(contractorOptionsPath(projectId))
      if (!result.ok) return { ok: false, error: { message: result.error.message } }
      return { ok: true, data: result.data.items }
    },
    unitOptions: async (projectId) => {
      const result = await request<{ items: string[] }>(unitOptionsPath(projectId))
      if (!result.ok) return { ok: false, error: { message: result.error.message } }
      return { ok: true, data: result.data.items }
    },
    uploadRecordAttachment: async (projectId, kind, file) =>
      uploadAttachment(projectId, SLOT_BY_KIND[kind], file),
    uploadRecordTailAttachment: async (projectId, slot: RecordTailAttachmentSlot, file) =>
      uploadAttachment(projectId, slot, file),
    uploadRecordFormUploadAttachment: async (
      projectId: string,
      slot: RecordFormUploadSlot,
      file,
    ) => uploadAttachment(projectId, slot, file),
    deleteRecordAttachment: async (projectId, imageId) => {
      const result = await request<undefined>(
        recordAttachmentsPath(projectId, `/${encodeURIComponent(imageId)}`),
        { method: "DELETE" },
      )
      return result.ok
        ? { ok: true, data: null }
        : { ok: false, error: { message: result.error.message } }
    },
    previewRecordAttachment,
    downloadRecordAttachment: async (projectId, attachmentId) =>
      fetchBlob(recordAttachmentsPath(projectId, `/${encodeURIComponent(attachmentId)}/download`)),
  }
}