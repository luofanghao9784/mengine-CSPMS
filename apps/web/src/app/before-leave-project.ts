/** 离开当前项目工作区前的钩子（F-30b）；表单未保存提示在后续批次接入。 */

export type BeforeLeaveProjectHandler = (projectId: string) => boolean | Promise<boolean>

const handlers = new Set<BeforeLeaveProjectHandler>()

export function registerBeforeLeaveProject(handler: BeforeLeaveProjectHandler): () => void {
  handlers.add(handler)
  return () => {
    handlers.delete(handler)
  }
}

export async function invokeBeforeLeaveProject(projectId: string): Promise<boolean> {
  for (const handler of handlers) {
    const allowed = await handler(projectId)
    if (!allowed) {
      return false
    }
  }
  return true
}