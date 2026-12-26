import { isValidRecordDateTime } from "@/lib/calendar-date"
import { DAILY_RECORD_GROUPS, findRecordSubType, recordUploadFields } from "../catalog"
import { MATERIAL_CATEGORY_OPTIONS } from "../catalog-groups/material-inspection"
import { RECORD_TAIL_FILE_MAX_COUNT } from "../record-tail-uploads"
import type { Scene } from "./photos"

type SceneFields = Partial<Record<"part" | "subject" | "extra", string>>

const inspection = { part: "inspectionPart", subject: "workName" }
const station = { part: "sidePart", subject: "keyPartProcess" }
const acceptance = { part: "part", subject: "workName", extra: "applicantUnit" }
const meeting = { subject: "topic", extra: "meetingAt", part: "location" }

// 同一份字段映射用于相机预填和写回。字段名称及控件类型沿用每日记录。
const bindings: Record<string, SceneFields> = {
  "inspection.safety": inspection,
  "inspection.quality": inspection,
  "inspection.hazard": { part: "part" },
  "side_station.safety": station,
  "side_station.quality": station,
  "side_station.hazard": { part: "part", subject: "onsiteSupervisionName" },
  "material_inspection.entry": { subject: "name", part: "usagePart", extra: "specification" },
  "sampling.witness": { subject: "sampleName", part: "samplingPart", extra: "sampleModel" },
  "sampling.parallel": { part: "testPart", subject: "testItem", extra: "quantity" },
  "acceptance.equipment_entry": { subject: "equipmentName", extra: "specification", part: "usagePart" },
  "acceptance.safety": acceptance,
  "acceptance.hazard": { part: "part", extra: "inspectionUnit" },
  "acceptance.inspection_lot": acceptance,
  "acceptance.division": acceptance,
  "acceptance.unit": acceptance,
  "check.periodic": { subject: "topic", part: "organizer", extra: "checkDate" },
  "check.special": { subject: "topic", part: "category", extra: "checkDate" },
  "check.external": { subject: "reason", part: "checkUnit", extra: "checkDate" },
  "check.migrant_worker": { part: "inspector", extra: "checkDate", subject: "content" },
  "meeting.first_site": meeting,
  "meeting.regular": { subject: "meetingName", extra: "meetingAt", part: "location" },
  "meeting.topic": meeting,
}

export const materialOptions = MATERIAL_CATEGORY_OPTIONS.map(({ value, label }) => ({
  value: "material_inspection." + value,
  label: label + "报验",
}))

const progressPhoto = { value: "photo", label: "现场进度照片", group: "" }

const categories = [
  progressPhoto,
  ...DAILY_RECORD_GROUPS.flatMap((group) => {
    if (group.code === "material_inspection")
      return materialOptions.map((option) => ({ ...option, group: group.label }))
    return group.subTypes
      .map((type) => ({ value: group.code + "." + type.code, label: type.label, group: group.label }))
      .filter((option) => Object.hasOwn(bindings, option.value))
  }),
]

export const purposeTree = [
  progressPhoto,
  ...DAILY_RECORD_GROUPS.map((group) => ({
    value: group.code,
    label: group.label,
    children: categories.filter((item) => item.group === group.label),
  })).filter((group) => group.children.length > 0),
]

export function photoDefinition(category: string) {
  const [group, type] = category.split(".")
  if (!group || !type) return undefined
  const subType = group === "material_inspection" ? "entry" : type
  const definition = findRecordSubType(group, subType)
  const binding = bindings[group + "." + subType]
  if (!definition || !binding) return undefined
  const fields = (Object.keys(binding) as (keyof SceneFields)[]).map((key) => {
    const field = definition.fields.find((item) => item.id === binding[key])!
    return { key, field }
  })
  const destinations = recordUploadFields(definition).filter(
    (field) =>
      category === "check.external" ||
      (category === "check.migrant_worker" &&
        (field.code === "spot_check_form" || field.code === "other_check_record")),
  )
  return {
    group,
    subType,
    definition,
    fields,
    destinations,
    material: group === "material_inspection" ? type : undefined,
  }
}

// 表单长文本只在照片上显示摘要，回填时保留表单原文。
function photoSummary(value: string) {
  const line = value.replace(/\s+/gu, " ").trim()
  const chars = Array.from(line)
  return chars.length > 40 ? chars.slice(0, 39).join("") + "…" : line
}

export function initialScene(category: string, values: Record<string, string> = {}, fieldCode?: string) {
  const definition = photoDefinition(category)
  const scene: Scene = {
    category,
    part: "",
    subject: "",
    extra: "",
    fieldCode: fieldCode ?? definition?.destinations[0]?.code ?? "",
  }
  if (category.endsWith(".hazard")) scene.hazardId = values.hazardId
  for (const { key, field } of definition?.fields ?? []) {
    const value = values[field.id] ?? ""
    scene[key] = value.length > 100 ? photoSummary(value) : value
  }
  return scene
}

export function fillFromScene(values: Record<string, string>, scene: Scene) {
  const next = { ...values }
  const definition = photoDefinition(scene.category)
  if (!next.category && definition?.material) next.category = definition.material
  if (!next.hazardId && scene.hazardId && scene.category.endsWith(".hazard")) next.hazardId = scene.hazardId
  for (const { key, field } of definition?.fields ?? []) {
    if (!next[field.id] && scene[key]) next[field.id] = scene[key].trim()
  }
  return next
}

export function photoCapacity(scene: Scene, existing = 0) {
  const definition = photoDefinition(scene.category)
  const limit = definition?.material
    ? RECORD_TAIL_FILE_MAX_COUNT
    : (definition?.destinations.find((item) => item.code === scene.fieldCode)?.max ?? Infinity)
  return Math.max(0, limit - existing)
}

export function watermarkDetails(scene: Scene) {
  if (scene.category === "photo") return scene.part.trim()
  const name = categories.find((option) => option.value === scene.category)?.label
  const details =
    photoDefinition(scene.category)?.fields.map(({ field, key }) => {
      const value = scene[key]?.trim()
      if (field.type === "select") return field.options.find((item) => item.value === value)?.label
      if (field.type === "datetime") return value?.replace("T", " ").trim()
      return value && photoSummary(value)
    }) ?? []
  return [name, ...details].filter(Boolean).join(" · ")
}

export function validatePhotoScene(scene: Scene, attach: boolean) {
  if (attach && scene.category.endsWith(".hazard") && !scene.hazardId) throw new Error("请选择危大工程")
  if (scene.category.startsWith("meeting.") && scene.extra && !isValidRecordDateTime(scene.extra))
    throw new Error("请选择完整的会议时间")
}
