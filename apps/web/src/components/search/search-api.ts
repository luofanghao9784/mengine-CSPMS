import { defaultKnowledgeApi } from "@/components/knowledge/knowledge-api"
import { defaultArchiveApi } from "@/components/archive/archive-api"
import type { ArchiveApi } from "@/components/archive/types"
import { apiRequest, type ApiResult } from "@/lib/api/client"

import type { SearchApi, SearchFilesList, SearchFilesParams, SearchResult } from "./types"

type RequestFn = <T>(
  path: string,
  init?: { method?: string; body?: unknown; signal?: AbortSignal },
) => Promise<ApiResult<T>>

export interface SearchApiOptions {
  readonly request?: RequestFn
  /** 结果行的下载复用 F-44 资料归档的带鉴权 blob 下载，令牌不进 URL。 */
  readonly archiveApi?: ArchiveApi
}

function searchPath(projectId: string): string {
  return `/projects/${encodeURIComponent(projectId)}/search/files`
}

function adapt<T>(result: ApiResult<T>): SearchResult<T> {
  return result.ok
    ? { ok: true, data: result.data }
    : { ok: false, error: { message: result.error.message } }
}

export function createSearchApi(options: SearchApiOptions = {}): SearchApi {
  const request = options.request ?? apiRequest
  const archiveApi = options.archiveApi ?? defaultArchiveApi

  return {
    searchFiles: async (params: SearchFilesParams) => {
      const search = new URLSearchParams({
        q: params.q,
        page: String(params.page),
        pageSize: String(params.pageSize),
      })
      if (params.scope) search.set("scope", params.scope)
      return adapt(
        await request<SearchFilesList>(`${searchPath(params.projectId)}?${search.toString()}`, {
          signal: params.signal,
        }),
      )
    },

    download: async (projectId, fileId, source = "project") => {
      const result = source === "project"
        ? await archiveApi.download(projectId, fileId)
        : await defaultKnowledgeApi.download({ kind: "project", projectId }, fileId)
      return result.ok
        ? { ok: true, blob: result.blob }
        : { ok: false, error: { message: result.error.message } }
    },
  }
}

export const defaultSearchApi = createSearchApi()