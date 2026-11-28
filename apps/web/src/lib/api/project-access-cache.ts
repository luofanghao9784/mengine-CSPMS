import type { ProjectAccessBody } from "./types"

export type ProjectAccessCacheEntry =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly data: ProjectAccessBody }
  | { readonly status: "error"; readonly code: string }

type ProjectAccessFetcher = (projectId: string) => Promise<ProjectAccessBody>

const cache = new Map<string, ProjectAccessCacheEntry>()
const inflight = new Map<string, Promise<void>>()

let fetchProjectAccessImpl: ProjectAccessFetcher | null = null

export function bindProjectAccessFetcher(fetcher: ProjectAccessFetcher): void {
  fetchProjectAccessImpl = fetcher
}

export function getProjectAccessCache(projectId: string): ProjectAccessCacheEntry | undefined {
  return cache.get(projectId)
}

export function clearProjectCache(projectId?: string): void {
  if (projectId === undefined) {
    cache.clear()
    inflight.clear()
    return
  }
  cache.delete(projectId)
  inflight.delete(projectId)
}

export function ensureProjectAccessLoaded(projectId: string): Promise<void> {
  const existing = cache.get(projectId)
  if (existing && existing.status !== "loading") {
    return Promise.resolve()
  }

  const pending = inflight.get(projectId)
  if (pending) return pending

  if (fetchProjectAccessImpl === null) {
    return Promise.reject(new Error("项目访问拉取器未注册"))
  }

  cache.set(projectId, { status: "loading" })

  const work = fetchProjectAccessImpl(projectId)
    .then((data) => {
      cache.set(projectId, { status: "ready", data })
    })
    .catch((error: unknown) => {
      const code =
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        typeof (error as { code: unknown }).code === "string"
          ? (error as { code: string }).code
          : "UNKNOWN"
      cache.set(projectId, { status: "error", code })
    })
    .finally(() => {
      inflight.delete(projectId)
    })

  inflight.set(projectId, work)
  return work
}