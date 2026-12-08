import type { FormDialogValues } from "@/components/form-dialog"
import type { PartyListItem, PartyWritePayload } from "@/lib/api/parties"

export function textOrNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? ""
  return trimmed.length === 0 ? null : trimmed
}

/** 公司和平台编辑都只提交相对打开时详情的资料变更，启用状态由行内开关处理。 */
export function buildPartyEditPayload(
  snapshot: PartyListItem,
  values: FormDialogValues,
  projectIds: readonly string[],
  authorityRegionCodes: readonly string[] | null | undefined,
): Partial<PartyWritePayload> {
  const name = values.name?.trim() ?? ""
  const remark = textOrNull(values.remark)
  const payload = {
    ...(name !== snapshot.name.trim() ? { name } : {}),
    ...(remark !== textOrNull(snapshot.remark) ? { remark } : {}),
  }
  if (snapshot.type === "authority") {
    if (authorityRegionCodes === undefined) return payload
    const initialCodes = snapshot.regionCodes ?? []
    const nextCodes = authorityRegionCodes ?? []
    const regionChanged = nextCodes.length !== initialCodes.length ||
      nextCodes.some((code, index) => code !== initialCodes[index])
    return regionChanged ? { ...payload, regionCodes: authorityRegionCodes } : payload
  }

  const region = textOrNull(values.region)
  const creditCode = textOrNull(values.creditCode)
  const initialProjects = new Set(snapshot.projectIds)
  const selectedProjects = new Set(projectIds)
  const projectsChanged = selectedProjects.size !== initialProjects.size ||
    projectIds.some((id) => !initialProjects.has(id))
  return {
    ...payload,
    ...(region !== textOrNull(snapshot.region) ? { region } : {}),
    ...(snapshot.type === "owner" && creditCode !== textOrNull(snapshot.creditCode) ? { creditCode } : {}),
    ...(projectsChanged ? { projectIds } : {}),
  }
}
