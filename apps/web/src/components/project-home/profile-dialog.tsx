import { ActionMenu } from "@/components/business/action-menu"
import { DetailGrid } from "@/components/business/detail-grid"
import { FormGroup, Grid, Section, Stack } from "@lanyun/ui"
import { useEffect, useState } from "react"
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react"

import { FormDialog } from "@/components/form-dialog"
import type { FormDialogField, FormDialogGroup, FormDialogValues } from "@/components/form-dialog"
import { Button } from "@/components/ui/button"
import { DateInput, Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

import { defaultProjectHomeApi } from "./project-home-api"
import {
  CONSTRUCTION_PURPOSE_OPTIONS,
  PROFILE_FIELD_ORDER,
  SUBPART_COLUMN_ORDER,
  SUBPART_PROJECT_NAME_OPTIONS,
  type ProjectHomeApi,
  type ProjectProfile,
  type ProjectProfilePayload,
  type SubpartProject,
} from "./types"

const PROFILE_GROUPS: FormDialogGroup[] = [
  { id: "general", title: "一般情况" },
  { id: "parties", title: "参建单位" },
  { id: "investment", title: "投资与合同", columns: 3 },
  { id: "schedule", title: "计划工期" },
  { id: "structure", title: "结构与面积" },
]

const PARTY_FIELDS = new Set([
  "constructionUnit", "agentConstructionUnit", "designUnit", "surveyUnit",
  "auditUnit", "testingUnit", "buildingUnit", "supervisionUnit",
])
const INVESTMENT_FIELDS = new Set(["totalInvestmentScale", "buildingInstallationInvestment", "provisionalSum"])
const STRUCTURE_FIELDS = new Set([
  "generalConstructionUnit", "structuralType", "basicType", "numberOfLayers", "buildingHeight", "floorArea",
  "undergroundArea", "civilAirDefenseLevel", "seismicFortificationCategory",
])

const PROFILE_FIELDS: FormDialogField[] = PROFILE_FIELD_ORDER.map(([id, label]) => {
  if (id === "constructionPurpose") {
    return {
      id,
      groupId: "general",
      label,
      type: "select",
      options: CONSTRUCTION_PURPOSE_OPTIONS.map((option) => ({
        value: String(option.value),
        label: option.label,
      })),
    }
  }
  if (id === "startTime" || id === "endTime") {
    return { id, groupId: "schedule", label, type: "date" as const }
  }
  let groupId = "general"
  if (PARTY_FIELDS.has(id)) groupId = "parties"
  if (INVESTMENT_FIELDS.has(id)) groupId = "investment"
  if (STRUCTURE_FIELDS.has(id)) groupId = "structure"
  const fullWidth = id === "projectName" || id === "generalConstructionUnit"
  return { id, groupId, label, type: "text" as const, fullWidth }
})

const READ_ONLY_FIELDS = new Set(["projectName", "supervisionUnit"])

const TEXT_FIELDS = PROFILE_FIELD_ORDER.map(([id]) => id).filter(
  (id) => id !== "constructionPurpose",
)

const EMPTY_ROW: SubpartProject = {
  subpartProjectName: SUBPART_PROJECT_NAME_OPTIONS[0],
  quantityOfWork: null,
  budgetAmount: null,
  plannedStartTime: null,
  plannedCompletionTime: null,
  actualStartTime: null,
  actualCompletionTime: null,
  settlementAmount: null,
  remark: null,
}

function text(value: string | null | undefined): string {
  return value ?? ""
}

function valuesOf(profile: ProjectProfile): FormDialogValues {
  const values: FormDialogValues = {}
  for (const id of TEXT_FIELDS) {
    values[id] = text(profile[id as keyof ProjectProfile] as string | null)
  }
  values.constructionPurpose =
    profile.constructionPurpose === null ? "" : String(profile.constructionPurpose)
  return values
}

function payloadOf(values: FormDialogValues, rows: readonly SubpartProject[]): ProjectProfilePayload {
  const nullable = (key: string) => {
    const value = (values[key] ?? "").trim()
    return value.length === 0 ? null : value
  }
  return {
    constructionUnit: nullable("constructionUnit"),
    agentConstructionUnit: nullable("agentConstructionUnit"),
    constructionPurpose:
      values.constructionPurpose === undefined || values.constructionPurpose === ""
        ? null
        : Number(values.constructionPurpose),
    designUnit: nullable("designUnit"),
    constructionSite: nullable("constructionSite"),
    surveyUnit: nullable("surveyUnit"),
    generalConstructionUnit: nullable("generalConstructionUnit"),
    auditUnit: nullable("auditUnit"),
    totalInvestmentScale: nullable("totalInvestmentScale"),
    testingUnit: nullable("testingUnit"),
    buildingInstallationInvestment: nullable("buildingInstallationInvestment"),
    buildingUnit: nullable("buildingUnit"),
    provisionalSum: nullable("provisionalSum"),
    startTime: nullable("startTime"),
    endTime: nullable("endTime"),
    structuralType: nullable("structuralType"),
    basicType: nullable("basicType"),
    numberOfLayers: nullable("numberOfLayers"),
    buildingHeight: nullable("buildingHeight"),
    floorArea: nullable("floorArea"),
    undergroundArea: nullable("undergroundArea"),
    civilAirDefenseLevel: nullable("civilAirDefenseLevel"),
    seismicFortificationCategory: nullable("seismicFortificationCategory"),
    subpartProjects: rows,
  }
}

function rowUpdate(
  rows: readonly SubpartProject[],
  index: number,
  key: keyof SubpartProject,
  value: string,
): SubpartProject[] {
  return rows.map((row, current) =>
    current === index ? { ...row, [key]: value.length === 0 ? null : value } : row,
  )
}

function moveRow(rows: readonly SubpartProject[], index: number, delta: -1 | 1): SubpartProject[] {
  const target = index + delta
  if (target < 0 || target >= rows.length) return [...rows]
  const next = [...rows]
  const current = next[index]
  const swapped = next[target]
  if (current === undefined || swapped === undefined) return next
  next[index] = swapped
  next[target] = current
  return next
}

export interface ProfileDialogProps {
  readonly projectId: string
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly profile: ProjectProfile
  readonly canEdit: boolean
  readonly api?: ProjectHomeApi
  readonly onSaved?: (profile: ProjectProfile) => void
}

/** 工程概况表：一般情况 + 分部项目工程情况；有写权限时可编辑、增删与调整行顺序。 */
export function ProfileDialog({
  projectId,
  open,
  onOpenChange,
  profile,
  canEdit,
  api = defaultProjectHomeApi,
  onSaved,
}: ProfileDialogProps) {
  const [values, setValues] = useState<FormDialogValues>(() => valuesOf(profile))
  const [rows, setRows] = useState<readonly SubpartProject[]>(profile.subpartProjects)
  const [error, setError] = useState<string | undefined>()

  useEffect(() => {
    if (!open) return
    setValues(valuesOf(profile))
    setRows(profile.subpartProjects)
    setError(undefined)
  }, [open, profile])

  const dirty =
    JSON.stringify(values) !== JSON.stringify(valuesOf(profile)) ||
    JSON.stringify(rows) !== JSON.stringify(profile.subpartProjects)

  const handleSave = async () => {
    const result = await api.saveProfile(projectId, payloadOf(values, rows))
    if (!result.ok) {
      setError(result.error.message)
      return false
    }
    onSaved?.(result.data)
    onOpenChange(false)
    return true
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="工程概况表"
      description={error}
      descriptionRole={error === undefined ? undefined : "alert"}
      groups={canEdit ? PROFILE_GROUPS : []}
      fields={PROFILE_FIELDS}
      values={values}
      onFieldChange={(fieldId, value) => {
        setValues((current) => ({ ...current, [fieldId]: value }))
        setError(undefined)
      }}
      dirty={dirty}
      onCancel={() => {
        setValues(valuesOf(profile))
        setRows(profile.subpartProjects)
        setError(undefined)
      }}
      onDraft={() => undefined}
      onSave={handleSave}
      hideDraftAction
      readOnly={!canEdit}
      cancelLabel="取消"
      renderField={(field, context) =>
        READ_ONLY_FIELDS.has(field.id) ? (
          <Input id={context.fieldId} value={values[field.id] ?? ""} disabled />
        ) : undefined
      }
    >
      {!canEdit && PROFILE_GROUPS.map((group) => (
        <Section key={group.id} title={group.title}>
          <DetailGrid items={PROFILE_FIELDS.filter((field) => field.groupId === group.id).map((field) => {
            const value = values[field.id]
            const display = field.options?.find(option => option.value === value)?.label ?? value
            return {
              label: field.label,
              wide: field.fullWidth,
              value: <textarea aria-label={field.label} disabled rows={1}
                className="block w-full resize-none field-sizing-content" value={display || "—"} />,
            }
          })} />
        </Section>
      ))}
      <section aria-label="分部项目工程情况" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="ly-body font-semibold">分部项目工程情况</h3>
          <div className="flex gap-2">
            {canEdit ? (
              <Button
                variant="outline"
                size="sm"
                type="button"
                onClick={() => setRows((current) => [...current, { ...EMPTY_ROW }])}
              >
                <Plus aria-hidden="true" className="size-3.5" />
                新增
              </Button>
            ) : null}
          </div>
        </div>
        {rows.length === 0 ? (
          <p role="status" className="rounded-xl bg-muted p-4 ly-body text-muted-foreground">
            暂无分部项目。
          </p>
        ) : (
          rows.map((row, index) => !canEdit ? (
            <Section key={index} title={row.subpartProjectName}>
              <DetailGrid items={SUBPART_COLUMN_ORDER.slice(1).map(([key, label]) => ({ label, value: row[key] }))} />
            </Section>
          ) : (
            <FormGroup key={index}>
              <Stack className="p-3">
                <Stack direction="row" justify="between">
                  <span className="font-medium">{row.subpartProjectName}</span>
                  {canEdit && (
                    <ActionMenu>
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        aria-label={`上移第 ${index + 1} 行`}
                        disabled={index === 0}
                        onClick={() => setRows((current) => moveRow(current, index, -1))}
                      >
                        <ArrowUp aria-hidden="true" />上移
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        aria-label={`下移第 ${index + 1} 行`}
                        disabled={index === rows.length - 1}
                        onClick={() => setRows((current) => moveRow(current, index, 1))}
                      >
                        <ArrowDown aria-hidden="true" />下移
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        aria-label={`删除第 ${index + 1} 行`}
                        onClick={() =>
                          setRows((current) => current.filter((_, item) => item !== index))
                        }
                      >
                        <Trash2 aria-hidden="true" />删除
                      </Button>
                    </ActionMenu>
                  )}
                </Stack>
                <Grid min={208} className="cspms-field-grid">
                  <Stack gap="xs">
                    <span>工程名称</span>
                    <Select<string>
                      value={row.subpartProjectName}
                      items={SUBPART_PROJECT_NAME_OPTIONS.map((name) => ({
                        value: name,
                        label: name,
                      }))}
                      onValueChange={(value) => {
                        if (value !== null) {
                          setRows((current) =>
                            rowUpdate(current, index, "subpartProjectName", value),
                          )
                        }
                      }}
                      disabled={!canEdit}
                    >
                      <SelectTrigger className="w-full" aria-label={`第 ${index + 1} 行工程名称`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {SUBPART_PROJECT_NAME_OPTIONS.map((name) => (
                          <SelectItem key={name} value={name}>
                            {name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Stack>
                  {SUBPART_COLUMN_ORDER.map(([key, label]) => {
                    if (key === "subpartProjectName") return null
                    const update = (value: string) =>
                      setRows((current) => rowUpdate(current, index, key, value))
                    const control = {
                      "aria-label": `第 ${index + 1} 行${label}`,
                      value: text(row[key]),
                      disabled: !canEdit,
                    }
                    return (
                      <Stack key={key} gap="xs">
                        <span>{label}</span>
                        {key.endsWith("Time") ? (
                          <DateInput {...control} onValueChange={update} />
                        ) : (
                          <Input {...control} onChange={(event) => update(event.target.value)} />
                        )}
                      </Stack>
                    )
                  })}
                </Grid>
              </Stack>
            </FormGroup>
          ))
        )}
      </section>
    </FormDialog>
  )
}