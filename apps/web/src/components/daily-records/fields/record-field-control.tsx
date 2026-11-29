import type { RecordFieldDef } from "../catalog-groups/types"
import type { RecordTableRow } from "../record-content"
import { BooleanField } from "./boolean-field"
import { DateField } from "./date-field"
import { DateTimeField } from "./datetime-field"
import { DecimalField } from "./decimal-field"
import { IntegerField } from "./integer-field"
import { SelectField } from "./select-field"
import { TableField } from "./table-field"
import { TextField } from "./text-field"

export interface RecordFieldControlProps {
  readonly field: RecordFieldDef
  readonly inputId: string
  readonly value: string
  readonly readOnly: boolean
  readonly invalid?: boolean
  readonly onChange: (value: string) => void
  readonly tableRows?: readonly RecordTableRow[]
  readonly onTableChange?: (rows: RecordTableRow[]) => void
}

/** 按字段类型统一渲染编辑控件；表格字段单独走 TableField。 */
export function RecordFieldControl({
  field,
  inputId,
  value,
  readOnly,
  invalid,
  onChange,
  tableRows,
  onTableChange,
}: RecordFieldControlProps) {
  switch (field.type) {
    case "text":
      return (
        <TextField
          id={inputId}
          label={field.label}
          value={value}
          readOnly={readOnly}
          maxLength={field.maxLength}
          placeholder={field.placeholder}
          invalid={invalid}
          onChange={onChange}
        />
      )
    case "textarea":
      return (
        <TextField
          id={inputId}
          label={field.label}
          value={value}
          readOnly={readOnly}
          multiline
          maxLength={field.maxLength}
          placeholder={field.placeholder}
          invalid={invalid}
          onChange={onChange}
        />
      )
    case "boolean":
      return (
        <BooleanField
          id={inputId}
          label={field.label}
          value={value}
          readOnly={readOnly}
          required={field.required}
          invalid={invalid}
          onChange={onChange}
        />
      )
    case "select":
      return (
        <SelectField
          id={inputId}
          label={field.label}
          value={value}
          readOnly={readOnly}
          options={field.options}
          placeholder={field.placeholder}
          invalid={invalid}
          onChange={onChange}
        />
      )
    case "date":
      return (
        <DateField
          id={inputId}
          label={field.label}
          value={value}
          readOnly={readOnly}
          invalid={invalid}
          onChange={onChange}
        />
      )
    case "datetime":
      return (
        <DateTimeField
          id={inputId}
          label={field.label}
          value={value}
          readOnly={readOnly}
          invalid={invalid}
          onChange={onChange}
        />
      )
    case "integer":
      return (
        <IntegerField
          id={inputId}
          label={field.label}
          value={value}
          readOnly={readOnly}
          min={field.min}
          max={field.max}
          invalid={invalid}
          onChange={onChange}
        />
      )
    case "decimal":
      return (
        <DecimalField
          id={inputId}
          label={field.label}
          value={value}
          readOnly={readOnly}
          currency={field.currency}
          placeholder={field.placeholder}
          invalid={invalid}
          onChange={onChange}
        />
      )
    case "percent":
      return (
        <DecimalField
          id={inputId}
          label={field.label}
          value={value}
          readOnly={readOnly}
          percent
          placeholder={field.placeholder}
          invalid={invalid}
          onChange={onChange}
        />
      )
    case "table":
      return (
        <TableField
          field={field}
          rows={tableRows ?? []}
          readOnly={readOnly}
          onChange={onTableChange ?? (() => undefined)}
        />
      )
  }
}