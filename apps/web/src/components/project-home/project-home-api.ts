import { API_BASE_URL, apiRequest, type ApiResult } from "@/lib/api/client"
import { getToken } from "@/lib/api/token-store"

import type {
  ProjectHomeApi,
  ProjectHomeData,
  ProjectHomeResult,
  ProjectProfile,
  ProjectProfilePayload,
  WeatherInput,
  WeatherList,
  WeatherRecord,
  WeatherToday,
} from "./types"

type RequestFn = <T>(
  path: string,
  init?: { method?: string; body?: unknown; signal?: AbortSignal },
) => Promise<ApiResult<T>>

type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export interface ProjectHomeApiOptions {
  readonly request?: RequestFn
  readonly fetchImpl?: FetchFn
  readonly tokenProvider?: () => string | null
}

function projectPath(projectId: string, suffix: string): string {
  return `/projects/${encodeURIComponent(projectId)}${suffix}`
}

function adapt<T>(result: ApiResult<T>): ProjectHomeResult<T> {
  return result.ok
    ? { ok: true, data: result.data }
    : { ok: false, error: { message: result.error.message } }
}

async function errorMessage(response: Response): Promise<string> {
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

/** 真实接口适配器；组件用例通过 props 注入假实现，不发请求。 */
export function createProjectHomeApi(options: ProjectHomeApiOptions = {}): ProjectHomeApi {
  const request = options.request ?? apiRequest
  const fetchImpl: FetchFn = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  const tokenProvider = options.tokenProvider ?? getToken

  function buildUrl(path: string): string {
    return `${API_BASE_URL.replace(/\/$/u, "")}${path}`
  }

  return {
    getHome: async (projectId, signal) =>
      adapt(await request<ProjectHomeData>(projectPath(projectId, "/home"), { signal })),

    getProfile: async (projectId) =>
      adapt(await request<ProjectProfile>(projectPath(projectId, "/home/profile"))),

    saveProfile: async (projectId, payload: ProjectProfilePayload) =>
      adapt(
        await request<ProjectProfile>(projectPath(projectId, "/home/profile"), {
          method: "PUT",
          body: payload,
        }),
      ),

    updateProgressRatio: async (projectId, ratio) =>
      adapt(
        await request<{ physicalProgressRatio: string | null }>(
          projectPath(projectId, "/home/progress-ratio"),
          { method: "PUT", body: { ratio } },
        ),
      ),

    listWeather: async (projectId, page, pageSize) =>
      adapt(
        await request<WeatherList>(
          `${projectPath(projectId, "/weather")}?page=${page}&pageSize=${pageSize}`,
        ),
      ),

    getTodayWeather: async (projectId) =>
      adapt(await request<WeatherToday>(projectPath(projectId, "/weather/today"))),

    createWeather: async (projectId, input: WeatherInput) =>
      adapt(
        await request<WeatherRecord>(projectPath(projectId, "/weather"), {
          method: "POST",
          body: input,
        }),
      ),

    updateWeather: async (projectId, weatherId, input: WeatherInput) =>
      adapt(
        await request<WeatherRecord>(
          projectPath(projectId, `/weather/${encodeURIComponent(weatherId)}`),
          { method: "PUT", body: input },
        ),
      ),

    /** 复用资料域上传接口：目录固定 f21、公开方式「公开」、单文件 jpg。 */
    uploadPhoto: async (projectId, file) => {
      const token = tokenProvider()
      if (token === null) return { ok: false, error: { message: "未登录" } }
      const formData = new FormData()
      formData.append("folderCode", "f21")
      formData.append("publication", "public")
      formData.append("file", file)
      const response = await fetchImpl(buildUrl(projectPath(projectId, "/archive/files")), {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      })
      if (!response.ok) {
        return { ok: false, error: { message: await errorMessage(response) } }
      }
      return { ok: true, data: null }
    },

    /** 预览接口需要 Bearer 令牌，`<img>` 不能带请求头，所以取 blob 后转对象地址。 */
    loadPhoto: async (projectId, fileId) => {
      const token = tokenProvider()
      if (token === null) return null
      const response = await fetchImpl(
        buildUrl(projectPath(projectId, `/archive/files/${encodeURIComponent(fileId)}/preview`)),
        { headers: { Authorization: `Bearer ${token}` } },
      )
      if (!response.ok) return null
      return URL.createObjectURL(await response.blob())
    },
  }
}

export const defaultProjectHomeApi = createProjectHomeApi()