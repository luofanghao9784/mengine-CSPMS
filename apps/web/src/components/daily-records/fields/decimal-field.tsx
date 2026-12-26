import { Input } from "@/components/ui/input"

export interface DecimalFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly readOnly: boolean
  readonly placeholder?: string
  /** 金额字段在控件后显示「元」。 */
  readonly currency?: boolean
  /** 百分比字段在控件后显示「%」。 */
  readonly percent?: boolean
  readonly invalid?: boolean
  readonly onChange: (value: string) => void
}

export function DecimalField({
  id,
  label,
  value,
  readOnly,
  placeholder = "如：12.50",
  currency = false,
  percent = false,
  invalid,
  onChange,
}: DecimalFieldProps) {
  return (
    <div className="flex items-center gap-2">
      <Input
        id={id}
        aria-label={label}
        inputMode="decimal"
        value={value}
        placeholder={placeholder}
        disabled={readOnly}
        aria-invalid={invalid}
        onChange={(event) => onChange(event.target.value)}
      />
      {currency ? <span className="shrink-0 ly-footnote text-muted-foreground">元</span> : null}
      {percent ? <span className="shrink-0 ly-footnote text-muted-foreground">%</span> : null}
    </div>
  )
}