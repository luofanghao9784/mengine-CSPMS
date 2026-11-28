import { apiRequest } from "../api/client"
import { bindProjectAccessFetcher } from "../api/project-access-cache"
import type { ProjectAccessBody } from "../api/types"

async function loadProjectAccess(projectId: string): Promise<ProjectAccessBody> {
  const encodedId = encodeURIComponent(projectId)
  const result = await apiRequest<ProjectAccessBody>(`/projects/${encodedId}/access`)
  if (!result.ok) {
    throw result.error
  }
  return result.data
}

bindProjectAccessFetcher(loadProjectAccess)

export { loadProjectAccess }