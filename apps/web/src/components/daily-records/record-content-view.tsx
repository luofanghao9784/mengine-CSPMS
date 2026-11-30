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
  if (field.type === "datetime") return value.replace("T", " ")
  if (field.type === "select") return optionLabel(field.options, value)
  if (field.type === "decimal") return field.currency ? `${value} 元` : value
  if (field.type === "percent") return `${value}%`
  return value
}

function displayCell(column: RecordTableColumnDef, raw: unknown): string {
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
  readonly content: Readonly<Record<string, unknown>>
  readonly recordDate: string
}

const HAZARD_LABEL_SEPARATOR = "————"

function hazardParts(label: string): { readonly name: string; readonly content: string } {
  const parts = label.split(HAZARD_LABEL_SEPARATOR)
  if (parts.length < 3) return { name: "", content: "" }
  return { name: parts[0] ?? "", content: parts[1] ?? "" }
}

function ReadOnlyLine({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="space-y-1">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="whitespace-pre-wrap text-sm">{value.length === 0 ? "—" : value}</dd>
    </div>
  )
}

/** 每日记录只读内容：列表查看与审批页共用同一套渲染。 */
export function RecordContentView({ subType, content, recordDate }: RecordContentViewProps) {
  return (
    <div className="space-y-4">
      <dl className="space-y-3">
        <div className="space-y-1">
          <dt className="text-xs font-medium text-muted-foreground">填写日期</dt>
          <dd className="text-sm">{recordDate}</dd>
        </div>
        {subType.fields.map((field) => {
          if (field.type === "hazard") {
            const label = textOf(content["hazardLabel"])
            const parts = hazardParts(label)
            return (
              <div key={field.id} className="space-y-3">
                <ReadOnlyLine label="危大工程清单序号" value={label} />
                <ReadOnlyLine label="危险性较大分部分项工程名称" value={parts.name} />
                <ReadOnlyLine label="危大工程内容" value={parts.content} />
              </div>
            )
          }
          if (field.type === "checklist") {
            const raw = content[field.id]
            const selections = Array.isArray(raw) ? raw : []
            return (
              <div key={field.id} className="space-y-2">
                <dt className="text-xs font-medium text-muted-foreground">{field.label}</dt>
                <dd>
                  <ol className="space-y-1 text-sm">
                    {field.items.map((item, index) => {
                      const selected = selections[index]
                      const value = typeof selected === "string" ? selected : ""
                      return (
                        <li key={`${field.id}-${index}`} className="flex gap-2">
                          <span className="text-muted-foreground">{index + 1}.</span>
                          <span className="flex-1">{item.title}</span>
                          <span className="shrink-0 text-muted-foreground">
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
              <div key={field.id} className="space-y-2">
                <dt className="text-xs font-medium text-muted-foreground">{field.label}</dt>
                {rows.length === 0 ? (
                  <dd className="text-sm text-muted-foreground">—</dd>
                ) : (
                  <dd className="overflow-x-auto">
                    <table className="w-full text-left text-sm" aria-label={field.label}>
                      <thead>
                        <tr className="border-b text-xs text-muted-foreground">
                          {field.columns.map((column) => (
                            <th key={column.id} scope="col" className="py-1 pr-3 font-medium">
                              {column.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((row, index) => (
                          <tr key={`${field.id}-${index}`} className="border-b last:border-0">
                            {field.columns.map((column) => (
                              <td key={column.id} className="py-1 pr-3">
                                {displayCell(column, row[column.id])}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </dd>
                )}
              </div>
            )
          }
          return (
            <div key={field.id} className="space-y-1">
              <dt className="text-xs font-medium text-muted-foreground">{field.label}</dt>
              <dd className="whitespace-pre-wrap text-sm">{displayFieldValue(field, content[field.id])}</dd>
            </div>
          )
        })}
      </dl>
    </div>
  )
}