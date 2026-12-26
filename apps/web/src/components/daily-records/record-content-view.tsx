import { Fragment } from "react"
import { List, ListHead, ListRow } from "@lanyun/ui"
import { useCompactDetail } from "@/components/business/use-compact-detail"
import { formatSupervisionFeeProgress } from "@/components/company/supervision-fee-progress"
import { RichText, type Formatting } from "@/components/daily-records/rich-field"
import { findRecordSubType } from "./catalog"
import type {
  RecordFieldDef,
  RecordSubTypeDef,
  RecordTableColumnDef,
} from "./catalog"

function textOf(value: unknown): string {
  if (typeof value === "string") return value
  if (typeof value === "number" && Number.isFinite(value)) return String(value)
  return ""
}

function optionLabel(
  options: readonly { readonly value: string; readonly label: string }[],
  value: string,
): string {
  return options.find((option) => option.value === value)?.label ?? value
}

/** 只读显示值：布尔显示是/否，下拉显示中文名，日期时间显示 YYYY-MM-DD HH:mm。 */
export function displayFieldValue(field: RecordFieldDef, raw: unknown): string {
  if (field.type === "table" || field.type === "checklist") return ""
  if (field.type === "hazard") return textOf(raw)
  if (field.type === "boolean") {
    return raw === true ? "是" : raw === false ? "否" : "—"
  }
  const value = textOf(raw)
  if (value.length === 0) return "—"
  if (field.id === "contractFileId" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(value)) return "已关联合同"
  if (field.type === "datetime") return value.replace("T", " ")
  if (field.type === "select") return optionLabel(field.options, value)
  if (field.type === "decimal") return field.currency ? formatSupervisionFeeProgress(value) : value
  if (field.type === "percent") return `${value}%`
  return value
}

// 摘要未包含的现场问题或处理结果，沿用表单字段名和中文选项。
const followUpFields = [
  "rejectReason", "existingProblem", "issues", "problemHandle", "issuesHandlingSituations",
  "rectificationRequirements", "rectification", "handling", "conclusion", "replyStatus",
  "reportDueDate", "annualInspectionUntil", "reminderContent", "supervisorOpinion",
]

export function RecordSummary({ row }: {
  row: { groupCode: string; subType: string; summary: string; content: Readonly<Record<string, unknown>> }
}) {
  const definition = findRecordSubType(row.groupCode, row.subType)
  const summary = row.summary || "—"
  let detail = ""
  for (const id of followUpFields) {
    const field = definition?.fields.find(item => item.id === id)
    if (!field) continue
    const value = displayFieldValue(field, row.content[id]).trim()
    if (value && value !== "—" && value !== "无" && !summary.includes(value)) {
      detail = field.label + "：" + value
      break
    }
  }
  return (
    <div>
      <span className="line-clamp-2 ly-body-strong" title={summary}>{summary}</span>
      {detail && <p className="line-clamp-1 ly-footnote font-normal text-muted-foreground" title={detail}>{detail}</p>}
    </div>
  )
}

function isNumericColumn({ type }: RecordTableColumnDef) {
  return type === "integer" || type === "decimal" || type === "percent"
}

export function displayCell(column: RecordTableColumnDef, raw: unknown): string {
  if (column.type === "boolean") return raw === true ? "是" : raw === false ? "否" : "—"
  const value = textOf(raw)
  if (value.length === 0) return "—"
  if (column.type === "datetime") return value.replace("T", " ")
  if (column.type === "select") return optionLabel(column.options ?? [], value)
  if (column.type === "percent") return `${value}%`
  return value
}

export interface RecordContentViewProps {
  readonly subType: RecordSubTypeDef
  readonly formatting?: Formatting
  readonly content: Readonly<Record<string, unknown>>
  readonly recordDate?: string
}

const HAZARD_LABEL_SEPARATOR = "————"

function hazardParts(label: string): { readonly name: string; readonly content: string } {
  const parts = label.split(HAZARD_LABEL_SEPARATOR)
  if (parts.length < 3) return { name: "", content: "" }
  return { name: parts[0] ?? "", content: parts[1] ?? "" }
}

