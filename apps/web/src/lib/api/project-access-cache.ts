import type { ProjectAccessBody } from "./types"

export type ProjectAccessCacheEntry =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly data: ProjectAccessBody }
  | { readonly status: "error"; readonly code: string }

type ProjectAccessFetcher = (projectId: string) => Promise<ProjectAccessBody>

const cache = new Map<string, ProjectAccessCacheEntry>()
const inflight = new Map<string, Promise<void>>()
const inflightOwner = new Map<string, object>()
const loadGeneration = new Map<string, number>()

/**
 * 模块级单调递增代次：全量清缓存（登出/401）时递增。
 * 每个请求同时记住发起时的全局代次与项目代次，任一变化就丢弃结果，
 * 避免清缓存前发起的在途请求在清缓存后把旧结果写回（F-93 A）。
 */
let globalGeneration = 0

let fetchProjectAccessImpl: ProjectAccessFetcher | null = null

export function bindProjectAccessFetcher(fetcher: ProjectAccessFetcher): void {
  fetchProjectAccessImpl = fetcher
}

export function getProjectAccessCache(projectId: string): ProjectAccessCacheEntry | undefined {
  return cache.get(projectId)
}

function bumpLoadGeneration(projectId: string): number {
  const next = (loadGeneration.get(projectId) ?? 0) + 1
  loadGeneration.set(projectId, next)
  return next
}

/** 未认证不是「已加载」的权限结论：读取方必须重新拉取，重新登录后即可恢复。 */
function isUnauthenticatedEntry(entry: ProjectAccessCacheEntry | undefined): boolean {
  return entry?.status === "error" && entry.code === "UNAUTHENTICATED"
}

export function clearProjectCache(projectId?: string): void {
  if (projectId === undefined) {
    cache.clear()
    inflight.clear()
    inflightOwner.clear()
    loadGeneration.clear()
    globalGeneration += 1
    return
  }
  cache.delete(projectId)
  inflight.delete(projectId)
  inflightOwner.delete(projectId)
  bumpLoadGeneration(projectId)
}

export function ensureProjectAccessLoaded(projectId: string): Promise<void> {
  const existing = cache.get(projectId)
  if (existing && existing.status !== "loading" && !isUnauthenticatedEntry(existing)) {
    return Promise.resolve()
  }

  const pending = inflight.get(projectId)
  if (pending) return pending

  if (fetchProjectAccessImpl === null) {
    return Promise.reject(new Error("项目访问拉取器未注册"))
  }

  const generationAtStart = loadGeneration.get(projectId) ?? 0
  const globalGenerationAtStart = globalGeneration
  const isCurrentRequest = (): boolean =>
    globalGeneration === globalGenerationAtStart &&
    (loadGeneration.get(projectId) ?? 0) === generationAtStart

  cache.set(projectId, { status: "loading" })

  const owner = {}
  const work = fetchProjectAccessImpl(projectId)
    .then((data) => {
      if (!isCurrentRequest()) {
        return
      }
      cache.set(projectId, { status: "ready", data })
    })
    .catch((error: unknown) => {
      if (!isCurrentRequest()) {
        return
      }
      const code =
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        typeof (error as { code: unknown }).code === "string"
          ? (error as { code: string }).code
          : "UNKNOWN"
      if (code === "UNAUTHENTICATED") {
        // 401/未认证不得作为已加载结果；不写回，交给重新登录后的新一轮请求。
        cache.delete(projectId)
        return
      }
      cache.set(projectId, { status: "error", code })
    })
    .finally(() => {
      // 只删除属于自己的在途标记，避免旧请求 finally 误删新一轮请求。
      if (inflightOwner.get(projectId) === owner) {
        inflightOwner.delete(projectId)
        inflight.delete(projectId)
      }
    })

  inflight.set(projectId, work)
  inflightOwner.set(projectId, owner)
  return work
}