import "./project-access-fetch"

import { useCallback, useEffect, useState } from "react"

import {
  clearProjectCache,
  ensureProjectAccessLoaded,
  getProjectAccessCache,
  type ProjectAccessCacheEntry,
} from "../api/project-access-cache"

export function useProjectAccess(projectId: string | null): {
  readonly entry: ProjectAccessCacheEntry | undefined
  readonly reload: () => void
} {
  const [, bump] = useState(0)

  const notify = useCallback(() => {
    bump((value) => value + 1)
  }, [])

  useEffect(() => {
    if (projectId === null || projectId === "") return
    void ensureProjectAccessLoaded(projectId).then(notify)
  }, [notify, projectId])

  const reload = useCallback(() => {
    if (projectId === null || projectId === "") return
    clearProjectCache(projectId)
    void ensureProjectAccessLoaded(projectId).then(notify)
  }, [notify, projectId])

  const entry = projectId === null || projectId === "" ? undefined : getProjectAccessCache(projectId)

  return { entry, reload }
}

export { clearProjectCache }