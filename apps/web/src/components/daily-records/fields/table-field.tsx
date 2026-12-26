import { Plus, Trash2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"

import type { RecordTableColumnDef, RecordTableFieldDef } from "../catalog-groups/types"
import type { RecordTableRow } from "../record-content"
import { BooleanField } from "./boolean-field"
import { DateField } from "./date-field"
import { DateTimeField } from "./datetime-field"
import { DecimalField } from "./decimal-field"
import { IntegerField } from "./integer-field"
import { SelectField } from "./select-field"
import { TextField } from "./text-field"

export interface TableFieldProps {
  readonly field: RecordTableFieldDef
  readonly rows: readonly RecordTableRow[]
  readonly readOnly: boolean
  readonly onChange: (rows: RecordTableRow[]) => void
}

function defaultCell(column: RecordTableColumnDef): string {
  if (column.type === "boolean") return column.required === true ? "true" : ""
  if (column.type === "integer") return "0"
  return ""
}

function emptyRow(field: RecordTableFieldDef): RecordTableRow {
  return Object.fromEntries(
    field.columns.map((column) => [column.id, defaultCell(column)]),
  )
}

function ColumnControl({
  column,
  id,
  value,
  readOnly,
  onChange,
}: {
  readonly column: RecordTableColumnDef
  readonly id: string
  readonly value: string
  readonly readOnly: boolean
  readonly onChange: (value: string) => void
}) {
  const label = column.label
  switch (column.type) {
    case "boolean":
      return (
        <BooleanField
          id={id}
          label={label}
          value={value}
          readOnly={readOnly}
          required={column.required}
          onChange={onChange}
        />
      )
    case "select":
      return (
        <SelectField
          id={id}
          label={label}
          value={value}
          readOnly={readOnly}
          options={column.options ?? []}
          onChange={onChange}
        />
      )
    case "date":
      return <DateField id={id} label={label} value={value} readOnly={readOnly} onChange={onChange} />
    case "datetime":
      return (
        <DateTimeField id={id} label={label} value={value} readOnly={readOnly} onChange={onChange} />
      )
    case "integer":
      return (
        <IntegerField
          id={id}
          label={label}
          value={value}
          readOnly={readOnly}
          min={column.min}
          max={column.max}
          onChange={onChange}
        />
      )
    case "decimal":
    case "percent":
      return (
        <DecimalField
          id={id}
          label={label}
          value={value}
          readOnly={readOnly}
          percent={column.type === "percent"}
          onChange={onChange}
        />
      )
    default:
      return (
        <TextField
          id={id}
          label={label}
          value={value}
          readOnly={readOnly}
          multiline={column.type === "textarea"}
          maxLength={column.maxLength}
          onChange={onChange}
        />
      )
  }
}

export function TableField({ field, rows, readOnly, onChange }: TableFieldProps) {
  const maxRows = field.maxRows ?? 20
  const updateRow = (index: number, columnId: string, value: string) => {
    onChange(
      rows.map((row, rowIndex) =>
        rowIndex === index ? { ...row, [columnId]: value } : row,
      ),
    )
  }

  return (
    <div className="space-y-2" data-slot="record-table-field">
      {readOnly ? null : (
        <div data-slot="record-table-add" className="flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={rows.length >= maxRows}
            onClick={() => onChange([...rows, emptyRow(field)])}
          >
            <Plus aria-hidden="true" className="size-3.5" />
            {field.addLabel ?? `添加${field.label}`}
          </Button>
        </div>
      )}
      {rows.length === 0 ? (
        <p className="ly-footnote text-muted-foreground">暂无{field.label}明细。</p>
      ) : (
        <div className="space-y-2">
          {rows.map((row, index) => (
            <div key={`${field.id}-${index}`} className="flex flex-wrap items-end gap-2">
              {field.columns.map((column) => {
                const cellId = `${field.id}-${index}-${column.id}`
                return (
                  <div key={column.id} className="min-w-0 flex-1 basis-32 space-y-1">
                    <Label htmlFor={cellId}>{column.label}</Label>
                    <ColumnControl
                      column={column}
                      id={cellId}
                      value={row[column.id] ?? ""}
                      readOnly={readOnly}
                      onChange={(value) => updateRow(index, column.id, value)}
                    />
                  </div>
                )
              })}
              {readOnly ? null : (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`删除${field.label}第 ${index + 1} 行`}
                  onClick={() => onChange(rows.filter((_, rowIndex) => rowIndex !== index))}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
