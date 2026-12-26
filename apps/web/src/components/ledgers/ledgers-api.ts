import { getToken } from "@/lib/api/token-store"
import { API_BASE_URL, apiRequest, type ApiResult } from "@/lib/api/client"

import type {
  LedgerExportResult,
  LedgerList,
  LedgerRecordsParams,
  LedgerRecordsResponse,
  LedgersApi,
  LedgersResult,
} from "./types"

type RequestFn = <T>(
  path: string,
  init?: { method?: string; body?: unknown; signal?: AbortSignal },
) => Promise<ApiResult<T>>

export interface LedgersApiOptions {
  readonly request?: RequestFn
}

function ledgerPath(projectId: string, suffix: string): string {
  return `/projects/${encodeURIComponent(projectId)}/ledgers${suffix}`
}

function adapt<T>(result: ApiResult<T>): LedgersResult<T> {
  return result.ok
    ? { ok: true, data: result.data }
    : { ok: false, error: { message: result.error.message } }
}

/** 台账查询接口适配器；文件列表与上传下载继续用 F-44 的 archive-api。 */
export function createLedgersApi(options: LedgersApiOptions = {}): LedgersApi {
  const request = options.request ?? apiRequest

  function buildRecordsPath(params: LedgerRecordsParams): string {
    const search = new URLSearchParams({
      page: String(params.page),
      pageSize: String(params.pageSize),
    })
    if (params.subType !== undefined && params.subType.length > 0) {
      search.set("subType", params.subType)
    }
    if (params.from !== undefined && params.from.length > 0) search.set("from", params.from)
    if (params.to !== undefined && params.to.length > 0) search.set("to", params.to)
    if (params.status !== undefined) search.set("status", params.status)
    return `${ledgerPath(params.projectId, `/${encodeURIComponent(params.code)}/records`)}?${search.toString()}`
  }

  async function template(projectId: string, code: string, preview: boolean): Promise<LedgersResult<Blob>> {
    const token = getToken()
    if (!token) return { ok: false, error: { message: "请先登录" } }
    const path = ledgerPath(projectId, `/${encodeURIComponent(code)}/template`) + (preview ? "?preview=1" : "")
    const response = await fetch(API_BASE_URL.replace(/\/$/u, "") + path, {
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!response.ok) {
      const message = response.status === 403 ? "没有台账查看权限" : preview ? "空白模板预览失败，请检查文档转换服务" : "空白模板下载失败，请稍后重试"
      return { ok: false, error: { message } }
    }
    return { ok: true, data: await response.blob() }
  }

  return {
    downloadTemplate: (projectId, code) => template(projectId, code, false),
    previewTemplate: (projectId, code) => template(projectId, code, true),

    list: async (projectId, signal) =>
      adapt(await request<LedgerList>(ledgerPath(projectId, ""), { signal })),

    listRecords: async (params) =>
      adapt(await request<LedgerRecordsResponse>(buildRecordsPath(params), { signal: params.signal })),

    archive: async (projectId, code, filters) =>
      adapt(
        await request<{ id: string; fileName: string; total: number; reused?: boolean }>(
          ledgerPath(projectId, `/${encodeURIComponent(code)}/archive`),
          { method: "POST", body: filters },
        ),
      ),

    recordExport: async (projectId, code) =>
      adapt(
        await request<LedgerExportResult>(
          ledgerPath(projectId, `/${encodeURIComponent(code)}/exports`),
          { method: "POST" },
        ),
      ),
  }
}

export const defaultLedgersApi = createLedgersApi()