function ReadOnlyLine({ label, value, wide }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={wide ? "record-wide" : undefined}>
      <dt className="ly-footnote font-medium text-muted-foreground">{label}</dt>
      <dd className="whitespace-pre-wrap ly-body">{value.length === 0 ? "—" : value}</dd>
    </div>
  )
}

/** 每日记录只读内容：列表查看与审批页共用同一套渲染。 */
export function RecordContentView({ subType, content, recordDate, formatting }: RecordContentViewProps) {
  const compact = useCompactDetail(subType.fields.some(field => field.type === "table"))
  return (
    <div className="space-y-4">
      <dl className="record-summary">
        {recordDate && <ReadOnlyLine label="填写日期" value={recordDate} />}
        {subType.fields.map((field) => {
          if (field.type === "hazard") {
            const label = textOf(content["hazardLabel"])
            const parts = hazardParts(label)
            return (
              <Fragment key={field.id}>
                <ReadOnlyLine label="危大工程清单序号" value={label} wide />
                <ReadOnlyLine label="危险性较大分部分项工程名称" value={parts.name} />
                <ReadOnlyLine label="危大工程内容" value={parts.content} wide />
              </Fragment>
            )
          }
          if (field.type === "checklist") {
            const raw = content[field.id]
            const selections = Array.isArray(raw) ? raw : []
            return (
              <div key={field.id} className="record-block">
                <dt className="ly-footnote font-medium text-muted-foreground">{field.label}</dt>
                <dd>
                  <ol className="record-checks ly-body">
                    {field.items.map((item, index) => {
                      const selected = selections[index]
                      const value = typeof selected === "string" ? selected : ""
                      return (
                        <li key={`${field.id}-${index}`} className="grid">
                          <span className="text-muted-foreground">{index + 1}.</span>
                          <span className="flex-1">{item.title}</span>
                          <span className={value ? "font-medium" : "text-muted-foreground"}>
                            {value.length === 0 ? "—" : value}
                          </span>
                        </li>
                      )
                    })}
                  </ol>
                </dd>
              </div>
            )
          }
          if (field.type === "table") {
            const rows = Array.isArray(content[field.id])
              ? (content[field.id] as readonly Record<string, unknown>[])
              : []
            return (
              <div key={field.id} className="record-block">
                <dt className="ly-footnote font-medium text-muted-foreground">{field.label}</dt>
                {rows.length === 0 ? (
                  <dd className="ly-body px-4 py-2 text-muted-foreground">—</dd>
                ) : compact ? (
                  <dd>
                    <ol className="divide-y">
                      {rows.map((row, index) => (
                        <li key={index} className="p-3">
                          <dl className="record-summary">
                            {field.columns.map((column) => (
                              <ReadOnlyLine key={column.id} label={column.label} value={displayCell(column, row[column.id])} />
                            ))}
                          </dl>
                        </li>
                      ))}
                    </ol>
                  </dd>
                ) : (
                  <dd className="overflow-x-auto">
                    <List
                      className="cspms-data"
                      label={field.label}
                      columns={field.columns.map(column => column.type === "textarea" ? "2fr" : "1fr").join(" ")}
                      minWidth={field.columns.reduce((width, column) => width + (column.type === "textarea" ? 256 : 128), 24)}
                      stickyFirst={field.columns[0]?.type !== "textarea"}
                    >
                      <ListHead columns={field.columns.map((column) => ({
                        key: column.id,
                        label: column.label,
                        align: isNumericColumn(column) ? "end" : "start",
                      }))} />
                      {rows.map((row, index) => (
                        <ListRow key={`${field.id}-${index}`}>
                          {field.columns.map((column) => (
                            <div role="cell" key={column.id} className={isNumericColumn(column) ? "ly-num ly-r py-1" : "py-1"}>
                              {displayCell(column, row[column.id])}
                            </div>
                          ))}
                        </ListRow>
                      ))}
                    </List>
                  </dd>
                )}
              </div>
            )
          }
          return (
            <div key={field.id} className={field.type === "textarea" ? "record-wide" : undefined}>
              <dt className="ly-footnote font-medium text-muted-foreground">{field.label}</dt>
              <dd className="whitespace-pre-wrap ly-body">
                <RichText value={displayFieldValue(field, content[field.id])} ranges={formatting?.[field.id]} />
              </dd>
            </div>
          )
        })}
      </dl>
    </div>
  )
}